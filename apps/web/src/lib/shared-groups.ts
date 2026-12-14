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
export const PAYMENT_TAGS = PAYMENT_STATUSES.map((t) => t.key);
export const INSURANCE_STATUSES = [
  { key: 'posted', name: 'POSTED', color: '#3157de', hint: 'Renters insurance posted' },
  { key: 'unpaid', name: 'UNPAID', color: '#d83a3a', hint: 'Property insurance unpaid' },
  { key: 'paid', name: 'PAID', color: '#2a9d5c', hint: 'Property insurance paid' },
  { key: 'audit', name: 'AUDIT', color: '#6a4fe0', hint: 'Insurance policy audit' },
  { key: 'claim', name: 'CLAIM', color: '#bd6012', hint: 'Insurance claim' }
];
export const INSURANCE_TAGS = INSURANCE_STATUSES.map(t => t.key);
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
export const isShopBox = (boxName: string) => key(boxName) === 'shop';
/** A tag's name for comparing. A status is the same one written with spaces, hyphens or underscores. */
export function tagKey(name: string) {
  const k = name.trim().toLowerCase(), spaced = k.replace(/[\s_-]+/g, ' ');
  return PAYMENT_TAGS.includes(spaced) ? spaced : k;
}
export const isPaymentBox = (boxName: string) => PAYMENT_BOXES.includes(key(boxName));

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
const placeWords = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean).map((w) => STREET_WORDS[w] ?? w);
const placePhrases = new Map<string, string[]>();
function phrasesOf(name: string) {
  const k = key(name);
  let out = placePhrases.get(k);
  if (!out) {
    const words = placeWords(name), core = words.filter((w) => !GENERIC_PLACE_WORDS.has(w)).join(' ');
    out = [...new Set([words.join(' '), words.length >= 2 && /^\d+$/.test(words[0]) ? `${words[0]} ${words[1]}` : '', core.length >= 3 ? core : ''])].filter(Boolean);
    placePhrases.set(k, out);
  }
  return out;
}
export function guessPlaces<T extends { id: string; name: string }>(msg: { subject: string; summary: string; from: string; tags: string[] }, boxTags: T[]): T[] {
  const places = boxTags.filter((t) => !PAYMENT_TAGS.includes(tagKey(t.name)));
  if (!places.length || msg.tags.some((id) => places.some((t) => t.id === id))) return [];
  const text = ` ${placeWords(`${msg.subject} ${msg.summary} ${msg.from.replace(/<[^>]*>/g, ' ')}`).join(' ')} `;
  const hits = new Map<string, { tag: T; len: number }>();
  for (const t of places) {
    const p = phrasesOf(t.name).find((x) => text.includes(` ${x} `));
    if (p && (hits.get(key(t.name))?.len ?? 0) < p.length) hits.set(key(t.name), { tag: t, len: p.length });
  }
  return [...hits.values()].sort((a, b) => b.len - a.len).slice(0, 2).map((h) => h.tag);
}

export function mailboxParser(name: string) {
  const box = key(name);
  if (isPaymentBox(box)) return 'invoice';
  if (['insurance', 'z-insurance', 'z-insurnace'].includes(box)) return 'insurance';
  if (box === 'leads') return 'leads';
  return null;
}
