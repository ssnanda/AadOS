// Travel: emails in the Travel category (tagged by you with "✈ Travel" or auto-classified), parsed into itineraries.
// Bodies come from the full-text index (fetched once from the mailbox when not indexed yet, read-only).
import type { AadOSState } from './aados-store';
import { bodyTexts } from './body-index';
import type { InboxRow } from './inbox';
import { minutes, parseTravel, senderBrand, touches, type TravelPlan } from '../travel';

/** One booking: the best email of a group, with `keys`/`categories` of every email merged into it (for Remove). */
export type TravelEntry = TravelPlan & { key: string; subject: string; sender: string; brand: string; receivedAt: string; accountId: string; pipelineId: string; messageId: string; others: number; keys: string[]; categories: Record<string, string[]> };

const LOOKBACK_DAYS = 400, MAX_EMAILS = 80;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const domainOf = (sender: string) => (sender.match(/@([\w.-]+)/)?.[1] || '').toLowerCase().split('.').slice(-2).join('.');
// How complete an email's itinerary is: the group shows the most complete one and fills gaps from the rest.
const score = (e: TravelEntry) => (e.confirmation ? 4 : 0) + (e.startTime ? 2 : 0) + (e.endDate ? 2 : 0) + (e.location || e.route ? 1 : 0) + (e.notice ? -10 : 0);
const FILL: (keyof TravelPlan)[] = ['startTime', 'startLabel', 'endDate', 'endTime', 'endLabel', 'location', 'endLocation', 'route', 'confirmation'];

/**
 * Parsed itineraries, one per booking. Emails merge when they share a confirmation number, or come from the same company
 * about the same kind of booking starting the same day (Frontier's "Details…" and "Update…" emails, replies in a thread).
 * Notices (payment reminders, receipts) merge into their booking when they match one, else stay separate as notices.
 * `fetch: false` uses indexed bodies only; unindexed emails fall back to subject + snippet.
 */
export async function travelEntries(state: AadOSState, rows: InboxRow[], opts: { fetch?: boolean; now?: Date } = {}): Promise<TravelEntry[]> {
  const now = opts.now ?? new Date();
  const recent = rows.filter((r) => r.categories.includes('Travel') && now.getTime() - Date.parse(r.receivedAt) <= LOOKBACK_DAYS * 86_400_000).slice(0, MAX_EMAILS);
  if (!recent.length) return [];
  const texts = await bodyTexts(state, recent, { fetch: opts.fetch }).catch(() => new Map<string, string>());
  // Parsed relative to when each email arrived, so a year-less date resolves to the trip it was written about.
  const singles: TravelEntry[] = recent.map((r) => ({
    ...parseTravel({ subject: r.subject, sender: r.sender, text: texts.get(r.key) || r.summary || '' }, new Date(r.receivedAt)),
    key: r.key, subject: r.subject, sender: r.sender, brand: senderBrand(r.sender), receivedAt: r.receivedAt, accountId: r.accountId, pipelineId: r.pipelineId, messageId: r.messageId,
    others: 0, keys: [r.key], categories: { [r.key]: r.categories }
  }));
  // Union-find over the two merge keys.
  const parent = singles.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const firstBy = new Map<string, number>();
  singles.forEach((e, i) => {
    const ids = [e.confirmation && `conf:${e.confirmation}`, e.startDate && !e.notice && `same:${domainOf(e.sender)}|${e.kind}|${e.startDate}`].filter(Boolean) as string[];
    for (const id of ids) { const j = firstBy.get(id); if (j === undefined) firstBy.set(id, i); else parent[find(i)] = find(j); }
  });
  const groups = new Map<number, TravelEntry[]>();
  singles.forEach((e, i) => { const g = groups.get(find(i)); if (g) g.push(e); else groups.set(find(i), [e]); });
  return [...groups.values()].map((g) => {
    const best = { ...[...g].sort((a, b) => score(b) - score(a) || b.receivedAt.localeCompare(a.receivedAt))[0] };
    for (const f of FILL) if (!best[f]) for (const e of g) if (e[f] && (f !== 'endDate' || e.startDate === best.startDate)) { (best as Record<string, unknown>)[f] = e[f]; break; }
    best.notice = g.every((e) => e.notice);
    best.cancelled = g.some((e) => e.cancelled) && [...g].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0].cancelled;
    return { ...best, others: g.length - 1, keys: g.map((e) => e.key), categories: Object.assign({}, ...g.map((e) => e.categories)) };
  });
}

/** Upcoming (or under way) and past trips, plus emails without a date. `today` is YYYY-MM-DD in the owner's zone. */
export function splitTravel(entries: TravelEntry[], today: string) {
  const live = entries.filter((e) => !e.cancelled && !e.notice);
  const byStart = (a: TravelEntry, b: TravelEntry) => a.startDate.localeCompare(b.startDate) || minutes(a.startTime) - minutes(b.startTime);
  return {
    upcoming: live.filter((e) => e.startDate && (e.endDate || e.startDate) >= today).sort(byStart),
    past: live.filter((e) => e.startDate && (e.endDate || e.startDate) < today).sort((a, b) => byStart(b, a)),
    undated: live.filter((e) => !e.startDate),
    cancelled: entries.filter((e) => e.cancelled),
    notices: entries.filter((e) => e.notice && !e.cancelled).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
  };
}

/** Trips starting or under way in the next `days` days (today included). */
export const travelWithin = (entries: TravelEntry[], today: string, days = 7) => splitTravel(entries, today).upcoming.filter((e) => touches(e, today, addDays(today, days - 1)));
