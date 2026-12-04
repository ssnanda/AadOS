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
export const PAYMENT_TAGS = ['unpaid', 'paid', 'autopay', 'not an invoice'];
export const isPaymentBox = (boxName: string) => PAYMENT_BOXES.includes(key(boxName));
