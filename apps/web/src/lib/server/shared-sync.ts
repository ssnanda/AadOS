import { track, failed, status, skip, recordJob } from './job-monitor.ts';
// Keeps the stored copy of the Zoho shared mailboxes current (shared-store.ts), including Shop status tagging.
// Every 5 minutes, and whenever someone has the page open: new emails, read/unread and the list of tags, two or three calls per
// mailbox. Every 30 minutes: which emails carry which tags and assignees. Once a day: a walk over the full history, which also loads it the
// first time and drops emails deleted in Zoho.
import { database, hasDatabase, readState, updateState, type AadOSState, type MailAccount } from './aados-store';
import { busyReason } from './pipeline-scheduler';
import { createSharedTag, sharedMeta, tagShared, sharedAttachmentBytes, sharedAttachments, sharedBody, sharedBoxes, sharedLabels, sharedMessages, sharedPeople, sharedTags, type SharedBox } from './zoho-shared';
import { extractText } from './documents/extract';
import { isPaymentBox, SHOP_STATUSES, SHOP_TAGS, tagKey } from '$lib/shared-groups';
import { mergePurchase, parsePurchase, purchaseVendor, readableEmailText, VENDOR_NAMES, type PurchaseDetails } from './shared-purchase-parser';
import * as store from './shared-store';

const EVERY = 300_000, MIN_GAP = 45_000, LABELS_EVERY = 1_800_000, WALK_EVERY = 86_400_000, WALK_BUDGET = 240_000, TAG_BATCH = 100, TAG_BUDGET = 3_600_000;
type Run = { current: Promise<void> | null; walking: boolean; tagging?: Promise<void>; doneAt: number; errors: Record<string, string>; timer?: ReturnType<typeof setInterval>; timerAt?: number };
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
export const sharedTimer = () => ({ from: hasDatabase() ? run().timerAt ?? 0 : 0, every: EVERY });

/** Check Zoho for changes now. One run at a time; a run that just finished counts. */
export function syncShared(force: boolean | "shop" | "purchases" = false, followHistory = true): Promise<void> {
  const r = run();
  if (r.current) return r.current;
  if (!force && Date.now() - r.doneAt < MIN_GAP) return Promise.resolve();
  r.current = track('shared', () => latest(force)).finally(() => { r.current = null; r.doneAt = Date.now(); if (followHistory && typeof force !== "string") { void runShop(); void runHistory(); } });
  return r.current;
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

async function latest(force: boolean | "shop" | "purchases") {
  const db = await sharedDb();
  await withAccounts(async (state, accounts) => {
    await store.keepAccounts(db, state.accounts.map((a) => a.id));
    for (const account of accounts) {
      try {
        const found = await sharedBoxes(state, account, true); // also refreshes an expired token once, before the parallel calls
        if (found.length) await store.listBoxes(db, account.id, found, Date.now());
        const known = new Map((await store.boxes(db, [account.id])).map((b) => [b.address, b]));
        const selected = found.filter(b => force === 'shop' ? b.name.trim().toLowerCase() === 'shop' : force === 'purchases' ? isPaymentBox(b.name) || b.name.trim().toLowerCase() === 'shop' : true);
        status('shared').total += selected.length;
        await inParallel(selected, 3, async (b) => {
          try { await syncBox(state, account, b, known.get(b.address)!, force === true || force === 'shop'); status('shared').done++; }
          catch (e) { failed('shared', e); console.warn('[aados] shared mailbox sync failed:', b.address, text(e)); await store.saveBox(db, account.id, b.address, { error: text(e).slice(0, 300) }); }
        });
        delete run().errors[account.id];
      } catch (e) { run().errors[account.id] = text(e); failed('shared', e); console.warn('[aados] shared mailboxes unavailable:', account.email, text(e)); }
    }
  });
  if (typeof force === 'string' && !status('shared').total) {
    skip(force, status('shared').error || 'No matching Zoho mailbox');
  }
}

const workerStartedAt = Date.now();
async function syncBox(state: AadOSState, account: MailAccount, b: SharedBox, known: store.StoredBox, force: boolean) {
  const db = await sharedDb(), start = Date.now();
  // Newest emails, until a page holds one we already have (the first time, the history walk loads the rest).
  let added = 0;
  for (let from = 0; ;) {
    const page = await sharedMessages(state, account, b.address, false, from, 50);
    const fresh = await store.saveMessages(db, account.id, b.address, page.messages, start);
    added += fresh;
    if (!known.syncedAt || fresh < page.messages.length || page.next === null || from >= 2000) break;
    from = page.next;
  }
  if (!known.syncedAt || added || b.total !== known.total || b.unread !== known.unread) {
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
    } catch (e) { failed('shared', e); console.warn('[aados] shared mailbox tags unavailable:', b.address, text(e)); }
  } else {
    // The tag list alone is one call, so a tag created in Zoho can be picked here within minutes.
    try { await store.saveBox(db, account.id, b.address, { tags: await sharedTags(state, account, b.address) }); }
    catch (e) { failed('shared', e); console.warn('[aados] shared mailbox tag list unavailable:', b.address, text(e)); }
  }
  if (isPaymentBox(b.name) || b.name.trim().toLowerCase() === 'shop') await track('purchases', () => enrichPurchases(state, account, b.address));
  await store.saveBox(db, account.id, b.address, { total: b.total, unread: b.unread, syncedAt: start, error: '' });
}

/** Parse a small backlog on each sync. Lowe's facts live in the body; Home Depot (and some Floor & Decor receipts) put them in attached PDFs. */
async function enrichPurchases(state: AadOSState, account: MailAccount, address: string) {
  const db = await sharedDb(), candidates = await store.purchaseCandidates(db, account.id, address);
  status('purchases').total += candidates.length;
  for (const message of candidates) {
    try {
      const result = await parseSharedReceipt(state, account, address, message.id);
      if (result.outcome === 'failed') failed('purchases', new Error('Receipt extraction failed'));
      else if (result.outcome !== 'skipped') status('purchases').done++;
    } catch (e) { failed('purchases', e); }
  }
}

/** Explicit requests bypass the backlog and retry even previously processed messages. */
export async function parseSharedReceipt(state: AadOSState, account: MailAccount, address: string, id: string, exclude?: string[]): Promise<PurchaseDetails> {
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
      const parts = [parsePurchase(readableEmailText(body.html || '', body.text || ''), vendor)];
      let incomplete = Boolean(body.note || (!body.html && !body.text));
      if (vendor !== 'lowes' && message.attachments) {
        const { attachments, note } = await sharedAttachments(state, account, address, id);
        incomplete ||= Boolean(note);
        for (const attachment of attachments.filter((a) => /\.pdf$/i.test(a.name) || /pdf/i.test(a.mime)).slice(0, 4)) {
          if (!attachment.id || attachment.size > 15 * 1024 * 1024) { incomplete = true; continue; }
          const bytes = await sharedAttachmentBytes(state, account, address, id, attachment.id);
          const extracted = await extractText(bytes, 'application/pdf');
          if (extracted.status === 'done') parts.push(parsePurchase(extracted.text, vendor));
          else incomplete = true;
        }
      }
      const fresh = mergePurchase(...parts);
      const found = fresh.total || fresh.po || fresh.propertyAddress;
      result = { ...(previous ? mergePurchase(fresh, previous) : fresh), outcome: found ? 'parsed' : incomplete ? 'failed' : 'missing' };
    } catch (e) {
      result.outcome = 'failed';
      console.warn('[aados] shared purchase parse failed:', address, id, text(e));
    }
  }
  await store.savePurchase(db, account.id, address, id, result);
  return result;
}

const isShop = (name: string) => name.trim().toLowerCase() === 'shop';

export async function parseUnverifiedShop() {
  const key = 'unverifiedReceipts';
  await track(key, async job => {
    const db = await sharedDb();
    const counts = { parsed: 0, missing: 0, failed: 0, skipped: 0 };
    await withAccounts(async (state, accounts) => {
      const batches = [];
      for (const account of accounts) {
        for (const box of await store.boxes(db, [account.id])) {
          if (!isShop(box.name)) continue;
          if (!box.tagsAt) throw new Error('Sync Shop tags before parsing unverified mail.');
          const exclude = box.tags.filter(t => SHOP_TAGS.includes(tagKey(t.name))).map(t => t.id);
          const ids = await store.unverifiedReceipts(db, account.id, box.address, exclude);
          batches.push({ account, address: box.address, ids, exclude });
          job.total += ids.length;
        }
      }
      if (!job.total) job.detail = 'No unverified Shop emails';
      for (const { account, address, ids, exclude } of batches) {
        for (const id of ids) {
          try {
            const result = await parseSharedReceipt(state, account, address, id, exclude);
            counts[result.outcome ?? 'missing']++;
          } catch (e) {
            counts.failed++;
            recordJob(key, text(e));
          }
          job.done++;
          job.detail = `${counts.parsed} parsed · ${counts.missing} missing details · ${counts.skipped} skipped · ${counts.failed} failed · ${job.total - job.done} remaining`;
          if (job.done % 25 === 0) recordJob(key, job.detail);
        }
      }
      if (counts.failed) failed(key, new Error(`${counts.failed} extractions failed`));
    });
  });
}
/**
 * Tag Shop marketing JUNK in Zoho. VERIFIED and OLD are manual. UNVERIFIED is computed.
 * Runs beside the mail sync, not inside it. TAG_BATCH emails after each sync; `all` = the whole backlog
 * now. An email that has had a status is never tagged again, so a JUNK tag taken off by hand stays off.
 */
export async function runShop(all = false): Promise<void> {
  const r = run();
  // "All" must not be swallowed by a batch that is already running: it follows that batch.
  if (r.tagging && all) await r.tagging;
  r.tagging ??= tagShop(all).finally(() => { r.tagging = undefined; });
  return r.tagging;
}
async function tagShop(all: boolean) {
  try {
    const db = await sharedDb();
    await withAccounts(async (state, accounts) => {
      const found = [];
      for (const account of accounts) for (const b of await store.boxes(db, [account.id])) if (isShop(b.name)) found.push({ account, b });
      if (!found.length) { skip('shop', 'No Shop mailbox'); return; }
      for (const { account, b } of found) {
        if (!account.canSend) { skip('shop', 'Zoho changes disabled'); continue; }
        // An old copy of the labels would make tagged emails look untagged.
        if (Date.now() - b.tagsAt > 2 * LABELS_EVERY) { skip('shop', 'Waiting for a label refresh'); continue; }
        const tags = [...b.tags], statusIds = tags.filter((t) => SHOP_TAGS.includes(tagKey(t.name))).map((t) => t.id);
        await store.markStatusSeen(db, account.id, b.address, statusIds);
        const waiting = await store.shopCandidates(db, account.id, b.address, statusIds);
        const candidates = all ? waiting : waiting.slice(0, TAG_BATCH);
        if (!candidates.length) { skip('shop', 'No new JUNK'); continue; }
        await track('shop', async (job) => {
          job.total += candidates.length;
          if (waiting.length > candidates.length) job.detail = (waiting.length - candidates.length) + ' more in later batches';
          const deadline = Date.now() + TAG_BUDGET;
          let failures = 0;
          for (const row of candidates) {
            if (Date.now() > deadline) { job.detail = 'Continues after the next sync'; break; }
            try {
              const live = await sharedMeta(state, account, b.address, row.id);
              if (live.tags?.some((id) => statusIds.includes(id))) {
                await store.changeMessage(db, account.id, b.address, row.id, { tags: live.tags });
                job.total--;
              } else {
                const spec = SHOP_STATUSES.find((t) => t.key === 'junk')!;
                let tag = tags.find((t) => tagKey(t.name) === spec.key);
                if (!tag) {
                  tag = await createSharedTag(state, account, b.address, spec.name, spec.color);
                  if (!tag.id) throw new Error('Missing Zoho status tag ID');
                  tags.push(tag);
                  statusIds.push(tag.id);
                  await store.saveBox(db, account.id, b.address, { tags });
                }
                await tagShared(state, account, b.address, row.id, [tag.id], true);
                await store.changeMessage(db, account.id, b.address, row.id, { addTags: [tag.id] });
                job.done++;
                job.junk++;
                if (job.done % 100 === 0) recordJob('shop', job.done + '/' + job.total + ' tagged · ' + job.junk + ' JUNK');
              }
              failures = 0;
            } catch (e) {
              failed('shop', e); console.warn('[aados] Shop tag failed:', row.id, text(e));
              // One bad email is passed over; a row of failures means Zoho is refusing us.
              if (++failures >= 5) { job.detail = 'Stopped after 5 failures in a row · retries after the next sync'; break; }
            }
            await new Promise((done) => setTimeout(done, 100));
          }
          await store.markStatusSeen(db, account.id, b.address, statusIds);
        });
      }
    });
  } catch (e) { failed('shop', e); console.warn('[aados] Shop tagging:', text(e)); }
}

/** Full history, 200 emails a call, resuming where the last pass stopped. */
export async function runHistory(force = false) {
  const r = run();
  if (r.walking) return;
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
  const r = run();
  if (r.timer) return;
  const tick = () => { const reason = !hasDatabase() ? 'Database off' : busyReason() || (Date.now() - run().doneAt < MIN_GAP ? 'Recently synced' : ''); if (reason) skip('shared', reason); else void syncShared().catch((e) => console.warn('[aados] shared mailbox sync:', text(e))); };
  r.timer = setInterval(tick, EVERY); r.timer.unref?.(); r.timerAt = Date.now();
  setTimeout(tick, 20_000).unref?.();
}
