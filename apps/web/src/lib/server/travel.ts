// Travel: emails in the Travel category (tagged by you with "✈ Travel" or auto-classified), parsed into itineraries.
// Bodies come from the full-text index (fetched once from the mailbox when not indexed yet, read-only).
import type { AadOSState } from './aados-store';
import { bodyTexts } from './body-index';
import type { InboxRow } from './inbox';
import { parseTravel, touches, type TravelPlan } from '../travel';

export type TravelEntry = TravelPlan & { key: string; subject: string; sender: string; receivedAt: string; accountId: string; pipelineId: string; messageId: string; others: number };

const LOOKBACK_DAYS = 400, MAX_EMAILS = 80;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Parsed itineraries, newest email per booking (same confirmation number = one booking; updates replace the original).
 * `fetch: false` uses indexed bodies only (fast; for the Dashboard); unindexed emails fall back to subject + snippet.
 */
export async function travelEntries(state: AadOSState, rows: InboxRow[], opts: { fetch?: boolean; now?: Date } = {}): Promise<TravelEntry[]> {
  const now = opts.now ?? new Date();
  const recent = rows.filter((r) => r.categories.includes('Travel') && now.getTime() - Date.parse(r.receivedAt) <= LOOKBACK_DAYS * 86_400_000).slice(0, MAX_EMAILS);
  if (!recent.length) return [];
  const texts = await bodyTexts(state, recent, { fetch: opts.fetch }).catch(() => new Map<string, string>());
  const byBooking = new Map<string, TravelEntry>();
  // Rows arrive newest first, so the first email of a booking wins.
  for (const r of recent) {
    // Parsed relative to when the email arrived, so a year-less date resolves to the trip it was written about.
    const plan = parseTravel({ subject: r.subject, sender: r.sender, text: texts.get(r.key) || r.summary || '' }, new Date(r.receivedAt));
    const id = plan.confirmation ? `conf:${plan.confirmation}` : `key:${r.key}`;
    const seen = byBooking.get(id);
    if (seen) { seen.others++; continue; }
    byBooking.set(id, { ...plan, key: r.key, subject: r.subject, sender: r.sender, receivedAt: r.receivedAt, accountId: r.accountId, pipelineId: r.pipelineId, messageId: r.messageId, others: 0 });
  }
  return [...byBooking.values()];
}

/** Upcoming (or under way) and past trips, plus emails without a date. `today` is YYYY-MM-DD in the owner's zone. */
export function splitTravel(entries: TravelEntry[], today: string) {
  const live = entries.filter((e) => !e.cancelled);
  const byStart = (a: TravelEntry, b: TravelEntry) => a.startDate.localeCompare(b.startDate) || a.startTime.localeCompare(b.startTime);
  return {
    upcoming: live.filter((e) => e.startDate && (e.endDate || e.startDate) >= today).sort(byStart),
    past: live.filter((e) => e.startDate && (e.endDate || e.startDate) < today).sort((a, b) => byStart(b, a)),
    undated: live.filter((e) => !e.startDate),
    cancelled: entries.filter((e) => e.cancelled)
  };
}

/** Trips starting or under way in the next `days` days (today included). */
export const travelWithin = (entries: TravelEntry[], today: string, days = 7) => splitTravel(entries, today).upcoming.filter((e) => touches(e, today, addDays(today, days - 1)));
