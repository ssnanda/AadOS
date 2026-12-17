import { track, failed, status, skip, recordJob } from './job-monitor.ts';
// Keeps the stored copy of the Zoho shared mailboxes current (shared-store.ts), including Shop status tagging.
// Every 5 minutes, and whenever someone has the page open: new mail, deletions, read status and tags.
// Every 30 minutes: which emails carry which tags and assignees. Once a day: a walk over the full history, which also loads it the
// first time and drops emails deleted in Zoho.
import { database, hasDatabase, readState, updateState, type AadOSState, type MailAccount } from './aados-store';
import { busyReason, memoryPressureReason } from './pipeline-scheduler';
import { createSharedTag, sharedMeta, tagShared, sharedAttachmentBytes, sharedAttachments, sharedBody, sharedBoxes, sharedLabels, sharedMessages, sharedPeople, sharedTags, sharedTotal, type SharedBox } from './zoho-shared';
import { extractText } from './documents/extract';
import { isPaymentBox, marketingRule, profilesOf, statusTags, subjectRule, tagKey, type MailboxStatus } from '$lib/shared-groups';
import { boxRules, certainCommunity, communityFor, isName, namesSql, ruleOf } from '$lib/community-accounts';
import { PARSER_VERSION, depotPdf, mergePurchase, parsePurchase, pdfLines, purchaseVendor, readableEmailText, VENDOR_NAMES, type PurchaseDetails } from './shared-purchase-parser';
import * as store from './shared-store';

import { floorReceiptText, scannedReceiptText } from './receipt-ocr';
import { registerClock, timerInfo, enrichmentYear } from './job-clock';
import { rangeUtc } from '$lib/calendar/view';

const MIN_GAP = 45_000, LABELS_EVERY = 1_800_000, WALK_EVERY = 86_400_000, WALK_BUDGET = 240_000, TAG_BATCH = 10, SUBJECT_BATCH = 50, BUDGET = 45_000;
type Run = { current: Promise<void> | null; walking: boolean; doneAt: number; errors: Record<string, string> };
declare global { var __aadosSharedSync: Run | undefined; }
const run = (): Run => (globalThis.__aadosSharedSync ??= { current: null, walking: false, doneAt: 0, errors: {} });
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

let tables = false;
/** The database, once the API has created the tables. */
export async function sharedDb() {
  if (!hasDatabase()) throw new Error('Shared mailboxes need PostgreSQL storage (AADOS_STORAGE=postgres).');
  const db = await database();
  tables ||= Boolean((await db.query(`SELECT to_regclass('shared_messages')::text AS t`)).rows[0]?.t);
  if (!tables) throw new Error('Shared mailbox storage is not ready yet (the API has not run its migration).');
  return db;
}
/** Last sync per account: when one finished, and what went wrong. */
export const sharedSyncState = () => ({ doneAt: run().doneAt, errors: run().errors });

/** When the timer started and how often it fires (Settings shows the next run). */
export const sharedTimer = () => timerInfo('shared');

/** Check Zoho for changes now. One run at a time; a run that just finished counts. */
export function syncShared(force: boolean | "shop" = false, followHistory = true): Promise<void> {
  const r = run();
  if (r.current) return r.current;
  if (!force && enriching) { skip('shared', 'Enrichment pass in progress'); return Promise.resolve(); }
  if (!force && Date.now() - r.doneAt < MIN_GAP) return Promise.resolve();
  r.current = track('shared', () => latest(force)).finally(() => { r.current = null; r.doneAt = Date.now(); if (followHistory && typeof force !== "string") { void runHistory(); } });
  return r.current;
}

export type Refresh = { running: boolean; added: number; removed: number; junk: number; labelled: number; notes: string[]; error: string };
const refreshes = new Map<string, { state: Refresh; work: Promise<void> }>();
/** The page's Refresh: a complete sync of the given mailboxes (new mail, deletions, read status, tags, assignees), then
 *  their junk rule. Answers after `wait` ms at most; `poll` asks about a refresh already started. */
export async function refreshShared(targets: { accountId: string; address: string }[], poll: boolean, wait = 20_000): Promise<Refresh> {
  const ids = targets.map((t) => `${t.accountId}|${t.address}`).sort(), key = ids.join(' ');
  let job = refreshes.get(key);
  if (!job && poll) throw new Error('Refresh was interrupted. Try again.');
  if (!job || (!job.state.running && !poll)) {
    const state: Refresh = { running: true, added: 0, removed: 0, junk: 0, labelled: 0, notes: [], error: '' };
    const work = (async () => {
      try {
        const only = new Set(ids), r = run();
        // One sync at a time: whatever runs now may have started before the change the user is looking for.
        while (r.current) await r.current.catch(() => undefined);
        r.current = track('shared', () => latest(true, only, state)).finally(() => { r.current = null; });
        await r.current;
        const began = Date.now(), boxes = (await store.boxes(await sharedDb(), [...new Set(targets.map((t) => t.accountId))])).filter((b) => only.has(`${b.accountId}|${b.address}`));
        const profile = profilesOf((await readState()).statusRules), junk = boxes.filter((b) => profile(b.name).statuses.some((t) => t.auto?.length)).map((b) => `${b.accountId}|${b.address}`);
        if (junk.length) {
          await runEnrichment('shop', true, false, undefined, new Set(junk));
          if (status('shop').started >= began) state.junk = status('shop').junk;
        }
        const rules = boxRules(await readState());
        if (boxes.some((b) => ruleOf(b.name, rules))) {
          await runEnrichment('community', true, false, undefined, only);
          if (status('community').started >= began) state.labelled = status('community').done;
        }
      } catch (e) { state.error = text(e); }
      finally { state.running = false; }
    })();
    job = { state, work };
    refreshes.set(key, job);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([job.work, new Promise((done) => { timer = setTimeout(done, wait); })]);
  clearTimeout(timer);
  return job.state;
}

const zohoAccounts = (s: AadOSState) => s.accounts.filter((a) => a.provider === 'zoho' && !a.paused && a.refreshToken);
/** Run with the current accounts, then save any access token that was refreshed. */
async function withAccounts(work: (state: AadOSState, accounts: MailAccount[]) => Promise<void>) {
  const state = await readState(), accounts = zohoAccounts(state), before = new Map(accounts.map((a) => [a.id, a.accessToken]));
  try { await work(state, accounts); }
  finally {
    const fresh = accounts.filter((a) => a.accessToken && a.accessToken !== before.get(a.id));
    if (fresh.length) await updateState((s) => { for (const a of fresh) { const t = s.accounts.find((x) => x.id === a.id); if (t && t.refreshToken === a.refreshToken) { t.accessToken = a.accessToken; t.expiresAt = a.expiresAt; } } });
  }
}
async function inParallel<T>(list: T[], n: number, fn: (x: T) => Promise<void>) {
  const queue = [...list];
  await Promise.all(Array.from({ length: n }, async () => { for (let x = queue.shift(); x !== undefined; x = queue.shift()) await fn(x); }));
}

/** `only`: just these mailboxes ("account|address"), reporting to `report`. */
async function latest(force: boolean | "shop", only?: Set<string>, report?: Refresh) {
  const db = await sharedDb();
  await withAccounts(async (state, accounts) => {
    await store.keepAccounts(db, state.accounts.map((a) => a.id));
    for (const account of accounts) {
      if (only && ![...only].some((id) => id.startsWith(`${account.id}|`))) continue;
      try {
        const found = await sharedBoxes(state, account, true); // also refreshes an expired token once, before the parallel calls
        if (found.length) await store.listBoxes(db, account.id, found, Date.now());
        const known = new Map((await store.boxes(db, [account.id])).map((b) => [b.address, b]));
        const selected = found.filter(b => only ? only.has(`${account.id}|${b.address}`) : force === 'shop' ? b.name.trim().toLowerCase() === 'shop' : true);
        if (only && report) for (const id of only) if (id.startsWith(`${account.id}|`) && !selected.some((b) => id === `${account.id}|${b.address}`)) report.notes.push(`Zoho did not answer for ${id.slice(account.id.length + 1)}`);
        status('shared').total += selected.length;
        await inParallel(selected, 3, async (b) => {
          try { await syncBox(state, account, b, known.get(b.address)!, force === true || force === 'shop', report); status('shared').done++; }
          catch (e) { report?.notes.push(`${b.name}: ${text(e)}`); failed('shared', `${b.name}: ${text(e)}`); console.warn('[aados] shared mailbox sync failed:', b.address, text(e)); await store.saveBox(db, account.id, b.address, { error: text(e).slice(0, 300) }); }
        });
        delete run().errors[account.id];
      } catch (e) { report?.notes.push(`${account.email}: ${text(e)}`); run().errors[account.id] = text(e); failed('shared', e); console.warn('[aados] shared mailboxes unavailable:', account.email, text(e)); }
    }
  });
  if (typeof force === 'string' && !status('shared').total) {
    skip(force, status('shared').error || 'No matching Zoho mailbox');
  }
}

const workerStartedAt = Date.now();
async function syncBox(state: AadOSState, account: MailAccount, b: SharedBox, known: store.StoredBox, force: boolean, report?: Refresh) {
  const db = await sharedDb(), start = Date.now();
  // Compare after importing new arrivals: one arrival can mask one deletion in Zoho's total.
  const idsSeen = new Set<string>();
  let added = 0, offset = 0, reconcile = force, complete = false, partial = '';
  for (;;) {
    const page = await sharedMessages(state, account, b.address, false, offset, 200);
    const fresh = await store.saveMessages(db, account.id, b.address, page.messages, start);
    added += fresh;
    for (const m of page.messages) idsSeen.add(m.id);
    // A list that does not add up proves no deletion, but its mail, read state and tags are still good: go on without the
    // deletion check. The daily history walk, which does not rely on Zoho's count, drops deleted mail too.
    if (idsSeen.size !== offset + page.messages.length) { partial = 'mail moved while it was listed'; break; }
    if (page.next === null) {
      // The count was taken before the list: mail may have arrived or gone since.
      if (idsSeen.size !== b.total) b = { ...b, total: await sharedTotal(state, account, b.address).catch(() => null) ?? b.total };
      if (idsSeen.size === b.total) complete = true;
      else partial = `Zoho counts ${b.total} emails but lists ${idsSeen.size}`;
      break;
    }
    if (idsSeen.size === b.total) reconcile = true;
    if (!reconcile && fresh < page.messages.length) {
      reconcile = known.total + added > b.total || await store.cachedCount(db, account.id, b.address) > b.total;
      if (!reconcile) break;
    }
    // Initial backfill is handled by the resumable history job.
    if (!known.syncedAt && !reconcile) break;
    offset = page.next;
  }
  if (!known.syncedAt || added || b.total !== known.total || b.unread !== known.unread || report) {
    const ids: string[] = [];
    let from: number | null = 0;
    while (from !== null && ids.length < 5000) {
      const page: Awaited<ReturnType<typeof sharedMessages>> = await sharedMessages(state, account, b.address, true, from, 200);
      await store.saveMessages(db, account.id, b.address, page.messages, start);
      ids.push(...page.messages.map((m) => m.id)); from = page.next;
    }
    if (from === null) await store.markOthersRead(db, account.id, b.address, ids, start);
  }
  // A previous worker may have excluded tags from the stored memberships.
  // Refreshing the catalog alone cannot restore those message links.
  if (force || added || start - known.tagsAt > LABELS_EVERY || (isShop(b.name) && known.tagsAt < workerStartedAt)) {
    try {
      const l = await track('labels', async job => {
        const result = await sharedLabels(state, account, b.address);
        job.done += result.labels.length;
        return result;
      });
      await store.saveMessages(db, account.id, b.address, l.messages, start);
      await store.applyLabels(db, account.id, b.address, l.labels, l.who, start);
      await store.saveBox(db, account.id, b.address, { tags: l.tags, members: l.members, people: sharedPeople(account, b.address), tagsAt: start });
    } catch (e) { report?.notes.push(`${b.name}: tags not updated`); failed('shared', e); console.warn('[aados] shared mailbox tags unavailable:', b.address, text(e)); }
  } else {
    // The tag list alone is one call, so a tag created in Zoho can be picked here within minutes.
    try { await store.saveBox(db, account.id, b.address, { tags: await sharedTags(state, account, b.address) }); }
    catch (e) { failed('shared', e); console.warn('[aados] shared mailbox tag list unavailable:', b.address, text(e)); }
  }
  const removed = complete ? await store.reconcileMessages(db, account.id, b.address, idsSeen, b.total, start) : 0;
  if (report) { report.added += added; report.removed += removed; }
  if (partial) {
    const note = `${b.name}: ${partial}, so deleted emails were not checked`;
    report?.notes.push(note);
    recordJob('shared', note);
  }
  await store.saveBox(db, account.id, b.address, { total: b.total, unread: b.unread, syncedAt: start, error: '' });
}


export function invalidateBacklogs() { cached = undefined; }
function yearWindow(state: AadOSState) {
  const dates = rangeUtc([enrichmentYear + '-01-01', enrichmentYear + '-12-31'], state.prefs.timeZone);
  return { from: Date.parse(dates.from), to: Date.parse(dates.to) };
}

type Progress = { total: number; done: number; failures?: number; missing?: number };
type Backlogs = Record<string, Progress>;
let cached: { until: number; value: Promise<Backlogs> } | undefined;
// Jobs polls every five seconds. Share one aggregate read across tabs and users.
export function enrichmentProgress(): Promise<Backlogs> {
  if (!hasDatabase()) return Promise.resolve({});
  if (cached && cached.until > Date.now()) return cached.value;
  cached = { until: Date.now() + 120_000, value: readBacklogs() };
  return cached.value;
}
/** What the receipt job reads in a mailbox: receipts in Shop and the invoice mailboxes, utility bills where the owner wants them labelled. */
export const readsIn = (state: AadOSState, name: string): store.Reads => ({ receipts: isShop(name) || isPaymentBox(name), bills: Boolean(ruleOf(name, boxRules(state))), billsFrom: parsingFrom(state, name) });
/** When a mailbox's Parsing Logic starts: the year chosen in Settings, 0 = all. */
function parsingFrom(state: AadOSState, name: string) {
  const since = ruleOf(name, boxRules(state))?.since;
  return since ? Date.parse(rangeUtc([`${since}-01-01`, `${since}-12-31`], state.prefs.timeZone).from) : 0;
}
async function readBacklogs() {
  const db = await sharedDb(), state = await readState(), range = yearWindow(state);
  const purchases = { total: 0, done: 0, failures: 0, missing: 0 }, shop = { total: 0, done: 0 };
  for (const b of await store.boxes(db, zohoAccounts(state).map(a => a.id))) {
    const reads = readsIn(state, b.name);
    if (!reads.receipts && !reads.bills) continue;
    const keys = statusTags(profilesOf(state.statusRules)(b.name)), ids = b.tags.filter(t => keys.includes(tagKey(t.name))).map(t => t.id);
    const row = await store.backlog(db, b.accountId, b.address, ids, range, reads, marketingRule(state.statusRules));
    purchases.total += row.receipts;
    purchases.done += row.attempted;
    purchases.failures += row.failures;
    purchases.missing += row.missing;
    if (isShop(b.name)) { shop.total += row.promos; shop.done += row.handled; }
  }
  const docs = await db.query(`SELECT count(*)::int AS total,
    count(*) FILTER (WHERE extraction_status <> 'pending')::int AS done,
    count(*) FILTER (WHERE extraction_status = 'failed')::int AS failures
    FROM documents WHERE inserted_at >= $1 AND inserted_at < $2`, [enrichmentYear + '-01-01', (enrichmentYear + 1) + '-01-01']).catch(() => null);
  return { purchases, shop, ...(docs ? { docs: docs.rows[0] } : {}) };
}

async function receiptBatch(pressure: () => string, retry?: 'failed' | 'missing') {
  await track('purchases', async job => {
    const db = await sharedDb(), deadline = Date.now() + BUDGET;
    await withAccounts(async (state, accounts) => {
      const range = yearWindow(state);
      const counts = { parsed: 0, missing: 0, failed: 0, skipped: 0 };
      let remaining = 12;
      for (const account of accounts) for (const b of await store.boxes(db, [account.id])) {
        if (!remaining || Date.now() >= deadline) return;
        const reads = readsIn(state, b.name);
        if (!reads.receipts && !reads.bills) continue;
        const candidates = await store.purchaseCandidates(db, account.id, b.address, range, remaining, reads, marketingRule(state.statusRules), retry, PARSER_VERSION);
        job.total += candidates.length;
        for (const message of candidates) {
          const reason = pressure();
          if (Date.now() >= deadline || reason) {
            job.detail = 'Batch stopped · ' + (reason || 'time limit reached');
            return;
          }
          const { result, failure } = await checkReceipt('purchases', !!retry || !job.error, state, account, b.address, message.id, pressure);
          remaining--;
          job.done++;
          if (retry) {
            counts[result.outcome ?? 'skipped']++;
            job.detail = `Retry · ${counts.parsed} recovered · ${counts.missing} missing · ${counts.failed} failed · ${counts.skipped} skipped`;
            if (result.outcome === 'missing') {
              const reason = result.vendor === 'Home Depot' && message.attachments ? 'No job PO found' : 'No matching receipt fields';
              recordJob('purchases', `${result.vendor} #${message.id} · ${reason}`);
            }
          }
          if (result.outcome === 'failed') {
            failed('purchases', failure);
          }
        }
      }
      if (!job.total) job.detail = 'No receipts waiting';
    });
  });
}

// Explicit retries give each receipt a second chance, subject to memory pressure.
async function checkReceipt(key: string, retry: boolean, state: AadOSState, account: MailAccount, address: string, id: string, pressure: () => string, exclude?: string[]) {
  const problems: string[] = [];
  const read = () => parseSharedReceipt(state, account, address, id, exclude, reason => problems.push(reason));
  let result = await read();
  if (result.outcome === 'failed' && retry && !pressure()) {
    recordJob(key, `Retrying ${result.vendor} #${id} · ${problems.join(', ')}`);
    await new Promise(resolve => setTimeout(resolve, 1000));
    problems.length = 0;
    result = await read();
  }
  const failure = result.outcome === 'failed'
    ? `${result.vendor} #${id} · ${problems.join(', ') || 'No extraction details available'}`
    : '';
  if (failure) recordJob(key, failure);
  return { result, failure };
}

/** Explicit requests bypass the backlog and retry even previously processed messages. */
export async function parseSharedReceipt(state: AadOSState, account: MailAccount, address: string, id: string, exclude?: string[], report?: (reason: string) => void): Promise<PurchaseDetails> {
  const db = await sharedDb();
  const message = await store.message(db, account.id, address, id);
  if (exclude && (!message || message.tags.some(t => exclude.includes(t)))) {
    return { vendor: '', total: '', po: '', propertyAddress: '', outcome: 'skipped' };
  }
  if (!message) throw new Error('Message no longer available.');
  const vendor = purchaseVendor(message.from, message.subject);
  const previous = message.purchase;
  let result: PurchaseDetails = { vendor: vendor ? VENDOR_NAMES[vendor] : '', total: '', po: '', propertyAddress: '', ...previous, outcome: 'skipped' };
  if (vendor) {
    try {
      const body = await sharedBody(state, account, address, id, message);
      const accounts = boxRules(state).flatMap((r) => r.list.flatMap((c) => c.accounts.filter((a) => !isName(a))));
      const parts = [parsePurchase(readableEmailText(body.html || '', body.text || ''), vendor, accounts)];
      // The email had all of it: no need for the PDF.
      const whole = vendor === 'duke-energy' && Boolean(parts[0].total) && /^\d/.test(parts[0].bill?.account ?? '');
      const depot = vendor === 'home-depot' && message.attachments;
      if (depot) { parts[0].po = ''; parts[0].propertyAddress = ''; }
      let incomplete = Boolean(body.note || (!body.html && !body.text));
      if (incomplete) report?.('Body unavailable');
      if (message.attachments && vendor !== 'charlotte-water' && !whole && (vendor !== 'lowes' || !parts[0].total)) {
        const { attachments, note } = await sharedAttachments(state, account, address, id);
        if (note) report?.('Attachment list unavailable');
        incomplete ||= Boolean(note);
        for (const attachment of attachments.filter((a) => /\.pdf$/i.test(a.name) || /pdf/i.test(a.mime)).slice(0, 4)) {
          if (!attachment.id || attachment.size > 15 * 1024 * 1024) { report?.('PDF missing ID or over 15 MB'); incomplete = true; continue; }
          try {
            const bytes = await sharedAttachmentBytes(state, account, address, id, attachment.id);
            if (depot) {
              parts.unshift(await depotPdf(bytes));
              continue;
            }
            if (vendor === 'duke-energy') parts.push(parsePurchase(await pdfLines(bytes), vendor, accounts));
            const extracted = await extractText(bytes, 'application/pdf');
            if (extracted.status === 'done') parts.push(parsePurchase(extracted.text, vendor, accounts));
            else if (extracted.status === 'unsupported') {
              const scan = await scannedReceiptText(bytes);
              if (scan.trim()) parts.push(parsePurchase(scan, vendor, accounts));
              else { report?.('Scanned PDF · no readable first-page image'); incomplete = true; }
            } else { report?.('PDF read failed · ' + extracted.error); incomplete = true; }
          } catch (e) {
            report?.(VENDOR_NAMES[vendor] + ' PDF: ' + text(e));
            incomplete = true;
          }
        }
      }
      const receipt = vendor === 'floor-decor' && /e-receipt is enclosed/i.test(message.subject);
      const initial = mergePurchase(...parts);
      if (receipt && (!initial.total || !initial.propertyAddress)) {
        try {
          const imageText = await floorReceiptText(body.html, async () => {
            const { attachments, note } = await sharedAttachments(state, account, address, id, true);
            if (note) throw new Error('Attachment list unavailable');
            const image = attachments.filter(a => a.id && a.size <= 5 * 1024 * 1024 && /^image\/(jpeg|png|gif)/i.test(a.mime))
              .sort((a,b) => b.size - a.size)[0];
            if (image) return sharedAttachmentBytes(state, account, address, id, image.id);
          }, message.attachments);
          if (imageText) parts.push(parsePurchase(imageText, vendor));
        } catch (e) {
          report?.(text(e));
          incomplete = true;
        }
      }
      const fresh = mergePurchase(...parts);
      const found = depot ? fresh.po : receipt ? fresh.total : fresh.total || fresh.po || fresh.propertyAddress || fresh.bill?.account || fresh.bill?.accounts?.length;
      result = { ...(previous ? mergePurchase(fresh, previous) : fresh), outcome: found ? 'parsed' : incomplete ? 'failed' : 'missing' };
      if (vendor === 'lowes' && !incomplete) {
        // A complete reparse must retire stale totals and store addresses from older parsers.
        result.total = fresh.total;
        result.propertyAddress = fresh.propertyAddress;
        result.po = fresh.po;
      }
      if (depot) {
        // Never restore a cached store location when a receipt has no customer job.
        result.po = fresh.po || (incomplete ? previous?.po : '') || '';
        result.propertyAddress = result.po;
      }
    } catch (e) {
      report?.(text(e));
      result.outcome = 'failed';
      console.warn('[aados] shared purchase parse failed:', address, id, text(e));
    }
  }
  await store.savePurchase(db, account.id, address, id, { ...result, parser: PARSER_VERSION });
  return result;
}

const isShop = (name: string) => name.trim().toLowerCase() === 'shop';

// Retain only message references and counters between attempts on this worker.
type ReceiptPass = {
  messages: { accountId: string; address: string; id: string }[];
  done: number;
  counts: { parsed: number; missing: number; failed: number; skipped: number };
};
let receiptPass: ReceiptPass | undefined;

export async function parseUnverifiedShop() {
  const key = 'unverifiedReceipts';
  if (status(key).active) return;
  await track(key, async job => {
    const db = await sharedDb();
    try {
      await withAccounts(async (state, accounts) => {
        const boxes = (await store.boxes(db, accounts.map(a => a.id))).filter(b => isShop(b.name));
        const scopes = new Map<string, { account: MailAccount; exclude: string[] }>();
        const pass: ReceiptPass = receiptPass ?? {
          messages: [], done: 0, counts: { parsed: 0, missing: 0, failed: 0, skipped: 0 }
        };
        job.done = pass.done;
        job.total = pass.messages.length;
        for (const box of boxes) {
          if (!box.tagsAt) throw new Error('Sync Shop tags before parsing unverified mail.');
          const account = accounts.find(a => a.id === box.accountId)!;
          const keys = statusTags(profilesOf(state.statusRules)(box.name)), exclude = box.tags.filter(t => keys.includes(tagKey(t.name))).map(t => t.id);
          scopes.set(account.id + '|' + box.address, { account, exclude });
          if (!receiptPass) {
            const ids = await store.unverifiedReceipts(db, account.id, box.address, exclude);
            for (const id of ids) pass.messages.push({ accountId: account.id, address: box.address, id });
          }
        }
        if (receiptPass) recordJob(key, 'Resuming at message ' + (pass.done + 1));
        receiptPass = pass;
        job.total = pass.messages.length;
        const counts = pass.counts;
        const summary = () => `${counts.parsed} parsed · ${counts.missing} missing details · ${counts.skipped} skipped · ${counts.failed} failed · ${job.total - job.done} remaining`;
        job.detail = job.total ? summary() : 'No unverified Shop emails';
        let waits = 0;
        while (pass.done < job.total) {
          const reason = busyReason();
          if (reason) {
            job.paused = true;
            const delay = [15000, 30000, 60000, 120000][waits++];
            job.detail = summary() + ' · ' + reason + (delay ? ' · Recheck in ' + delay / 1000 + 's' : ' · Resume when load drops');
            recordJob(key, job.detail);
            if (!delay) return;
            await new Promise(resolve => setTimeout(resolve, delay));
            continue;
          }
          if (job.paused) recordJob(key, 'Load cleared · resuming');
          job.paused = false;
          const { accountId, address, id } = pass.messages[pass.done];
          const scope = scopes.get(accountId + '|' + address);
          try {
            if (!scope) counts.skipped++;
            else {
              const { result } = await checkReceipt(key, counts.failed === 0, state, scope.account, address, id, busyReason, scope.exclude);
              counts[result.outcome ?? 'missing']++;
            }
          } catch (e) {
            counts.failed++;
            recordJob(key, text(e));
          }
          job.done = ++pass.done;
          job.detail = summary();
          if (job.done % 25 === 0) recordJob(key, job.detail);
        }
        receiptPass = undefined;
        if (counts.failed) failed(key, new Error(`${counts.failed} extraction${counts.failed === 1 ? '' : 's'} failed · see Log`));
      });
    } finally {
      invalidateBacklogs();
      if (receiptPass) job.paused = true;
    }
  });
}
// One enrichment pass per worker. Never catch up missed ticks or retry failed batches immediately.
let enriching = false;
const retryAfter = new Map<string, number>();
export async function runEnrichment(id: 'shop' | 'purchases' | 'community', manual = false, all = false, retry?: 'failed' | 'missing', only?: Set<string>) {
  const r = run();
  // Manual receipt batches are bounded by 12 messages and the usual time budget.
  // Use the same guard at admission, between messages and on a second attempt.
  const pressure = manual && id === 'purchases' ? memoryPressureReason : busyReason;
  const reason = !hasDatabase() ? 'Database off' : pressure() ||
    (enriching || status('unverifiedReceipts').active || r.current || r.walking || status('full').active ? 'Mail worker busy' : '') ||
    (!manual && Date.now() < (retryAfter.get(id) ?? 0) ? 'Cooling down after error' : '');
  if (reason) { skip(id, reason); return; }
  enriching = true;
  try {
    if (id === 'purchases') await receiptBatch(pressure, retry);
    else if (id === 'community') await tagCommunities(only);
    else await tagStatuses(all, only);
  } catch (e) {
    failed(id, e);
  } finally {
    enriching = false;
    cached = undefined;
    if (status(id).error) retryAfter.set(id, Date.now() + 30 * 60000);
    else retryAfter.delete(id);
  }
}
/** Puts the community tag on bills whose account number is in the owner's list (Settings), and on emails whose subject or
 *  customer names one listed community; a consolidated statement gets the tag of every community on it. An email that already has a listed community is left alone, and a tag taken off
 *  by hand is not put back. */
async function tagCommunities(only?: Set<string>) {
  const db = await sharedDb();
  await withAccounts(async (state, accounts) => {
    const rules = boxRules(state), listOf = (b: store.StoredBox) => ruleOf(b.name, rules)?.list ?? [], filled = rules.some((r) => r.list.length), deadline = Date.now() + BUDGET;
    const work: { account: MailAccount; b: store.StoredBox; id: string; names: string[]; labelled: string[]; several: boolean }[] = [];
    let reason = filled ? 'No new emails to label' : 'Nothing listed in Settings → Parsing Logic';
    const listedIn = (b: store.StoredBox) => { const names = new Set(listOf(b).map((c) => tagKey(c.tag))); return b.tags.filter((t) => names.has(tagKey(t.name))).map((t) => t.id); };
    if (filled) for (const account of accounts) for (const b of await store.boxes(db, [account.id])) {
      const list = listOf(b);
      if (!list.length || (only && !only.has(`${account.id}|${b.address}`))) continue;
      if (!account.canSend) { reason = 'Zoho changes disabled'; continue; }
      const listed = listedIn(b);
      for (const row of await store.accountBills(db, account.id, b.address, namesSql(list), parsingFrom(state, b.name))) {
        const several = row.accounts.length > 0;
        if (!several && (row.labelled.length || row.tags.some((t) => listed.includes(t)))) continue;
        const has = new Set([...row.labelled, ...b.tags.filter((t) => row.tags.includes(t.id)).map((t) => t.name)].map(tagKey));
        const wanted = [...new Set(several ? row.accounts.map((n) => communityFor(n, list)) : [certainCommunity(row, list)])].filter((n) => n && !has.has(tagKey(n)));
        if (wanted.length) work.push({ account, b, id: row.id, names: wanted, labelled: row.labelled, several });
      }
    }
    if (!work.length) { skip('community', reason); return; }
    await track('community', async (job) => {
      const batch = work.slice(0, SUBJECT_BATCH);
      let failures = 0;
      job.total = batch.length;
      if (work.length > batch.length) job.detail = `${work.length - batch.length} more next run`;
      for (const { account, b, id, names: wanted, labelled, several } of batch) {
        if (Date.now() > deadline || busyReason()) { job.detail = 'Paused until next check'; break; }
        try {
          const live = await sharedMeta(state, account, b.address, id);
          if (!several && live.tags?.some((t) => listedIn(b).includes(t))) {
            await store.changeMessage(db, account.id, b.address, id, { tags: live.tags });
            job.total--;
          } else {
            const add: string[] = [];
            for (const name of wanted) {
              let tag = b.tags.find((t) => tagKey(t.name) === tagKey(name));
              if (!tag) {
                // The stored tag list can be older than a tag made in Zoho just now.
                b.tags = await sharedTags(state, account, b.address);
                tag = b.tags.find((t) => tagKey(t.name) === tagKey(name)) ?? await createSharedTag(state, account, b.address, name, '#2a9d5c');
                if (!tag.id) throw new Error('Missing Zoho tag ID');
                if (!b.tags.some((t) => t.id === tag!.id)) b.tags = [...b.tags, tag];
                await store.saveBox(db, account.id, b.address, { tags: b.tags });
              }
              add.push(tag.id);
            }
            await tagShared(state, account, b.address, id, add, true);
            await store.changeMessage(db, account.id, b.address, id, { addTags: add });
            await store.markLabelled(db, account.id, b.address, id, [...labelled, ...wanted]);
            job.done++;
          }
          failures = 0;
        } catch (e) {
          failed('community', e); console.warn('[aados] community tag failed:', id, text(e));
          if (++failures >= 5) { job.detail = 'Stopped after 5 failures in a row · retry after cooldown'; break; }
        }
        await new Promise((done) => setTimeout(done, 100));
      }
    });
  });
}
/** Bills in each Parsing Logic mailbox, by its name, and how many were read. */
export async function parsingProgress(): Promise<Record<string, { total: number; done: number }>> {
  const db = await sharedDb(), state = await readState(), rules = boxRules(state), out: Record<string, { total: number; done: number }> = {};
  for (const b of await store.boxes(db, zohoAccounts(state).map((a) => a.id))) {
    if (!ruleOf(b.name, rules)) continue;
    const n = await store.billProgress(db, b.accountId, b.address, parsingFrom(state, b.name)), sum = out[b.name] ??= { total: 0, done: 0 };
    sum.total += n.total; sum.done += n.done;
  }
  return out;
}
/** Settings saved Parsing Logic: read the bills it may now recognise, then label. Runs in the background. */
export async function communitiesChanged() {
  const db = await sharedDb(), state = await readState(), rules = boxRules(state);
  for (const b of await store.boxes(db, zohoAccounts(state).map((a) => a.id))) if (ruleOf(b.name, rules)) await store.rereadBills(db, b.accountId, b.address);
  await runEnrichment('community', true);
  await runEnrichment('purchases', true);
  await runEnrichment('community', true);
}
let reading = false;
export const readingBills = () => reading;
/** Parsing Logic's Run now: reads and labels batch after batch while bills wait; the timed jobs do what is left. */
export async function readAllBills() {
  if (reading) return;
  reading = true;
  try {
    const waiting = async () => Object.values(await parsingProgress()).reduce((n, p) => n + p.total - p.done, 0);
    let left = await waiting();
    if (!left) return await communitiesChanged(); // all read: look again at bills without an account number
    await runEnrichment('community', true);
    for (let stalls = 0; left && stalls < 10;) {
      await runEnrichment('purchases', true);
      await runEnrichment('community', true);
      const now = await waiting();
      // A mail sync may be running, or the batch was all receipts: try again a few times.
      if (now < left) stalls = 0;
      else { stalls++; await new Promise((done) => setTimeout(done, 30_000)); }
      left = now;
    }
  } finally { reading = false; }
}

/** Gives a status where none is or was set: each status's subject words (Settings → Statuses), Shop's JUNK only this year
 *  and a few at a time, unless `all`. */
async function tagStatuses(all: boolean, only?: Set<string>) {
  try {
    const db = await sharedDb();
    await withAccounts(async (state, accounts) => {
      const deadline = Date.now() + (all ? 3_600_000 : BUDGET);
      let remaining = TAG_BATCH, reason = 'No status with subject words';
      const work: { account: MailAccount; b: store.StoredBox; tags: store.StoredTag[]; statusIds: string[]; rows: { id: string }[]; spec: MailboxStatus }[] = [];
      for (const account of accounts) for (const b of await store.boxes(db, [account.id])) {
        const profile = profilesOf(state.statusRules)(b.name);
        const autos = profile.statuses.filter((t) => t.auto?.length);
        if (!autos.length || (only && !only.has(`${account.id}|${b.address}`))) continue;
        if (!account.canSend) { reason = 'Zoho changes disabled'; continue; }
        // An old copy of the labels would make tagged emails look untagged.
        if (!b.tagsAt || Date.now() - b.tagsAt > 2 * LABELS_EVERY) { reason = 'Waiting for a label refresh'; continue; }
        const keys = statusTags(profile), tags = [...b.tags], statusIds = tags.filter((t) => keys.includes(tagKey(t.name))).map((t) => t.id);
        await store.markStatusSeen(db, account.id, b.address, statusIds);
        reason = 'No new matches';
        const taken = new Set<string>(), add = (spec: MailboxStatus, found: { id: string }[]) => {
          const rows = found.filter((r) => !taken.has(r.id) && taken.add(r.id)); // the first status that matches wins
          if (rows.length) work.push({ account, b, tags, statusIds, rows, spec });
          return rows.length;
        };
        for (const t of autos) {
          const marketing = isShop(b.name) && t.key === 'junk';
          if (marketing && !all && !remaining) continue;
          const n = add(t, await store.subjectCandidates(db, account.id, b.address, statusIds, subjectRule(t), all ? null : marketing ? remaining : SUBJECT_BATCH, marketing && !all ? yearWindow(state) : null));
          if (marketing) remaining -= n;
        }
      }
      if (!work.length) { skip('shop', reason); return; }
      await track('shop', async (job) => {
        job.total += work.reduce((n, w) => n + w.rows.length, 0);
        for (const { account, b, tags, statusIds, rows, spec } of work) {
          let failures = 0;
          for (const row of rows) {
            if (Date.now() > deadline || busyReason()) { job.detail = 'Paused until next check'; break; }
            try {
              const live = await sharedMeta(state, account, b.address, row.id);
              if (live.tags?.some((id) => statusIds.includes(id))) {
                await store.changeMessage(db, account.id, b.address, row.id, { tags: live.tags });
                job.total--;
              } else {
                let tag = tags.find((t) => tagKey(t.name) === spec.key);
                if (!tag) {
                  // The stored tag list can be older than a tag made in Zoho just now.
                  tag = (await sharedTags(state, account, b.address)).find((t) => tagKey(t.name) === spec.key) ?? await createSharedTag(state, account, b.address, spec.name, spec.color);
                  if (!tag.id) throw new Error('Missing Zoho status tag ID');
                  tags.push(tag);
                  statusIds.push(tag.id);
                  await store.saveBox(db, account.id, b.address, { tags });
                }
                await tagShared(state, account, b.address, row.id, [tag.id], true);
                await store.changeMessage(db, account.id, b.address, row.id, { addTags: [tag.id] });
                job.done++;
                job.junk++;
                if (job.done % 100 === 0) recordJob('shop', job.done + '/' + job.total + ' tagged');
              }
              failures = 0;
            } catch (e) {
              failed('shop', e); console.warn('[aados] status tag failed:', row.id, text(e));
              // One bad email is passed over; a row of failures means Zoho is refusing us.
              if (++failures >= 5) { job.detail = 'Stopped after 5 failures in a row · retry after cooldown'; break; }
            }
            await new Promise((done) => setTimeout(done, 100));
          }
          await store.markStatusSeen(db, account.id, b.address, statusIds);
        }
      });
    });
  } catch (e) { failed('shop', e); console.warn('[aados] status tagging:', text(e)); }
}

/** Full history, 200 emails a call, resuming where the last pass stopped. */
export async function runHistory(force = false) {
  const r = run();
  if (r.walking || enriching) return;
  r.walking = true;
  await track('history', async (job) => {
    const deadline = Date.now() + WALK_BUDGET;
    try {
      const db = await sharedDb();
      await withAccounts(async (state, accounts) => {
        for (const account of accounts) for (const b of await store.boxes(db, [account.id])) {
          if (Date.now() > deadline) return;
          if (!b.syncedAt || (!force && b.walkStart === null && Date.now() - b.walkedAt < WALK_EVERY)) continue;
          try {
            const began = b.walkStart === null ? Date.now() : b.walkBegan;
            let from: number | null = b.walkStart ?? 0;
            if (b.walkStart === null) await store.saveBox(db, account.id, b.address, { walkStart: 0, walkBegan: began });
            while (from !== null && Date.now() < deadline) {
              const at = Date.now(), page: Awaited<ReturnType<typeof sharedMessages>> = await sharedMessages(state, account, b.address, false, from, 200);
              await store.saveMessages(db, account.id, b.address, page.messages, at);
              job.done += page.messages.length; job.detail = b.name;
              // Pages overlap a little, so emails deleted meanwhile don't make the walk step over others.
              from = page.next === null ? null : page.next - 20;
              await store.saveBox(db, account.id, b.address, { walkStart: from });
            }
            if (from === null) { await store.dropUnseen(db, account.id, b.address, began); await store.saveBox(db, account.id, b.address, { walkedAt: Date.now(), tagsAt: b.walkedAt ? b.tagsAt : 0 }); }
          } catch (e) { failed('history', e); console.warn('[aados] shared mailbox history paused:', b.address, text(e)); }
        }
      });
    } catch (e) { failed('history', e); console.warn('[aados] shared mailbox history:', text(e)); }
    finally { r.walking = false; }
  });
}

/** Save a change made in AadOS to the stored copy. Zoho already has it, so a failure here only waits for the next sync. */
export async function noteShared(accountId: string, address: string, id: string, change: store.Change) {
  if (!hasDatabase()) return;
  try { await store.changeMessage(await sharedDb(), accountId, address, id, change); }
  catch (e) { console.warn('[aados] shared mailbox copy not updated:', text(e)); }
}

export function startSharedSync() {
  registerClock('shared', 5, async () => {
    const reason = !hasDatabase() ? 'Database off' : busyReason() || (Date.now() - run().doneAt < MIN_GAP ? 'Recently synced' : '');
    if (reason) skip('shared', reason);
    else await syncShared();
  }, 20_000);
  registerClock('purchases', 10, () => runEnrichment('purchases'), 90_000);
  registerClock('shop', 10, () => runEnrichment('shop'), 390_000);
  registerClock('community', 10, () => runEnrichment('community'), 240_000);
}
