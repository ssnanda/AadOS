import { track, failed, skip } from '../job-monitor.ts';
// Runs the weekly review for "Weekly review" views (parser 'digest'): sync the view, read each new email (body +
// PDF/DOCX/text attachments) with the AI, cache the result per email, and feed open items to the Dashboard.
// Mailboxes are only READ here; nothing is sent, moved or marked.
import { readState, updateState, updateStateDetached, type AadOSState, type Pipeline, type PipelineItem } from '../aados-store';
import { fetchGmailAttachment, fetchGmailBody, listGmailAttachments, syncGmailPipeline } from '../gmail';
import { fetchOutlookAttachment, fetchOutlookBody, listOutlookAttachments } from '../outlook';
import { fetchZohoAttachment, fetchZohoBody, listZohoAttachments, syncPipeline as syncZohoPipeline } from '../zoho';
import { extractText } from '../documents/extract';
import { sniff } from '../documents/validate';
import { htmlToText } from './email-ai';
import { AiError, describeError } from './ajmcp';
import { aiConfigured, chat, task, tzOf } from './service';
import { buildTopics, isPaid, knownTopics, type Topic } from './digest-history';
import { DEFAULT_READ_DAYS, READ_WINDOWS } from '../../digest-defaults';
import { cancelFullSync, fullSyncCompletion, startFullSync, syncJob } from '../sync-job';
import { recipients } from '../../recipients';
import { emailSearchHref } from '../../email-link';
import { ajmcpConfig } from '../integrations';
import { todayIn } from '../../calendar/view';
import * as asana from '../asana';
import { duePayload } from '../../asana-model';
import type { Attention } from '../../attention';
import {
  CHUNK_CHARS, DEFAULT_FOCUS, KEEP_DAYS, digestDue, MAX_ATTEMPTS, MAX_WHOLE_PARTS, WHOLE_CHARS, briefBasis, briefPrompt, parseBrief, buildDigest, chunkText, combineParts, digestScore, emptyDigest, needsReview, parseReview,
  reviewFingerprint, reviewPrompt, type DigestEmail, type DigestState, type EmailReview
} from './weekly-digest';
import { SESSION_KEEP_DAYS, emptySessions, narrativePrompt, parseSession, sessionFingerprint, sessionPrompt, sessionSourceOf, sessionTrends, trendBasis, type Session } from './session-tracker';

const CONCURRENCY = 2;
/** AJMCP allows 30 requests/minute per identity; stay under it (shared with other AadOS AI use). */
const MIN_GAP_MS = 2300;
let nextSlot = 0;
async function slot() {
  const now = Date.now(), at = Math.max(now, nextSlot);
  nextSlot = at + MIN_GAP_MS;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}
/** The gateway can't take the job whole: no task endpoint (404) or a lower size limit (413). */
const tooBig = (e: unknown) => e instanceof AiError && (e.kind === 'too_large' || e.status === 404);
/** One job. `own`: the folder's own assistant (Settings → AJMCP → Assistants) adds its parsing instructions. */
async function ask(state: AadOSState, content: string, own = false) {
  await slot();
  try { return await task(state, content, 'digest', own); }
  catch (e) { if (!tooBig(e)) throw e; }
  await slot();
  return chat(state, [{ role: 'user', content }], undefined, 'digest');
}
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Non-PDF coverage stays bounded; every PDF attached to an AAD review email is inspected. */
const MAX_OTHER_ATTACHMENTS = 4;
const MAX_PDF_CHUNKS = 20;
/** Mail in the reading window but older than KEEP_DAYS: this many per run, so new mail and other AI use keep their share. */
const BACKLOG_PER_RUN = 60;
/** Results are saved as they come in: a restart costs at most this many emails. */
const SAVE_EVERY = 5;

type Progress = { running: boolean; done: number; total: number; note: string; cancel?: boolean; /** A whole-folder sync this run started. */ fetching?: boolean };
declare global { var __aadosDigest: Map<string, Progress> | undefined; }
const progressMap = () => (globalThis.__aadosDigest ??= new Map());
export const digestProgress = (id: string): Progress => progressMap().get(id) || { running: false, done: 0, total: 0, note: '' };

/** Stop button: finishes the emails being read now, then ends the run. */
export function stopDigest(id: string) {
  const p = progressMap().get(id);
  if (!p?.running) return;
  p.cancel = true; p.note = 'Stopping…';
  if (p.fetching) cancelFullSync();
}

/** The reading window in days: the AI never reads mail older than this. */
export const readDays = (p: Pipeline) => (READ_WINDOWS.includes(p.aiReadDays ?? 0) ? p.aiReadDays! : DEFAULT_READ_DAYS);
const ageDays = (iso: string, now = Date.now()) => (now - Date.parse(iso)) / 86_400_000;

export const focusOf = (p: Pipeline) => (p.focus || '').trim() || DEFAULT_FOCUS;
const childOf = (p: Pipeline) => p.name.replace(/\b(summary|review|weekly|school|mail)\b/gi, '').trim() || 'your child';
const ownerOf = (s: AadOSState, i: PipelineItem) => i.accountId || s.pipelines.find((p) => p.id === i.pipelineId)?.accountId || '';
const keyOf = (s: AadOSState, i: PipelineItem) => `${ownerOf(s, i)}:${i.messageId}`;

/** Why AJMCP may not read this view now; '' = it may. */
export const readBlocked = (state: AadOSState, p: Pipeline) => !state.ai.enabled ? 'Turn on AI in Settings → AI.'
  : !aiConfigured(state, 'digest') ? 'Connect AJMCP in Settings → AI.'
  : !state.ai.share.email ? 'Allow Email in Settings → AI.'
  : !(p.aiRead ?? state.ai.emailBodies) ? `Turn on “${p.name}” in Settings → AI → Focused AI.` : '';
/** What stops this view now, else the last run's error. Saved setup errors are stale once the settings allow reading. */
export const digestError = (state: AadOSState, p: Pipeline) => {
  const saved = state.digests?.[p.id]?.error || '';
  return readBlocked(state, p) || (/^(Turn on|Connect AJMCP|Allow )/.test(saved) ? '' : saved);
};
const ownAssistant = (state: AadOSState) => ajmcpConfig(state, 'digest').from.token === 'feature';

type Email = DigestEmail & { item: PipelineItem; session: boolean; toChild: boolean };
/** This view's emails, one per source message: school mail up to `days` old, tutoring reports up to SESSION_KEEP_DAYS. */
function emailsOf(state: AadOSState, pipeline: Pipeline, days = Math.min(KEEP_DAYS, readDays(pipeline))): Email[] {
  const child = childOf(pipeline).toLowerCase();
  const seen = new Set<string>(), out: Email[] = [];
  for (const item of state.items.filter((i) => i.pipelineId === pipeline.id)) {
    const key = keyOf(state, item);
    const session = Boolean(sessionSourceOf(item));
    if (seen.has(key) || ageDays(item.receivedAt) > (session ? SESSION_KEEP_DAYS : days)) continue;
    seen.add(key);
    out.push({ key, subject: item.subject || '(no subject)', sender: item.sender, receivedAt: item.receivedAt, href: emailSearchHref(item.subject), item, session, toChild: recipients(item.to).some((a) => a.split(/[@+]/)[0] === child) });
  }
  return out;
}

type ReadSource = { label: string; text: string; maxChunks?: number };
/** Body + readable attachment text of one email (read-only provider calls on a detached snapshot). Every PDF is read. */
async function readEmail(s: AadOSState, pipeline: Pipeline, item: PipelineItem): Promise<{ text: string; sources: ReadSource[]; attachments: string[] }> {
  const account = s.accounts.find((a) => a.id === ownerOf(s, item));
  if (!account) throw new Error('Account not connected.');
  const own = s.items.find((i) => i.id === item.id) || item;
  const b = account.provider === 'gmail' ? await fetchGmailBody(s, account, own) : account.provider === 'outlook' ? await fetchOutlookBody(s, account, own.messageId) : await fetchZohoBody(s, account, pipeline, own, { inlineImages: false });
  const body = (b.text || htmlToText(b.html) || own.summary || '').trim();
  const sources: ReadSource[] = [{ label: 'Email body', text: body }];
  const names: string[] = [];
  const list = await (account.provider === 'gmail' ? listGmailAttachments(s, account, own.messageId) : account.provider === 'outlook' ? listOutlookAttachments(s, account, own.messageId) : listZohoAttachments(s, account, own.folderId || '', own.messageId)).catch(() => []);
  const pdfs = list.filter((a) => a.mime.toLowerCase() === 'application/pdf' || a.name.toLowerCase().endsWith('.pdf'));
  const others = list.filter((a) => !pdfs.includes(a)).slice(0, MAX_OTHER_ATTACHMENTS);
  for (const a of [...pdfs, ...others]) {
    if (a.size > MAX_ATTACHMENT_BYTES) { names.push(`${a.name} (too large)`); continue; }
    try {
      const bytes = account.provider === 'gmail' ? await fetchGmailAttachment(s, account, own.messageId, a.id) : account.provider === 'outlook' ? await fetchOutlookAttachment(s, account, own.messageId, a.id) : await fetchZohoAttachment(s, account, own.folderId || '', own.messageId, a.id);
      const mime = sniff(bytes);
      const ex = mime ? await extractText(bytes, mime) : null;
      if (ex?.status === 'done' && ex.text.trim()) {
        sources.push({ label: `Attachment: ${a.name}`, text: ex.text.trim(), maxChunks: pdfs.includes(a) ? MAX_PDF_CHUNKS : undefined });
        names.push(a.name);
      }
      else names.push(`${a.name} (not readable)`);
    } catch { names.push(`${a.name} (download failed)`); }
  }
  return { text: sources.map((x) => `[${x.label}]\n${x.text}`).join('\n\n'), sources, attachments: names };
}

async function pool<T>(list: T[], work: (t: T) => Promise<void>, stop: () => boolean) {
  const queue = [...list];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length && !stop()) await work(queue.shift()!); }));
}

/** Review new/changed mail of one view. Started from the view page or the scheduler; never runs twice at once. */
export async function runDigest(pipelineId: string): Promise<void> {
  return track('digest', async (job) => {
    if (digestProgress(pipelineId).running) return;
    const progress: Progress = { running: true, done: 0, total: 0, note: 'Syncing the folder…' };
    progressMap().set(pipelineId, progress);
    let error = '';
    try {
      let state = await readState();
      const pipeline = state.pipelines.find((p) => p.id === pipelineId);
      if (!pipeline || pipeline.parser !== 'digest') throw new Error('Not a weekly review view.');
      const blocked = readBlocked(state, pipeline);
      if (blocked) throw new Error(blocked);
      // The previous run's error no longer applies to this one.
      if (state.digests?.[pipelineId]?.error) await updateState((s) => { const d = s.digests?.[pipelineId]; if (d) d.error = ''; });
      // Newest mail first (a request-bound sync adds at most ~100 per folder).
      await updateStateDetached(async (s) => { const p = s.pipelines.find((x) => x.id === pipelineId); if (!p) return; await syncZohoPipeline(s, p); await syncGmailPipeline(s, p); }).catch((e) => { progress.note = `Sync failed (${e instanceof Error ? e.message : e}); using stored mail.`; });
      state = await readState();
      // Stored mail doesn't reach back over the reading window: fetch the folders completely, once per set of folders.
      // Not completed (stopped, failed, another sync busy) = tried again next run.
      const synced = state.pipelines.find((p) => p.id === pipelineId);
      if (synced && !progress.cancel && !windowStored(state, synced) && state.digests?.[pipelineId]?.fetched !== foldersKey(synced) && startFullSync([pipelineId])) {
        progress.note = 'Fetching the whole folder…'; progress.fetching = true;
        await fullSyncCompletion();
        progress.fetching = false;
        const { error: syncError, stopped } = syncJob();
        if (!syncError && !stopped) await updateState((s) => { if (s.pipelines.some((p) => p.id === pipelineId)) ((s.digests ||= {})[pipelineId] ||= emptyDigest()).fetched = foldersKey(synced); });
        state = await readState();
      }
      const view = state.pipelines.find((p) => p.id === pipelineId)!;
      const focus = focusOf(view), tz = tzOf(state), today = todayIn(tz), own = ownAssistant(state);
      const prev = state.digests?.[pipelineId] || emptyDigest();
      const sessionsPrev = prev.sessions || emptySessions();
      const emails = emailsOf(state, view);
      // School mail of the last KEEP_DAYS, then the rest of the reading window once each, newest first.
      const toReview = needsReview(emails.filter((e) => !e.session).map((e) => ({ ...e, fp: reviewFingerprint(e, focus) })), prev.reviews);
      toReview.push(...backlogOf(state, view).slice(0, BACKLOG_PER_RUN).map((e) => ({ ...e, fp: reviewFingerprint(e, focus) })));
      toReview.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
      const sessions = emails.filter((e) => e.session).map((e) => ({ ...e, fp: sessionFingerprint(e) }));
      const toExtract = sessions.filter((e) => { if (ageDays(e.receivedAt) > readDays(view)) return false; const r = sessionsPrev.records[e.key]; return !r || r.fp !== e.fp || (r.error && (r.attempts || 0) < MAX_ATTEMPTS); });
      progress.total = toReview.length + toExtract.length; job.total += progress.total;
      if (!progress.cancel) progress.note = progress.total ? `Reading ${progress.total} emails…` : 'Up to date.';
      const reviews: Record<string, EmailReview> = {}, records: NonNullable<DigestState['sessions']>['records'] = {};
      const known = () => knownTopics({ ...prev.reviews, ...reviews });
      let stop = '', unsaved = 0;
      const halted = () => Boolean(stop) || Boolean(progress.cancel);
      const saveReviews = async () => {
        unsaved = 0;
        const done = { ...reviews };
        await updateState((s) => { if (s.pipelines.some((p) => p.id === pipelineId)) Object.assign(((s.digests ||= {})[pipelineId] ||= emptyDigest()).reviews, done); });
      };
      const fatal = (e: unknown) => e instanceof AiError && ['auth', 'forbidden', 'rate_limit', 'not_configured', 'disabled', 'cancelled'].includes(e.kind);
      // Bodies are read on one detached snapshot per email so refreshed tokens are saved.
      const read = async (e: Email) => { let out: Awaited<ReturnType<typeof readEmail>> = { text: '', sources: [], attachments: [] }; await updateStateDetached(async (s) => { out = await readEmail(s, view, e.item); }); return out; };
      const parse = (reply: string) => { const p = parseReview(reply); if (!p) throw new AiError('invalid_response', 'review'); return p; };
      await pool(toReview, async (e) => {
        const before = prev.reviews[e.key];
        const attempts = (before && (before.fp === e.fp || before.tryFp === e.fp) ? before.attempts || 0 : 0) + 1;
        const email = { subject: e.subject, sender: e.sender, receivedAt: e.receivedAt, toChild: e.toChild };
        const about = { ...e, to: e.item.to };
        try {
          const { text, sources, attachments } = await read(e);
          const whole = chunkText(text || e.item.summary, WHOLE_CHARS, MAX_WHOLE_PARTS);
          const parts = [];
          let count = whole.chunks.length, truncated = whole.truncated;
          try {
            for (let i = 0; i < whole.chunks.length; i++) { await slot(); parts.push(parse((await task(state, reviewPrompt(focus, about, whole.chunks[i], i + 1, count, today, known()), 'digest', own)).reply)); }
          } catch (err) {
            if (!tooBig(err)) throw err;
            // A gateway without whole-email jobs: small pieces per source, as chat messages.
            parts.length = 0;
            const pieces = (sources.length ? sources : [{ label: 'Email body', text: e.item.summary } as ReadSource]).map((source) => {
              const result = chunkText(source.text, CHUNK_CHARS, source.maxChunks);
              return { ...result, chunks: result.chunks.map((chunk) => `[${source.label}]\n${chunk}`) };
            });
            const chunks = pieces.flatMap((x) => x.chunks);
            count = chunks.length; truncated = pieces.some((x) => x.truncated);
            for (let i = 0; i < chunks.length; i++) { await slot(); parts.push(parse((await chat(state, [{ role: 'user', content: reviewPrompt(focus, about, chunks[i], i + 1, count, today) }], undefined, 'digest')).reply)); }
          }
          reviews[e.key] = { fp: e.fp, ...combineParts(parts), at: new Date().toISOString(), chunks: count, truncated, attachments, attempts, email };
        } catch (err) {
          if (fatal(err)) stop = describeError(err);
          // A failed re-read keeps what was known before.
          else if (before && !before.error) reviews[e.key] = { ...before, email, attempts, ...(attempts < MAX_ATTEMPTS ? { tryFp: e.fp } : { fp: e.fp }) };
          else reviews[e.key] = { fp: e.fp, relevant: 'no', reason: '', items: [], at: new Date().toISOString(), chunks: 0, truncated: false, attachments: [], error: describeError(err).slice(0, 200), attempts, email };
        } finally { progress.done++; job.done++; if (++unsaved >= SAVE_EVERY) await saveReviews().catch(() => undefined); }
      }, halted);
      await pool(toExtract, async (e) => {
        const attempts = (sessionsPrev.records[e.key]?.fp === e.fp ? sessionsPrev.records[e.key]?.attempts || 0 : 0) + 1;
        const label = sessionSourceOf(e.item)!.label;
        try {
          const { text } = await read(e);
          const r = await ask(state, sessionPrompt(label, e, text || e.item.summary));
          const session = parseSession(r.reply, new Date(e.receivedAt).toLocaleDateString('en-CA', { timeZone: tz }));
          if (!session) throw new AiError('invalid_response', 'session');
          records[e.key] = { fp: e.fp, source: label, at: new Date().toISOString(), session, attempts };
        } catch (err) {
          if (fatal(err)) stop = describeError(err);
          else records[e.key] = { fp: e.fp, source: label, at: new Date().toISOString(), session: null, error: describeError(err).slice(0, 200), attempts };
        } finally { progress.done++; job.done++; }
      }, halted);
      // Narrative only when the session data changed (one small call).
      let narrative = sessionsPrev.narrative;
      const merged = { ...sessionsPrev.records, ...records };
      const rows = sessions.flatMap((e) => (merged[e.key]?.session ? [{ ...merged[e.key].session!, key: e.key }] : []));
      if (rows.length >= 2 && !halted()) {
        const basis = trendBasis(sessionTrends(rows, today));
        if (basis !== narrative?.basis) {
          try { const r = await ask(state, narrativePrompt(sessionSourceOf(sessions[0].item)!.label, childOf(view), basis)); narrative = { text: r.reply.trim().slice(0, 1500), at: new Date().toISOString(), basis }; }
          catch (err) { if (fatal(err)) stop = describeError(err); }
        }
      }
      const keepSessions = new Set(sessions.map((e) => e.key));
      await updateState((s) => {
        if (!s.pipelines.some((p) => p.id === pipelineId)) return; // view removed meanwhile
        const d = (s.digests ||= {})[pipelineId] ||= emptyDigest();
        Object.assign(d.reviews, reviews);
        // Reviews stay as history. Gone: mail deleted in AadOS, and "not relevant" or failed ones whose email is gone.
        const deleted = new Set(s.dismissed), stored = new Set(s.items.filter((i) => i.pipelineId === pipelineId).map((i) => keyOf(s, i)));
        for (const [k, r] of Object.entries(d.reviews)) {
          if (stored.has(k)) continue;
          if (!r.email || r.error || r.relevant === 'no' || deleted.has(`${pipelineId}:${k.slice(k.indexOf(':') + 1)}`)) delete d.reviews[k];
        }
        const ss = d.sessions ||= emptySessions();
        Object.assign(ss.records, records);
        for (const k of Object.keys(ss.records)) if (!keepSessions.has(k)) delete ss.records[k];
        if (narrative) ss.narrative = narrative;
      });
      // "Right now" lines: rewritten only when the open items or the day changed.
      let brief: DigestState['brief'] | null = null;
      if (!halted()) {
        const now = await readState(), p = now.pipelines.find((x) => x.id === pipelineId);
        const basis = p ? briefBasis(digestView(now, p).digest, today) : '';
        if (basis && basis !== prev.brief?.basis) {
          try { const lines = parseBrief((await ask(state, briefPrompt(basis))).reply); if (lines?.length) brief = { lines, at: new Date().toISOString(), basis }; }
          catch (err) { if (fatal(err)) stop = describeError(err); }
        } else if (!basis) brief = { lines: [], at: new Date().toISOString(), basis: '' };
      }
      await updateState((s) => { const d = s.digests?.[pipelineId]; if (!d) return; if (brief) d.brief = brief; d.lastRun = new Date().toISOString(); d.error = stop; });
      progress.note = stop ? `Stopped: ${stop}` : progress.cancel ? 'Stopped.' : 'Up to date.';
      error = stop;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      progress.note = error;
      await updateState((s) => { const d = (s.digests ||= {})[pipelineId] ||= emptyDigest(); d.error = error; }).catch(() => undefined);
    } finally { progress.running = false; }
    if (error) failed('digest', error);
    if (error) console.warn(`[aados] weekly review ${pipelineId}: ${error}`);
  });
}

/** Scheduler hook: go on until the reading window is read, then look for new mail hourly. */
export async function digestTick(force = false) {
  const state = await readState();
  const all = state.pipelines.filter(x => x.parser === 'digest' && x.enabled);
  const views = all.filter(x => !readBlocked(state, x));
  if (all.length && !views.length) { skip('digest', readBlocked(state, all[0])); return; }
  let due = false;
  for (const p of views) {
    if (force || digestDue(state.digests?.[p.id]?.lastRun || '', backlogOf(state, p).length > 0)) { due = true; await runDigest(p.id); }
  }
  if (!due) skip('digest', views.length ? 'No review due yet' : 'No enabled review views');
}

const foldersKey = (p: Pipeline) => p.folders.map((f) => f.id).sort().join('|') || p.folderId;
/** Each folder has stored mail from before the reading window, so nothing inside the window is missing. */
const windowStored = (state: AadOSState, p: Pipeline) => {
  const old = state.items.filter((i) => i.pipelineId === p.id && ageDays(i.receivedAt) > readDays(p));
  return p.folders.every((f) => old.some((i) => i.folderId ? i.folderId === f.id : p.folders.length === 1));
};

/** Mail in the reading window but older than KEEP_DAYS that was never read (or failed, with attempts left), newest first. */
export function backlogOf(state: AadOSState, p: Pipeline): Email[] {
  const reviews = state.digests?.[p.id]?.reviews || {}, recent = new Set(emailsOf(state, p).map((e) => e.key));
  return emailsOf(state, p, readDays(p)).filter((e) => !e.session && !recent.has(e.key) && (!reviews[e.key] || (reviews[e.key].error && (reviews[e.key].attempts || 0) < MAX_ATTEMPTS)))
    .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

/** Everything the view page shows. `history` adds every topic with its emails (the History tab only: it is large). */
export function digestView(state: AadOSState, pipeline: Pipeline, history = false) {
  const d = state.digests?.[pipeline.id] || emptyDigest();
  const focus = focusOf(pipeline), today = todayIn(tzOf(state));
  const blocked = readBlocked(state, pipeline);
  const error = digestError(state, pipeline);
  // Emails already read stay in, whatever their age: one from August can hold next month's break or deadline.
  const emails = emailsOf(state, pipeline, Infinity), due = new Set(emailsOf(state, pipeline).map((e) => e.key));
  const school = emails.filter((e) => !e.session && (due.has(e.key) || (d.reviews[e.key] && !d.reviews[e.key].error)));
  const fps = Object.fromEntries(school.map((e) => [e.key, due.has(e.key) ? reviewFingerprint(e, focus) : d.reviews[e.key].fp]));
  const digest = buildDigest(school.map(({ item: _i, session: _s, toChild: _c, ...e }) => e), d, fps, today);
  const topics = buildTopics(d.reviews, today), byTopic = new Map<string, Topic>(topics.map((t) => [t.id, t]));
  for (const i of digest.actions) if (isPaid(i, byTopic)) i.paid = true;
  const owed = topics.filter((t) => t.owed);
  const ss = d.sessions || emptySessions();
  const sessionEmails = emails.filter((e) => e.session);
  const rows: (Session & { key: string })[] = sessionEmails.flatMap((e) => (ss.records[e.key]?.session ? [{ ...ss.records[e.key].session!, key: e.key }] : []));
  const sessionFailed = sessionEmails.filter((e) => ss.records[e.key]?.error).length;
  const sessionPending = sessionEmails.filter((e) => !ss.records[e.key] && ageDays(e.receivedAt) <= readDays(pipeline)).length;
  return {
    name: childOf(pipeline), focus, lastRun: d.lastRun, error, blocked: Boolean(blocked), progress: digestProgress(pipeline.id), digest, today,
    brief: blocked ? null : d.brief?.lines.length ? { lines: d.brief.lines, at: d.brief.at } : null,
    owed: { total: owed.reduce((n, t) => n + t.owed, 0), topics: owed.map((t) => ({ id: t.id, name: t.name, amount: t.owed, by: t.owedBy })) },
    topicCount: topics.length,
    topics: history ? topics : null,
    reading: { on: pipeline.aiRead ?? state.ai.emailBodies, days: readDays(pipeline), backlog: backlogOf(state, pipeline).length, assistant: state.integrations.ajmcp.features?.digest?.assistant || '' },
    sessions: sessionEmails.length ? { label: sessionSourceOf(sessionEmails[0].item)!.label, trends: sessionTrends(rows, today), narrative: ss.narrative?.text || '', narrativeAt: ss.narrative?.at || '', failed: sessionFailed, pending: sessionPending } : null
  };
}

export type DigestViewData = ReturnType<typeof digestView>;

/** Dashboard: only open actions. Dates, updates and FYIs stay in the full report. */
export function digestAttention(state: AadOSState): Attention[] {
  const today = todayIn(tzOf(state));
  return state.pipelines.filter((p) => p.parser === 'digest' && state.digests?.[p.id]).flatMap((p) => {
    const { digest } = digestView(state, p);
    return digest.actions
      .filter((i) => !i.mark && !i.paid && (!i.due || i.due >= addDays(today, -3)))
      .map((i) => ({ id: `digest:${p.id}:${i.id}`, source: 'digest' as const, title: `${p.name}: ${i.title}`, why: [i.due ? (i.kind === 'action' ? `Due ${i.due}` : i.due) : '', i.detail].filter(Boolean).join(' · ').slice(0, 160), href: `/pipelines/${p.id}#review`, score: digestScore(i, today), at: i.sources[0]?.receivedAt }));
  });
}
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Mark an item done/dismissed (or clear) locally, or turn it into an Asana task (its link is remembered). */
export async function markDigestItem(pipelineId: string, itemId: string, op: 'done' | 'dismissed' | 'clear' | 'task') {
  if (op !== 'task') {
    await updateState((s) => {
      if (!s.pipelines.some((x) => x.id === pipelineId)) throw new Error('View not found.');
      const d = (s.digests ||= {})[pipelineId] ||= emptyDigest();
      if (op === 'clear') delete d.marks[itemId]; else d.marks[itemId] = op;
    });
    return '';
  }
  const s = await readState();
  const p = s.pipelines.find((x) => x.id === pipelineId);
  if (!p) throw new Error('View not found.');
  const prior = s.digests?.[pipelineId]?.tasks[itemId] || '';
  if (/^https?:/.test(prior)) return prior; // already sent to Asana
  if (!asana.connectedState(s)) throw new Error('Connect Asana first (Settings → Asana connection).');
  const v = digestView(s, p).digest;
  const item = [...v.actions, ...v.dates, ...v.updates, ...v.fyi].find((i) => i.id === itemId);
  if (!item) throw new Error('Item not found.');
  const c = await asana.connection();
  const notes = [item.detail, ...item.sources.map((x) => `${x.subject} (${x.receivedAt.slice(0, 10)})`)].filter(Boolean).join('\n').slice(0, 2000);
  const task = await asana.createTask(c, { name: `${p.name}: ${item.title}`.slice(0, 200), notes, due: item.due && /^\d{4}-\d{2}-\d{2}$/.test(item.due) ? duePayload(item.due, '', c.timeZone) : undefined });
  const link = task.permalink || 'https://app.asana.com/';
  await updateState((st) => { ((st.digests ||= {})[pipelineId] ||= emptyDigest()).tasks[itemId] = link; });
  return link;
}
