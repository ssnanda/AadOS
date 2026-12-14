// Reader tools: message details (From/To/unsubscribe), reply/reply-all/forward (sent only when the owner clicks
// Send), "More from this sender", and Gmail filters (Rules).
import { readState, updateStateDetached, type AadOSState, type MailAccount } from './aados-store';
import { buildRows, type InboxRow } from './inbox';
import { createGmailFilter, deleteGmailFilter, fetchGmailAttachment, fetchGmailBody, gmailHeaders, gmailSignatures, listGmailAttachments, listGmailFilters, sendGmail, type GmailFilter } from './gmail';
import { fetchZohoAttachment, fetchZohoBody, listZohoAttachments, zohoContent, zohoThread, replyZoho, sendZoho, uploadZohoAttachment, zohoHeaders, zohoRequest, zohoSignatures, type ZohoUploaded } from './zoho';
import { createOutlookRule, deleteOutlookRule, fetchOutlookBody, listOutlookRules, outlookHeaders, sendOutlook } from './outlook';
import { addresses, buildMime, quote, quoteHtml, recipients, textToHtml, subjectFor, threading, unsubscribeFromHeader, unsubscribeFromHtml, validAddressList, type Attachment, type Headers, type Mode } from './compose';
import { htmlToText } from './ai/email-ai';
import { extractContact } from './lead-contacts';

const rowsOf = (s: AadOSState) => buildRows({ pipelines: s.pipelines, accounts: s.accounts, items: s.items });
function locate(s: AadOSState, key: string) {
  const row = rowsOf(s).find((r) => r.key === key);
  if (!row) throw new Error('Email not found.');
  const item = s.items.find((i) => i.id === row.id)!;
  const pipeline = s.pipelines.find((p) => p.id === row.pipelineId)!;
  const account = s.accounts.find((a) => a.id === row.accountId);
  if (!account) throw new Error('This account is no longer connected.');
  return { row, item, pipeline, account };
}

export type Details = { from: string; to: string; cc: string; replyTo: string; subject: string; date: string; account: string; provider: string; unsubscribe: { url: string; mailto: string }; canSend: boolean; canFilter: boolean; canModify: boolean; text: string; html: string; headers: Headers; threadId: string };

/** Headers + plain text of one message (read-only provider calls; token refreshes are saved). `inlineImages`: embed
 *  pictures shown inside the email (only the reply quote needs them; opening an email does not). */
// Message content does not change, so a short in-memory cache lets Reply/Send reuse what opening the email already
// fetched (single replica). Promises are cached so a call made while the first is still running waits for it.
const DETAILS_TTL = 120_000, SIGNATURES_TTL = 600_000;
const detailsCache = new Map<string, { at: number; p: Promise<Details> }>();
const signaturesCache = new Map<string, { at: number; p: Promise<Signature[]> }>();
function cached<T>(map: Map<string, { at: number; p: Promise<T> }>, k: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now(), hit = map.get(k);
  if (hit && now - hit.at < ttl) return hit.p;
  for (const [x, v] of map) if (now - v.at >= ttl) map.delete(x);
  if (map.size > 40) map.delete(map.keys().next().value!);
  const p = load();
  map.set(k, { at: now, p });
  p.catch(() => { if (map.get(k)?.p === p) map.delete(k); });
  return p;
}

export function details(key: string, inlineImages = false): Promise<Details> {
  return cached(detailsCache, `${key}|${inlineImages ? 1 : 0}`, DETAILS_TTL, () => loadDetails(key, inlineImages));
}
async function loadDetails(key: string, inlineImages: boolean): Promise<Details> {
  let out: Details | null = null;
  await updateStateDetached(async (s) => {
    const { item, pipeline, account } = locate(s, key);
    let headers: Headers = {}, threadId = '', html = '', text = '';
    if (account.provider === 'gmail') {
      const [h, b] = await Promise.all([gmailHeaders(s, account, item.messageId), fetchGmailBody(s, account, item, { inlineImages })]);
      headers = h.headers; threadId = h.threadId; html = b.html; text = b.text;
    } else if (account.provider === 'outlook') {
      const [h, b] = await Promise.all([outlookHeaders(s, account, item.messageId), fetchOutlookBody(s, account, item.messageId)]);
      headers = h.headers; threadId = h.threadId; html = b.html; text = b.text;
    } else {
      const [h, b] = await Promise.all([zohoHeaders(s, account, item.folderId || '', item.messageId).catch((): Headers => ({})), fetchZohoBody(s, account, pipeline, item, { inlineImages })]);
      headers = h; html = b.html; text = b.text;
    }
    const unsub = unsubscribeFromHeader(headers['list-unsubscribe']);
    if (!unsub.url && html) unsub.url = unsubscribeFromHtml(html);
    out = { from: headers.from || item.sender, to: headers.to || '', cc: headers.cc || '', replyTo: headers['reply-to'] || '', subject: headers.subject || item.subject, date: headers.date || item.receivedAt, account: account.email, provider: account.provider,
      unsubscribe: unsub, canSend: Boolean(account.canSend), canFilter: Boolean(account.canFilter), canModify: Boolean(account.canModify), text: (text || htmlToText(html)).slice(0, 20000), html: html.length > 2_000_000 ? '' : html, headers, threadId };
  });
  return out!;
}

/** Defaults for the compose form. Uses the details already loaded when the email was opened (no pictures), so the
 *  form opens at once; the quoted text with its pictures comes from quotedHtml() when the owner opens it. */
export async function prepare(key: string, mode: Mode) {
  const [d, sigs] = await Promise.all([details(key), signatures(key).catch((): Signature[] => [])]);
  const r = recipients(mode, d.headers.from ? d.headers : { ...d.headers, from: d.from }, d.account);
  // Rent.com lead notices come from mail@e.rent.com; the prospect's own address is labelled in the body ("Email:").
  // Replies go to the prospect instead of the notice sender.
  if (mode !== 'forward' && /@([\w-]+\.)*rent\.com>?\s*$/i.test(d.from)) {
    const prospect = extractContact('', d.text, d.from).email;
    if (prospect) r.to = [prospect, ...r.to.filter((a) => !/@([\w-]+\.)*rent\.com$/i.test(a.replace(/^.*</, '').replace(/>$/, '')))];
  }
  const h = { ...d.headers, from: d.from, subject: d.subject, date: d.date };
  return { mode, from: d.account, to: r.to.join(', '), cc: r.cc.join(', '), subject: subjectFor(mode, d.subject), quoted: quote(mode, h, d.text), quotedHtml: quoteHtml(mode, h, d.html, d.text),
    signatures: sigs, signature: sigs[0]?.id || '', canSend: d.canSend, provider: d.provider };
}

/** The earlier conversation as quoted under a reply, with its pictures embedded (shown and sent as in Zoho). */
export async function quotedHtml(key: string, mode: Mode) {
  const d = await details(key, true);
  return quoteHtml(mode, { ...d.headers, from: d.from, subject: d.subject, date: d.date }, d.html, d.text);
}

export type Signature = { id: string; name: string; html: string };
/** The account's own signatures (Zoho: user signatures; Gmail: send-as signatures, default first). Read-only. */
export async function signatures(key: string): Promise<Signature[]> {
  const st = await readState();
  const { account } = locate(st, key);
  return cached(signaturesCache, account.id, SIGNATURES_TTL, () => loadSignatures(key));
}
async function loadSignatures(key: string): Promise<Signature[]> {
  let out: Signature[] = [];
  await updateStateDetached(async (s) => {
    const { account } = locate(s, key);
    out = account.provider === 'gmail' ? await gmailSignatures(s, account) : account.provider === 'outlook' ? [] : await zohoSignatures(s, account);
  });
  return out;
}
/** Reply body as HTML: typed text, then the chosen signature, then the original laid out like Zoho; plus the plain-text twin. */
async function htmlReply(key: string, mode: Mode, text: string, signatureId: string): Promise<{ text: string; html: string }> {
  const d = await details(key, true);
  const h = { ...d.headers, from: d.from, subject: d.subject, date: d.date };
  const sig = signatureId && signatureId !== 'none' ? (await signatures(key).catch(() => [])).find((x) => x.id === signatureId) : undefined;
  const sigText = sig ? htmlToText(sig.html).trim() : '';
  return {
    text: `${text}${sigText ? `\n\n${sigText}` : ''}${quote(mode, h, d.text)}`,
    html: `<div style="font-family:Verdana,Arial,sans-serif;font-size:10pt">${textToHtml(text)}${sig ? `<br><div class="aados-signature">${sig.html}</div>` : ''}${quoteHtml(mode, h, d.html, d.text)}</div>`
  };
}

const RESIDENTIAL_ADDRESS = 'leads@intlord.com';
const RESIDENTIAL_TEMPLATE = 'Schedule Your Showing – Text Us Directly';

/** The saved Zoho residential template's text for this email's account (read-only provider calls). */
async function loadResidentialTemplate(key: string) {
  let template = '';
  await updateStateDetached(async (s) => {
    const { account } = locate(s, key);
    template = await residentialTemplateForAccount(s, account);
  });
  return template;
}

export async function residentialTemplateForAccount(s: AadOSState, account: MailAccount) {
  if (account.provider !== 'zoho') throw new Error('Residential templates are available for Zoho email.');
  if (!account.email.toLowerCase().endsWith('@intlord.com')) throw new Error('Residential templates are available for Intlord mailboxes.');
  const folder = account.folders.find((f) => f.name.toLowerCase() === 'templates' || f.type.toLowerCase() === 'templates');
  if (!folder) throw new Error('No Zoho Templates folder was found for this account.');
  const q = new URLSearchParams({ folderId: folder.id, start: '1', limit: '200' });
  const page = await zohoRequest(s, account, 'GET', `/accounts/${encodeURIComponent(account.remoteId)}/messages/view?${q}`);
  const row = (Array.isArray(page.data) ? page.data : []).find((m: Record<string, unknown>) => String(m.subject || '').localeCompare(RESIDENTIAL_TEMPLATE, undefined, { sensitivity: 'accent' }) === 0);
  if (!row) throw new Error(`Couldn't find the saved Zoho template “${RESIDENTIAL_TEMPLATE}”.`);
  const messageId = String(row.messageId || '');
  const body = await zohoRequest(s, account, 'GET', `/accounts/${encodeURIComponent(account.remoteId)}/folders/${encodeURIComponent(folder.id)}/messages/${encodeURIComponent(messageId)}/content`);
  const template = htmlToText(String(body.data?.content || body.data?.htmlContent || '')).trim();
  if (!template) throw new Error(`The saved Zoho template “${RESIDENTIAL_TEMPLATE}” is empty.`);
  return template;
}

/** Toolbox-compatible residential reply: use the real saved Zoho template and the leads alias. */
export async function prepareResidential(key: string) {
  const reply = await prepare(key, 'reply');
  const template = await loadResidentialTemplate(key);
  const cc = Array.from(new Set([...list(reply.cc), RESIDENTIAL_ADDRESS])).join(', ');
  return { ...reply, from: RESIDENTIAL_ADDRESS, cc, template, templateTitle: RESIDENTIAL_TEMPLATE, residential: true };
}

export type ResidentialBulkResult = { key: string; to: string; cc: string; subject: string; status: 'ready' | 'sent' | 'skipped' | 'failed'; error: string };

/** Residential reply to many lead emails. `send: false` only previews recipients; nothing goes out until the owner
 *  confirms. Emails run one at a time; a prospect already replied to in this batch is skipped, not emailed twice. */
export async function residentialBulk(keys: string[], sendNow: boolean) {
  const templates = new Map<string, string>(); // account email → template text (one Zoho fetch per account)
  const seen = new Set<string>();
  const results: ResidentialBulkResult[] = [];
  // Never reply to a Zillow email flagged as a scam (lead-contacts.ts scamReason).
  const st = await readState(), allRows = rowsOf(st);
  const scamOf = (key: string) => { const row = allRows.find((r) => r.key === key); return st.items.find((i) => i.id === row?.id)?.lead?.scam || ''; };
  for (const key of keys) {
    let to = '', cc = RESIDENTIAL_ADDRESS, subject = '';
    try {
      const scam = scamOf(key);
      if (scam) { results.push({ key, to, cc, subject, status: 'skipped', error: `Likely scam: ${scam}` }); continue; }
      const reply = await prepare(key, 'reply');
      to = reply.to; subject = reply.subject;
      cc = Array.from(new Set([...list(reply.cc), RESIDENTIAL_ADDRESS])).join(', ');
      if (reply.provider !== 'zoho' || !reply.from.toLowerCase().endsWith('@intlord.com')) throw new Error('Residential templates are available for Intlord Zoho mailboxes.');
      if (!list(reply.to).length) throw new Error('No reply address.');
      const who = list(reply.to).map((a) => a.toLowerCase()).sort().join(',');
      if (seen.has(who)) { results.push({ key, to, cc, subject, status: 'skipped', error: 'Same prospect as an earlier email in this batch.' }); continue; }
      seen.add(who);
      if (!templates.has(reply.from)) templates.set(reply.from, await loadResidentialTemplate(key));
      if (sendNow) {
        await send(key, { mode: 'reply', to: reply.to, cc, bcc: '', subject: reply.subject, text: `${templates.get(reply.from)}${reply.quoted}`, attachments: false, residential: true });
      }
      results.push({ key, to, cc, subject, status: sendNow ? 'sent' : 'ready', error: '' });
    } catch (e) {
      results.push({ key, to, cc, subject, status: 'failed', error: e instanceof Error ? e.message : 'Failed.' });
    }
  }
  return { templateTitle: RESIDENTIAL_TEMPLATE, from: RESIDENTIAL_ADDRESS, results };
}

const list = (v: string) => v.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
const MAX_FORWARD_BYTES = 20 * 1024 * 1024;

/** Send what the owner wrote. Reply/reply-all stay in the original thread; Gmail forwards can carry the attachments. */
/** `quote: true` (current clients): `text` is only what the owner typed; the server adds the signature and the original
 *  as HTML. Older clients send the plain quoted text inside `text` and get a plain-text message. */
export async function send(key: string, m: { mode: Mode; to: string; cc: string; bcc: string; subject: string; text: string; attachments: boolean; residential?: boolean; quote?: boolean; signature?: string; files?: Attachment[] }) {
  for (const [label, v] of [['To', m.to], ['Cc', m.cc], ['Bcc', m.bcc]] as const) if (v.trim() && !validAddressList(v)) throw new Error(`${label} contains an invalid address.`);
  if (!list(m.to).length && !list(m.cc).length && !list(m.bcc).length) throw new Error('Add at least one recipient.');
  if (!m.subject.trim()) throw new Error('Add a subject.');
  let note = '';
  // The reply body (cached details/signatures) is built while attachments upload.
  const bodyP = m.quote ? htmlReply(key, m.mode, m.text, m.signature || '') : Promise.resolve({ text: m.text, html: '' });
  bodyP.catch(() => undefined);
  await updateStateDetached(async (s) => {
    const { item, account } = locate(s, key);
    if (!account.canSend) throw new Error(`${account.email}: AadOS may not send from this account yet. Settings → Emails → “Allow changes”.`);
    if (account.provider === 'gmail') {
      const { headers, threadId } = await details(key, Boolean(m.quote));
      const files: Attachment[] = [...(m.files || [])];
      if (m.mode === 'forward' && m.attachments) {
        let total = 0;
        for (const a of await listGmailAttachments(s, account, item.messageId)) {
          if ((total += a.size) > MAX_FORWARD_BYTES) { note = 'Some attachments were too large to forward.'; break; }
          files.push({ filename: a.name, mime: a.mime, data: await fetchGmailAttachment(s, account, item.messageId, a.id) });
        }
      }
      const t = m.mode === 'forward' ? { inReplyTo: '', references: '' } : threading(headers);
      const body = await bodyP;
      const raw = buildMime({ from: account.email, to: list(m.to), cc: list(m.cc), bcc: list(m.bcc), subject: m.subject, text: body.text, html: body.html || undefined, inReplyTo: t.inReplyTo, references: t.references, attachments: files });
      await sendGmail(s, account, raw, m.mode === 'forward' ? '' : threadId);
    } else if (account.provider === 'outlook') {
      const body = await bodyP;
      if (m.mode === 'forward' && m.attachments) note = 'Original Outlook attachments are not forwarded yet.';
      await sendOutlook(s, account, { to: list(m.to), cc: list(m.cc), bcc: list(m.bcc), subject: m.subject, text: body.text, html: body.html || undefined, attachments: m.files });
    } else {
      const residential = m.residential === true;
      if (residential && !account.email.toLowerCase().endsWith('@intlord.com')) throw new Error('Residential templates are available for Intlord mailboxes.');
      const cc = list(m.cc);
      if (residential && !cc.some((a) => a.toLowerCase() === RESIDENTIAL_ADDRESS)) cc.push(RESIDENTIAL_ADDRESS);
      // Files the owner picked, and for a forward the original's attachments, are uploaded to Zoho first.
      const uploaded: ZohoUploaded[] = await Promise.all((m.files || []).map((f) => uploadZohoAttachment(s, account, f.filename, f.data)));
      if (m.mode === 'forward' && m.attachments && item.folderId) {
        let total = 0;
        for (const a of await listZohoAttachments(s, account, item.folderId, item.messageId)) {
          if ((total += a.size) > MAX_FORWARD_BYTES) { note = 'Some attachments were too large to forward.'; break; }
          uploaded.push(await uploadZohoAttachment(s, account, a.name, await fetchZohoAttachment(s, account, item.folderId, item.messageId, a.id)));
        }
      }
      const body = await bodyP;
      const out = { from: residential ? RESIDENTIAL_ADDRESS : account.email, to: list(m.to), cc, bcc: list(m.bcc), subject: m.subject, text: body.text, html: body.html || undefined, attachments: uploaded };
      if (m.mode === 'forward') await sendZoho(s, account, out);
      else await replyZoho(s, account, item.messageId, out);
    }
  });
  return { sent: true, note };
}

/** The other stored emails of this one's conversation (same account and provider thread id), newest first. Only mail
 *  in folders AadOS syncs is known; nothing is fetched from the provider. */
// Zoho: the conversation is read from Zoho itself (Sent and Archive included), because AadOS stores only the folders it
// syncs; rows AadOS also stores keep their key (opened through the normal reader), the rest carry `folderId` and their
// body comes from threadBody(). Gmail: stored rows with the same threadId.
export type ThreadRow = { key: string; subject: string; summary: string; sender: string; receivedAt: string; unread: boolean; pipelineId: string; messageId: string; folderId?: string };
export async function thread(key: string): Promise<{ rows: ThreadRow[] }> {
  const s = await readState();
  const rows = rowsOf(s);
  const me = rows.find((r) => r.key === key);
  if (!me) return { rows: [] };
  const stored = rows.filter((r) => r.accountId === me.accountId);
  const toRow = (r: InboxRow): ThreadRow => ({ key: r.key, subject: r.subject, summary: r.summary, sender: r.sender, receivedAt: r.receivedAt, unread: r.unread, pipelineId: r.pipelineId, messageId: r.messageId });
  let out: ThreadRow[] = [];
  if (me.provider === 'zoho') {
    await updateStateDetached(async (st) => {
      const { item, account } = locate(st, key);
      const live = await zohoThread(st, account, item.folderId || me.folders[0] || '', item.messageId, item.threadId || '');
      out = live.filter((m) => m.messageId !== me.messageId).map((m) => {
        const known = stored.find((r) => r.messageId === m.messageId);
        return known ? toRow(known) : { key: `zoho:${m.folderId}:${m.messageId}`, subject: m.subject, summary: m.summary, sender: m.sender, receivedAt: m.receivedAt, unread: m.unread, pipelineId: '', messageId: m.messageId, folderId: m.folderId };
      });
    }).catch((e) => console.warn('[aados] Zoho thread failed:', me.messageId, e instanceof Error ? e.message : e));
  }
  if (!out.length && me.threadId) out = stored.filter((r) => r.threadId === me.threadId && r.messageId !== me.messageId).map(toRow);
  const seen = new Set<string>();
  return { rows: out.filter((r) => !seen.has(r.messageId) && seen.add(r.messageId)).sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt)).slice(0, 100) };
}
/** Body of a conversation email AadOS does not store (Zoho), read through the account of the email being viewed. */
export async function threadBody(key: string, folderId: string, messageId: string): Promise<{ html: string; text: string }> {
  if (!/^\d{1,20}$/.test(folderId) || !/^\d{1,20}$/.test(messageId)) throw new Error('Unknown email.');
  let out = { html: '', text: '' };
  await updateStateDetached(async (st) => {
    const { account } = locate(st, key);
    if (account.provider !== 'zoho') throw new Error('Unknown email.');
    out = await zohoContent(st, account, folderId, messageId);
  });
  return out;
}

const normSubject = (s: string) => s.toLowerCase().replace(/^\s*((re|fwd?|fw|aw|wg)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim();
/** Other messages from the same sender (or domain), optionally only the same conversation subject. */
export async function related(key: string, scope: 'sender' | 'domain', sameSubject: boolean) {
  const s = await readState();
  const rows = rowsOf(s);
  const me = rows.find((r) => r.key === key);
  if (!me) throw new Error('Email not found.');
  // Zoho lists give only the display name ("Dunkin' Rewards"), so older stored mail may have no address: read it from
  // the message header. Never match "no address" to "no address" — that listed every such email as the same sender.
  let addr = addresses(me.sender)[0] || '';
  if (!addr && me.provider === 'zoho' && me.folders[0]) {
    await updateStateDetached(async (st) => {
      const acct = st.accounts.find((a) => a.id === me.accountId);
      if (acct) addr = addresses((await zohoHeaders(st, acct, me.folders[0], me.messageId).catch(() => ({} as Record<string, string>))).from)[0] || '';
    }).catch(() => undefined);
  }
  const domain = addr.split('@')[1] || '';
  const subj = normSubject(me.subject);
  const nameOf = (v: string) => v.replace(/<[^>]*>/g, '').replace(/["'’`]/g, '').trim().toLowerCase();
  const myName = nameOf(me.sender);
  const match = (r: InboxRow) => {
    const a = addresses(r.sender)[0] || '';
    if (a) return scope === 'domain' ? Boolean(domain) && a.endsWith(`@${domain}`) : Boolean(addr) && a === addr;
    return Boolean(myName) && nameOf(r.sender) === myName; // no address stored: same display name only
  };
  const hits = rows.filter((r) => r.key !== key && r.accountId === me.accountId && match(r) && (!sameSubject || normSubject(r.subject) === subj));
  return { sender: addr, domain, total: hits.length, rows: hits.slice(0, 50).map((r) => ({ key: r.key, subject: r.subject, summary: r.summary, sender: r.sender, receivedAt: r.receivedAt, unread: r.unread, pipelineId: r.pipelineId, messageId: r.messageId, accountEmail: r.accountEmail, provider: r.provider })) };
}

// ---- Rules: native mailbox filters — Gmail filters and Outlook inbox rules (same shape; see OutlookRule) ----
function gmailAccount(s: AadOSState, id: string): MailAccount {
  const a = s.accounts.find((x) => x.id === id);
  if (!a) throw new Error('Account not found.');
  if (a.provider !== 'gmail' && a.provider !== 'outlook') throw new Error('Mailbox rules are available for Gmail and Outlook accounts.');
  if (!a.canFilter) throw new Error(`${a.email}: AadOS may not manage ${a.provider === 'outlook' ? 'Outlook rules' : 'Gmail filters'} yet. Settings → Mail & People → Reconnect.`);
  return a;
}
const listFilters = (s: AadOSState, a: MailAccount) => (a.provider === 'outlook' ? listOutlookRules(s, a) : listGmailFilters(s, a));
const addFilter = (s: AadOSState, a: MailAccount, f: Omit<GmailFilter, 'id'>) => (a.provider === 'outlook' ? createOutlookRule(s, a, f) : createGmailFilter(s, a, f));
/** Gmail: its labels. Outlook: folders to move mail into (rules have no labels). */
const targetsOf = (a: MailAccount) => a.folders.filter((f) => (a.provider === 'outlook' ? !/^(inbox|outbox|sent items|scheduled|conversation history)$/i.test(f.name) : f.type === 'label')).map((f) => ({ id: f.id, name: f.name }));
export async function rules(accountId: string) {
  let filters: GmailFilter[] = [], labels: { id: string; name: string }[] = [];
  await updateStateDetached(async (s) => { const a = gmailAccount(s, accountId); filters = await listFilters(s, a); labels = targetsOf(a); });
  return { filters, labels };
}
export async function createRule(accountId: string, r: { field: 'from' | 'subject'; text: string; labelId: string; markRead: boolean; archive: boolean }) {
  const text = r.text.trim().slice(0, 200);
  if (!text) throw new Error('Enter what to match.');
  if (!r.labelId && !r.markRead && !r.archive) throw new Error('Choose at least one action.');
  let created: GmailFilter | null = null;
  await updateStateDetached(async (s) => {
    const a = gmailAccount(s, accountId);
    if (r.labelId && !a.folders.some((f) => f.id === r.labelId)) throw new Error('Unknown label.');
    const remove = [...(r.markRead ? ['UNREAD'] : []), ...(r.archive ? ['INBOX'] : [])];
    created = await addFilter(s, a, { criteria: { [r.field]: text }, action: { ...(r.labelId ? { addLabelIds: [r.labelId] } : {}), ...(remove.length ? { removeLabelIds: remove } : {}) } });
  });
  return created;
}
/** Gmail filter from several criteria (all must match; `query` = Gmail search words, used for body text). */
export async function createRuleCriteria(accountId: string, criteria: { from?: string; to?: string; subject?: string; query?: string }, act: { markRead: boolean; archive: boolean; labelId?: string }) {
  if (!Object.values(criteria).some(Boolean)) throw new Error('Enter what to match.');
  if (!act.markRead && !act.archive && !act.labelId) throw new Error('Choose at least one action.');
  let created: GmailFilter | null = null;
  await updateStateDetached(async (s) => {
    const a = gmailAccount(s, accountId);
    const remove = [...(act.markRead ? ['UNREAD'] : []), ...(act.archive ? ['INBOX'] : [])];
    created = await addFilter(s, a, { criteria, action: { ...(act.labelId ? { addLabelIds: [act.labelId] } : {}), ...(remove.length ? { removeLabelIds: remove } : {}) } });
  });
  return created;
}
export async function removeRule(accountId: string, id: string) {
  await updateStateDetached(async (s) => { const a = gmailAccount(s, accountId); await (a.provider === 'outlook' ? deleteOutlookRule(s, a, id) : deleteGmailFilter(s, a, id)); });
}
