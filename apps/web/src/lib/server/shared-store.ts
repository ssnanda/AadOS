// Stored copy of the Zoho shared mailboxes (PostgreSQL, migration 20261202000001). Pages read this; shared-sync.ts keeps
// it current; changes made in AadOS are written here as soon as Zoho accepted them.
import type pg from 'pg';
import type { PurchaseDetails } from './shared-purchase-parser';
import type { SubjectRule } from '$lib/shared-groups';

type Db = Pick<pg.Pool, 'query'>;
export type StoredMessage = { id: string; subject: string; from: string; to: string; summary: string; at: number; unread: boolean; attachments: boolean; tags: string[]; assignees: string[]; threadCount: number; purchase?: PurchaseDetails };
export type StoredTag = { id: string; name: string; color: string };
export type StoredMember = { id: string; name: string; email: string };
export type StoredBox = {
  accountId: string; address: string; name: string; tags: StoredTag[]; members: StoredMember[]; people: Record<string, string>;
  total: number; unread: number; listedAt: number; syncedAt: number; tagsAt: number; walkStart: number | null; walkBegan: number; walkedAt: number; error: string;
  /** Unread emails in the stored copy (what the pages show; `unread` is Zoho's count at the last sync). */
  waiting: number;
};
// Zoho's lists lag a little behind a change: for this long after one, sync data does not override it.
const GRACE = 60_000, DAY = 86_400_000;
const clean = (v: string) => v.replaceAll('\u0000', '');

export async function boxes(db: Db, accountIds: string[]): Promise<StoredBox[]> {
  const r = await db.query(`SELECT b.*, (SELECT count(*) FROM shared_messages m WHERE m.account_id = b.account_id AND m.address = b.address AND m.unread AND NOT m.gone)::int AS waiting
    FROM shared_boxes b WHERE b.account_id = ANY($1::text[]) ORDER BY lower(b.name), b.address`, [accountIds]);
  const list: StoredBox[] = r.rows.map((b) => ({
    accountId: b.account_id, address: b.address, name: b.name, tags: b.tags, members: b.members, people: b.people, total: b.total, unread: b.unread, listedAt: Number(b.listed_at), syncedAt: Number(b.synced_at),
    tagsAt: Number(b.tags_at), walkStart: b.walk_start, walkBegan: Number(b.walk_began), walkedAt: Number(b.walked_at), error: b.error, waiting: b.waiting
  }));
  // A mailbox Zoho stopped listing disappears after a day (one failed lookup doesn't hide it).
  const latest = new Map<string, number>();
  for (const b of list) latest.set(b.accountId, Math.max(latest.get(b.accountId) || 0, b.listedAt));
  return list.filter((b) => b.listedAt > latest.get(b.accountId)! - DAY);
}

export async function listBoxes(db: Db, accountId: string, found: { address: string; name: string }[], now: number) {
  await db.query(`INSERT INTO shared_boxes (account_id, address, name, listed_at) SELECT $1, x.address, x.name, $3::bigint FROM jsonb_to_recordset($2::jsonb) AS x(address text, name text)
    ON CONFLICT (account_id, address) DO UPDATE SET name = excluded.name, listed_at = excluded.listed_at`, [accountId, JSON.stringify(found.map((b) => ({ address: b.address, name: b.name }))), now]);
}

const COLUMNS: Record<string, string> = { tags: 'tags', members: 'members', people: 'people', total: 'total', unread: 'unread', syncedAt: 'synced_at', tagsAt: 'tags_at', walkStart: 'walk_start', walkBegan: 'walk_began', walkedAt: 'walked_at', error: 'error' };
export async function saveBox(db: Db, accountId: string, address: string, change: Partial<StoredBox>) {
  const keys = Object.keys(change).filter((k) => COLUMNS[k]);
  if (!keys.length) return;
  const json = new Set(['tags', 'members', 'people']);
  await db.query(`UPDATE shared_boxes SET ${keys.map((k, i) => `${COLUMNS[k]} = $${i + 3}${json.has(k) ? '::jsonb' : ''}`).join(', ')} WHERE account_id = $1 AND address = $2`,
    [accountId, address, ...keys.map((k) => { const v = (change as Record<string, unknown>)[k]; return json.has(k) ? JSON.stringify(v) : v; })]);
}

/** Add or refresh emails read from Zoho at `readAt`. Tags and assignees of known emails are left alone (applyLabels owns
 *  them). Returns how many are new. */
export async function saveMessages(db: Db, accountId: string, address: string, list: StoredMessage[], readAt: number): Promise<number> {
  const rows = [...new Map(list.filter((m) => m.id).map((m) => [m.id, { id: m.id, at: Math.round(m.at) || 0, unread: m.unread, subject: clean(m.subject), sender: clean(m.from), recipients: clean(m.to), summary: clean(m.summary), attachments: m.attachments, threads: Math.round(m.threadCount) || 0, tags: m.tags, assignees: m.assignees }])).values()];
  if (!rows.length) return 0;
  const r = await db.query(`INSERT INTO shared_messages AS m (account_id, address, message_id, received_at, unread, subject, sender, recipients, summary, attachments, threads, tags, assignees, seen_at)
    SELECT $1, $2, x.id, x.at, x.unread, x.subject, x.sender, x.recipients, x.summary, x.attachments, x.threads, x.tags, x.assignees, $4::bigint
    FROM jsonb_to_recordset($3::jsonb) AS x(id text, at bigint, unread boolean, subject text, sender text, recipients text, summary text, attachments boolean, threads int, tags text[], assignees text[])
    ON CONFLICT (account_id, address, message_id) DO UPDATE SET
      unread = CASE WHEN m.changed_at + ${GRACE} < $4::bigint THEN excluded.unread ELSE m.unread END,
      -- Preserve confirmed trash until a full mailbox walk prunes the absent row.
      received_at = excluded.received_at, subject = excluded.subject, sender = excluded.sender, recipients = excluded.recipients, summary = excluded.summary,
      attachments = excluded.attachments, threads = excluded.threads, seen_at = greatest(m.seen_at, excluded.seen_at)
    RETURNING (xmax = 0) AS inserted`, [accountId, address, JSON.stringify(rows), readAt]);
  return r.rows.filter((x) => x.inserted).length;
}

/** `ids` is the mailbox's complete unread list: every other stored email has been read. */
export async function markOthersRead(db: Db, accountId: string, address: string, ids: string[], readAt: number) {
  await db.query(`UPDATE shared_messages SET unread = false WHERE account_id = $1 AND address = $2 AND unread AND NOT (message_id = ANY($3::text[])) AND changed_at + ${GRACE} < $4::bigint`, [accountId, address, ids, readAt]);
}

/** Set every stored email's tags (and assignees, when `who` is known) to exactly what Zoho's per-tag lists say. */
export async function applyLabels(db: Db, accountId: string, address: string, list: { id: string; tags: string[]; who: string[] }[], who: boolean, readAt: number) {
  await db.query(`UPDATE shared_messages m SET
      tags = coalesce(x.tags, '{}'::text[]),
      assignees = CASE WHEN NOT $5::boolean THEN m.assignees WHEN x.who = ARRAY['?'] AND cardinality(m.assignees) > 0 THEN m.assignees ELSE coalesce(x.who, '{}'::text[]) END,
      seen_at = CASE WHEN x.id IS NULL THEN m.seen_at ELSE greatest(m.seen_at, $4::bigint) END
    FROM shared_messages k LEFT JOIN jsonb_to_recordset($3::jsonb) AS x(id text, tags text[], who text[]) ON x.id = k.message_id
    WHERE k.account_id = $1 AND k.address = $2 AND m.account_id = k.account_id AND m.address = k.address AND m.message_id = k.message_id
      AND m.changed_at + ${GRACE} < $4::bigint AND (x.id IS NOT NULL OR cardinality(m.tags) > 0 OR cardinality(m.assignees) > 0)`, [accountId, address, JSON.stringify(list), readAt, who]);
}

/** Count active rows for comparison with Zoho’s all-mail view. */
export async function cachedCount(db: Db, accountId: string, address: string): Promise<number> {
  const result = await db.query('SELECT count(*)::int AS n FROM shared_messages WHERE account_id = $1 AND address = $2 AND NOT gone', [accountId, address]);
  return result.rows[0].n;
}

/** Only a complete all-mail snapshot can establish absence. Preserve concurrent updates. */
export async function reconcileMessages(db: Db, accountId: string, address: string, ids: Set<string>, total: number, start: number): Promise<number> {
  if (ids.size !== total) return 0;
  const r = await db.query(`UPDATE shared_messages SET gone = true, changed_at = $4::bigint
    WHERE account_id = $1 AND address = $2 AND NOT gone AND seen_at <= $4::bigint AND changed_at < $4::bigint
      AND NOT (message_id = ANY($3::text[]))`, [accountId, address, [...ids], start]);
  return r.rowCount ?? 0;
}

/** A full history walk finished: drop stored emails Zoho no longer returned. */
export async function dropUnseen(db: Db, accountId: string, address: string, since: number) {
  await db.query('DELETE FROM shared_messages WHERE account_id = $1 AND address = $2 AND seen_at < $3::bigint', [accountId, address, since]);
}
/** Accounts removed from AadOS take their stored copy with them. */
export async function keepAccounts(db: Db, accountIds: string[]) {
  for (const t of ['shared_messages', 'shared_boxes']) await db.query(`DELETE FROM ${t} WHERE NOT (account_id = ANY($1::text[]))`, [accountIds]);
}

export type Change = { unread?: boolean; gone?: boolean; addTags?: string[]; removeTags?: string[]; tags?: string[]; assignees?: string[] };
/** A change made in AadOS (or re-read for one opened email). */
export async function changeMessage(db: Db, accountId: string, address: string, id: string, c: Change, now = Date.now()) {
  const set: string[] = [], args: unknown[] = [accountId, address, id, now];
  const put = (v: unknown) => `$${args.push(v)}`;
  if (c.unread !== undefined) set.push(`unread = ${put(c.unread)}`);
  if (c.gone !== undefined) set.push(`gone = ${put(c.gone)}`);
  if (c.tags) set.push(`tags = ${put(c.tags)}::text[]`);
  else if (c.addTags) set.push(`tags = ARRAY(SELECT DISTINCT unnest(tags || ${put(c.addTags)}::text[]))`);
  else if (c.removeTags) set.push(`tags = ARRAY(SELECT t FROM unnest(tags) t WHERE NOT (t = ANY(${put(c.removeTags)}::text[])))`);
  if (c.assignees) set.push(`assignees = ${put(c.assignees)}::text[]`);
  if (set.length) await db.query(`UPDATE shared_messages SET ${set.join(', ')}, changed_at = $4::bigint WHERE account_id = $1 AND address = $2 AND message_id = $3`, args);
}

export type FeedQuery = {
  boxes: { accountId: string; address: string }[]; unreadOnly?: boolean; text?: string; sender?: string; /** Shop's marketing rule. */ junk?: SubjectRule; from?: number; to?: number; attachments?: boolean;
  /** Tag IDs (any of them); who = member ID, 'none' = unassigned, '?' = assigned to nobody in `members`. */
  tags?: string[]; withoutTags?: string[];
  /** A second tag the email must also carry: a property tag on top of a status. */
  alsoTags?: string[]; who?: string; members?: string[]; before?: { at: number; id: string } | null; limit: number;
};
export type FeedRow = StoredMessage & { accountId: string; address: string };
const SCOPE = '(m.account_id, m.address) IN (SELECT * FROM unnest($1::text[], $2::text[])) AND NOT m.gone';
function storedPurchase(p?: PurchaseDetails | null) {
  if (!p) return undefined;
  if (p.vendor !== 'Home Depot' || !/\bLocation\b/i.test(p.propertyAddress)) return p;
  const po = /\bLocation\b/i.test(p.po) ? '' : p.po;
  return { ...p, po, propertyAddress: po, outcome: p.outcome === 'failed' ? 'failed' as const : 'missing' as const };
}
const storedMessage = (m: Record<string, any>): StoredMessage => ({
  id: m.message_id, subject: m.subject, from: m.sender, to: m.recipients, summary: m.summary,
  at: Number(m.received_at), unread: m.unread, attachments: m.attachments, tags: m.tags,
  assignees: m.assignees, threadCount: m.threads, purchase: storedPurchase(m.purchase_details)
});

/** One message's stored list metadata, used when its body is opened after the server's in-memory cache was cleared. */
export async function message(db: Db, accountId: string, address: string, id: string): Promise<StoredMessage | null> {
  const r = await db.query(`SELECT * FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND message_id = $3 AND NOT gone`, [accountId, address, id]);
  return r.rows[0] ? storedMessage(r.rows[0]) : null;
}

export type Window = { from: number; to: number };
const WATER = "lower(sender) LIKE '%customercare@ci.charlotte.nc.us%'";
const VENDOR = `(${WATER} OR lower(sender) ~ 'lowe.?s|homedepot|flooranddecor|floor ?(&|and) ?d[eé]cor' OR lower(subject) ~ 'lowe.?s|home depot|floor ?(&|and) ?d[eé]cor')`;
const DUKE = "(lower(sender) ~ 'duke[ -]?energy' OR lower(subject) ~ 'duke[ -]?energy')";
/** What is read in a mailbox. `receipts`: store receipts and Charlotte Water (Shop and the invoice mailboxes). `bills`: utility
 *  bills, because the owner has them labelled by account number there. */
export type Reads = { receipts: boolean; bills: boolean; /** Bills from this time on, also from before the receipts' window. */ billsFrom?: number };
const vendorSql = (r: Reads) => `(${[r.receipts ? VENDOR : '', r.bills ? `${WATER} OR ${DUKE}` : ''].filter(Boolean).join(' OR ') || 'false'})`;
/** Receipts are read for the window only; bills that Parsing Logic labels, from the year chosen there. */
const readable = (r: Reads, from: number, to: number) => `received_at < $${to} AND (received_at >= $${from}${r.bills ? ` OR (received_at >= ${Math.trunc(r.billsFrom ?? 0)} AND (${WATER} OR ${DUKE}))` : ''})`;
// Vendor mail includes promotions. Keep attachments and receipt-like subjects eligible.
const missingDetails = (promo: number, receipt: number) => `(attachments OR subject !~* $${promo} OR subject ~* $${receipt}) AND (purchase_details->>'outcome' = 'missing' OR
  (attachments AND purchase_details->>'vendor' = 'Home Depot' AND
   coalesce(purchase_details->>'outcome','') NOT IN ('failed','skipped') AND
   (purchase_details->>'propertyAddress' ~* '\\mLocation\\M' OR
    (subject ILIKE '%receipt%' AND coalesce(purchase_details->>'po','') = ''))) OR
  (purchase_parsed_at > 0 AND purchase_details->>'outcome' IS NULL AND
   coalesce(purchase_details->>'total','') = '' AND coalesce(purchase_details->>'po','') = '' AND
   coalesce(purchase_details->>'propertyAddress','') = ''))`;
/** A status's subject rule ($4, $5). Replies and forwards never match. */
const MATCHES = `(subject ~* $4 AND subject !~* $5 AND subject !~* '^\\s*(re|fwd?)\\s*:')`;
export async function backlog(db: Db, accountId: string, address: string, statusIds: string[], range: Window, reads: Reads, marketing: SubjectRule) {
  const vendor = vendorSql(reads), r = await db.query(`SELECT
    count(*) FILTER (WHERE ${vendor})::int AS receipts,
    count(*) FILTER (WHERE ${vendor} AND purchase_parsed_at > 0)::int AS attempted,
    count(*) FILTER (WHERE ${vendor} AND purchase_parsed_at > 0 AND purchase_details->>'outcome' = 'failed')::int AS failures,
    count(*) FILTER (WHERE ${vendor} AND (${missingDetails(4, 5)}))::int AS missing,
    count(*) FILTER (WHERE received_at >= $6 AND ${MATCHES})::int AS promos,
    count(*) FILTER (WHERE received_at >= $6 AND ${MATCHES} AND (status_seen OR tags && $3::text[]))::int AS handled
    FROM shared_messages WHERE account_id=$1 AND address=$2 AND NOT gone AND ${readable(reads, 6, 7)}`,
    [accountId,address,statusIds,marketing.has,marketing.not,range.from,range.to]);
  return r.rows[0];
}

/** Emails that never had a status and whose subject matches a status's rule, newest first. */
export async function subjectCandidates(db: Db, accountId: string, address: string, statusIds: string[], rule: SubjectRule, limit: number | null, range?: Window | null) {
  const result = await db.query<{ id: string }>(`SELECT message_id AS id FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND NOT gone AND NOT status_seen AND NOT (tags && $3::text[])
      AND ${MATCHES} AND received_at >= $6 AND received_at < $7
    ORDER BY received_at DESC LIMIT $8`, [accountId, address, statusIds, rule.has, rule.not, range?.from ?? 0, range?.to ?? Number.MAX_SAFE_INTEGER, limit]);
  return result.rows;
}
/** Bills with account numbers, and emails whose subject or customer matches `names` (namesSql), newest first. `labelled`: community tags this job put on them before (one taken off by hand
 *  stays off). */
export async function accountBills(db: Db, accountId: string, address: string, names = '', from = 0): Promise<{ id: string; tags: string[]; subject: string; customer: string; account: string; accounts: string[]; labelled: string[] }[]> {
  const r = await db.query(`SELECT message_id AS id, tags, subject, purchase_details->'bill'->>'customer' AS customer, purchase_details->'bill'->>'account' AS account, purchase_details->'bill'->'accounts' AS accounts, purchase_details->'labelled' AS labelled FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND NOT gone AND received_at >= $4 AND (coalesce(purchase_details->'bill'->>'account', '') <> '' OR purchase_details->'bill'->'accounts' IS NOT NULL
      OR ($3 <> '' AND concat_ws(' ', subject, purchase_details->'bill'->>'customer') ~* $3))
    ORDER BY received_at DESC`, [accountId, address, names, from]);
  return r.rows.map((x) => ({ id: x.id, tags: x.tags, subject: x.subject, customer: x.customer ?? '', account: x.account ?? '', accounts: (x.accounts ?? []).map((a: { number: string }) => a.number), labelled: x.labelled ? [x.labelled].flat() : [] }));
}
export async function markLabelled(db: Db, accountId: string, address: string, id: string, tags: string[]) {
  await db.query(`UPDATE shared_messages SET purchase_details = purchase_details || jsonb_build_object('labelled', $4::jsonb) WHERE account_id = $1 AND address = $2 AND message_id = $3`, [accountId, address, id, JSON.stringify(tags)]);
}
/** Utility bills from a time on, and how many of them were read. */
export async function billProgress(db: Db, accountId: string, address: string, from: number): Promise<{ total: number; done: number }> {
  const r = await db.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE purchase_parsed_at > 0)::int AS done FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND NOT gone AND received_at >= $3 AND (${WATER} OR ${DUKE})`, [accountId, address, from]);
  return r.rows[0];
}
/** The account list changed: Duke Energy emails read without finding an account number are read again. */
export async function rereadBills(db: Db, accountId: string, address: string) {
  await db.query(`UPDATE shared_messages SET purchase_parsed_at = 0 WHERE account_id = $1 AND address = $2 AND NOT gone AND purchase_parsed_at > 0 AND ${DUKE} AND coalesce(purchase_details->'bill'->>'account', '') = '' AND purchase_details->'bill'->'accounts' IS NULL`, [accountId, address]);
}
/** Remember which emails have had a status, so one taken off by hand is not put back by the next run. */
export async function markStatusSeen(db: Db, accountId: string, address: string, statusIds: string[]) {
  await db.query(`UPDATE shared_messages SET status_seen = true
    WHERE account_id = $1 AND address = $2 AND NOT status_seen AND tags && $3::text[]`, [accountId, address, statusIds]);
}
const like = (v: string) => `%${v.replace(/[\\%_]/g, '\\$&')}%`;

/** Newest first; `more` = the limit cut the list. */
export async function feed(db: Db, q: FeedQuery): Promise<{ rows: FeedRow[]; more: boolean }> {
  const where = [SCOPE], args: unknown[] = [q.boxes.map((b) => b.accountId), q.boxes.map((b) => b.address)];
  const put = (v: unknown) => `$${args.push(v)}`;
  if (q.unreadOnly) where.push('m.unread');
  for (const w of (q.text || '').split(/\s+/).filter(Boolean).slice(0, 12)) where.push(`concat_ws(' ', m.subject, m.sender, m.recipients, m.summary, m.purchase_details::text) ILIKE ${put(like(w))}`);
  if (q.sender) where.push(`m.sender ILIKE ${put(like(q.sender))}`);
  if (q.junk) where.push(`m.subject ~* ${put(q.junk.has)} AND m.subject !~* ${put(q.junk.not)}`);
  if (q.from) where.push(`m.received_at >= ${put(q.from)}::bigint`);
  if (q.to) where.push(`m.received_at < ${put(q.to)}::bigint`);
  if (q.attachments) where.push('m.attachments');
  if (q.tags) where.push(`m.tags && ${put(q.tags)}::text[]`);
  if (q.alsoTags) where.push(`m.tags && ${put(q.alsoTags)}::text[]`);
  if (q.withoutTags) where.push(`NOT (m.tags && ${put(q.withoutTags)}::text[])`);
  if (q.who === 'none') where.push('cardinality(m.assignees) = 0');
  else if (q.who === '?') where.push(`cardinality(m.assignees) > 0 AND NOT (m.assignees && ${put(q.members || [])}::text[])`);
  else if (q.who) where.push(`${put(q.who)}::text = ANY(m.assignees)`);
  if (q.before) where.push(`(m.received_at, m.message_id) < (${put(q.before.at)}::bigint, ${put(q.before.id)}::text)`);
  const r = await db.query(`SELECT m.* FROM shared_messages m WHERE ${where.join(' AND ')} ORDER BY m.received_at DESC, m.message_id DESC LIMIT ${put(q.limit + 1)}::int`, args);
  const rows = r.rows.slice(0, q.limit).map((m) => ({ ...storedMessage(m), accountId: m.account_id, address: m.address }));
  return { rows, more: r.rows.length > q.limit };
}

/** Same stored scope as Shop's UNVERIFIED tile, independent of previous parse attempts. */
export async function unverifiedReceipts(db: Db, accountId: string, address: string, statusIds: string[]) {
  const result = await db.query<{ message_id: string }>(`SELECT message_id FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND NOT gone AND NOT (tags && $3::text[])
    ORDER BY received_at DESC, message_id DESC`, [accountId, address, statusIds]);
  return result.rows.map(row => row.message_id);
}

// Emails an older parser stored without details, read once more: Lowe's receipts without a real total (parser 1) and Duke
// Energy bills without an account (consolidated statements, current parser).
const OUTDATED = `((${DUKE} AND coalesce(purchase_details->'bill'->>'account', '') = '' AND purchase_details->'bill'->'accounts' IS NULL
  AND coalesce((purchase_details->>'parser')::int, 0) < $6::int) OR (lower(sender) LIKE '%lowes.com%' AND subject ILIKE '%receipt%' AND coalesce(purchase_details->>'total','') IN ('','$0.00')
  AND coalesce((purchase_details->>'parser')::int, 0) < 1))`;
export type PurchaseCandidate = { id: string; subject: string; from: string; attachments: boolean };
export async function purchaseCandidates(db: Db, accountId: string, address: string, range: Window, limit: number, reads: Reads, marketing: SubjectRule, retry?: 'failed' | 'missing', parser = 0): Promise<PurchaseCandidate[]> {
  const r = await db.query(`SELECT message_id, subject, sender, attachments FROM shared_messages
    WHERE account_id = $1 AND address = $2 AND NOT gone
      AND ${retry === 'missing' ? missingDetails(6, 7) : retry ? "purchase_details->>'outcome' = 'failed'" : `(purchase_parsed_at = 0 OR ${OUTDATED})`} AND ${readable(reads, 4, 5)}
      AND ${vendorSql(reads)}
    ORDER BY purchase_parsed_at ASC, received_at DESC LIMIT $3::int`, [accountId, address, limit, range.from, range.to, ...(retry === 'missing' ? [marketing.has, marketing.not] : retry ? [] : [parser])]);
  return r.rows.map((m) => ({ id: m.message_id, subject: m.subject, from: m.sender, attachments: m.attachments }));
}

export async function savePurchase(db: Db, accountId: string, address: string, id: string, purchase: PurchaseDetails, parsedAt = Date.now()) {
  await db.query(`UPDATE shared_messages SET purchase_details = $4::jsonb || CASE WHEN purchase_details ? 'labelled' THEN jsonb_build_object('labelled', purchase_details->'labelled') ELSE '{}'::jsonb END, purchase_parsed_at = $5::bigint
    WHERE account_id = $1 AND address = $2 AND message_id = $3`, [accountId, address, id, JSON.stringify(purchase), parsedAt]);
}

/** Read emails per mailbox that carry one of its red status tags (`ids`): with its unread ones, what needs attention. */
export async function redCounts(db: Db, list: { accountId: string; address: string; ids: string[] }[]): Promise<Map<string, number>> {
  const rows = list.filter((x) => x.ids.length);
  if (!rows.length) return new Map();
  const r = await db.query(`SELECT x.account_id, x.address, count(m.message_id)::int AS n
    FROM jsonb_to_recordset($1::jsonb) AS x(account_id text, address text, ids text[])
    JOIN shared_messages m ON m.account_id = x.account_id AND m.address = x.address AND NOT m.gone AND NOT m.unread AND m.tags && x.ids
    GROUP BY x.account_id, x.address`, [JSON.stringify(rows.map((x) => ({ account_id: x.accountId, address: x.address, ids: x.ids })))]);
  return new Map(r.rows.map((x) => [`${x.account_id}|${x.address}`, x.n]));
}

/** Emails stored for these mailboxes that carry none of [tagIds] (read and unread). */
export async function countWithout(db: Db, scope: FeedQuery['boxes'], tagIds: string[]): Promise<number> {
  const r = await db.query(`SELECT count(*)::int AS n FROM shared_messages m WHERE ${SCOPE} AND NOT (m.tags && $3::text[])`, [scope.map((b) => b.accountId), scope.map((b) => b.address), tagIds]);
  return r.rows[0]?.n ?? 0;
}

/** `unset`: Shop emails with neither VERIFIED nor JUNK (set by the feed API). */
export type Tally = { tag: Record<string, number>; who: Record<string, number>; none: number; rest: number; unset?: number; scoped?: Record<string, number> };
/** Emails per tag ID among those with (or without) the given status tags, for the tag list beside a chosen status. */
export async function tagCounts(db: Db, scope: FeedQuery['boxes'], statusIds: string[], without: boolean): Promise<Record<string, number>> {
  const r = await db.query(`SELECT t AS id, count(*)::int AS n FROM shared_messages m, unnest(m.tags) t
    WHERE ${SCOPE} AND (m.tags && $3::text[]) <> $4::boolean GROUP BY t`, [scope.map((b) => b.accountId), scope.map((b) => b.address), statusIds, without]);
  return Object.fromEntries(r.rows.map((x) => [x.id, x.n]));
}
/** Emails per tag ID and per assignee over everything stored for these mailboxes. */
export async function tally(db: Db, scope: FeedQuery['boxes'], members: string[]): Promise<Tally> {
  const r = await db.query(`WITH s AS (SELECT m.tags, m.assignees FROM shared_messages m WHERE ${SCOPE})
    SELECT 'tag' AS k, t AS id, count(*)::int AS n FROM s, unnest(s.tags) t GROUP BY t
    UNION ALL SELECT 'who', w, count(*)::int FROM s, unnest(s.assignees) w GROUP BY w
    UNION ALL SELECT 'none', '', count(*)::int FROM s WHERE cardinality(assignees) = 0
    UNION ALL SELECT 'rest', '', count(*)::int FROM s WHERE cardinality(assignees) > 0 AND NOT (assignees && $3::text[])`, [scope.map((b) => b.accountId), scope.map((b) => b.address), members]);
  const out: Tally = { tag: {}, who: {}, none: 0, rest: 0 };
  for (const x of r.rows) { if (x.k === 'tag' || x.k === 'who') out[x.k as 'tag' | 'who'][x.id] = x.n; else out[x.k as 'none' | 'rest'] = x.n; }
  return out;
}
