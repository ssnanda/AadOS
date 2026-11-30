// Unified inbox: one row per source message across every connected account and view.
// Pure module (type-only imports) so it can be tested with `node --test`.
import type { LegacyTabId, MailAccount, Pipeline, PipelineItem, TabId, TabRule, TabRuleCondition } from './aados-store';
import { classify, couponExpiry, detectAction, importance, type ActionKind } from './categories.ts';
import { recipients } from '../recipients.ts';

export type InboxView = 'inbox' | 'all' | 'unread' | 'important' | 'needs-reply' | 'recent' | 'read' | 'attention' | 'people' | 'bills' | 'bulk' | 'leads' | 'scans' | 'rentec' | 'cashapp' | 'rent';
export type InboxQuery = {
  view?: InboxView; account?: string; provider?: string; sender?: string; from?: string; to?: string;
  read?: 'read' | 'unread' | ''; category?: string; importance?: 'high' | ''; pipeline?: string; thread?: string; folder?: string;
  /** Parsed kind of the copy in `pipeline` (Shopping: order, shipping, return, coupon, other). */
  kind?: string;
  /** Saved value on the message (Shopping tiles: Coupons, Gift Cards). */
  saved?: 'coupon' | 'gift-card' | '';
  q?: string; page?: number; pageSize?: number;
};
export type InboxRow = {
  key: string; id: string; pipelineId: string; messageId: string; subject: string; sender: string; receivedAt: string; summary: string;
  /** Addresses the message was sent to (lower-case; aliases included). */
  to: string[];
  unread: boolean; accountId: string; accountEmail: string; provider: 'zoho' | 'gmail' | ''; categories: string[];
  importance: 'high' | 'normal'; action: ActionKind | null; actionReason: string; due: string; reviewed: boolean; followUp: string;
  /** When the payment was marked posted (Cash App) / the ACH failure handled (Rentec); '' = not yet. */
  posted: string;
  /** A Rentec Direct ACH / payment failure (shown unread until handled). Notices (autopay on/changed/cancelled) are not. */
  achFailure: boolean;
  savedKind: 'coupon' | 'gift-card' | ''; savedExpiry: string;
  /** `${pipelineId}:${kind}` for each view copy (the parsed kind differs per view parser). */
  kinds: string[];
  inInbox: boolean; threadId: string; threadCount: number; pipelines: string[]; copyIds: string[]; folders: string[];
};
export type InboxResult = {
  rows: InboxRow[]; total: number; page: number; pageSize: number; pages: number;
  counts: { inbox: number; all: number; unread: number; important: number; needsReply: number; recent: number; read: number; attention: number; people: number; bills: number; bulk: number; leads: number; scans: number; rentec: number; cashapp: number; rent: number; categories: Record<string, number>; accounts: Record<string, number> };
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
      followUp: copies.find((c) => c.followUp)?.followUp,
      posted: copies.find((c) => c.posted)?.posted,
      savedValue: copies.find((c) => c.savedValue)?.savedValue,
      savedValueDismissed: copies.some((c) => c.savedValueDismissed)
    };
    const ctx = { accountEmail: account?.email, familyNames: input.familyNames, now: input.now };
    const categories = classify(merged, ctx);
    const suggestion = detectAction(merged, ctx);
    const automaticCouponExpiry = couponExpiry(merged, ctx);
    const threadId = copies.find((c) => c.threadId)?.threadId || '';
    if (threadId) threads.set(`${accountId}:${threadId}`, (threads.get(`${accountId}:${threadId}`) || 0) + 1);
    rows.push({
      key, id: first.id, pipelineId: first.pipelineId, messageId: first.messageId, subject: first.subject, sender: first.sender,
      to: recipients(copies.find((c) => c.to)?.to),
      receivedAt: first.receivedAt, summary: first.summary,
      // Opened in AadOS on any copy counts as read; otherwise unread only if every synced copy says unread.
      unread: copies.every((c) => c.unread !== false),
      accountId, accountEmail: account?.email || '', provider: account?.provider || '', categories,
      importance: importance(merged, categories, ctx), action: suggestion?.kind || null, actionReason: suggestion?.reason || '', due: suggestion?.due || '',
      reviewed: merged.actionState === 'reviewed', followUp: merged.followUp || '', posted: merged.posted || '', achFailure: /rentec/i.test(first.sender) && isAchFailure(first.subject),
      savedKind: merged.savedValue?.kind || (automaticCouponExpiry ? 'coupon' : ''), savedExpiry: merged.savedValue?.expiresOn || automaticCouponExpiry,
      inInbox: copies.some((c) => byPipeline.get(c.pipelineId)?.system), threadId, threadCount: 1,
      pipelines: [...new Set(copies.map((c) => byPipeline.get(c.pipelineId)).filter((p): p is Pipeline => Boolean(p && !p.system)).map((p) => p.name))],
      copyIds: copies.map((c) => c.id),
      kinds: [...new Set(copies.filter((c) => c.kind).map((c) => `${c.pipelineId}:${c.kind}`))],
      folders: [...new Set(copies.map((c) => itemFolder(c, byPipeline.get(c.pipelineId))).filter(Boolean))]
    });
  }
  for (const row of rows) if (row.threadId) row.threadCount = threads.get(`${row.accountId}:${row.threadId}`) || 1;
  return rows.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.key.localeCompare(b.key));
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
  if (/^applications@rentecdirect\.com$/.test(a)) return true;
  if (!fromDomain(r, LEAD_SITES)) return false;
  if (fromDomain(r, ['facebookmail.com'])) return /\b(marketplace|listing|rental|interested)\b/i.test(r.subject) && LEAD_SUBJECT.test(r.subject);
  return /^(lead|leads|inquiries|inquiry)@/.test(a) || /@convo\./.test(a) || LEAD_SUBJECT.test(r.subject);
};
/** Scans: the office printer's "Scan from …" mail (sent through the itspector relay). */
const isScan = (r: InboxRow) => /\bscan(ned)? from\b/i.test(r.subject) || /\bscan\b.*\breception\b/i.test(r.subject) || addressOf(r.sender) === 'sandip.smtp@itspector.com' || /itspector/i.test(r.sender);
/** Cash App tab: money received by hand (posted manually) — Cash App, Zelle (any bank's alert), Venmo, PayPal, and
 *  tenants' own rent emails or forwarded payment proof. Not money you sent, requests, codes or statements, and not Rentec. */
const SENT_BY_YOU = /\byou sent\b|\byou paid\b|\byou requested\b|requested money|\bstatements?\b|\bcode\b|unlinked|privacy/i;
const NOT_A_PAYMENT = /\brent (charge|overdue|due|increase|reminder|notice)|\bpast due\b|\boverdue\b|late fee|\bfor rent\b|\brental account\b|\bproperty\b/i;
const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
const TENANT_PAYMENT = new RegExp(`payment (received|confirmation|sent)|\\b(paid|sent)\\b.*\\$\\d|\\brent\\b.*\\b(paid|payment|partial|receipt)\\b|\\b(paid|payment|partial|receipt)\\b.*\\brent\\b|\\brent\\b\\s*(for\\s+)?(\\d{1,2}/\\d{2,4}|${MONTH}\\b)`, 'i');
const isCashApp = (r: InboxRow) => {
  const a = addressOf(r.sender), s = r.subject.trim();
  if (fromDomain(r, ['rentecdirect.com'])) return false;
  if (SENT_BY_YOU.test(s) && !/^(fw|fwd):/i.test(s)) return false;
  if (a === 'cash@square.com' || /^cash ?app\b/.test(a)) return /\bsent you \$|^you accepted \$|\bpaid you \$/i.test(s);
  // Zelle alerts come from the bank (Truist: alertnotifications@message.truist.com, "Money was sent to you with Zelle"; older BB&T: alerts@zelle.bbt.com).
  if (/zelle/i.test(s) || a.includes('zelle')) return /sent to you|you('ve)? (received|got)|received|deposited|payment of \$.* has been sent/i.test(s);
  if (fromDomain(r, ['venmo.com'])) return /\bpaid you \$/i.test(s);
  if (fromDomain(r, ['paypal.com'])) return /you('ve)? got money|sent you \$|payment received/i.test(s);
  // A tenant reporting a payment ("Rent 9/2026 partial", "Rent paid") or forwarding a receipt ("… Payment Received …").
  // Not rent-charge / overdue / late-fee threads (conversations, not money in), listing or "for rent" mail, or bulk mail.
  if (NOT_A_PAYMENT.test(s) || isBulk(r) || fromDomain(r, LEAD_SITES)) return false;
  return TENANT_PAYMENT.test(s);
};
/** An ACH / payment failure (the only Rentec mail that needs action). */
const ACH_FAILURE = /\bfail(ed|ure|s)?\b|\breturn(ed)?\b|\breject(ed|ion)?\b|\bdeclined\b|\bnsf\b|insufficient funds|\breversed\b/i;
export const isAchFailure = (subject: string) => ACH_FAILURE.test(subject);
/** Rentec tab: failed Rentec Direct payments only (ACH / e-check failed, returned, rejected, NSF …); other Rentec notices stay out. */
const isRentec = (r: InboxRow) => fromDomain(r, ['rentecdirect.com']) && !/^applications@/.test(addressOf(r.sender)) && isAchFailure(r.subject);

// ---- Inbox tab rules: built-in detection above, plus the owner's include/exclude conditions (Settings → Rules). ----
export type TabRules = Partial<Record<TabId | LegacyTabId, TabRule>>;
export const TABS: { id: TabId; label: string; view: InboxView }[] = [{ id: 'leads', label: '🏠 Leads', view: 'leads' }, { id: 'scans', label: '🖨 Scanned Docs', view: 'scans' }, { id: 'rentec', label: '🏦 Rentec', view: 'rentec' }, { id: 'cashapp', label: '💵 Cash App', view: 'cashapp' }];
/** Built-in detection in words (keep in step with isLead / isScan / isRentec / isCashApp above). */
export const TAB_BUILTIN: Record<TabId, string[]> = {
  leads: [
    'From applications@rentecdirect.com (Rentec applications), or',
    `From a listing site (${LEAD_SITES.join(', ')}) and: a lead/inquiry mailbox, a reply relay (@convo.…), or a subject like request, inquiry, lead, interested, application, tour, showing, question, contacted, message from, wants to`,
    'Facebook mail only when the subject mentions marketplace/listing/rental/interested and a lead word'
  ],
  scans: ['Subject “Scan from …” / “Scanned from …”, or “scan … reception”', 'or from sandip.smtp@itspector.com, or a sender containing “itspector”'],
  rentec: [
    'From rentecdirect.com (not applications@), and the subject is a failed payment: failed, returned, rejected, declined, NSF, insufficient funds, reversed',
    'Unread until marked handled'
  ],
  cashapp: [
    'Not Rentec, and not when the subject says you sent / you paid / you requested / statement / code (unless forwarded)',
    'Cash App (cash@square.com): “sent you $”, “You accepted $”, “paid you $”',
    'Zelle (subject or sender): sent to you / received / deposited',
    'Venmo “paid you $” · PayPal “you’ve got money”, “sent you $”, “payment received”',
    'Otherwise a tenant payment: “payment received/confirmation/sent”, “paid/sent … $”, rent + paid/payment/partial/receipt, or “Rent 9/2026” / “Rent Nov”',
    'Never: rent charge / overdue / past due / late fee / reminder threads, “for rent” / rental account / property mail, bulk mail or listing sites'
  ]
};
const BUILTIN: Record<TabId, (r: InboxRow) => boolean> = { leads: (r) => isLead(r), scans: (r) => isScan(r), rentec: (r) => isRentec(r), cashapp: (r) => isCashApp(r) };
/** A tab's saved rule; Cash App falls back to the former Rent Payments rule until it is saved itself. */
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

const PROPERTY_VIEWS: InboxView[] = ['leads', 'scans', 'rentec', 'cashapp', 'rent'];
/** Rentec tab display: an ACH failure is unread until handled; every other Rentec notice reads as read. */
const rentecRow = (r: InboxRow): InboxRow => ({ ...r, unread: r.achFailure && !r.posted });

/** `bodyHits`: `account\0messageId` of emails whose indexed body text matches the search (body-index.ts). */
export function queryInbox(rows: InboxRow[], query: InboxQuery, now = Date.now(), bodyHits?: Set<string>, tabs?: TabRules): InboxResult {
  const view = query.view || 'all';
  // Pasted senders (\"Dunkin' Rewards <noreply@…>\") search as words: brackets, quotes and commas are ignored.
  const terms = (query.q || '').toLowerCase().replace(/['’`]/g, '').replace(/[<>"(),;!?]/g, ' ').split(/\s+/).filter(Boolean);
  const sender = (query.sender || '').toLowerCase();
  const from = query.from ? Date.parse(query.from) : NaN;
  const to = query.to ? Date.parse(query.to) + 86_399_999 : NaN;
  const pageSize = Math.min(Math.max(Math.floor(query.pageSize || 50), 1), 200);

  // Counts reflect the whole (deduplicated) mailbox, narrowed only by account/provider scope.
  const scoped = rows.filter((r) => (!query.account || r.accountId === query.account) && (!query.provider || r.provider === query.provider) && (!query.folder || r.folders.includes(query.folder)));
  const counts: InboxResult['counts'] = { inbox: 0, all: scoped.length, unread: 0, important: 0, needsReply: 0, recent: 0, read: 0, attention: 0, people: 0, bills: 0, bulk: 0, leads: 0, scans: 0, rentec: 0, cashapp: 0, rent: 0, categories: {}, accounts: {} };
  for (const r of scoped) {
    if (r.inInbox) counts.inbox++;
    if (r.unread) counts.unread++;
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
  // Rentec counts open ACH failures; Cash App counts payments not yet posted. `rent` (older app builds) is both.
  for (const r of accountRows) {
    if (inTab('leads', r, tabs)) counts.leads++;
    if (inTab('scans', r, tabs)) counts.scans++;
    if (!r.posted && r.achFailure && inTab('rentec', r, tabs)) counts.rentec++;
    if (!r.posted && inTab('cashapp', r, tabs)) counts.cashapp++;
  }
  counts.rent = counts.rentec + counts.cashapp;
  counts.recent = Math.min(RECENT_COUNT, scoped.length);
  for (const r of rows) counts.accounts[r.accountId] = (counts.accounts[r.accountId] || 0) + 1;

  // Searching works like a mail client: the whole account (or all inboxes), every folder and tab — not just the tab/folder on screen.
  const searching = terms.length > 0;
  const textMatch = (r: InboxRow) => matchesText(r, terms) || Boolean(bodyHits?.has(`${r.accountId}\u0000${r.messageId}`));
  const pool = searching || PROPERTY_VIEWS.includes(view) ? accountRows : scoped;
  let filtered = pool.filter((r) => searching ? textMatch(r) : (
    (view !== 'inbox' || r.inInbox) && (view !== 'unread' || r.unread) && (view !== 'important' || r.importance === 'high') && (view !== 'needs-reply' || needsReply(r))
    && (view !== 'read' || !r.unread)
    && (view !== 'attention' || isAttention(r, now)) && (view !== 'people' || isPeople(r)) && (view !== 'bills' || isBills(r, now)) && (view !== 'bulk' || isBulk(r))
    && (view !== 'leads' || inTab('leads', r, tabs)) && (view !== 'scans' || inTab('scans', r, tabs)) && (view !== 'rentec' || inTab('rentec', r, tabs)) && (view !== 'cashapp' || inTab('cashapp', r, tabs))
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
  // Rentec: open ACH failures first (newest first within each group).
  if (view === 'rentec' && !searching) { filtered = filtered.map(rentecRow); filtered.sort((a, b) => Number(b.unread) - Number(a.unread)); }
  // Saved coupons: soonest expiry first.
  if (query.saved === 'coupon') filtered.sort((a, b) => (a.savedExpiry || '9999').localeCompare(b.savedExpiry || '9999')); // no expiry last
  // Recent is simply the newest messages, no paging.
  if (view === 'recent') { const rows = filtered.slice(0, RECENT_COUNT); return { rows, total: rows.length, page: 1, pageSize: RECENT_COUNT, pages: 1, counts: { ...counts, recent: Math.min(RECENT_COUNT, filtered.length) } }; }
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(Math.max(Math.floor(query.page || 1), 1), pages);
  return { rows: filtered.slice((page - 1) * pageSize, page * pageSize), total: filtered.length, page, pageSize, pages, counts };
}
