import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { can } from '$lib/server/auth';
import { layoutOf } from '$lib/shared-groups';
import { boxRules, isName } from '$lib/community-accounts';

export const load: PageServerLoad = async ({ locals, url }) => {
  const state = await readState();
  return { aiAvailable: state.ai.enabled, asana: can(locals.user, 'asana') && Boolean(state.integrations.asana?.token), box: url.searchParams.get('box') || '', account: url.searchParams.get('account') || '', group: url.searchParams.get('group') || '', layout: layoutOf(state.sharedLayout), statuses: state.statusRules ?? [], views: state.viewRules ?? [],
    /** Parsing Logic's community names, for the suggested tags (account numbers stay on the server). */
    communities: boxRules(state).map((r) => ({ box: r.box, list: r.list.map((c) => ({ tag: c.tag, accounts: c.accounts.filter(isName) })) })) };
};
