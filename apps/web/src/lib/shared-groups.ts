// The two sides of the business, each with its own menu entry (`nav`) and "All" list on Shared mailboxes. Which mailboxes
// belong to each side, in what order, is the owner's saved layout (Settings → Mail & People → Shared mailboxes; stored as
// AadOSState.sharedLayout). Mailboxes are matched by their Zoho name (case and spaces ignored); one in neither side shows
// under "Other". `boxes` below is only the starting layout, used until the owner saves one.
export const SHARED_GROUPS = [
  { id: 'nanda', name: 'Nanda & Company', nav: 'SM NAC', boxes: ['hoa', 'insurance', 'invoice', 'sec8', 'VO', 'NC Registered Agent', 'leads'] },
  { id: 'wozig', name: 'Wozig', nav: 'SM Wozig', boxes: ['w-fountain', 'z-insurance', 'z-invoice', 'z-sales', 'closing', 'do not reply', 'Mallard Forest', 'team', 'z-grenelefe', 'z-mason', 'z-mcc', 'legal'] }
] as const;

/** Mailbox names per side, in the owner's order; `readBelow`: mailboxes with no unread mail sort below the ones with. */
export type SharedLayout = { groups: Record<string, string[]>; readBelow: boolean };

const key = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();

export const DEFAULT_LAYOUT: SharedLayout = { groups: Object.fromEntries(SHARED_GROUPS.map((g) => [g.id, [...g.boxes]])), readBelow: true };

/** A stored layout made safe: known sides only, each name once across both sides. */
export function layoutOf(raw?: unknown): SharedLayout {
  const r = raw && typeof raw === 'object' ? (raw as Partial<SharedLayout>) : null;
  if (!r || !r.groups || typeof r.groups !== 'object') return DEFAULT_LAYOUT;
  const seen = new Set<string>(), groups: Record<string, string[]> = {};
  for (const g of SHARED_GROUPS) {
    const list = Array.isArray(r.groups[g.id]) ? r.groups[g.id] : [];
    groups[g.id] = list.map((n) => String(n).slice(0, 120).trim()).filter((n) => n && !seen.has(key(n)) && seen.add(key(n)));
  }
  return { groups, readBelow: r.readBelow !== false };
}

/** Group id of a mailbox by its name, or '' when it belongs to neither. */
export function groupIn(layout: SharedLayout, boxName: string): string {
  const k = key(boxName);
  for (const [id, names] of Object.entries(layout.groups)) if (names.some((n) => key(n) === k)) return id;
  return '';
}

/** Mailboxes in the owner's order (unlisted ones after, by name); with readBelow, the ones with unread mail first. */
export function sortBoxes<T extends { name: string; unread: number }>(layout: SharedLayout, boxes: T[]): T[] {
  const rank = new Map<string, number>();
  for (const names of Object.values(layout.groups)) names.forEach((n, i) => rank.set(key(n), i));
  const pos = (b: T) => rank.get(key(b.name)) ?? Number.MAX_SAFE_INTEGER;
  return [...boxes].sort((a, b) => (layout.readBelow ? Number(b.unread > 0) - Number(a.unread > 0) : 0) || pos(a) - pos(b) || a.name.localeCompare(b.name));
}

/** Group id of a mailbox in the starting layout (callers without the stored layout). */
export const groupOf = (boxName: string) => groupIn(DEFAULT_LAYOUT, boxName);

/** Invoice mailboxes: every email gets exactly one invoice-status tag. */
export const PAYMENT_BOXES = ['invoice', 'z-invoice'];
/** In menu order; `name` is what a missing one is created as. Same list as _invoiceStatuses in the Flutter app. */
export const PAYMENT_STATUSES = [
  { key: 'unpaid', name: 'UNPAID', color: '#d83a3a' },
  { key: 'paid', name: 'PAID', color: '#2a9d5c' },
  { key: 'autopay', name: 'AUTOPAY', color: '#2f7cf6' },
  { key: 'contract', name: 'CONTRACT', color: '#6a4fe0' },
  { key: 'quote', name: 'QUOTE', color: '#e8862a' },
  { key: 'not an invoice', name: 'NOT-AN-INVOICE', color: '#6b7280' }
];
/** z-invoice@ also gets vendor notices that are no invoices at all (pool service summaries). */
const Z_INVOICE_STATUSES = [...PAYMENT_STATUSES, { key: 'junk', name: 'JUNK', color: '#6b7280' }];
/** Every status of either invoice mailbox. */
export const PAYMENT_TAGS = Z_INVOICE_STATUSES.map((t) => t.key);
export const INSURANCE_STATUSES = [
  { key: 'posted', name: 'POSTED', color: '#3157de', hint: 'Renters insurance posted' },
  { key: 'unpaid', name: 'UNPAID', color: '#d83a3a', hint: 'Property insurance unpaid' },
  { key: 'paid', name: 'PAID', color: '#2a9d5c', hint: 'Property insurance paid' },
  { key: 'audit', name: 'AUDIT', color: '#6a4fe0', hint: 'Insurance policy audit' },
  { key: 'claim', name: 'CLAIM', color: '#bd6012', hint: 'Insurance claim' }
];
export const SHOP_STATUSES = [
  { key: 'verified', name: 'VERIFIED', color: '#2a9d5c' },
  { key: 'unverified', name: 'UNVERIFIED', color: '#e8862a' },
  { key: 'junk', name: 'JUNK', color: '#6b7280' },
  { key: 'old', name: 'OLD', color: '#6753b8' }
];
/** Computed when no Shop status tag is present, independent of any legacy UNVERIFIED tag. */
export const SHOP_DEFAULT = 'unverified';
/** The Shop statuses that are real Zoho tags. */
export const SHOP_TAGS = SHOP_STATUSES.map((t) => t.key).filter((k) => k !== SHOP_DEFAULT);

/** One button in the top row (view filters). `nolabel` is "No Status": emails carrying none of the mailbox's statuses. */
export type MailboxView = 'nolabel' | 'unread' | 'today' | 'week' | 'month' | 'older' | 'all';
export type MailboxStatus = { key: string; name: string; color: string; hint?: string };
/**
 * What a kind of shared mailbox shows above the email list. Every mailbox has the same two rows: view filters, then status
 * filters (hidden while `statuses` is empty). To give a mailbox its own filters, add or edit a profile here; the web page and
 * the feed API read it. The Flutter app keeps its own copy (_statusesFor in apps/mobile/lib/shared/shared_screen.dart).
 */
export type MailboxProfile = {
  id: string;
  /** Zoho mailbox names, lower case. */
  boxes: string[];
  /** Row 1, in order. Age views still hide when empty or when they equal Unread. */
  views: MailboxView[];
  /** Unread hides at 0, unless it is the open view. */
  hideEmptyUnread?: boolean;
  /** Row 2, in order. An email has at most one of these. */
  statuses: MailboxStatus[];
  /** The status that is no Zoho tag: it means none of the others is present. */
  computed?: string;
  /** The status the "All" button sits in front of; without it the row has no All. */
  allBefore?: string;
  /** Choosing a view clears the chosen status; the status row's All opens All mail (a search stays). */
  viewClearsStatus?: boolean;
  /** Open on All mail with this status: every time, or only when nothing is unread. Otherwise the mailbox opens on Unread. */
  opensOn?: { status: string; when: 'always' | 'nothing unread' };
  /** Emails without a status whose subject matches (SQL LIKE, any case) are tagged JUNK in Zoho by the junk job. */
  junkSubject?: string;
  /** Bills here get a community tag by account number (the owner's list in Settings, lib/community-accounts.ts). */
  communityBills?: boolean;
  /** Which parser reads details from an opened email. */
  parser?: 'invoice' | 'insurance' | 'leads';
};
const AGE_VIEWS: MailboxView[] = ['unread', 'today', 'week', 'month', 'older', 'all'];
/** Mailboxes named in no profile. */
export const PLAIN_PROFILE: MailboxProfile = { id: 'plain', boxes: [], views: AGE_VIEWS, statuses: [] };
const INVOICE_PROFILE: MailboxProfile = { id: 'invoice', boxes: ['invoice'], views: ['nolabel', ...AGE_VIEWS], hideEmptyUnread: true, statuses: PAYMENT_STATUSES, viewClearsStatus: true, opensOn: { status: 'unpaid', when: 'nothing unread' }, parser: 'invoice' };
export const MAILBOX_PROFILES: MailboxProfile[] = [
  { id: 'shop', boxes: ['shop'], views: ['unread', 'all'], hideEmptyUnread: true, statuses: SHOP_STATUSES, computed: SHOP_DEFAULT, allBefore: 'verified', opensOn: { status: SHOP_DEFAULT, when: 'always' } },
  INVOICE_PROFILE,
  { ...INVOICE_PROFILE, id: 'z-invoice', boxes: ['z-invoice'], statuses: Z_INVOICE_STATUSES, allBefore: 'unpaid', junkSubject: 'aquatech%visit summary%', communityBills: true },
  { id: 'insurance', boxes: ['insurance', 'z-insurance', 'z-insurnace'], views: AGE_VIEWS, statuses: INSURANCE_STATUSES, allBefore: 'paid', parser: 'insurance' },
  { id: 'leads', boxes: ['leads'], views: AGE_VIEWS, statuses: [], parser: 'leads' }
];
export const profileOf = (boxName: string): MailboxProfile => MAILBOX_PROFILES.find((p) => p.boxes.includes(key(boxName))) ?? PLAIN_PROFILE;
/** The profile's statuses that are real Zoho tags. */
export const statusTags = (p: MailboxProfile) => p.statuses.map((t) => t.key).filter((k) => k !== p.computed);
const STATUS_KEYS = new Set(MAILBOX_PROFILES.flatMap((p) => p.statuses.map((t) => t.key)));

export const isShopBox = (boxName: string) => profileOf(boxName).id === 'shop';
/** A tag's name for comparing. A status is the same one written with spaces, hyphens or underscores. */
export function tagKey(name: string) {
  const k = name.trim().toLowerCase(), spaced = k.replace(/[\s_-]+/g, ' ');
  return STATUS_KEYS.has(spaced) ? spaced : k;
}
export const isPaymentBox = (boxName: string) => profileOf(boxName).parser === 'invoice';

/**
 * Property (invoice@) / community (z-invoice@) guessed from an email's text; same rules as the Flutter app's
 * _guessPlaces in apps/mobile/lib/shared/shared_screen.dart (keep the two in step). The vocabulary is the mailbox's own
 * non-status tags. A tag matches when, as whole words with punctuation dropped and street suffixes shortened
 * (Street → st …), the text contains: the full name; or for an address ("123 Main St") its number and first street word;
 * or the name minus generic words ("Mason HOA" → "mason"). Longest match first, at most two, none when the email already
 * carries one of the place tags.
 */
const STREET_WORDS: Record<string, string> = {
  street: 'st', road: 'rd', drive: 'dr', avenue: 'ave', av: 'ave', lane: 'ln', court: 'ct', circle: 'cir',
  boulevard: 'blvd', place: 'pl', parkway: 'pkwy', terrace: 'ter', trail: 'trl', highway: 'hwy'
};
const GENERIC_PLACE_WORDS = new Set([
  'the', 'of', 'at', 'and', 'hoa', 'poa', 'coa', 'association', 'assoc', 'assn', 'community', 'communities', 'homeowners',
  'homeowner', 'owners', 'property', 'properties', 'condominium', 'condominiums', 'condo', 'condos', 'inc', 'llc', 'unit'
]);
/** Communities whose tag is an abbreviation: the tag, and the name that mail and bills spell out. */
const COMMUNITY_NAMES = [{ tag: 'FG', name: 'fountaingrove' }, { tag: 'GRE', name: 'grenelefe' }];
const placeWords = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean).map((w) => STREET_WORDS[w] ?? w);
const placePhrases = new Map<string, string[]>();
function phrasesOf(name: string) {
  const k = key(name);
  let out = placePhrases.get(k);
  if (!out) {
    const words = placeWords(name), core = words.filter((w) => !GENERIC_PLACE_WORDS.has(w)).join(' ');
    out = [...new Set([words.join(' '), words.length >= 2 && /^\d+$/.test(words[0]) ? `${words[0]} ${words[1]}` : '', core.length >= 3 ? core : '', ...COMMUNITY_NAMES.filter((c) => key(c.tag) === k).map((c) => c.name)])].filter(Boolean);
    placePhrases.set(k, out);
  }
  return out;
}
type GuessMail = { subject: string; summary: string; from: string; tags: string[]; purchase?: { vendor: string; bill?: { customer: string } } };
/** The community tag a bill's customer name calls for when the mailbox does not have it yet ('' = none). */
export function newCommunity(msg: GuessMail, boxTags: { name: string }[]) {
  const customer = ` ${placeWords(msg.purchase?.bill?.customer ?? '').join(' ')} `;
  const tag = COMMUNITY_NAMES.find((c) => customer.includes(` ${c.name} `))?.tag ?? '';
  return tag && !boxTags.some((t) => key(t.name) === key(tag)) ? tag : '';
}
export function guessPlaces<T extends { id: string; name: string }>(msg: GuessMail, boxTags: T[]): T[] {
  const places = boxTags.filter((t) => !PAYMENT_TAGS.includes(tagKey(t.name)));
  const bill = msg.purchase?.bill;
  // A bill can need two tags (vendor and community), so the first one does not end the suggestions.
  if (!places.length || (!bill && msg.tags.some((id) => places.some((t) => t.id === id)))) return [];
  const text = ` ${placeWords(`${msg.subject} ${msg.summary} ${msg.from.replace(/<[^>]*>/g, ' ')} ${bill ? `${msg.purchase?.vendor} ${bill.customer}` : ''}`).join(' ')} `;
  const hits = new Map<string, { tag: T; len: number }>();
  for (const t of places) {
    if (msg.tags.includes(t.id)) continue;
    const p = phrasesOf(t.name).find((x) => text.includes(` ${x} `));
    if (p && (hits.get(key(t.name))?.len ?? 0) < p.length) hits.set(key(t.name), { tag: t, len: p.length });
  }
  return [...hits.values()].sort((a, b) => b.len - a.len).slice(0, 2).map((h) => h.tag);
}

export const mailboxParser = (boxName: string) => profileOf(boxName).parser ?? null;
