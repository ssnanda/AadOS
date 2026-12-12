import { track, failed, status, skip } from './job-monitor.ts';
// Keeps the stored copy of the Zoho shared mailboxes current (shared-store.ts), including Shop status tagging.
// Every 5 minutes, and whenever someone has the page open: new emails, read/unread and the list of tags, two or three calls per
// mailbox. Every 30 minutes: which emails carry which tags and assignees. Once a day: a walk over the full history, which also loads it the
// first time and drops emails deleted in Zoho.
import { database, hasDatabase, readState, updateState, type AadOSState, type MailAccount } from './aados-store';
import { busyReason } from './pipeline-scheduler';
import { createSharedTag, sharedMeta, tagShared, sharedAttachmentBytes, sharedAttachments, sharedBody, sharedBoxes, sharedLabels, sharedMessages, sharedPeople, sharedTags, type SharedBox } from './zoho-shared';
import { extractText } from './documents/extract';
import { isPaymentBox, SHOP_STATUSES, SHOP_TAGS, tagKey } from '$lib/shared-groups';
import { mergePurchase, parsePurchase, purchaseVendor, readableEmailText, VENDOR_NAMES } from './shared-purchase-parser';
import * as store from './shared-store';

const EVERY = 300_000, MIN_GAP = 45_000, LABELS_EVERY = 1_800_000, WALK_EVERY = 86_400_000, WALK_BUDGET = 240_000;
type Run = { current: Promise<void> | null; walking: boolean; doneAt: number; errors: Record<string, string>; timer?: ReturnType<typeof setInterval>; timerAt?: number };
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
  r.current = track('shared', () => latest(force)).finally(() => { r.current = null; r.doneAt = Date.now(); if (followHistory && typeof force !== "string") void runHistory(); });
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
  let shopTags: Awaited<ReturnType<typeof sharedTags>> | undefined;
  if (force || added || start - known.tagsAt > LABELS_EVERY) {
    try {
      const l = await track('labels', async job => {
        const result = await sharedLabels(state, account, b.address);
        job.done += result.labels.length;
        return result;
      });
      await store.saveMessages(db, account.id, b.address, l.messages, start);
      await store.applyLabels(db, account.id, b.address, l.labels, l.who, start);
      await store.saveBox(db, account.id, b.address, { tags: l.tags, members: l.members, people: sharedPeople(account, b.address), tagsAt: start });
      if (account.canSend && b.name.trim().toLowerCase() === 'shop') shopTags = l.tags;
    } catch (e) { failed('shared', e); if (b.name.trim().toLowerCase() === 'shop') failed('shop', e); console.warn('[aados] shared mailbox tags unavailable:', b.address, text(e)); }
  } else {
    if (b.name.trim().toLowerCase() === 'shop') skip('shop', 'No new mail · awaiting label refresh');
    // The tag list alone is one call, so a tag created in Zoho can be picked here within minutes.
    try { await store.saveBox(db, account.id, b.address, { tags: await sharedTags(state, account, b.address) }); }
    catch (e) { failed('shared', e); console.warn('[aados] shared mailbox tag list unavailable:', b.address, text(e)); }
  }
  // Only classify after a successful label refresh, including when Zoho omits labels on individual messages.
  if (shopTags) {
    const source = shopTags;
    await track('shop', async (job) => {
      try {
        const tags = [...source];
        const statusIds = tags.filter(t => SHOP_TAGS.includes(tagKey(t.name))).map(t => t.id);
        const candidates = await store.shopCandidates(db, account.id, b.address, statusIds);
        job.total += candidates.length;
        for (const row of candidates) {
          const live = await sharedMeta(state, account, b.address, row.id).catch(e => { failed('shop', e); return null; });
          if (!live) continue;
          if (live.tags?.some(id => statusIds.includes(id))) {
            await store.changeMessage(db, account.id, b.address, row.id, { tags: live.tags });
            continue;
          }
          const spec = SHOP_STATUSES.find(t => t.key === (row.junk ? 'junk' : 'unverified'))!;
          let tag = tags.find(t => tagKey(t.name) === spec.key);
          if (!tag) {
            tag = await createSharedTag(state, account, b.address, spec.name, spec.color);
            if (!tag.id) throw new Error('Missing Zoho status tag ID');
            tags.push(tag);
            statusIds.push(tag.id);
            await store.saveBox(db, account.id, b.address, { tags });
          }
          try {
            await tagShared(state, account, b.address, row.id, [tag.id], true);
          } catch (e) {
            failed('shop', e); console.warn('[aados] Shop tag failed:', row.id, text(e));
            continue;
          }
          await store.changeMessage(db, account.id, b.address, row.id, { addTags: [tag.id] });
          job.done++;
          if (row.junk) job.junk++;
        }
      } catch (e) { failed('shop', e); }
    });
  } else if (b.name.trim().toLowerCase() === 'shop' && !account.canSend) {
    skip('shop', 'Zoho changes disabled');
  }
  if (isPaymentBox(b.name) || b.name.trim().toLowerCase() === 'shop') await track('purchases', () => enrichPurchases(state, account, b.address));
  await store.saveBox(db, account.id, b.address, { total: b.total, unread: b.unread, syncedAt: start, error: '' });
}

/** Parse a small backlog on each sync. Lowe's facts live in the body; Home Depot (and some Floor & Decor receipts) put them in attached PDFs. */
async function enrichPurchases(state: AadOSState, account: MailAccount, address: string) {
  const db = await sharedDb(), candidates = await store.purchaseCandidates(db, account.id, address);
  status('purchases').total += candidates.length;
  for (const message of candidates) {
    const vendor = purchaseVendor(message.from, message.subject);
    if (!vendor) continue;
    try {
      const body = await sharedBody(state, account, address, message.id);
      const parts = [parsePurchase(readableEmailText(body.html || '', body.text || ''), vendor)];
      if (vendor !== 'lowes' && message.attachments) {
        const { attachments } = await sharedAttachments(state, account, address, message.id);
        for (const attachment of attachments.filter((a) => /\.pdf$/i.test(a.name) || /pdf/i.test(a.mime)).slice(0, 4)) {
          if (!attachment.id || attachment.size > 15 * 1024 * 1024) continue;
          const bytes = await sharedAttachmentBytes(state, account, address, message.id, attachment.id);
          const extracted = await extractText(bytes, 'application/pdf');
          if (extracted.status === 'done') parts.push(parsePurchase(extracted.text, vendor));
        }
      }
      await store.savePurchase(db, account.id, address, message.id, mergePurchase(...parts));
      status('purchases').done++;
    } catch (e) {
      failed('purchases', e);
      // Record the attempt so one malformed vendor email cannot block every later invoice forever.
      await store.savePurchase(db, account.id, address, message.id, { vendor: VENDOR_NAMES[vendor], total: '', po: '', propertyAddress: '' });
      console.warn('[aados] shared purchase parse failed:', address, message.id, text(e));
    }
  }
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
