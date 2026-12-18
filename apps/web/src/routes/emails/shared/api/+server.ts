import { parseMailbox } from '$lib/server/shared-mail-parser';
import { randomUUID } from 'node:crypto';
import { messageKey, receiptInfo } from '../receipts';
import { json, type RequestHandler } from '@sveltejs/kit';
import { readState, updateStateDetached, type AadOSState, type MailAccount } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { assignShared, createSharedTag, searchShared, setSharedRead, sharedBody, sharedBoxes, sharedDirectory, sharedMessages, sharedFacets, sharedMembers, sharedMeta, sharedTags, tagShared, trashShared } from '$lib/server/zoho-shared';
import { residentialTemplateForAccount } from '$lib/server/mail-tools';
import { extractContact } from '$lib/server/lead-contacts';
import { sendZoho, ZohoResponseError } from '$lib/server/zoho';
import { rangeUtc, todayIn } from '$lib/calendar/view';
import { purchaseVendor } from '$lib/server/shared-purchase-parser';
import { noteShared, parseSharedReceipt, refreshShared, sharedDb, sharedSyncState, syncShared, readsIn } from '$lib/server/shared-sync';
import * as store from '$lib/server/shared-store';
import { hasDatabase } from '$lib/server/aados-store';
import { groupIn, isShopBox, layoutOf, marketingRule, PLAIN_PROFILE, profilesOf, statusTags, tagKey } from '$lib/shared-groups';

// Zoho shared mailboxes. `feed` (the web page) reads the stored copy kept by shared-sync.ts; everything else talks to Zoho,
// and changes are written to the stored copy as soon as Zoho accepted them.
const s = (v: unknown, max = 300) => String(v ?? '').slice(0, max);

export const POST: RequestHandler = async ({ request, locals }) => {
  const b = await request.json().catch(() => ({}));
  const op = s(b.op, 20), accountId = s(b.accountId), address = s(b.address).toLowerCase(), id = s(b.id);
  const fullState = await readState(), visible = scopeState(fullState, locals.user).accounts.filter((a) => a.provider === 'zoho' && !a.paused);
  // The owner's menu layout goes out with the mailbox list, so the app groups and orders them the same way.
  const layout = layoutOf(fullState.sharedLayout), profileOf = profilesOf(fullState.statusRules, fullState.viewRules);
  // Each mailbox's statuses and views, so the app shows the owner's (Settings → Statuses, Settings → Email views).
  const statusesOf = (names: string[]) => Object.fromEntries(names.map((n) => [n, profileOf(n).statuses.map(({ key, name, color, red }) => ({ key, name, color, red }))]));
  const viewsOf = (names: string[]) => Object.fromEntries(names.map((n) => [n, profileOf(n).views]));
  // Views that stay in the row at 0 ("Hide at 0" unticked); a separate map so older apps still read `views`.
  const showEmptyOf = (names: string[]) => Object.fromEntries(names.map((n) => [n, profileOf(n).showEmpty ?? []]));
  // Read emails with a red status, per mailbox: the list shows unread + these.
  const redsOf = async (db: Awaited<ReturnType<typeof sharedDb>>, rows: store.StoredBox[]) => {
    const ids = (x: store.StoredBox) => { const p = profileOf(x.name), keys = p.statuses.filter((t) => t.red && t.key !== p.computed).map((t) => t.key); return x.tags.filter((t) => keys.includes(tagKey(t.name))).map((t) => t.id); };
    return store.redCounts(db, rows.map((x) => ({ accountId: x.accountId, address: x.address, ids: ids(x) }))).catch(() => new Map<string, number>());
  };
  // Run with a private snapshot so a refreshed token is saved without blocking other writes.
  const withAccount = async <T>(acct: string, fn: (st: AadOSState, a: MailAccount) => Promise<T>): Promise<T> => {
    if (!visible.some((a) => a.id === acct)) throw new Error('Account not found.');
    let out: T | undefined;
    await updateStateDetached(async (st) => { const a = st.accounts.find((x) => x.id === acct); if (!a) throw new Error('Account not found.'); out = await fn(st, a); });
    return out as T;
  };
  try {
    switch (op) {
      case 'boxes': {
        if (b.fresh !== true && hasDatabase()) {
          const db = await sharedDb().catch(() => null), rows = db ? await store.boxes(db, visible.map((a) => a.id)).catch(() => []) : [], { errors } = sharedSyncState();
          const reds = db && rows.length ? await redsOf(db, rows) : new Map<string, number>();
          if (rows.length) return json({ layout, statuses: statusesOf(rows.map((x) => x.name)), views: viewsOf(rows.map((x) => x.name)), showEmpty: showEmptyOf(rows.map((x) => x.name)), accounts: visible.map((a) => ({ accountId: a.id, email: a.email, error: errors[a.id] || '', boxes: rows.filter((x) => x.accountId === a.id).map((x) => ({ address: x.address, name: x.name, total: Math.max(0, x.total), unread: x.syncedAt ? x.waiting : 0, red: x.syncedAt ? reds.get(`${x.accountId}|${x.address}`) ?? 0 : 0 })) })) });
        }
        const out: { accountId: string; email: string; boxes: Awaited<ReturnType<typeof sharedBoxes>>; error: string }[] = [];
        for (const a of visible) {
          try { out.push({ accountId: a.id, email: a.email, boxes: await withAccount(a.id, (st, x) => sharedBoxes(st, x, b.fresh === true)), error: '' }); }
          catch (e) { out.push({ accountId: a.id, email: a.email, boxes: [], error: e instanceof Error ? e.message : 'failed' }); }
        }
        const names = out.flatMap((a) => a.boxes.map((x) => x.name));
        return json({ layout, statuses: statusesOf(names), views: viewsOf(names), showEmpty: showEmptyOf(names), accounts: out });
      }
      // Check Zoho for new mail now; answers after 20 s at most (the sync itself carries on).
      case 'sync': { const p = syncShared().catch(() => undefined); await Promise.race([p, new Promise((r) => setTimeout(r, 20_000))]); return json({ ok: true }); }
      // The Refresh button: everything about one mailbox, or one side's mailboxes, read from Zoho again. Repeat with
      // `poll` until it is no longer running.
      case 'refresh': {
        const group = s(b.group, 40), seen = new Set<string>();
        const targets = (await store.boxes(await sharedDb(), visible.map((a) => a.id))).filter((x) => (address ? x.address === address && x.accountId === accountId : groupIn(layout, x.name) === group && !seen.has(x.address) && seen.add(x.address)));
        if (!targets.length) throw new Error('Mailbox not found.');
        return json(await refreshShared(targets, b.poll === true));
      }
      // The stored copy: one mailbox (accountId + address) or every shared mailbox, each once.
      case 'feed': {
        const db = await sharedDb(), state = await readState(), tz = state.prefs.timeZone, taken = new Set<string>();
        const rank = new Map(visible.map((a, i) => [a.id, i])), all = (await store.boxes(db, visible.map((a) => a.id))).sort((x, y) => rank.get(x.accountId)! - rank.get(y.accountId)!);
        const group = s(b.group, 40);
        // One mailbox (accountId + address), one side of the business (group), or every mailbox; each mailbox once.
        const boxes = all.filter((x) => (!accountId || x.accountId === accountId) && (!address || x.address === address) && (!group || address || groupIn(layout, x.name) === group) && !taken.has(x.address) && taken.add(x.address));
        const waiting = boxes.filter((x) => !x.syncedAt && !x.error).length;
        const first = !boxes.length && !sharedSyncState().doneAt && visible.length > 0;
        if (waiting || first) void syncShared().catch(() => undefined);
        const f = b.filter && typeof b.filter === 'object' ? b.filter : {}, day = (v: unknown, end = false) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? Date.parse(rangeUtc([String(v)], tz)[end ? 'to' : 'from']) : 0);
        const unreadOnly = b.unreadOnly === true, members = [...new Set(boxes.flatMap((x) => x.members.map((m) => m.id || m.email)))], tag = s(b.tag, 200);
        const c = b.cursor && typeof b.cursor === 'object' && Number.isFinite(Number(b.cursor.at)) ? { at: Number(b.cursor.at), id: s(b.cursor.id, 100) } : null;
        // Unread is always complete (its tabs and tiles count it); All mail pages through the history.
        const counts = unreadOnly ? null : await store.tally(db, boxes, members);
        // One mailbox: its own status tags (lib/shared-groups.ts).
        const profile = boxes.length === 1 ? profileOf(boxes[0].name) : PLAIN_PROFILE, statusKeys = statusTags(profile);
        const statusIds = boxes.flatMap((x) => x.tags).filter((t) => statusKeys.includes(tagKey(t.name))).map((t) => t.id);
        // "No Status" view: emails (read and unread) carrying none of them.
        const noStatus = profile.views.includes('nolabel'), unlabeled = noStatus && b.unlabeled === true;
        const unlabeledCount = noStatus ? await store.countWithout(db, boxes, statusIds) : null;
        // A computed status (Shop's UNVERIFIED) excludes every explicit one, including OLD.
        // Older clients send only the status name. Explicit tag filters always use Zoho IDs.
        const computed = Boolean(profile.computed) && b.tagOnly !== true && tagKey(tag) === profile.computed;
        if (counts && profile.computed) counts.unset = await store.countWithout(db, boxes, statusIds);
        const named = (name: string) => boxes.flatMap((x) => x.tags).filter((t) => tagKey(t.name) === tagKey(name)).map((t) => t.id);
        // The web sends a property tag separately, so it narrows the chosen status instead of replacing it.
        const also = s(b.alsoTag, 200);
        if (counts && (tag || unlabeled)) counts.scoped = await store.tagCounts(db, boxes, unlabeled || computed ? statusIds : named(tag), unlabeled || computed);
        if (b.tallyOnly === true) return json({ tally: counts, unlabeled: unlabeledCount });
        const { rows, more } = await store.feed(db, {
          boxes, unreadOnly, text: s(b.q, 200).trim(), sender: s(f.sender, 200).trim(), junk: f.junk === true ? marketingRule(state.statusRules) : undefined, from: day(f.from), to: day(f.to, true), attachments: f.attachments === true, before: c, limit: unreadOnly ? 3000 : [100, 200, 500].includes(b.pageSize) ? Number(b.pageSize) : 50,
          ...(unreadOnly ? {} : { tags: tag && !computed ? named(tag) : undefined, alsoTags: also ? named(also) : undefined, withoutTags: unlabeled || computed ? statusIds : undefined, who: s(b.who, 320) || undefined, members })
        });
        const corrections = new Map<string,string>();
        if (rows.length && boxes.some(x => isShopBox(x.name))) {
          // An email corrected before its order number was recognised keeps that total.
          const keys = [...new Set(rows.flatMap(row => [receiptInfo(row).correctionKey, messageKey(row)]))];
          const overrides = await db.query<{scope_key:string;total:string}>(`SELECT DISTINCT ON (scope_key) scope_key,total
            FROM receipt_corrections WHERE scope_key = ANY($1::text[]) ORDER BY scope_key,id DESC`, [keys]);
          for (const row of overrides.rows) corrections.set(row.scope_key,row.total);
        }
        const names = new Map(boxes.map((x) => [`${x.accountId}|${x.address}`, x.name])), last = rows[rows.length - 1];
        // Receipts are read in Shop and the invoice mailboxes, utility bills where they are labelled by account number.
        const readHere = (m: store.FeedRow) => { const v = purchaseVendor(m.from, m.subject), reads = readsIn(state, names.get(`${m.accountId}|${m.address}`) ?? ''); return v === 'duke-energy' ? reads.bills : v === 'charlotte-water' ? reads.receipts || reads.bills : Boolean(v) && reads.receipts; };
        return json({
          messages: rows.map((m) => ({ ...m, manualTotal: corrections.size ? corrections.get(receiptInfo(m).correctionKey) ?? corrections.get(messageKey(m)) : undefined, supportedReceipt: readHere(m), box: names.get(`${m.accountId}|${m.address}`) || m.address })), next: more && last ? { at: last.at, id: last.id } : null, tally: counts, unlabeled: unlabeledCount,
          boxes: boxes.map((x) => ({ accountId: x.accountId, address: x.address, tags: x.tags, members: x.members, people: x.people })),
          waiting: first ? -1 : waiting, history: boxes.every((x) => x.walkedAt > 0), errors: [...visible.filter((a) => sharedSyncState().errors[a.id]).map((a) => `${a.email}: ${sharedSyncState().errors[a.id]}`), ...boxes.filter((x) => !x.syncedAt && x.error).map((x) => `${x.name}: ${x.error}`)],
          dayStart: Date.parse(rangeUtc([todayIn(tz)], tz).from)
        });
      }
      case 'list': return json(await withAccount(accountId, (st, a) => sharedMessages(st, a, address, b.unreadOnly === true, Number(b.start) || 0, Math.min(200, Math.max(1, Number(b.limit) || 50)))));
      case 'search': { const q = s(b.q, 200).trim(); if (q.length < 2) throw new Error('Type at least 2 characters.'); return json(await withAccount(accountId, (st, a) => searchShared(st, a, address, q, b.unreadOnly === true))); }
      case 'correctTotal':
      case 'getReport':
      case 'nextReport':
      case 'reportWritten': {
        if (!locals.user?.owner || !visible.some(a => a.id === accountId)) return json({error:'Owner access required.'},{status:403});
        const db = await sharedDb();
        const box = (await store.boxes(db,[accountId])).find(x => x.address === address && isShopBox(x.name));
        if (!box) throw new Error('Select a Shop mailbox.');
        if (op === 'getReport') {
          const result = await db.query('SELECT report_id,report FROM receipt_corrections WHERE account_id=$1 AND address=$2 AND report_id=$3',[accountId,address,s(b.reportId)]);
          return json({item:result.rows[0] ?? null},{headers:{'cache-control':'no-store'}});
        }
        if (op === 'nextReport') {
          const result = await db.query('SELECT report_id,report FROM receipt_corrections WHERE account_id=$1 AND address=$2 AND NOT exported ORDER BY id LIMIT 1',[accountId,address]);
          return json({item:result.rows[0] ?? null},{headers:{'cache-control':'no-store'}});
        }
        if (op === 'reportWritten') {
          await db.query('UPDATE receipt_corrections SET exported=true WHERE account_id=$1 AND address=$2 AND report_id=$3',[accountId,address,s(b.reportId)]);
          return json({ok:true});
        }
        if (typeof b.amount !== 'string' || !/^\d{1,9}(?:\.\d{1,2})?$/.test(b.amount)) throw new Error('Enter a valid dollar amount.');
        const total = Number(b.amount).toLocaleString('en-US',{style:'currency',currency:'USD'});
        const original = await store.message(db,accountId,address,id);
        if (!original) throw new Error('Message unavailable. Refresh and retry.');
        const source = {...original,accountId,address};
        const order = receiptInfo(source);
        if (order.correctionKey !== b.key) throw new Error('Order changed. Refresh before correcting the total.');
        // Reconstruct membership from stored mail, never from client-supplied email content.
        const rows = [source];
        if (order.number) {
          const result = await store.feed(db,{boxes:[box],text:order.number,limit:100});
          if (result.more) throw new Error('Too many order matches to report safely.');
          rows.push(...result.rows.filter(m => m.id !== id && receiptInfo(m).key === order.key));
        }
        const messages = await withAccount(accountId,async (state,account) => {
          const samples = [];
          for (const m of rows) {
            let body;
            try { body = await sharedBody(state,account,address,m.id,m); }
            catch { body = {html:'',text:'',note:'Body unavailable'}; }
            samples.push({id:m.id,subject:m.subject,from:m.from,to:m.to,at:m.at,summary:m.summary,parsed:m.purchase ?? null,body});
          }
          return samples;
        });
        const reportId = randomUUID();
        const missing = messages.filter(m => !m.body.html && !m.body.text).length;
        const report = JSON.stringify({version:1,reportId,created:new Date().toISOString(),address,sourceId:id,
          order:order.number || null,correctedTotal:total,messages},null,2);
        // One immutable record stores both the override and its pending export.
        await db.query('INSERT INTO receipt_corrections (account_id,address,scope_key,total,report_id,report) VALUES ($1,$2,$3,$4,$5,$6)',
          [accountId,address,order.correctionKey,total,reportId,report]);
        return json({total,missing,count:messages.length,reportId});
      }
      case 'parseReceipt': {
        if (!visible.some(a => a.id === accountId)) throw new Error('Account not found.');
        const box = (await store.boxes(await sharedDb(), [accountId])).find(x => x.address === address);
        const reads = box && readsIn(await readState(), box.name);
        if (!reads || !(reads.receipts || reads.bills)) throw new Error('Receipts and bills are not read in this mailbox.');
        return json({ purchase: await withAccount(accountId, (st, a) => parseSharedReceipt(st, a, address, id)) });
      }
      case 'mailboxDetails': {
        return json(await withAccount(accountId, async (st, a) => {
          const db = await sharedDb();
          const box = (await store.boxes(db, [accountId])).find(x => x.address === address);
          const message = await store.message(db, accountId, address, id);
          if (!box || !message) throw new Error('Message unavailable.');
          return parseMailbox(st, a, address, box.name, message, s(b.text, 100_000));
        }));
      }
      case 'body': {
        const stored = hasDatabase() ? await sharedDb().then((db) => store.message(db, accountId, address, id)).catch(() => null) : null;
        return json(await withAccount(accountId, (st, a) => sharedBody(st, a, address, id, stored)));
      }
      case 'read': await withAccount(accountId, (st, a) => setSharedRead(st, a, address, id, b.read !== false)); await noteShared(accountId, address, id, { unread: b.read === false }); return json({ ok: true });
      case 'hideCached': {
        if (!locals.user?.owner || !visible.some(a => a.id === accountId)) return json({ error: 'Owner access required.' }, { status: 403 });
        const db = await sharedDb();
        const result = await db.query(`UPDATE shared_messages SET gone = true, changed_at = $4::bigint
          WHERE account_id = $1 AND address = $2 AND message_id = $3`, [accountId, address, id, Date.now()]);
        if (!result.rowCount) throw new Error('Cached message unavailable. Refresh the mailbox.');
        return json({ ok: true });
      }
      case 'trash': await withAccount(accountId, (st, a) => trashShared(st, a, address, id)); await noteShared(accountId, address, id, { gone: true }); return json({ ok: true });
      // Tags and assignment. `people` = everyone Zoho names in this box's assigned/all views (Zoho has no member list).
      case 'tags': return json(await withAccount(accountId, async (st, a) => { const [tags, members] = await Promise.all([sharedTags(st, a, address), sharedMembers(st, a, address)]); const people = await sharedDirectory(st, a, address); return { tags, people, members }; }));
      // Just the mailbox's tags, live (a tag menu was opened); the stored list is updated with them.
      case 'tagList': {
        const tags = await withAccount(accountId, (st, a) => sharedTags(st, a, address));
        if (hasDatabase()) await sharedDb().then((db) => store.saveBox(db, accountId, address, { tags })).catch((e) => console.warn('[aados] tags not stored:', e instanceof Error ? e.message : e));
        return json({ tags });
      }
      // Newest messages of the view (up to 1000), for the member/tag filter rows and their counts.
      case 'facets': return json(await withAccount(accountId, (st, a) => sharedFacets(st, a, address, b.fresh === true)));
      case 'meta': {
        const m = await withAccount(accountId, (st, a) => sharedMeta(st, a, address, id));
        await noteShared(accountId, address, id, { tags: m.tags?.length ? m.tags : undefined, assignees: m.assignees?.length ? m.assignees : undefined }); // an empty answer is not proof of no tags
        return json(m);
      }
      case 'tag': {
        const tagIds = (Array.isArray(b.tagIds) ? b.tagIds : []).map((x: unknown) => s(x, 20)).filter((x: string) => /^\d+$/.test(x)).slice(0, 50);
        if (!tagIds.length) throw new Error('Pick a tag.');
        await withAccount(accountId, (st, a) => tagShared(st, a, address, id, tagIds, b.add !== false)); await noteShared(accountId, address, id, b.add !== false ? { addTags: tagIds } : { removeTags: tagIds }); return json({ ok: true });
      }
      case 'newTag': {
        const name = s(b.name, 200).trim(), color = /^#[0-9a-f]{6}$/i.test(s(b.color, 7)) ? s(b.color, 7) : '#3157de';
        if (!name) throw new Error('Name the tag.');
        // A tag made in Zoho since the last sync is used as it is, not created twice.
        const tag = await withAccount(accountId, async (st, a) => (await sharedTags(st, a, address).catch(() => [])).find((t) => tagKey(t.name) === tagKey(name)) ?? createSharedTag(st, a, address, name, color));
        if (hasDatabase()) await sharedDb().then(async (db) => { const x = (await store.boxes(db, [accountId])).find((v) => v.address === address); if (x) await store.saveBox(db, accountId, address, { tags: [...x.tags.filter((t) => t.id !== tag.id), tag] }); }).catch((e) => console.warn('[aados] new tag not stored:', e instanceof Error ? e.message : e));
        return json({ tag });
      }
      case 'assign': {
        const assigneeId = /^\d{1,19}$/.test(s(b.assigneeId, 19)) ? s(b.assigneeId, 19) : undefined;
        const email = s(b.assigneeEmail, 320).trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
        await withAccount(accountId, (st, a) => assignShared(st, a, address, id, { assigneeId, assigneeEmail: assigneeId ? undefined : email || undefined }));
        const known = email && hasDatabase() ? await sharedDb().then((db) => store.boxes(db, [accountId])).then((l) => l.find((x) => x.address === address)?.members.find((x) => x.email === email.toLowerCase())).catch(() => undefined) : undefined;
        await noteShared(accountId, address, id, { assignees: assigneeId ? [assigneeId] : email ? [known?.id || known?.email || '?'] : [] }); return json({ ok: true });
      }
      case 'residential': {
        return json(await withAccount(accountId, async (st, a) => {
          const box = (await sharedBoxes(st, a)).find((x) => x.address === address);
          if (!box || !['leads', 'invoice'].includes(box.name.trim().toLowerCase())) throw new Error('Shared mailbox not found.');
          const sender = s(b.sender, 320);
          const to = /@([\w-]+\.)*rent\.com$/i.test(sender)
            ? extractContact('', s(b.text, 100_000), sender).email || '' : sender;
          return { to, template: await residentialTemplateForAccount(st, a) };
        }));
      }
      case 'send': {
        if (!visible.find((a) => a.id === accountId)?.canSend) throw new Error('Allow changes for this Zoho account in Settings → Emails.');
        const to = s(b.to, 2000).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
        if (!to.length || to.some((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.replace(/^.*<([^>]+)>$/, '$1')))) throw new Error('Add a valid recipient.');
        await withAccount(accountId, async (st, a) => {
          if (!(await sharedBoxes(st, a)).some((box) => box.address === address)) throw new Error('Shared mailbox not found.');
          // From: the shared mailbox itself (default) or the member's own Zoho address.
          const from = s(b.from, 320).trim().toLowerCase() || address;
          if (from !== address && from !== a.email.toLowerCase()) throw new Error('Send from the mailbox or your own address.');
          await sendZoho(st, a, { from, to, cc: [], bcc: [], subject: s(b.subject, 500), text: s(b.text, 100_000) });
        });
        return json({ ok: true });
      }
    }
    return json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Zoho request failed.';
    if (op === 'trash' && locals.user?.owner && hasDatabase() && e instanceof ZohoResponseError &&
        e.status === 400 && /\bINVALID_INPUT\b/i.test(msg)) {
      return json({ error: msg, canHideCached: true }, { status: 400 });
    }
    return json({ error: /scope|INVALID_OAUTH|permission/i.test(msg) ? `${msg} — Zoho may need an extra permission for shared mailboxes; reconnect the account with “Allow changes”.` : msg }, { status: 400 });
  }
};
