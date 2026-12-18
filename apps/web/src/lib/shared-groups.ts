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

/** What a mailbox's number in the list counts: unread emails, and read ones with a red status (`red`). */
export const needsYou = (b: { unread: number; red?: number }) => b.unread + (b.red ?? 0);
/** Mailboxes in the owner's order (unlisted ones after, by name); with readBelow, the ones that need you first. */
export function sortBoxes<T extends { name: string; unread: number; red?: number }>(layout: SharedLayout, boxes: T[]): T[] {
  const rank = new Map<string, number>();
  for (const names of Object.values(layout.groups)) names.forEach((n, i) => rank.set(key(n), i));
  const pos = (b: T) => rank.get(key(b.name)) ?? Number.MAX_SAFE_INTEGER;
  return [...boxes].sort((a, b) => (layout.readBelow ? Number(needsYou(b) > 0) - Number(needsYou(a) > 0) : 0) || pos(a) - pos(b) || a.name.localeCompare(b.name));
}

/** Group id of a mailbox in the starting layout (callers without the stored layout). */
export const groupOf = (boxName: string) => groupIn(DEFAULT_LAYOUT, boxName);

/** Invoice mailboxes: every email gets exactly one invoice-status tag. */
export const PAYMENT_BOXES = ['invoice', 'z-invoice'];
/** Status colors: a red status needs attention (it counts with unread mail in the mailbox list), every other one is green. */
export const RED = '#d83a3a', GREEN = '#2a9d5c';
export const statusColor = (red?: boolean) => (red ? RED : GREEN);
/** In menu order; `name` is what a missing one is created as. Same list as _invoiceStatuses in the Flutter app. */
export const PAYMENT_STATUSES: MailboxStatus[] = [
  { key: 'unpaid', name: 'UNPAID', color: RED, red: true },
  { key: 'paid', name: 'PAID', color: GREEN, red: false },
  { key: 'autopay', name: 'AUTOPAY', color: GREEN, red: false },
  { key: 'contract', name: 'CONTRACT', color: GREEN, red: false },
  { key: 'quote', name: 'QUOTE', color: GREEN, red: false },
  { key: 'not an invoice', name: 'NOT-AN-INVOICE', color: GREEN, red: false }
];
/** z-invoice@ also has invoices waiting for a community's board, and vendor notices that are no invoices at all (pool service
 *  summaries). */
const Z_INVOICE_STATUSES: MailboxStatus[] = [PAYMENT_STATUSES[0], { key: 'pending board', name: 'PENDING-BOARD', color: RED, red: true, hint: 'Waiting for board approval' }, ...PAYMENT_STATUSES.slice(1), { key: 'junk', name: 'JUNK', color: GREEN, red: false, auto: ['AquaTech * Visit Summary'] }];
/** Every status of either invoice mailbox. */
export const PAYMENT_TAGS = Z_INVOICE_STATUSES.map((t) => t.key);
export const INSURANCE_STATUSES: MailboxStatus[] = [
  { key: 'posted', name: 'POSTED', color: GREEN, red: false, hint: 'Renters insurance posted' },
  { key: 'unpaid', name: 'UNPAID', color: RED, red: true, hint: 'Property insurance unpaid' },
  { key: 'paid', name: 'PAID', color: GREEN, red: false, hint: 'Property insurance paid' },
  { key: 'audit', name: 'AUDIT', color: GREEN, red: false, hint: 'Insurance policy audit' },
  { key: 'claim', name: 'CLAIM', color: GREEN, red: false, hint: 'Insurance claim' }
];
/** Shop marketing: points and rewards, promotions, surveys; never a subject that looks like a receipt or an order. */
const SHOP_MARKETING = {
  auto: ['earn points', 'earned points', 'bonus points', 'your points', 'reward', '% off', 'sale', 'save', 'deal', 'deals', 'offer', 'coupon', 'promo', 'survey', 'feedback', 'how did we do', 'rate your', 'rate us', 'review your', 'review us', 'tell us', 'newsletter', 'exclusive', 'limited time', 'free shipping', 'free delivery', "don't miss", 'last chance', 'ends today', 'ends tonight', 'ends soon', 'new arrivals', 'inspiration', 'ideas for', 'welcome to', 'join', 'sign up', 'member only', 'member perk', 'member perks', 'credit card', 'credit cards', 'financing', 'buying power', 'gift card', 'gift cards'],
  except: ['receipt', 'invoice', 'order #', 'order number', 'order confirm', 'order status', 'your order', 'purchase #', 'purchase confirm', 'purchase is pending', 'PO', 'ready for pickup', 'ready for pick up', 'delivery scheduled', 'delivery update', 'shipped', 'refund', 'return #', 'quote', 'card expir', 'added a card', 'added a credit card', 'added a debit card']
};
export const SHOP_STATUSES: MailboxStatus[] = [
  { key: 'verified', name: 'VERIFIED', color: GREEN, red: false },
  { key: 'unverified', name: 'UNVERIFIED', color: GREEN, red: false },
  { key: 'junk', name: 'JUNK', color: GREEN, red: false, ...SHOP_MARKETING },
  { key: 'old', name: 'OLD', color: GREEN, red: false }
];
/** Computed when no Shop status tag is present, independent of any legacy UNVERIFIED tag. */
export const SHOP_DEFAULT = 'unverified';
/** The Shop statuses that are real Zoho tags. */
export const SHOP_TAGS = SHOP_STATUSES.map((t) => t.key).filter((k) => k !== SHOP_DEFAULT);

/** One button in the top row (view filters). `nolabel` is "No Status": emails carrying none of the mailbox's statuses. */
export type MailboxView = 'nolabel' | 'unread' | 'today' | 'week' | 'month' | 'older' | 'all';
export type MailboxStatus = { key: string; name: string; hint?: string;
  /** Shown red, and counted with unread mail in the mailbox list (Settings → Statuses). */
  red: boolean;
  /** statusColor(red); stored lists from before `red` may hold any color, profilesOf repaints them. */
  color: string;
  /** Emails that never had a status get this one when their subject has one of these phrases (status job, subjectRule). */
  auto?: string[];
  /** ... unless it also has one of these. */
  except?: string[] };
/**
 * What a kind of shared mailbox shows above the email list. Every mailbox has the same two rows: view filters, then status
 * filters (hidden while `statuses` is empty). The statuses here are the starting ones: the owner's own lists (Settings →
 * Statuses) replace them, see profilesOf. The Flutter app gets the lists with its mailboxes.
 */
export type MailboxProfile = {
  id: string;
  /** Zoho mailbox names, lower case. */
  boxes: string[];
  /** Row 1, in order (the owner's: Settings → Email views). Unread and No Status hide at 0; age views hide when empty or
   *  when they equal Unread. A mailbox opens on the first one with mail. */
  views: MailboxView[];
  /** Views that stay at 0 (hidesAtZero). */
  showEmpty?: MailboxView[];
  /** Row 2, in order. An email has at most one of these. */
  statuses: MailboxStatus[];
  /** Statuses that buttons or jobs rely on: Settings cannot remove them. */
  locked?: string[];
  /** The status that is no Zoho tag: it means none of the others is present. */
  computed?: string;
  /** The status the "All" button sits in front of; without it the row has no All. Red statuses come first: All follows the
   *  last of them. */
  allBefore?: string;
  /** Choosing a view clears the chosen status; the status row's All opens All mail (a search stays). */
  viewClearsStatus?: boolean;
  /** Always open on All mail with this status. Otherwise a mailbox opens on the first of its views that is not empty. */
  opensOn?: string;
  /** Which parser reads details from an opened email. */
  parser?: 'invoice' | 'insurance' | 'leads';
};
const AGE_VIEWS: MailboxView[] = ['unread', 'today', 'week', 'month', 'older', 'all'];
/** Mailboxes named in no profile. */
export const PLAIN_PROFILE: MailboxProfile = { id: 'plain', boxes: [], views: AGE_VIEWS, statuses: [] };
const INVOICE_PROFILE: MailboxProfile = { id: 'invoice', boxes: ['invoice'], views: ['unread', 'nolabel', ...AGE_VIEWS.slice(1)], statuses: PAYMENT_STATUSES, allBefore: 'paid', viewClearsStatus: true, parser: 'invoice' };
export const MAILBOX_PROFILES: MailboxProfile[] = [
  { id: 'shop', boxes: ['shop'], views: ['unread', 'all'], statuses: SHOP_STATUSES, computed: SHOP_DEFAULT, locked: SHOP_STATUSES.map((t) => t.key), allBefore: 'verified', opensOn: SHOP_DEFAULT },
  INVOICE_PROFILE,
  { ...INVOICE_PROFILE, id: 'z-invoice', boxes: ['z-invoice'], statuses: Z_INVOICE_STATUSES, allBefore: 'paid' },
  { id: 'insurance', boxes: ['insurance', 'z-insurance', 'z-insurnace'], views: AGE_VIEWS, statuses: INSURANCE_STATUSES, allBefore: 'paid', parser: 'insurance' },
  { id: 'leads', boxes: ['leads'], views: AGE_VIEWS, statuses: [], parser: 'leads' }
];
/** The starting profile, without the owner's statuses: for what a mailbox is (Shop, its parser). */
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

/** The owner's statuses for one mailbox (Settings → Statuses), stored as AadOSState.statusRules only where they differ. */
export type BoxStatuses = { box: string; statuses: MailboxStatus[] };
/** The owner's views for one mailbox, in order (Settings → Email views), stored as AadOSState.viewRules only where they differ. */
/** `showEmpty`: views that stay in the row at 0 (unticked "Hide at 0"); every other one but All mail hides when empty. */
export type BoxViews = { box: string; views: MailboxView[]; showEmpty?: MailboxView[] };
/** Every view, in the starting order of the row. */
export const VIEW_LABELS: Record<MailboxView, { label: string; hint: string }> = {
  nolabel: { label: 'No Status', hint: 'Read and unread emails with none of the mailbox\'s statuses' },
  unread: { label: 'Unread', hint: 'Every unread email' },
  today: { label: 'Today', hint: 'Unread received today' },
  week: { label: 'Last week', hint: 'Unread received yesterday through 7 days ago' },
  month: { label: 'Last month', hint: 'Unread received 8–30 days ago' },
  older: { label: 'Month before', hint: 'Unread received 31–60 days ago' },
  all: { label: 'All mail', hint: 'Read and unread' }
};
export const ALL_VIEWS = Object.keys(VIEW_LABELS) as MailboxView[];
/** Views every mailbox keeps: the pages rely on them. They can still be moved. */
export const LOCKED_VIEWS: MailboxView[] = ['unread', 'all'];
/** The status a mailbox opens on when it opens on All mail: its first red one ('' = none). */
export const firstRed = (p: Pick<MailboxProfile, 'statuses' | 'computed'>) => p.statuses.find((t) => t.red && t.key !== p.computed)?.key ?? '';
/** Whether a view leaves the row while it has no mail (All mail never does). */
export const hidesAtZero = (p: Pick<MailboxProfile, 'showEmpty'>, v: MailboxView) => v !== 'all' && !p.showEmpty?.includes(v);
/** A status from a stored list: red from the list, or (lists saved before `red`) from the starting status of that name. */
const painted = (t: MailboxStatus, base: MailboxProfile): MailboxStatus => {
  const red = typeof t.red === 'boolean' ? t.red : Boolean(base.statuses.find((x) => x.key === t.key)?.red);
  return { ...t, red, color: statusColor(red) };
};
/** profileOf with the owner's statuses and views. The same mailbox always gives the same object. */
export function profilesOf(saved: BoxStatuses[] = [], savedViews: BoxViews[] = []): (boxName: string) => MailboxProfile {
  const own = new Map<string, MailboxProfile>();
  for (const { box, statuses: list } of saved) {
    const base = profileOf(box), statuses = list.map((t) => painted(t, base)), first = statuses[0]?.key;
    // All stays in front of its status, or leads the row when that one is gone or the mailbox had no statuses before.
    let lastRed = -1;
    statuses.forEach((t, i) => { if (t.red) lastRed = i; });
    const afterRed = lastRed >= 0 ? statuses[lastRed + 1]?.key : undefined;
    const allBefore = afterRed ?? (statuses.some((t) => t.key === base.allBefore) ? base.allBefore : base.allBefore || !base.statuses.length ? first : undefined);
    own.set(key(box), { ...base, statuses, allBefore });
  }
  for (const { box, views, showEmpty } of savedViews) {
    const k = key(box), p = own.get(k) ?? profileOf(box);
    // No Status needs statuses to be without.
    own.set(k, { ...p, views: views.filter((v) => v !== 'nolabel' || p.statuses.length), ...(showEmpty?.length ? { showEmpty } : {}) });
  }
  return (boxName) => own.get(key(boxName)) ?? profileOf(boxName);
}
/** The views made safe to store: known ones, each once, Unread and All mail always there; only where they differ. */
export function checkViews(raw: unknown): BoxViews[] {
  const saved: BoxViews[] = [], seen = new Set<string>();
  for (const row of Array.isArray(raw) ? raw.slice(0, 200) : []) {
    const box = String(row?.box ?? '').trim().slice(0, 120);
    if (!box || seen.has(key(box))) continue;
    seen.add(key(box));
    const views = [...new Set((Array.isArray(row.views) ? row.views : []).map(String))].filter((v): v is MailboxView => ALL_VIEWS.includes(v as MailboxView));
    for (const v of LOCKED_VIEWS) if (!views.includes(v)) views.push(v);
    const showEmpty = views.filter((v) => v !== 'all' && Array.isArray(row.showEmpty) && row.showEmpty.map(String).includes(v));
    if (views.join() !== profileOf(box).views.join() || showEmpty.length) saved.push({ box, views, ...(showEmpty.length ? { showEmpty } : {}) });
  }
  return saved;
}
/** Typed phrases: commas or new lines between them. */
export const splitPhrases = (text: string) => [...new Map(text.split(/[,\n]+/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).map((p) => [p.toLowerCase(), p])).values()];
// A phrase is words side by side; * stands for anything between them. A word may go on ("offer" finds "offers"), except one
// under five letters, which must be the whole word ("sale" does not find "wholesale" or "salesman").
const phrasePattern = (phrase: string) => phrase.split('*').map((part) => part.trim().split(/\s+/).filter(Boolean).map((w) => {
  const word = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['’]/g, '.?');
  return (/^[a-z0-9]/i.test(w) ? '\\m' : '') + word + (!/[a-z0-9]$/i.test(w) ? '' : w.length < 5 ? '\\M' : '\\w*');
}).join('\\W+')).filter(Boolean).join('.*');
const NEVER = 'a^';
/** PostgreSQL patterns (~*) of a status's automatic rule: the subject matches `has` and not `not`. */
export type SubjectRule = { has: string; not: string };
export const subjectRule = (t?: Pick<MailboxStatus, 'auto' | 'except'>): SubjectRule => ({ has: t?.auto?.map(phrasePattern).join('|') || NEVER, not: t?.except?.map(phrasePattern).join('|') || NEVER });
/** Shop's JUNK rule: what counts as marketing everywhere. */
export const marketingRule = (saved?: BoxStatuses[]) => subjectRule(profilesOf(saved)('shop').statuses.find((t) => t.key === 'junk'));

/** The lists made safe to store, or what is wrong and where. `taken`: tags Parsing Logic puts on that mailbox's mail. */
export function checkStatuses(raw: unknown, taken: (box: string) => string[] = () => []): { saved: BoxStatuses[]; error: string } {
  const saved: BoxStatuses[] = [], seen = new Set<string>();
  for (const row of Array.isArray(raw) ? raw.slice(0, 200) : []) {
    const phrases = new Map<string, string>(), box = String(row?.box ?? '').trim().slice(0, 120), base = profileOf(box), statuses: MailboxStatus[] = [];
    if (!box || seen.has(key(box))) continue;
    seen.add(key(box));
    const bad = (why: string) => ({ saved: [], error: `${box}: ${why}` });
    for (const t of Array.isArray(row.statuses) ? row.statuses.slice(0, 40) : []) {
      const name = String(t?.name ?? '').replace(/\s+/g, ' ').trim(), k = tagKey(name);
      if (!name) continue;
      if (name.length > 40) return bad(`“${name.slice(0, 40)}…” is too long (40 characters).`);
      if (statuses.some((x) => x.key === k)) return bad(`${name} is listed twice.`);
      if (taken(box).some((x) => tagKey(x) === k)) return bad(`${name} is a Parsing Logic tag.`);
      const { hint } = base.statuses.find((x) => x.key === k) ?? {};
      const list = (v: unknown) => (k === base.computed ? [] : splitPhrases((Array.isArray(v) ? v : []).map(String).join(',')).slice(0, 300));
      const auto = list(t.auto), except = list(t.except), wrong = (p: string, min: number) => p.length > 100 || p.replace(/[^a-z0-9]/gi, '').length < min;
      const odd = auto.find((p) => wrong(p, 3)) ?? except.find((p) => wrong(p, 2));
      if (odd) return bad(`“${odd.slice(0, 40)}” is too short or too long for ${name}.`);
      for (const p of auto) {
        const other = phrases.get(p.toLowerCase());
        if (other) return bad(`“${p}” is under both ${other} and ${name}.`);
        phrases.set(p.toLowerCase(), name);
      }
      // Lists from before `red` say nothing: the starting status of that name decides.
      const red = typeof t.red === 'boolean' ? t.red : Boolean(base.statuses.find((x) => x.key === k)?.red);
      statuses.push({ key: k, name, red, color: statusColor(red), ...(hint ? { hint } : {}), ...(auto.length ? { auto } : {}), ...(except.length ? { except } : {}) });
    }
    const gone = base.locked?.find((k) => !statuses.some((t) => t.key === k));
    if (gone) return bad(`${gone.toUpperCase()} cannot be removed.`);
    const same = (a: MailboxStatus[], b: MailboxStatus[]) => a.length === b.length && a.every((t, i) => t.key === b[i].key && t.name === b[i].name && t.red === b[i].red && (['auto', 'except'] as const).every((f) => (t[f] ?? []).join() === (b[i][f] ?? []).join()));
    if (!same(statuses, base.statuses)) saved.push({ box, statuses });
  }
  return { saved, error: '' };
}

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
const COMMUNITY_NAMES = [{ tag: 'FG', name: 'fountaingrove' }, { tag: 'GRE', name: 'grenelefe' }, { tag: 'LUX', name: 'luxity' }];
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
