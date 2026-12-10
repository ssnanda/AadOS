import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { buildRows } from '$lib/server/inbox';
import { scopeState } from '$lib/server/scope';
import { splitTravel, travelEntries } from '$lib/server/travel';
import { todayIn } from '$lib/calendar/view';

// Travel tab: itineraries parsed from Travel-category emails (bodies fetched once when not indexed yet).
export const load: PageServerLoad = async ({ locals }) => {
  const state = scopeState(await readState(), locals.user);
  const rows = buildRows({ pipelines: state.pipelines, accounts: state.accounts, items: state.items });
  const today = todayIn(state.prefs.timeZone);
  return { today, ...splitTravel(await travelEntries(state, rows, { fetch: true }), today) };
};
