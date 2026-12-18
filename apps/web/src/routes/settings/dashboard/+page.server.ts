import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { dashboardOf, isDefaultDashboard } from '$lib/dashboard';
import { rulesSaved } from '$lib/server/rules-sync';

// Settings → Dashboard: which cards the Dashboard shows, in what order (lib/dashboard.ts).
export const load: PageServerLoad = async () => ({ layout: dashboardOf((await readState()).dashboard) });

export const actions: Actions = {
  save: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('layout') || '')); } catch { raw = null; }
    if (!raw || typeof raw !== 'object') return fail(400, { error: 'Bad layout.' });
    const layout = dashboardOf(raw);
    await updateState((state) => { state.dashboard = isDefaultDashboard(layout) ? undefined : layout; });
    return { github: await rulesSaved() };
  }
};
