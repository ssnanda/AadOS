import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { buildRows } from '$lib/server/inbox';
import { lunchData, lunchHref } from '$lib/server/lunch';
import { scopeState } from '$lib/server/scope';

// School hot lunch for the app's Dashboard and its 6 AM / 4 PM alerts (same data as the web Dashboard).
// Under /api/mobile/emails so it carries the Emails permission.
export const GET = async ({ locals }) => {
  const state = scopeState(await readState(), locals.user);
  const rows = buildRows({ pipelines: state.pipelines, accounts: state.accounts, items: state.items });
  return json({ ...(await lunchData(state, rows)), href: lunchHref(state) }, { headers: { 'cache-control': 'no-store' } });
};
