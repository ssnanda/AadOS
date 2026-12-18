// The Dashboard's cards: which show, in what order (Settings → Dashboard; stored as AadOSState.dashboard and in rules.json).
// Pure, shared by the page, the settings tab and the rules file.

export const DASHBOARD_CARDS = [
  { id: 'lunch', label: 'Hot lunch' },
  { id: 'hero', label: 'Greeting, next event, net worth' },
  { id: 'saved', label: 'Coupons, gift cards, travel' },
  { id: 'work', label: 'Asana + Emails' },
  { id: 'attention', label: 'Needs your attention' },
  { id: 'today', label: 'Today' },
  { id: 'briefing', label: 'AI briefing' },
  { id: 'credit', label: 'Credit card' },
  { id: 'views', label: 'Views with unread' }
] as const;
export type DashboardCard = (typeof DASHBOARD_CARDS)[number]['id'];
/** `order`: every card once; `hidden`: the ones not shown. */
export type DashboardLayout = { order: DashboardCard[]; hidden: DashboardCard[] };

const IDS = DASHBOARD_CARDS.map((c) => c.id) as DashboardCard[];
export const DEFAULT_DASHBOARD: DashboardLayout = { order: [...IDS], hidden: [] };

/** A stored or posted layout made safe: known cards, each once; a card it does not name goes where it starts. */
export function dashboardOf(raw?: unknown): DashboardLayout {
  const r = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof DashboardLayout, unknown>>) : {};
  const known = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(String))].filter((id): id is DashboardCard => IDS.includes(id as DashboardCard));
  const order = known(r.order);
  IDS.forEach((id, i) => { if (!order.includes(id)) order.splice(Math.min(i, order.length), 0, id); });
  return { order, hidden: known(r.hidden) };
}
export const isDefaultDashboard = (d: DashboardLayout) => d.order.join() === IDS.join() && !d.hidden.length;
/** The cards to show, in order. */
export const shownCards = (d: DashboardLayout) => d.order.filter((id) => !d.hidden.includes(id));
