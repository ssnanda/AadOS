// School hot lunch for the Dashboard and the Aad view. Bodies come from the full-text index (fetched once from the
// mailbox when not indexed yet, read-only). `state` must already be scoped to the signed-in user.
import type { AadOSState } from './aados-store';
import { bodyTexts } from './body-index';
import type { InboxRow } from './inbox';
import { validZone } from '../calendar/model';
import { localParts } from '../calendar/view';
import { buildLunch, lunchKind, type LunchData } from '../lunch';

const LOOKBACK_DAYS = 120, MAX_EMAILS = 40;
export const lunchRows = (rows: InboxRow[]) => rows
  .filter((r) => lunchKind(r) && Date.now() - Date.parse(r.receivedAt) <= LOOKBACK_DAYS * 86_400_000)
  .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)).slice(0, MAX_EMAILS);

/** The Aad view's Lunch tab (month schedule), or the lunch emails when there is no such view. */
export function lunchHref(state: AadOSState): string {
  const view = state.pipelines.find((p) => p.parser === 'digest' && !p.system && /\baad\b/i.test(`${p.name} ${p.id}`));
  return view ? `/pipelines/${view.id}?tab=lunch` : '/emails?view=all&q=orgsonline.org';
}

export async function lunchData(state: AadOSState, rows: InboxRow[]): Promise<LunchData> {
  const mine = lunchRows(rows);
  const texts = await bodyTexts(state, mine, { fetch: true });
  const now = localParts(new Date().toISOString(), validZone(state.prefs.timeZone) ? state.prefs.timeZone : 'UTC');
  return buildLunch(mine.map((r) => ({ key: r.key, subject: r.subject, sender: r.sender, receivedAt: r.receivedAt, text: texts.get(r.key) || r.summary || '' })), now);
}
