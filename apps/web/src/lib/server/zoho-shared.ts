// Zoho Shared Mailboxes (e.g. hoa@, leads@), ported from the Toolbox. Read live, never stored.
// - Discovery: there is no list endpoint. Candidates are the account's group send-as identities (/api/accounts →
//   sendMailDetails with mode "group", grouped by display name since one box has several aliases), the organization's
//   groups (a box this login can read but not send as — e.g. shop@ — is only there) and addresses the owner added in
//   Settings (AadOSState.sharedExtra). Each is probed with GET /api/v2/sharedmailbox/{address}/counts; only HTTP 200
//   ones are real boxes the user can read. Full discovery every 30 minutes; in between `fresh` re-probes the known boxes.
// - Messages: /api/v2/sharedmailbox/{address}/messages/{all|unread}; fields are nested, so they are looked up by key.
// - Body: V2 "Get a message" returns the shared message directly. Fallback for older Zoho responses: request explicit
//   content fields, then try the member's own delivered copy (v1 search by subject + nearest time).
import type { AadOSState, MailAccount } from './aados-store';
import { fetchZohoAttachment, listZohoAttachments, zohoBytes, zohoRequest, ZohoResponseError } from './zoho';

type Raw = Record<string, any>;
export type SharedBox = { address: string; name: string; total: number; unread: number };
export type SharedMessage = { id: string; subject: string; from: string; to: string; summary: string; at: number; unread: boolean; attachments: boolean; tags: string[]; assignees: string[]; threadCount: number };

function deepFind(root: unknown, key: string): unknown {
  const queue: unknown[] = [root];
  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const d = node as Raw;
    if (d[key] !== undefined && d[key] !== null) return d[key];
    for (const v of Object.values(d)) if (v && typeof v === 'object' && !Array.isArray(v)) queue.push(v);
  }
  return undefined;
}
const deepStr = (root: unknown, keys: string[]) => { for (const k of keys) { const v = deepFind(root, k); if (typeof v === 'string' && v) return v; if (typeof v === 'number') return String(v); } return ''; };
const entities = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const time = (v: unknown) => { const n = Number(v); if (Number.isFinite(n) && n > 0) return n > 1e11 ? n : n * 1000; const t = Date.parse(String(v || '')); return Number.isNaN(t) ? 0 : t; };
const bool = (v: unknown) => v === true || v === 1 || v === 'true' || v === '1';

declare global { var __aadosSharedBoxes: Map<string, { at: number; boxes: SharedBox[] }> | undefined; var __aadosSharedMsgs: Map<string, SharedMessage> | undefined; }
const msgCache = () => (globalThis.__aadosSharedMsgs ??= new Map());

/** Shared mailboxes this Zoho account can read (cached 10 minutes; `fresh` re-probes the known boxes for live unread
 *  counts; every 30 minutes, or when the owner's added addresses change, every candidate is probed again). */
declare global { var __aadosSharedFound: Map<string, { at: number; extra: string; boxes: { address: string; name: string }[] }> | undefined; }
/** Zoho's own count of a mailbox's emails now; null when it gives none. */
export async function sharedTotal(state: AadOSState, account: MailAccount, address: string): Promise<number | null> {
  const total = String((await zohoRequest(state, account, 'GET', `/v2/sharedmailbox/${encodeURIComponent(address)}/counts`)).data?.total);
  return /^\d+$/.test(total) ? Number(total) : null;
}
export async function sharedBoxes(state: AadOSState, account: MailAccount, fresh = false): Promise<SharedBox[]> {
  const cache = (globalThis.__aadosSharedBoxes ??= new Map());
  const hit = cache.get(account.id);
  if (!fresh && hit && Date.now() - hit.at < 600_000) return hit.boxes;
  const extra = (state.sharedExtra ?? []).map((x) => x.toLowerCase()).sort().join(',');
  const found = (globalThis.__aadosSharedFound ??= new Map()), known = found.get(account.id);
  const probe = async (address: string, name: string): Promise<SharedBox | null> => {
    try {
      const c = (await zohoRequest(state, account, 'GET', `/v2/sharedmailbox/${encodeURIComponent(address)}/counts`)).data || {};
      // An absent count must never authorize pruning an entire mailbox.
      if (!/^\d+$/.test(String(c.total))) return null;
      return { address, name, total: Number(c.total), unread: Number(c.unread || 0) };
    } catch { return null; } // not a shared mailbox (or no access)
  };
  let boxes: SharedBox[];
  if (known && known.extra === extra && Date.now() - known.at < 1_800_000) {
    boxes = (await Promise.all(known.boxes.map((k: { address: string; name: string }) => probe(k.address, k.name)))).filter((x): x is SharedBox => !!x);
  } else {
    // Candidate addresses per display name (one box has several aliases: the first that answers is the box).
    const byName = new Map<string, string[]>(), seen = new Set<string>();
    const add = (name: string, address: string) => {
      address = address.toLowerCase().trim();
      if (!/^[^@\s]+@[^@\s]+$/.test(address) || seen.has(address)) return;
      seen.add(address);
      const list = byName.get(name) || []; list.push(address); byName.set(name, list);
    };
    const accounts = await zohoRequest(state, account, 'GET', '/accounts');
    const me = (Array.isArray(accounts.data) ? accounts.data : []).find((a: Raw) => String(a.accountId) === account.remoteId) || accounts.data?.[0] || {};
    for (const e of Array.isArray(me.sendMailDetails) ? me.sendMailDetails : []) {
      if (e?.mode === 'group' && e.fromAddress) add(String(e.displayName || e.fromAddress), String(e.fromAddress));
    }
    const org = await orgGroups(state, account).catch(() => null);
    for (const g of org?.groups ?? []) {
      const address = String(g?.emailId ?? g?.mailGroupEmailId ?? g?.groupEmailId ?? '');
      if (address) add(String(g?.name ?? g?.groupName ?? g?.mailGroupName ?? g?.displayName ?? address.split('@')[0]), address);
    }
    for (const address of state.sharedExtra ?? []) add(address.split('@')[0], address);
    boxes = (await Promise.all([...byName].map(async ([name, addresses]) => {
      for (const address of addresses) { const box = await probe(address, name); if (box) return box; }
      return null;
    }))).filter((x): x is SharedBox => !!x);
    // Two display names for one real box (send-as vs group name): keep the first.
    const byAddress = new Set<string>();
    boxes = boxes.filter((x) => !byAddress.has(x.address) && byAddress.add(x.address));
    found.set(account.id, { at: Date.now(), extra, boxes: boxes.map(({ address, name }) => ({ address, name })) });
  }
  boxes.sort((a, b) => a.name.localeCompare(b.name));
  cache.set(account.id, { at: Date.now(), boxes });
  return boxes;
}

// Assignees: messages[].ownership.assigneeList holds user IDs, data.userInfo maps ID → name (documented). Zoho has no
// member list for a shared mailbox, so every name seen in a list is remembered per box and offered in the Assign menu.
declare global { var __aadosSharedPeople: Map<string, Record<string, string>> | undefined; }
const peopleCache = () => (globalThis.__aadosSharedPeople ??= new Map());
export const sharedPeople = (account: MailAccount, address: string) => peopleCache().get(`${account.id}|${address}`) || {};
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? String((x as Raw).tagId ?? (x as Raw).labelId ?? (x as Raw).zuid ?? (x as Raw).id ?? '') : String(x ?? ''))).filter((x) => /^\d+$/.test(x)) : []);
// Applied tags and assignees, wherever they sit in a list item or "Get a message" response. Documented: labels.groupLabels
// (shared tags) / labels.userLabels, ownership.assigneeList. Top-level `tags` is read only when it holds IDs (in the
// documented shape labels.tags are text mentions, not tags). `null` = the response doesn't carry the field at all.
function appliedMeta(i: Raw): { tags: string[] | null; assignees: string[] | null } {
  const g = deepFind(i, 'groupLabels'), u = deepFind(i, 'userLabels'), a = deepFind(i, 'assigneeList');
  const top = ids(i.tags);
  const has = g !== undefined || u !== undefined || top.length > 0;
  return { tags: has ? [...new Set([...top, ...ids(g), ...ids(u)])] : null, assignees: a !== undefined ? ids(a) : null };
}
/** Remember user ID → name pairs from a response's userInfo. */
function rememberPeople(account: MailAccount, address: string, data: Raw | undefined): Record<string, string> {
  const info = data?.userInfo && typeof data.userInfo === 'object' ? data.userInfo as Raw : {};
  const key = `${account.id}|${address}`;
  const people = { ...(peopleCache().get(key) || {}) };
  for (const [k, v] of Object.entries(info)) { const name = typeof v === 'string' ? v : String((v as Raw)?.name ?? (v as Raw)?.displayName ?? (v as Raw)?.emailAddress ?? ''); if (name) people[k] = entities(name); }
  peopleCache().set(key, people);
  return people;
}
// Requested explicitly: the default field list leaves out ownership/labels. Falls back to the default if Zoho rejects it.
const LIST_FIELDS = 'messageId,title,fromAddress,toAddress,createdAt,unread,summary,hasAttachments,senderName,tags,labels,ownership,threadId,threadCount';

export async function sharedMessages(state: AadOSState, account: MailAccount, address: string, unreadOnly: boolean, start = 0, limit = 50): Promise<{ messages: SharedMessage[]; next: number | null; people: Record<string, string> }> {
  const base = `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${unreadOnly ? 'unread' : 'all'}?start=${start}&limit=${limit}`;
  let body: Raw;
  try { body = await zohoRequest(state, account, 'GET', `${base}&fields=${encodeURIComponent(LIST_FIELDS)}`); }
  catch { body = await zohoRequest(state, account, 'GET', base); }
  if (!Array.isArray(body.data?.messages)) throw new Error('Incomplete Zoho message list.');
  const items: Raw[] = body.data.messages;
  const people = rememberPeople(account, address, body.data);
  const messages = items.map(toMsg);
  if (messages.some(m => !m.id)) throw new Error('Missing Zoho message ID.');
  for (const m of messages) msgCache().set(`${account.id}|${m.id}`, m);
  return { messages, next: items.length === limit ? start + limit : null, people };
}
const toMsg = (i: Raw): SharedMessage => ({
    id: deepStr(i, ['messageId']), subject: entities(deepStr(i, ['title', 'subject']) || '(no subject)'), from: entities(deepStr(i, ['fromAddress', 'senderName'])), to: entities(deepStr(i, ['toAddress'])),
    // Zoho pads summaries from HTML tables with runs of spaces: collapse them.
    summary: entities(deepStr(i, ['summary'])).replace(/\s+/g, ' ').trim(), threadCount: Number(deepFind(i, 'threadCount') ?? 0) || 0, at: time(deepFind(i, 'createdAt')), unread: bool(deepFind(i, 'unread')), attachments: bool(deepFind(i, 'hasAttachments')),
    // The page shows only tag IDs that match the mailbox's tag list.
    tags: appliedMeta(i).tags ?? [], assignees: appliedMeta(i).assignees ?? []
  });

// ── Tag / assignee facets ──
// The view list does not reliably carry applied tags or assignees, so they come from the documented per-tag,
// per-assignee and unassigned lists: GET {box}/tags/{tagId}/messages, {box}/assigned/{assignee}/messages,
// {box}/messages/unassigned (and /messages/assigned when the member list is unknown). Up to 1000 per list, cached 60s.
export type Facet = { id: string; messages: SharedMessage[] };
// `unread`: IDs from the box's own Unread view. The per-tag/assignee lists don't carry a trustworthy read state, so
// clients take read/unread from this list (otherwise e.g. every DONE email counted as unread).
export type Facets = { tags: Facet[]; members: Facet[]; assigned: SharedMessage[] | null; unassigned: SharedMessage[]; unread: string[] };
const FACET_FIELDS = 'messageId,title,summary,fromAddress,toAddress,createdAt,unread,hasAttachments,senderName,threadId,threadCount';
async function pages(state: AadOSState, account: MailAccount, path: string, cap = 1000, fields = FACET_FIELDS): Promise<SharedMessage[]> {
  const out: SharedMessage[] = [];
  for (let start = 0; start < cap; start += 200) {
    const base = `${path}${path.includes('?') ? '&' : '?'}start=${start}&limit=200`;
    let body: Raw;
    try { body = await zohoRequest(state, account, 'GET', `${base}&fields=${encodeURIComponent(fields)}`); }
    catch { body = await zohoRequest(state, account, 'GET', base); }
    const items: Raw[] = Array.isArray(body.data?.messages) ? body.data.messages : [];
    out.push(...items.map(toMsg).filter((m) => m.id));
    if (items.length < 200) break;
  }
  return out;
}
async function limited<T, R>(list: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]); } }));
  return out;
}
declare global { var __aadosFacets: Map<string, { at: number; p: Promise<Facets> }> | undefined; }
export function forgetFacets(account: MailAccount, address: string) { globalThis.__aadosFacets?.delete(`${account.id}|${address}`); }
export function sharedFacets(state: AadOSState, account: MailAccount, address: string, fresh = false): Promise<Facets> {
  const cache = (globalThis.__aadosFacets ??= new Map()), key = `${account.id}|${address}`, hit = cache.get(key);
  if (hit && !fresh && Date.now() - hit.at < 60_000) return hit.p;
  const p = (async (): Promise<Facets> => {
    const [tags, members] = await Promise.all([sharedTags(state, account, address), sharedMembers(state, account, address)]);
    const b = box(address);
    const tagFacets = await limited(tags, 4, async (t) => ({ id: t.id, messages: await pages(state, account, `${b}/tags/${encodeURIComponent(t.id)}/messages`).catch(() => []) }));
    const memberFacets = await limited(members, 4, async (m) => ({ id: m.id || m.email, messages: await pages(state, account, `${b}/assigned/${encodeURIComponent(m.email)}/messages`).catch(() => []) }));
    const [unassigned, assigned, unreadList] = await Promise.all([pages(state, account, `${b}/messages/unassigned`).catch(() => []), members.length ? Promise.resolve(null) : pages(state, account, `${b}/messages/assigned`).catch(() => []), pages(state, account, `${b}/messages/unread`).catch(() => null)]);
    const unread = new Set((unreadList || []).map((m) => m.id));
    if (unreadList) for (const list of [...tagFacets.map((f) => f.messages), ...memberFacets.map((f) => f.messages), assigned || [], unassigned]) for (const m of list) m.unread = unread.has(m.id);
    return { tags: tagFacets, members: memberFacets, assigned, unassigned, unread: [...unread] };
  })();
  cache.set(key, { at: Date.now(), p });
  p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
}

/** Who has which tag and who is assigned, for the stored copy: complete lists, and an error rather than a partial answer
 *  (a missing list would look like removed tags). `who` = false when assignees could not be read. */
export async function sharedLabels(state: AadOSState, account: MailAccount, address: string) {
  const tags = await sharedTags(state, account, address), members = await sharedMembers(state, account, address), b = box(address);
  const found = new Map<string, { m: SharedMessage; tags: Set<string>; who: Set<string> }>();
  const at = (m: SharedMessage) => { let x = found.get(m.id); if (!x) { x = { m, tags: new Set(), who: new Set() }; found.set(m.id, x); } return x; };
  await limited(tags, 2, async (t) => { for (const m of await pages(state, account, `${b}/tags/${encodeURIComponent(t.id)}/messages`, 5000)) at(m).tags.add(t.id); });
  let who = true;
  try {
    if (members.length) await limited(members, 2, async (p) => { for (const m of await pages(state, account, `${b}/assigned/${encodeURIComponent(p.email)}/messages`, 5000)) at(m).who.add(p.id || p.email); });
    else for (const m of await pages(state, account, `${b}/messages/assigned`, 5000, LIST_FIELDS)) for (const id of m.assignees.length ? m.assignees : ['?']) at(m).who.add(id);
  } catch (e) { who = false; console.warn('[aados] shared mailbox assignees unavailable:', address, e instanceof Error ? e.message : e); }
  const list = [...found.entries()];
  return { tags, members, who, messages: list.map(([, x]) => x.m), labels: list.map(([id, x]) => ({ id, tags: [...x.tags], who: [...x.who] })) };
}

// ── Tags and assignment (documented v2 endpoints) ──
export type SharedTag = { id: string; name: string; color: string };
const box = (address: string) => `/v2/sharedmailbox/${encodeURIComponent(address)}`;
// Documented: data.tags[] of { tagId, tagName, tagColor }; the endpoint's own `fields` doc uses label* names, so both
// spellings (and a bare data array) are read.
export async function sharedTags(state: AadOSState, account: MailAccount, address: string): Promise<SharedTag[]> {
  const r = await zohoRequest(state, account, 'GET', `${box(address)}/tags`);
  const d = r.data;
  const list: Raw[] = Array.isArray(d) ? d : Array.isArray(d?.tags) ? d.tags : Array.isArray(d?.labels) ? d.labels : [];
  return list.map((t) => ({ id: String(t.tagId ?? t.labelId ?? t.id ?? ''), name: entities(String(t.tagName ?? t.labelName ?? t.displayName ?? t.name ?? '')), color: String(t.tagColor || t.labelColor || t.color || '#8a95a8') }))
    .filter((t) => /^\d+$/.test(t.id) && t.name).sort((a, b) => a.name.localeCompare(b.name));
}
/** Live tags and assignees of one message (opening a message re-reads them, so the list can't show stale ones). */
export async function sharedMeta(state: AadOSState, account: MailAccount, address: string, id: string): Promise<{ tags: string[] | null; assignees: string[] | null; people: Record<string, string> }> {
  const path = `${box(address)}/messages/${encodeURIComponent(id)}`;
  let r: Raw;
  try { r = await zohoRequest(state, account, 'GET', `${path}?fields=${encodeURIComponent('messageId,labels,ownership,tags')}`); }
  catch { r = await zohoRequest(state, account, 'GET', path); }
  const meta = appliedMeta(r.data ?? {});
  const people = rememberPeople(account, address, r.data);
  const m = msgCache().get(`${account.id}|${id}`);
  if (m) { if (meta.tags) m.tags = meta.tags; if (meta.assignees) m.assignees = meta.assignees; }
  return { ...meta, people };
}
/** Everyone the Assign menu can offer. Zoho has no member list for a shared mailbox, so names come from userInfo of
 *  the box's assigned / all views (newest 200 each): everyone assigned there, plus every sender/commenter Zoho names. */
export async function sharedDirectory(state: AadOSState, account: MailAccount, address: string): Promise<Record<string, string>> {
  await Promise.allSettled(['assigned', 'all'].map(async (view) => {
    const r = await zohoRequest(state, account, 'GET', `${box(address)}/messages/${view}?start=0&limit=200`);
    rememberPeople(account, address, r.data);
  }));
  return sharedPeople(account, address);
}
/** Members of the Zoho group behind a shared mailbox (Groups API: GET /organization/{zoid}/groups[/{zgid}],
 *  data.mailGroupMemberList[] of { memberEmailId, displayName, zuid }). Needs the ZohoMail.organization.groups.READ
 *  scope (reconnect the account after it was added) and may need org-admin rights; on any failure this returns [] and
 *  the Assign menu falls back to the people seen in the box. Cached 10 minutes. */
export type SharedMember = { id: string; name: string; email: string };
declare global { var __aadosSharedMembers: Map<string, { at: number; list: SharedMember[] }> | undefined; var __aadosZohoGroups: Map<string, { at: number; p: Promise<{ zoid: string; groups: Raw[] }> }> | undefined; }
/** The organization's groups, looked up once per account and 10 minutes, failures included: a missing scope answers 401,
 *  each 401 forces a token refresh, and Zoho blocks the account after a few refreshes in a row. Keyed by the refresh
 *  token, so reconnecting the account takes effect at once. */
function orgGroups(state: AadOSState, account: MailAccount) {
  const cache = (globalThis.__aadosZohoGroups ??= new Map()), key = `${account.id}|${account.refreshToken}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.p;
  const p = (async () => {
    // /accounts returns data as an ARRAY of accounts; deepFind does not walk arrays, so pick this account first.
    const d = (await zohoRequest(state, account, 'GET', '/accounts')).data;
    const list: Raw[] = Array.isArray(d) ? d : d ? [d] : [];
    const me = list.find((a) => String(a?.accountId ?? '') === account.remoteId) || list[0];
    const zoid = String(deepFind(me, 'zoid') ?? deepFind(me, 'organizationId') ?? '');
    if (!/^\d+$/.test(zoid)) throw new Error('no organization id');
    const all = (await zohoRequest(state, account, 'GET', `/organization/${zoid}/groups`)).data;
    return { zoid, groups: (Array.isArray(all) ? all : Array.isArray(all?.groups) ? all.groups : []) as Raw[] };
  })();
  p.catch((e) => console.warn('[aados] Zoho groups unavailable:', account.email, e instanceof Error ? e.message : e));
  cache.set(key, { at: Date.now(), p });
  return p;
}
export async function sharedMembers(state: AadOSState, account: MailAccount, address: string): Promise<SharedMember[]> {
  const cache = (globalThis.__aadosSharedMembers ??= new Map()), key = `${account.id}|${address}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 600_000) return hit.list;
  let org: { zoid: string; groups: Raw[] };
  try { org = await orgGroups(state, account); } catch { return []; }
  let list: SharedMember[] = [];
  try {
    const mine = org.groups.find((g) => [g.emailId, g.mailGroupEmailId, ...(Array.isArray(g.mailGroupAliasList) ? g.mailGroupAliasList.map((x: Raw) => x?.aliasEmailId ?? x) : [])].some((e) => String(e || '').toLowerCase() === address));
    const zgid = String(mine?.zgid ?? '');
    if (!/^\d+$/.test(zgid)) throw new Error('group not found');
    const d = (await zohoRequest(state, account, 'GET', `/organization/${org.zoid}/groups/${zgid}`)).data;
    const members: Raw[] = Array.isArray(d?.mailGroupMemberList) ? d.mailGroupMemberList : [];
    list = members.map((m) => ({ id: String(m.zuid ?? ''), email: String(m.memberEmailId ?? '').toLowerCase(), name: entities(String(m.displayName || [m.firstName, m.lastName].filter(Boolean).join(' ') || m.memberEmailId || '')) }))
      .filter((m) => m.email).sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) { console.warn('[aados] shared mailbox members unavailable:', address, e instanceof Error ? e.message : e); }
  cache.set(key, { at: Date.now(), list });
  if (list.length) { const people = { ...(peopleCache().get(key) || {}) }; for (const m of list) if (m.id) people[m.id] = m.name; peopleCache().set(key, people); }
  return list;
}

export async function createSharedTag(state: AadOSState, account: MailAccount, address: string, name: string, color: string): Promise<SharedTag> {
  const r = await zohoRequest(state, account, 'POST', `${box(address)}/tags`, { tagName: name, tagColor: color });
  return { id: String(r.data?.tagId ?? ''), name: String(r.data?.tagName ?? name), color: String(r.data?.tagColor ?? color) };
}
export async function tagShared(state: AadOSState, account: MailAccount, address: string, id: string, tagIds: string[], add: boolean) {
  forgetFacets(account, address);
  await zohoRequest(state, account, 'PUT', `${box(address)}/messages/${encodeURIComponent(id)}/tags/${add ? 'add' : 'remove'}`, { tagIds });
  const m = msgCache().get(`${account.id}|${id}`);
  if (m) m.tags = add ? [...new Set([...m.tags, ...tagIds])] : m.tags.filter((t: string) => !tagIds.includes(t));
}
/** Assign to a known user ID (from the list's userInfo) or an email address; neither = unassign. */
export async function assignShared(state: AadOSState, account: MailAccount, address: string, id: string, to: { assigneeId?: string; assigneeEmail?: string }) {
  forgetFacets(account, address);
  if (to.assigneeId || to.assigneeEmail) await zohoRequest(state, account, 'PUT', `${box(address)}/messages/${encodeURIComponent(id)}/assign`, to.assigneeId ? { assigneeId: to.assigneeId } : { assigneeEmail: to.assigneeEmail });
  else await zohoRequest(state, account, 'PUT', `${box(address)}/messages/${encodeURIComponent(id)}/unassign`);
  const m = msgCache().get(`${account.id}|${id}`);
  if (m) m.assignees = to.assigneeId ? [to.assigneeId] : [];
}

/** Zoho has no search API for shared mailboxes (v1 /messages/search covers only the login's own mailbox, and
 *  /v2/sharedmailbox/{box}/messages/{view} takes no query). So: page through the view 200 at a time, newest first,
 *  and keep messages whose subject, sender, recipients or summary contain every word. Capped at `scan` messages. */
export async function searchShared(state: AadOSState, account: MailAccount, address: string, query: string, unreadOnly: boolean, scan = 2000): Promise<{ messages: SharedMessage[]; scanned: number; complete: boolean }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: SharedMessage[] = [];
  let start = 0, scanned = 0, complete = false;
  while (scanned < scan) {
    const page = await sharedMessages(state, account, address, unreadOnly, start, 200);
    scanned += page.messages.length;
    for (const m of page.messages) { const hay = `${m.subject} ${m.from} ${m.to} ${m.summary}`.toLowerCase(); if (words.every((w) => hay.includes(w))) hits.push(m); }
    if (page.next === null) { complete = true; break; }
    start = page.next;
  }
  return { messages: hits, scanned, complete };
}

const isHtml = (s: string) => /<[a-z][\s\S]*>/i.test(s);
const asBody = (raw: string) => (isHtml(raw) ? { html: raw, text: '', note: '' } : { html: '', text: raw, note: '' });
const normSubject = (s: string) => entities(s).toLowerCase().replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim();
const plainLen = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().replace(/(\.\.\.|…)$/, '').length;

/** Zoho v2 "Get a message": accept explicit HTML/body fields even when their visible text is no longer than the
 *  summary. Short messages often fit completely in `summary`, but their HTML is still the real full body. */
function bodyFromDetail(detail: Raw, summary: string): string {
  const content = detail?.data?.message?.content;
  const floor = plainLen(summary) + 20;
  // htmlSummary/summary are truncated previews: they count only when clearly longer than the list summary, so a
  // summary-only response falls through to the fields=content request instead of showing a cut-off body.
  const full = content && typeof content === 'object' ? ['htmlContent', 'content', 'body', 'messageBody'].map((k) => content[k]).filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
  const previews = content && typeof content === 'object' ? ['htmlSummary', 'summary'].map((k) => content[k]).filter((v): v is string => typeof v === 'string' && plainLen(v) > floor) : [];
  const named = full.find(isHtml) || full.find((v) => plainLen(v) > floor) || previews.find(isHtml) || previews[0] || '';
  if (named) return named;
  // Some Zoho data centers put the body under an undocumented nested key. Prefer a substantial HTML value even when
  // its plain text is close to the summary length; this excludes icons and tiny formatting fragments.
  const preview = new Set([content?.htmlSummary, content?.summary].filter((v) => typeof v === 'string').map((v) => entities(v as string)));
  const html = stringLeaves(detail?.data ?? detail).map(entities)
    .filter((v) => isHtml(v) && v.length > 120 && (!preview.has(v) || plainLen(v) > floor) && plainLen(v) >= Math.max(20, Math.floor(plainLen(summary) * 0.7)))
    .sort((a, b) => b.length - a.length)[0];
  return html || '';
}

/** Every string value in a nested response (objects and arrays). */
function stringLeaves(root: unknown, out: string[] = []): string[] {
  if (typeof root === 'string') out.push(root);
  else if (root && typeof root === 'object') for (const v of Object.values(root as Raw)) stringLeaves(v, out);
  return out;
}

/** Group mail is also delivered to each member's own mailbox. Find that copy (same subject, closest receive time,
 *  within 6 h) via the v1 search API and read it through the normal content endpoint — the Toolbox's approach. */
/** The member's own delivered copy of a shared message (v1 search by subject + nearest time), or why there is none. */
async function ownCopyRef(state: AadOSState, account: MailAccount, m: SharedMessage): Promise<{ folderId: string; messageId: string } | string> {
  const wanted = normSubject(m.subject);
  if (!wanted || wanted === '(no subject)') return 'no subject to match on';
  const key = wanted.replace(/[:"<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  const q = new URLSearchParams({ searchKey: `subject:${key}`, limit: '50', start: '1' });
  const found = await zohoRequest(state, account, 'GET', `/accounts/${encodeURIComponent(account.remoteId)}/messages/search?${q}`);
  const rows: Raw[] = (Array.isArray(found.data) ? found.data : []).filter((r: Raw) => r.messageId && r.folderId);
  const same = rows.filter((r) => { const s = normSubject(String(r.subject || '')); return s === wanted || s.includes(wanted) || wanted.includes(s); });
  const at = m.at || Date.now();
  const best = same.map((r) => ({ r, diff: Math.abs(time(r.receivedTime ?? r.sentDateInGMT) - at) })).sort((a, b) => a.diff - b.diff)[0];
  if (!best) return `no copy with this subject in ${account.email}`;
  if (best.diff > 6 * 3600_000) return `closest same-subject copy is ${Math.round(best.diff / 60_000)} min off`;
  return { folderId: String(best.r.folderId), messageId: String(best.r.messageId) };
}

// ── Attachments ──────────────────────────────────────────────────────────────────────────────────────────────────
// Zoho now documents dedicated V2 endpoints for listing shared-message attachments and downloading one as Base64.
// Keep the detail-response and member-copy paths only as compatibility fallbacks for older data centers/responses.
export type SharedAttachment = { id: string; name: string; size: number; mime: string };
type AttSource = { via: 'v2' | 'own'; folderId?: string; messageId?: string; items: (SharedAttachment & { inline?: string })[] };
declare global { var __aadosSharedAtts: Map<string, AttSource> | undefined; }
const attCache = () => (globalThis.__aadosSharedAtts ??= new Map());

/** Attachments with ids in any Zoho response; [names] collects file names that came without an id (listed, not downloadable). */
function attachmentsFromDetail(detail: unknown, names?: Set<string>, includeInline = false): (SharedAttachment & { inline?: string })[] {
  const out: (SharedAttachment & { inline?: string })[] = [];
  const seen = new Set<unknown>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 8 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const it of node) {
        if (it && typeof it === 'object' && !Array.isArray(it)) {
          const a = it as Raw;
          const id = a.attachmentId ?? a.attachId ?? a.fileId ?? a.storeName ?? (a.attachmentName || a.attachmentFileName || a.fileName ? a.id : undefined);
          const name = a.attachmentName ?? a.attachmentFileName ?? a.fileName ?? a.name;
          if (id != null && name) {
            const inline = [a.content, a.attachmentContent, a.base64].find((v) => typeof v === 'string' && v.length > 20) as string | undefined;
            out.push({ id: String(id), name: String(name), size: Number(a.attachmentSize ?? a.fileSize ?? a.size) || 0, mime: String(a.contentType ?? a.attachmentType ?? a.mimeType ?? a.type ?? ''), inline });
            continue;
          }
          const bare = a.attachmentName ?? a.attachmentFileName ?? a.fileName;
          if (names && bare) names.add(String(bare));
        }
        visit(it, depth + 1);
      }
      return;
    }
    for (const v of Object.values(node as Raw)) visit(v, depth + 1);
  };
  visit(detail, 0);
  // Pictures shown inside the body (cid) are not listed as attachments.
  return out.filter((a, i) => out.findIndex((b) => b.id === a.id) === i && (includeInline || !/^image\/.*;?\s*inline/i.test(a.mime)));
}

/** Attachments of a shared message (see above). Cached so a download knows where they came from. */
export async function sharedAttachments(state: AadOSState, account: MailAccount, address: string, id: string, includeInline = false): Promise<{ attachments: SharedAttachment[]; note: string }> {
  if (!address) return { attachments: [], note: 'Shared mailbox address missing.' };
  const m = msgCache().get(`${account.id}|${id}`);
  const reasons: string[] = [];
  const names = new Set<string>();
  try {
    const listed = await zohoRequest(state, account, 'GET', `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${encodeURIComponent(id)}/attachments`);
    const items = attachmentsFromDetail(listed, names, includeInline);
    if (items.length) { attCache().set(`${account.id}|${id}`, { via: 'v2', items }); return { attachments: items.map(({ inline: _i, ...a }) => a), note: '' }; }
    reasons.push(`v2 attachment list returned none (keys: ${Object.keys((listed?.data as Raw) || {}).join(',').slice(0, 200)})`);
  } catch (e) { reasons.push(`v2 attachment list failed: ${e instanceof Error ? e.message : 'error'}`); }
  try {
    const q = new URLSearchParams({ includeAttachments: 'true' });
    const detail = await zohoRequest(state, account, 'GET', `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${encodeURIComponent(id)}?${q}`);
    const items = attachmentsFromDetail(detail, names, includeInline);
    if (items.length) { attCache().set(`${account.id}|${id}`, { via: 'v2', items }); return { attachments: items.map(({ inline: _i, ...a }) => a), note: '' }; }
    if (!names.size && !m?.attachments && !bool(deepFind(detail, 'hasAttachments'))) return { attachments: [], note: '' };
    reasons.push(`v2 detail listed none (keys: ${Object.keys((detail?.data as Raw) || {}).join(',').slice(0, 200)})`);
  } catch (e) { reasons.push(`v2 detail failed: ${e instanceof Error ? e.message : 'error'}`); }
  if (m) {
    try {
      const ref = await ownCopyRef(state, account, m);
      if (typeof ref !== 'string') {
        const items = await listZohoAttachments(state, account, ref.folderId, ref.messageId);
        attCache().set(`${account.id}|${id}`, { via: 'own', ...ref, items });
        return { attachments: items, note: '' };
      }
      reasons.push(ref);
    } catch (e) { reasons.push(`own copy failed: ${e instanceof Error ? e.message : 'error'}`); }
  }
  console.warn('[aados] Zoho shared-mailbox attachments unavailable:', address, id, reasons.join(' | ').slice(0, 600));
  // Zoho named the files but gave no id to download them: still show the names (id '' = not downloadable).
  if (names.size) return { attachments: [...names].map((name) => ({ id: '', name, size: 0, mime: '' })), note: 'Download unavailable from Zoho.' };
  return { attachments: [], note: `Attachments unavailable (${reasons[reasons.length - 1] || 'unknown'}).` };
}

/** One attachment's bytes (after sharedAttachments listed it). */
function base64Attachment(root: unknown): Uint8Array | null {
  const candidates = stringLeaves(root).map((v) => v.replace(/^data:[^,]+,/, '').replace(/\s+/g, '')).filter((v) => v.length >= 8 && v.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(v)).sort((a, b) => b.length - a.length);
  if (!candidates.length) return null;
  const bytes = Buffer.from(candidates[0], 'base64');
  return bytes.length ? new Uint8Array(bytes) : null;
}

export async function sharedAttachmentBytes(state: AadOSState, account: MailAccount, address: string, id: string, attId: string): Promise<Uint8Array> {
  let src: AttSource | undefined = attCache().get(`${account.id}|${id}`);
  if (!src) { await sharedAttachments(state, account, address, id); src = attCache().get(`${account.id}|${id}`); }
  const item = src?.items.find((a: SharedAttachment) => a.id === attId);
  if (!src || !item) throw new Error('Attachment not found; reopen the email.');
  if (src.via === 'own') return fetchZohoAttachment(state, account, src.folderId!, src.messageId!, attId);
  if (item.inline) return new Uint8Array(Buffer.from(item.inline, 'base64'));
  const reasons: string[] = [];
  const path = `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attId)}`;
  try {
    const result = await zohoRequest(state, account, 'GET', path);
    const bytes = base64Attachment(result);
    if (bytes) return bytes;
    reasons.push('v2 download returned no Base64 content');
  } catch (e) { reasons.push(`v2 Base64 download: ${e instanceof Error ? e.message : 'error'}`); }
  // Compatibility with a data center that still returns raw bytes instead of the documented JSON/Base64 response.
  try { return await zohoBytes(state, account, path); }
  catch (e) { reasons.push(`v2 raw download: ${e instanceof Error ? e.message : 'error'}`); }
  // Same file from the member's own copy, matched by name.
  const m = msgCache().get(`${account.id}|${id}`);
  if (m) {
    const ref = await ownCopyRef(state, account, m);
    if (typeof ref !== 'string') {
      const own = (await listZohoAttachments(state, account, ref.folderId, ref.messageId)).find((a) => a.name === item.name);
      if (own) return fetchZohoAttachment(state, account, ref.folderId, ref.messageId, own.id);
      reasons.push('own copy has no file with this name');
    } else reasons.push(ref);
  }
  console.warn('[aados] Zoho shared attachment download failed:', address, id, reasons.join(' | '));
  throw new Error(`Could not download from Zoho (${reasons.join('; ')}).`);
}

async function bodyFromOwnCopy(state: AadOSState, account: MailAccount, m: SharedMessage): Promise<{ html: string; text: string } | string> {
  const wanted = normSubject(m.subject);
  if (!wanted || wanted === '(no subject)') return 'no subject to match on';
  const key = wanted.replace(/[:"<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  const q = new URLSearchParams({ searchKey: `subject:${key}`, limit: '50', start: '1' });
  const found = await zohoRequest(state, account, 'GET', `/accounts/${encodeURIComponent(account.remoteId)}/messages/search?${q}`);
  const rows: Raw[] = (Array.isArray(found.data) ? found.data : []).filter((r: Raw) => r.messageId && r.folderId);
  const same = rows.filter((r) => { const s = normSubject(String(r.subject || '')); return s === wanted || s.includes(wanted) || wanted.includes(s); });
  const at = m.at || Date.now();
  const best = same.map((r) => ({ r, diff: Math.abs(time(r.receivedTime ?? r.sentDateInGMT) - at) })).sort((a, b) => a.diff - b.diff)[0];
  if (!best) return `search returned ${rows.length} message(s), none with this subject in ${account.email}`;
  if (best.diff > 6 * 3600_000) return `closest same-subject copy is ${Math.round(best.diff / 60_000)} min off`;
  const full = await zohoRequest(state, account, 'GET', `/accounts/${encodeURIComponent(account.remoteId)}/folders/${encodeURIComponent(String(best.r.folderId))}/messages/${encodeURIComponent(String(best.r.messageId))}/content`);
  const raw = typeof full.data?.content === 'string' ? full.data.content : '';
  if (!raw) return `copy ${best.r.messageId} returned no content`;
  const b = asBody(raw); return { html: b.html, text: b.text };
}

/** Full body for a shared-mailbox message: v2 detail first, then the member's own delivered copy, else the summary. */
export async function sharedBody(state: AadOSState, account: MailAccount, address: string, id: string, stored?: SharedMessage | null): Promise<{ html: string; text: string; note: string }> {
  // An empty address builds /v2/sharedmailbox//messages/{id}, which Zoho answers with a bare 404.
  if (!address) return { html: '', text: '', note: 'Shared mailbox address missing; reopen the mailbox.' };
  const m = msgCache().get(`${account.id}|${id}`) ?? stored ?? undefined;
  if (!m) return { html: '', text: '', note: 'Reload the list and open the message again.' };
  msgCache().set(`${account.id}|${id}`, m);
  const reasons: string[] = [];
  try {
    const base = `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${encodeURIComponent(id)}`;
    const detail = await zohoRequest(state, account, 'GET', base);
    let raw = bodyFromDetail(detail, m.summary);
    if (raw) return asBody(raw);
    const q = new URLSearchParams({ fields: 'content,htmlSummary,summary,title,folderDetails,groupId,mailSpaceId' });
    const selected = await zohoRequest(state, account, 'GET', `${base}?${q}`);
    raw = bodyFromDetail(selected, m.summary);
    if (raw) return asBody(raw);
    const c = selected?.data?.message?.content ?? detail?.data?.message?.content;
    reasons.push(`v2 detail content keys: ${c && typeof c === 'object' ? Object.keys(c).join(',') || 'none' : typeof c}`);
  } catch (e) { reasons.push(`v2 detail failed: ${e instanceof Error ? e.message : 'error'}`); }
  try {
    const copy = await bodyFromOwnCopy(state, account, m);
    if (typeof copy !== 'string') return { ...copy, note: '' };
    reasons.push(copy);
  } catch (e) { reasons.push(`own-copy lookup failed: ${e instanceof Error ? e.message : 'error'}`); }
  console.warn('[aados] Zoho shared-mailbox body unavailable:', address, id, reasons.join(' | ').slice(0, 600));
  // Short mail fits whole in Zoho's summary: only warn when the summary looks cut off ("…" / "...").
  const cut = /(\.\.\.|…)\s*$/.test(m.summary.trim());
  return { html: '', text: m.summary, note: cut ? `Full body unavailable (${reasons[reasons.length - 1]}); showing the summary.` : '' };
}

export async function setSharedRead(state: AadOSState, account: MailAccount, address: string, id: string, read: boolean) {
  forgetFacets(account, address);
  await zohoRequest(state, account, 'PUT', `/v2/sharedmailbox/${encodeURIComponent(address)}/messages/${encodeURIComponent(id)}/${read ? 'read' : 'unread'}`);
  const m = msgCache().get(`${account.id}|${id}`); if (m) m.unread = !read;
}
export async function trashShared(state: AadOSState, account: MailAccount, address: string, id: string) {
  forgetFacets(account, address);
  const path = `${box(address)}/messages/${encodeURIComponent(id)}`;
  try {
    await zohoRequest(state, account, 'PUT', `${path}/trash`);
  } catch (error) {
    // A stale cached row can outlive the Zoho message. Never infer deletion
    // from a missing endpoint, a permissions error or a failed connection.
    if (!(error instanceof ZohoResponseError) || ![400, 404, 410].includes(error.status)) throw error;
    const missing = /\bmessage[ _-]+(?:not[ _-]+found|does[ _-]+not[ _-]+exist|already[ _-]+(?:deleted|trashed))\b/i;
    if (!missing.test(error.message)) {
      try { await zohoRequest(state, account, 'GET', path); }
      catch (detail) {
        if (detail instanceof ZohoResponseError && [400, 404, 410].includes(detail.status) && missing.test(detail.message)) {
          msgCache().delete(`${account.id}|${id}`);
          return;
        }
      }
      throw error;
    }
  }
  msgCache().delete(`${account.id}|${id}`);
}
