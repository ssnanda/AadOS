import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { buildRows } from '$lib/server/inbox';
import { scopeState } from '$lib/server/scope';
import { travelEntries, travelWithin } from '$lib/server/travel';
import { todayIn } from '$lib/calendar/view';

// Travel for the app's Dashboard: Travel-category emails parsed into trips, today through `days` days ahead (default 7, max 60).
// Under /api/mobile/emails so it carries the Emails permission; the full list is the web Travel page.
export const GET = async ({ url, locals }) => {
  const days = Math.min(60, Math.max(1, Number(url.searchParams.get('days')) || 7));
  const state = scopeState(await readState(), locals.user);
  const rows = buildRows({ pipelines: state.pipelines, accounts: state.accounts, items: state.items });
  const today = todayIn(state.prefs.timeZone);
  const trips = travelWithin(await travelEntries(state, rows, { fetch: true }), today, days)
    .map((e) => ({ key: e.key, kind: e.kind, subject: e.subject, sender: e.sender, startDate: e.startDate, startTime: e.startTime, startLabel: e.startLabel, endDate: e.endDate, endTime: e.endTime, endLabel: e.endLabel, location: e.location, route: e.route, confirmation: e.confirmation }));
  return json({ today, trips }, { headers: { 'cache-control': 'no-store' } });
};
