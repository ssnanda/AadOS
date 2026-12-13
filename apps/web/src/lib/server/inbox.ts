// Unified inbox: one row per source message across every connected account and view.
// Pure module (type-only imports) so it can be tested with `node --test`.
import type { LegacyTabId, MailAccount, Pipeline, PipelineItem, TabId, TabRule, TabRuleCondition } from './aados-store';
import { classify, couponExpiry, detectAction, importance, type ActionKind } from './categories.ts';
import { recipients } from '../recipients.ts';
import { isCreditCardAlert, isStatementAlert } from '../credit-card.ts';

export type InboxView = 'inbox' | 'all' | 'unread' | 'unread-today' | 'unread-week' | 'unread-month' | 'unread-older' | 'important' | 'needs-reply' | 'recent' | 'read' | 'attention' | 'people' | 'bills' | 'bulk' | 'leads' | 'scans' | 'rentec' | 'cashapp' | 'cc' | 'statements' | 'disputes' | 'unsure' | 'rent';
export type InboxQuery = {
  /** Local midnight today (ms) in the user's time zone, for the unread-today/week/month/older views. */
  dayStart?: number;
  view?: InboxView; account?: string; provider?: string; sender?: string; from?: string; to?: string;
  read?: 'read' | 'unread' | 'all' | ''; category?: string; importance?: 'high' | ''; pipeline?: string; thread?: string; folder?: string;
  /** Parsed kind of the copy in `pipeline` (Shopping: order, shipping, return, coupon, other). */
  kind?: string;
  /** Saved value on the message (Shopping tiles: Coupons, Gift Cards). */
  saved?: 'coupon' | 'gift-card' | '';
  q?: string; searchScope?: 'subject' | 'body' | ''; page?: number; pageSize?: number;
  /** Column filters from the list header (contains, case ignored); `mailbox` matches the account or a To address. */
  subject?: string; mailbox?: string; body?: string;
};
export type InboxRow = {
  key: string; id: string; pipelineId: string; messageId: string; subject: string; sender: string; receivedAt: string; summary: string;
  /** Addresses the message was sent to (lower-case; aliases included). */
  to: string[];
  unread: boolean; accountId: string; accountEmail: string; provider: 'zoho' | 'gmail' | 'outlook' | ''; categories: string[];
  importance: 'high' | 'normal'; action: ActionKind | null; actionReason: string; due: string; reviewed: boolean; followUp: string;
  /** When the payment was marked posted (Cash App) / the ACH failure handled (Rentec); '' = not yet. */
  posted: string;
  disputed: boolean;
  /** CC alert marked Not sure (and not disputed). */
  unsure: boolean;
  /** A Rentec Direct ACH / payment failure (shown unread until handled). Notices (autopay on/changed/cancelled) are not. */
  achFailure: boolean;
  savedKind: 'coupon' | 'gift-card' | ''; savedExpiry: string;
  /** `${pipelineId}:${kind}` for each view copy (the parsed kind differs per view parser). */
  kinds: string[];
  inInbox: boolean; threadId: string; threadCount: number; pipelines: string[]; copyIds: string[]; folders: string[];
};
export type InboxResult = {
  rows: InboxRow[]; total: number; page: number; pageSize: number; pages: number;
  counts: { inbox: number; all: number; unread: number; unreadToday: number; unreadWeek: number; unreadMonth: number; unreadOlder: number; important: number; needsReply: number; recent: number; read: number; attention: number; people: number; bills: number; bulk: number; leads: number; scans: number; rentec: number; cashapp: number; cc: number; statements: number; disputes: number; unsure: number; rent: number; categories: Record<string, number>; accounts: Record<string, number> };
};

export const RECENT_DAYS = 7;
/** Mailbox unread state (the provider is the source of truth; a local "seen" no longer hides unread mail). */
export const itemUnread = (item: Pick<PipelineItem, 'unread' | 'seen'>) => item.unread !== false;
export const messageKey = (accountId: string, messageId: string) => `${accountId}:${messageId}`;

/** Mailbox folder (Zoho folder / Gmail label) a stored copy came from: its recorded folder, else its view's only folder in that account. */
export function itemFolder(item: Pick<PipelineItem, 'folderId' | 'accountId'>, pipeline?: Pick<Pipeline, 'accountId' | 'folderId' | 'folders'>) {
  if (item.folderId) return item.folderId;
  if (!pipeline) return '';
  const account = item.accountId || pipeline.accountId;
  const list = (pipeline.folders?.length ? pipeline.folders : [{ id: pipeline.folderId, accountId: pipeline.accountId }]).filter((f) => (f.accountId || pipeline.accountId) === account);
  return list.length === 1 ? list[0].id : '';
}

/** Per-account folders with message and unread counts (each message counted once per folder). */
export function folderSummary(input: { pipelines: Pipeline[]; accounts: MailAccount[]; items: PipelineItem[] }) {
  const byPipeline = new Map(input.pipelines.map((p) => [p.id, p]));
  const seen = new Map<string, { total: Set<string>; unread: Set<string>; read: Set<string> }>();
  for (const item of input.items) {
    const pipeline = byPipeline.get(item.pipelineId);
    const account = item.accountId || pipeline?.accountId || '';
    const folder = itemFolder(item, pipeline);
    if (!account || !folder) continue;
    const k = `${account}\u0000${folder}`;
    let e = seen.get(k); if (!e) seen.set(k, (e = { total: new Set(), unread: new Set(), read: new Set() }));
    e.total.add(item.messageId);
    if (itemUnread(item)) e.unread.add(item.messageId); else e.read.add(item.messageId);
  }
  const names = new Map<string, string>();
  for (const p of input.pipelines) for (const f of p.folders?.length ? p.folders : [{ id: p.folderId, name: p.folderName, accountId: p.accountId }]) names.set(`${f.accountId || p.accountId}\u0000${f.id}`, f.name);
  for (const a of input.accounts) for (const f of a.folders || []) names.set(`${a.id}\u0000${f.id}`, f.name);
  const out: Record<string, { id: string; name: string; total: number; unread: number }[]> = {};
  for (const [k, e] of seen) {
    const [account, id] = k.split('\u0000');
    // A message read in any copy counts as read (same rule as the inbox rows).
    const unread = [...e.unread].filter((m) => !e.read.has(m)).length;
    (out[account] ||= []).push({ id, name: names.get(k) || id, total: e.total.size, unread });
  }
  for (const list of Object.values(out)) list.sort((a, b) => (a.name.toLowerCase() === 'inbox' ? -1 : b.name.toLowerCase() === 'inbox' ? 1 : a.name.localeCompare(b.name)));
  return out;
}

// Classifying is ~20 regular expressions per message and was most of the time of every list load. The result depends only on
// the fields below and today's date, so each message keeps its last result until one of them changes.
type Judged = { from: unknown[]; categories: string[]; suggestion: ReturnType<typeof detectAction>; coupon: string; importance: 'high' | 'normal' };
let judgedDay = '';
const judged = new Map<string, Judged>();
type Judgeable = Parameters<typeof classify>[0] & { savedValueDismissed?: boolean };
function judge(key: string, item: Judgeable, ctx: NonNullable<Parameters<typeof classify>[1]>): Judged {
  const reuse = !ctx.now && !ctx.familyNames;
  const from = [item.subject, item.sender, item.summary, item.kind, item.categories?.join('\n'), item.importance, item.actionState, item.savedValueDismissed, ctx.accountEmail];
  const known = reuse ? judged.get(key) : undefined;
  if (known && known.from.every((v, i) => v === from[i])) return known;
  const categories = classify(item, ctx);
  const result = { from, categories, suggestion: detectAction(item, ctx), coupon: couponExpiry(item, ctx), importance: importance(item, categories, ctx) };
  if (reuse) judged.set(key, result);
  return result;
}

/** Collapse copies of the same source message (several views / labels) into one row. */
export function buildRows(input: { pipelines: Pipeline[]; accounts: MailAccount[]; items: PipelineItem[]; familyNames?: string[]; now?: Date }): InboxRow[] {
  const byPipeline = new Map(input.pipelines.map((p) => [p.id, p]));
  const byAccount = new Map(input.accounts.map((a) => [a.id, a]));
  const groups = new Map<string, PipelineItem[]>();
  for (const item of input.items) {
    const pipeline = byPipeline.get(item.pipelineId);
    const accountId = item.accountId || pipeline?.accountId || '';
    const key = messageKey(accountId, item.messageId);
    const list = groups.get(key);
    if (list) list.push(item); else groups.set(key, [item]);
  }
  // "Due tomorrow" reads differently each day; the size check drops messages that were deleted meanwhile.
  const day = new Date().toDateString();
  if (day !== judgedDay || judged.size > groups.size + 20_000) { judged.clear(); judgedDay = day; }
  const rows: InboxRow[] = [];
  const threads = new Map<string, number>();
  for (const [key, copies] of groups) {
    const first = copies.find((c) => c.folderId) || copies[0];
    const pipeline = byPipeline.get(first.pipelineId);
    const accountId = first.accountId || pipeline?.accountId || '';
    const account = byAccount.get(accountId);
    // Local state set on any copy applies to the message.
    const merged = {
      ...first,
      categories: copies.find((c) => c.categories?.length)?.categories,
      importance: copies.find((c) => c.importance)?.importance,
      actionState: copies.find((c) => c.actionState)?.actionState,
      disputed: copies.some((c) => c.disputed),
      unsure: copies.some((c) => c.unsure),
      followUp: copies.find((c) => c.followUp)?.followUp,
      posted: copies.find((c) => c.posted)?.posted,
      savedValue: copies.find((c) => c.savedValue)?.savedValue,
      savedValueDismissed: copies.some((c) => c.savedValueDismissed)
    };
    const ctx = { accountEmail: account?.email, familyNames: input.familyNames, now: input.now };
    const { categories, suggestion, coupon: automaticCouponExpiry, importance: level } = judge(key, merged, ctx);
    const threadId = copies.find((c) => c.threadId)?.threadId || '';
    if (threadId) threads.set(`${accountId}:${threadId}`, (threads.get(`${accountId}:${threadId}`) || 0) + 1);
    rows.push({
      key, id: first.id, pipelineId: first.pipelineId, messageId: first.messageId, subject: first.subject, sender: first.sender,
      to: recipients(copies.find((c) => c.to)?.to),
      receivedAt: first.receivedAt, summary: first.summary,
      // Opened in AadOS on any copy counts as read; otherwise unread only if every synced copy says unread.
      unread: copies.every((c) => c.unread !== false),
      accountId, accountEmail: account?.email || '', provider: account?.provider || '', categories: [...categories],
      importance: level, action: suggestion?.kind || null, actionReason: suggestion?.reason || '', due: suggestion?.due || '',
      reviewed: merged.actionState === 'reviewed', followUp: merged.followUp || '', posted: merged.posted || '', disputed: merged.disputed, unsure: merged.unsure && !merged.disputed, achFailure: /rentec/i.test(first.sender) && isAchFailure(first.subject),
      savedKind: merged.savedValue?.kind || (automaticCouponExpiry ? 'coupon' : ''), savedExpiry: merged.savedValue?.expiresOn || automaticCouponExpiry,
      inInbox: copies.some((c) => byPipeline.get(c.pipelineId)?.system), threadId, threadCount: 1,
      pipelines: [...new Set(copies.map((c) => byPipeline.get(c.pipelineId)).filter((p): p is Pipeline => Boolean(p && !p.system)).map((p) => p.name))],
      copyIds: copies.map((c) => c.id),
      kinds: [...new Set(copies.filter((c) => c.kind).map((c) => `${c.pipelineId}:${c.kind}`))],
      folders: [...new Set(copies.map((c) => itemFolder(c, byPipeline.get(c.pipelineId))).filter(Boolean))]
    });
  }
  for (const row of rows) if (row.threadId) row.threadCount = threads.get(`${row.accountId}:${row.threadId}`) || 1;
  // ISO times and keys: plain comparison gives the same order as localeCompare, much faster.
  return rows.sort((a, b) => a.receivedAt < b.receivedAt ? 1 : a.receivedAt > b.receivedAt ? -1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

const needsReply = (row: InboxRow) => row.action === 'reply' && !row.reviewed;
// Smart views. Recent = the newest 10 messages.
export const RECENT_COUNT = 10;
const BULK = ['Newsletters', 'Promotions', 'Notifications'];
const isBulk = (r: InboxRow) => r.categories.some((c) => BULK.includes(c)) && !r.categories.some((c) => c === 'Personal' || c === 'Family');
const within = (r: InboxRow, days: number, now: number) => now - Date.parse(r.receivedAt) <= days * 86_400_000;
/** Real people writing to you (not newsletters, promotions or automated notifications). */
const isPeople = (r: InboxRow) => r.categories.some((c) => c === 'Personal' || c === 'Family') && !isBulk(r);
/** Needs attention: important, a reply, a payment or an appointment — recent (14 days), not reviewed, not bulk. */
const isAttention = (r: InboxRow, now: number) => !r.reviewed && !isBulk(r) && within(r, 14, now) && (r.importance === 'high' || r.action === 'reply' || r.action === 'financial' || r.action === 'appointment');
/** Bills & renewals: billing/subscription mail from the last 45 days, or with a due date still ahead. */
const isBills = (r: InboxRow, now: number) => r.categories.some((c) => c === 'Bills' || c === 'Payments' || c === 'Renewals' || c === 'Subscriptions') && (within(r, 45, now) || (r.due !== '' && Date.parse(r.due) >= now - 86_400_000));

// Inbox tiles for property work. Matched on the sender address and subject, any age (new and old).
const addressOf = (sender: string) => (sender.match(/<([^>]+)>/)?.[1] || sender).trim().toLowerCase();
// Older Zoho mail kept only the sender's name ("Zillow Rentals"), so a name without an address matches on its first word.
const fromDomain = (r: InboxRow, domains: readonly string[]) => {
  const a = addressOf(r.sender);
  if (!a.includes('@')) return domains.some((x) => a.replace(/[^a-z0-9.]/g, '').startsWith(x.split('.')[0]));
  const d = a.split('@')[1];
  return domains.some((x) => d === x || d.endsWith(`.${x}`));
};
/** Rental listing sites; their reply relays (convo.zillow.com …) and lead mailboxes. */
const LEAD_SITES = ['zillow.com', 'trulia.com', 'hotpads.com', 'apartments.com', 'rent.com', 'rentals.com', 'zumper.com', 'padmapper.com', 'realtor.com', 'redfin.com', 'turbotenant.com', 'showmojo.com', 'avail.co', 'apartmentlist.com', 'rentler.com', 'craigslist.org', 'facebookmail.com'];
const LEAD_SUBJECT = /\b(request(ing|ed|s)?|inquir(y|ies)|lead|interested|application|tour|showing|question|contact(ed)?|message from|wants to)\b/i;
/** Leads: a prospect via a listing site (not the site's own marketing), or an application received in Rentec Direct. */
const isLead = (r: InboxRow) => {
  const a = addressOf(r.sender);
  // Rentec "Application Received" notices (applications@rentecdirect.com) are automated, not prospect leads.
  if (/^applications@rentecdirect\.com$/.test(a)) return false;
  if (!fromDomain(r, LEAD_SITES)) return false;
  if (fromDomain(r, ['facebookmail.com'])) return /\b(marketplace|listing|rental|interested)\b/i.test(r.subject) && LEAD_SUBJECT.test(r.subject);
  return /^(lead|leads|inquiries|inquiry)@/.test(a) || /@convo\./.test(a) || LEAD_SUBJECT.test(r.subject);
};
/** Scans: the office printer's "Scan from …" mail (sent through the itspector relay). */
/** Scanned Docs: mail the office scanners send. Matched on the subject (“Scan from …”, “Scanned from …”, “scan … reception”),
 *  or the scanner's own sender (sandip.smtp@itspector.com) with “scan” in the subject. Not every itspector.com sender:
 *  that matched people (Sandip Nanda <sandip@itspector.com>) and web forms, not scans. */
const isScan = (r: InboxRow) => /\bscan(ned)? from\b/i.test(r.subject) || /\bscan\b.*\breception\b/i.test(r.subject) || (addressOf(r.sender) === 'sandip.smtp@itspector.com' && /\bscan/i.test(r.subject));
/** Mailbox that receives the business's Zelle alerts (Truist "Money was sent to you with Zelle"). */
export const ZELLE_TO = 'mansasinghllc@gmail.com';
/** P2P tab (id `cashapp`): money received person-to-person that is posted by hand.
 *  Cash App: mail from cash@square.com saying someone paid you (older Zoho rows may hold only the sender name "Cash App").
 *  Zelle: "Money was sent to you with Zelle" sent to ZELLE_TO.
 *  Chime: "… sent you $N through Chime" — mail from chime.com, or a Google Voice text-message email carrying it
 *  (only the "sent you" notice; the later "transfer … has been claimed" text is the same money). */
const isCashApp = (r: InboxRow) => {
  const sender = addressOf(r.sender);
  const subject = r.subject.trim();
  const fromCashApp = sender === 'cash@square.com' || (!sender.includes('@') && /^cash\s*app\b/i.test(sender));
  if (fromCashApp && /^(payment received)\b|\bsent you \$|^you accepted \$|\bpaid you \$/i.test(subject)) return true;
  if (/\bsent you \$\s?[\d,.]+ (through|via|with|on) chime\b/i.test(`${subject} ${r.summary}`) && (/^new text message from\b/i.test(subject) || /(^|\.)chime\.com$/.test(sender.split('@')[1] || ''))) return true;
  return /^money was sent to you with zelle\b/i.test(subject) && (r.to.includes(ZELLE_TO) || r.accountEmail.toLowerCase() === ZELLE_TO);
};
/** An ACH / payment failure (the only Rentec mail that needs action). */
const ACH_FAILURE = /\bfail(ed|ure|s)?\b|\breturn(ed)?\b|\breject(ed|ion)?\b|\bdeclined\b|\bnsf\b|insufficient funds|\breversed\b/i;
export const isAchFailure = (subject: string) => ACH_FAILURE.test(subject);
/** Rentec tab: failed Rentec Direct payments only (ACH / e-check failed, returned, rejected, NSF …); other Rentec notices stay out. */
const isRentec = (r: InboxRow) => fromDomain(r, ['rentecdirect.com']) && !/^applications@/.test(addressOf(r.sender)) && isAchFailure(r.subject);

// ---- Inbox tab rules: built-in detection above, plus the owner's include/exclude conditions (Settings → Rules). ----
export type TabRules = Partial<Record<TabId | LegacyTabId, TabRule>>;
export const TABS: { id: TabId; label: string; view: InboxView }[] = [{ id: 'leads', label: '🏠 Leads', view: 'leads' }, { id: 'scans', label: '🖨 Scanned Docs', view: 'scans' }, { id: 'rentec', label: '🏦 Rentec', view: 'rentec' }, { id: 'cashapp', label: '💸 P2P', view: 'cashapp' }];
/** Built-in detection in words (keep in step with isLead / isScan / isRentec / isCashApp above). */
export const TAB_BUILTIN: Record<TabId, string[]> = {
  leads: [
    `From a listing site (${LEAD_SITES.join(', ')}) and: a lead/inquiry mailbox, a reply relay (@convo.…), or a subject like request, inquiry, lead, interested, application, tour, showing, question, contacted, message from, wants to`,
    'Facebook mail only when the subject mentions marketplace/listing/rental/interested and a lead word',
    'Never Rentec “Application Received” notices (applications@rentecdirect.com)'
  ],
  scans: ['Subject “Scan from …” / “Scanned from …”, or “scan … reception”', 'or from sandip.smtp@itspector.com with “scan” in the subject'],
  rentec: [
    'From rentecdirect.com (not applications@), and the subject is a failed payment: failed, returned, rejected, declined, NSF, insufficient funds, reversed',
    'Open until marked handled (mailbox read/unread does not change this)'
  ],
  cashapp: [
    'Cash App: from cash@square.com (or an older sender stored as “Cash App”), subject “Payment received”, “… sent you $”, “You accepted $” or “… paid you $” (not Payment sent / requests / statements / codes)',
    `Zelle: subject “Money was sent to you with Zelle”, sent to ${ZELLE_TO}`,
    'Chime: “… sent you $ through Chime”, from chime.com or a Google Voice text-message email (not the later “claimed” text)'
  ]
};
const BUILTIN: Record<TabId, (r: InboxRow) => boolean> = { leads: (r) => isLead(r), scans: (r) => isScan(r), rentec: (r) => isRentec(r), cashapp: (r) => isCashApp(r) };
/** A tab's saved rule; P2P (cashapp) falls back to the former Rent Payments rule until it is saved itself. */
export const tabRule = (rules: TabRules | undefined, tab: TabId) => rules?.[tab] ?? (tab === 'cashapp' ? rules?.rent : undefined);
const tabCondHit = (c: TabRuleCondition, r: InboxRow) => {
  const hay = c.field === 'from' ? r.sender : c.field === 'subject' ? r.subject : r.to.join(' ');
  if (c.op === 'regex') { try { return new RegExp(c.text, 'i').test(hay); } catch { return false; } }
  return hay.toLowerCase().includes(c.text.toLowerCase());
};
/** Is this email in the tab, and why: 'excluded' (your exclude wins), 'yours' (your include), 'built-in', or ''. */
export function tabReason(tab: TabId, r: InboxRow, rules?: TabRules): '' | 'excluded' | 'yours' | 'built-in' {
  const t = tabRule(rules, tab);
  if (t?.exclude?.some((c) => tabCondHit(c, r))) return 'excluded';
  if (t?.include?.some((c) => tabCondHit(c, r))) return 'yours';
  return t?.builtIn !== false && BUILTIN[tab](r) ? 'built-in' : '';
}
const inTab = (tab: TabId, r: InboxRow, rules?: TabRules) => { const w = tabReason(tab, r, rules); return w === 'yours' || w === 'built-in'; };

/** Every search word must appear in subject, sender, preview, account, provider, categories or view names. */
function matchesText(row: InboxRow, terms: string[]) {
  if (!terms.length) return true;
  const hay = `${row.subject} ${row.sender} ${row.to.join(' ')} ${row.summary} ${row.accountEmail} ${row.provider} ${row.categories.join(' ')} ${row.pipelines.join(' ')}`.toLowerCase().replace(/['’`]/g, '');
  // Older Zoho mail was stored with the sender's name only; a pasted "Name <address>" still finds it by the name.
  const noAddress = !row.sender.includes('@');
  return terms.every((term) => hay.includes(term) || (noAddress && term.includes('@')));
}

const PROPERTY_VIEWS: InboxView[] = ['leads', 'scans', 'rentec', 'cashapp', 'cc', 'statements', 'disputes', 'unsure', 'rent'];

/** `bodyHits`: `account\0messageId` of emails whose indexed body text matches the search (body-index.ts).
 *  `bodyFilter`: the same for the list header's Body box (`query.body`). */
export function queryInbox(rows: InboxRow[], query: InboxQuery, now = Date.now(), bodyHits?: Set<string>, tabs?: TabRules, bodyFilter?: Set<string>): InboxResult {
  const view = query.view || 'all';
  // Pasted senders (\"Dunkin' Rewards <noreply@…>\") search as words: brackets, quotes and commas are ignored.
  const terms = (query.q || '').toLowerCase().replace(/['’`]/g, '').replace(/[<>"(),;!?]/g, ' ').split(/\s+/).filter(Boolean);
  const sender = (query.sender || '').toLowerCase();
  const from = query.from ? Date.parse(query.from) : NaN;
  const to = query.to ? Date.parse(query.to) + 86_399_999 : NaN;
  // The web list uses -1 for all matches within the user's scoped mailbox.
  const pageSize = query.pageSize === -1 ? Math.max(1, rows.length) : Math.min(Math.max(Math.floor(query.pageSize || 50), 1), 500);

  // Counts reflect the whole (deduplicated) mailbox, narrowed only by account/provider scope.
  const scoped = rows.filter((r) => (!query.account || r.accountId === query.account) && (!query.provider || r.provider === query.provider) && (!query.folder || r.folders.includes(query.folder)));
  const counts: InboxResult['counts'] = { inbox: 0, all: scoped.length, unread: 0, unreadToday: 0, unreadWeek: 0, unreadMonth: 0, unreadOlder: 0, important: 0, needsReply: 0, recent: 0, read: 0, attention: 0, people: 0, bills: 0, bulk: 0, leads: 0, scans: 0, rentec: 0, cashapp: 0, cc: 0, statements: 0, disputes: 0, unsure: 0, rent: 0, categories: {}, accounts: {} };
  // Unread by age, non-overlapping, from the user's local midnight: Today; Last week = yesterday to 7 days back;
  // Last month = 8–30 days back; Month before = 31–60 days back. Each view is [start, end).
  const DAY = 86_400_000, day0 = query.dayStart ?? now - (now % DAY);
  const since: Record<string, [number, number]> = { 'unread-today': [day0, Infinity], 'unread-week': [day0 - 7 * DAY, day0], 'unread-month': [day0 - 30 * DAY, day0 - 7 * DAY], 'unread-older': [day0 - 60 * DAY, day0 - 30 * DAY] };
  const recentUnread = (r: InboxRow, v: string) => { if (!r.unread) return false; const t = Date.parse(r.receivedAt), [a, b] = since[v]; return t >= a && t < b; };
  for (const r of scoped) {
    if (r.inInbox) counts.inbox++;
    if (r.unread) counts.unread++;
    if (recentUnread(r, 'unread-today')) counts.unreadToday++;
    if (recentUnread(r, 'unread-week')) counts.unreadWeek++;
    if (recentUnread(r, 'unread-month')) counts.unreadMonth++;
    if (recentUnread(r, 'unread-older')) counts.unreadOlder++;
    if (r.importance === 'high') counts.important++;
    if (needsReply(r)) counts.needsReply++;
    if (!r.unread) counts.read++;
    if (isAttention(r, now)) counts.attention++;
    if (isPeople(r)) counts.people++;
    if (isBills(r, now)) counts.bills++;
    if (isBulk(r)) counts.bulk++;
    for (const c of r.categories) counts.categories[c] = (counts.categories[c] || 0) + 1;
  }
  // Leads, Scans and Rent span every folder of the account (mail filed out of the Inbox still counts).
  const accountRows = rows.filter((r) => (!query.account || r.accountId === query.account) && (!query.provider || r.provider === query.provider));
  // Both payment tabs count unresolved work: Rentec failures not handled and Cash App payments not posted.
  // `posted` stores either local action; mailbox read/unread is independent. `rent` (older app builds) is both.
  for (const r of accountRows) {
    if (inTab('leads', r, tabs)) counts.leads++;
    if (inTab('scans', r, tabs)) counts.scans++;
    if (!r.posted && inTab('rentec', r, tabs)) counts.rentec++;
    if (!r.posted && inTab('cashapp', r, tabs)) counts.cashapp++;
    if (!r.disputed && !r.unsure && isCreditCardAlert(r)) counts.cc++;
    if (isStatementAlert(r)) counts.statements++;
    if (r.disputed && isCreditCardAlert(r)) counts.disputes++;
    if (r.unsure && isCreditCardAlert(r)) counts.unsure++;
  }
  counts.rent = counts.rentec + counts.cashapp;
  counts.recent = Math.min(RECENT_COUNT, scoped.length);
  for (const r of rows) counts.accounts[r.accountId] = (counts.accounts[r.accountId] || 0) + 1;

  // Searching works like a mail client: the whole account (or all inboxes), every folder and tab — not just the tab/folder on screen.
  const searching = terms.length > 0;
  const textMatch = (r: InboxRow) => query.searchScope === 'subject'
    ? terms.every((term) => r.subject.toLowerCase().replace(/['’`]/g, '').includes(term))
    : query.searchScope === 'body'
      ? Boolean(bodyHits?.has(`${r.accountId}\u0000${r.messageId}`))
      : matchesText(r, terms) || Boolean(bodyHits?.has(`${r.accountId}\u0000${r.messageId}`));
  const pool = searching || PROPERTY_VIEWS.includes(view) ? accountRows : scoped;
  // Exception: a search on the P2P tab stays inside P2P (unposted first; read=all adds posted). "All mail" widens it.
  const p2pSearch = searching && view === 'cashapp';
  let filtered = pool.filter((r) => p2pSearch ? textMatch(r) && inTab('cashapp', r, tabs) && (query.read === 'all' || !r.posted) : searching ? textMatch(r) : (
    (view !== 'inbox' || r.inInbox) && (view !== 'unread' || r.unread) && (!(view in since) || recentUnread(r, view)) && (view !== 'important' || r.importance === 'high') && (view !== 'needs-reply' || needsReply(r))
    && (view !== 'read' || !r.unread)
    && (view !== 'attention' || isAttention(r, now)) && (view !== 'people' || isPeople(r)) && (view !== 'bills' || isBills(r, now)) && (view !== 'bulk' || isBulk(r))
    && (view !== 'leads' || inTab('leads', r, tabs)) && (view !== 'scans' || inTab('scans', r, tabs)) && (view !== 'rentec' || (inTab('rentec', r, tabs) && (query.read === 'all' || !r.posted))) && (view !== 'cashapp' || (inTab('cashapp', r, tabs) && (query.read === 'all' || !r.posted)))
    && (view !== 'cc' || (!r.disputed && !r.unsure && isCreditCardAlert(r))) && (view !== 'statements' || isStatementAlert(r)) && (view !== 'disputes' || (r.disputed && isCreditCardAlert(r))) && (view !== 'unsure' || (r.unsure && isCreditCardAlert(r)))
    && (view !== 'rent' || inTab('rentec', r, tabs) || inTab('cashapp', r, tabs))
    && (!sender || r.sender.toLowerCase().includes(sender))
    && (Number.isNaN(from) || Date.parse(r.receivedAt) >= from) && (Number.isNaN(to) || Date.parse(r.receivedAt) <= to)
    && (query.read !== 'unread' || r.unread) && (query.read !== 'read' || !r.unread)
    && (!query.category || r.categories.includes(query.category))
    && (query.importance !== 'high' || r.importance === 'high')
    && (!query.pipeline || r.copyIds.some((id) => id.startsWith(`${query.pipeline}:`)))
    && (!query.thread || r.threadId === query.thread)
    && (!query.kind || r.kinds.some((k) => query.pipeline ? k === `${query.pipeline}:${query.kind}` : k.endsWith(`:${query.kind}`)))
    && (!query.saved || r.savedKind === query.saved)
    && textMatch(r)));
  // List-header column filters narrow whatever is shown, a search included.
  const colSubject = (query.subject || '').toLowerCase(), colMailbox = (query.mailbox || '').toLowerCase();
  const colBody = query.body ? bodyFilter || new Set<string>() : null;
  if (colSubject || colMailbox || colBody || (searching && (sender || !Number.isNaN(from) || !Number.isNaN(to)))) filtered = filtered.filter((r) =>
    (!colSubject || r.subject.toLowerCase().includes(colSubject))
    && (!colMailbox || r.accountEmail.toLowerCase().includes(colMailbox) || r.to.some((t) => t.includes(colMailbox)))
    && (!colBody || colBody.has(`${r.accountId}\u0000${r.messageId}`))
    && (!sender || r.sender.toLowerCase().includes(sender))
    && (Number.isNaN(from) || Date.parse(r.receivedAt) >= from) && (Number.isNaN(to) || Date.parse(r.receivedAt) <= to));
  // Payment tabs hide resolved rows unless read=all; then unresolved first (newest first within each group).
  if ((view === 'rentec' && !searching) || view === 'cashapp') { filtered.sort((a, b) => Number(Boolean(a.posted)) - Number(Boolean(b.posted))); }
  // Saved coupons: soonest expiry first.
  if (query.saved) filtered.sort((a, b) => (a.savedExpiry || '9999').localeCompare(b.savedExpiry || '9999')); // no expiry last
  // Recent is simply the newest messages, no paging.
  if (view === 'recent') { const rows = filtered.slice(0, RECENT_COUNT); return { rows, total: rows.length, page: 1, pageSize: RECENT_COUNT, pages: 1, counts: { ...counts, recent: Math.min(RECENT_COUNT, filtered.length) } }; }
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(Math.max(Math.floor(query.page || 1), 1), pages);
  return { rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, pages, counts };
}
