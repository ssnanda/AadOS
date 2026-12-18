import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { checkViews, profileOf, profilesOf } from '$lib/shared-groups';
import { boxes } from '$lib/server/shared-store';
import { sharedDb } from '$lib/server/shared-sync';
import { rulesSaved } from '$lib/server/rules-sync';

// Settings → Email views: per shared mailbox, which views its top row has and in what order (profilesOf in lib/shared-groups.ts).
export const load: PageServerLoad = async () => {
  const state = await readState(), own = profilesOf(state.statusRules, state.viewRules), names = new Map<string, string>();
  for (const r of state.viewRules ?? []) names.set(r.box.toLowerCase(), r.box);
  try {
    for (const b of await boxes(await sharedDb(), state.accounts.filter((a) => a.provider === 'zoho').map((a) => a.id))) if (!names.has(b.name.toLowerCase())) names.set(b.name.toLowerCase(), b.name);
  } catch { /* no stored mailboxes: the saved lists still show */ }
  return {
    boxes: [...names.values()].sort((a, b) => a.localeCompare(b)).map((name) => ({ name, views: own(name).views, showEmpty: own(name).showEmpty ?? [], start: profileOf(name).views, statuses: own(name).statuses.length > 0 }))
  };
};

export const actions: Actions = {
  save: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('views') || '')); } catch { raw = null; }
    if (!Array.isArray(raw)) return fail(400, { error: 'Bad views.' });
    const saved = checkViews(raw);
    await updateState((state) => { state.viewRules = saved; });
    return { github: await rulesSaved() };
  }
};
