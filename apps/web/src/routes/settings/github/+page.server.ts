import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { connectRules, disconnectRules, restoreRules, rulesHistory, rulesSyncStatus, syncRules } from '$lib/server/rules-sync';

const why = (e: unknown) => (e instanceof Error ? e.message : 'Did not work.');

export const load: PageServerLoad = async () => {
  const g = (await readState()).integrations.github;
  // The token is never sent to the page, only whether one is saved.
  return {
    repo: g.repo, mode: g.mode, hasToken: Boolean(g.token), changedAt: g.changedAt, ...rulesSyncStatus(),
    history: rulesHistory().then((list) => ({ list, error: '' }), (e) => ({ list: [], error: why(e) }))
  };
};

export const actions: Actions = {
  save: async ({ request }) => {
    const f = await request.formData(), text = (k: string) => String(f.get(k) ?? '').trim().slice(0, 300);
    try {
      const { choose } = await connectRules({ repo: text('repo'), token: text('token'), mode: text('mode') === 'receive' ? 'receive' : 'both', start: text('start') });
      return choose ? { choose } : { message: 'Connected and synced' };
    } catch (e) { return fail(400, { error: why(e) }); }
  },
  sync: async () => { try { return { message: `Synced · ${await syncRules()}` }; } catch (e) { return fail(400, { error: why(e) }); } },
  restore: async ({ request }) => {
    try { await restoreRules(String((await request.formData()).get('commit') ?? '')); return { message: 'Restored' }; }
    catch (e) { return fail(400, { error: why(e) }); }
  },
  disconnect: async () => { await disconnectRules(); return { message: 'Disconnected' }; }
};
