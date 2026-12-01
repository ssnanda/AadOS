import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { ajmcpAdminConfig } from '$lib/server/integrations';
import { ajmcpAdmin } from '$lib/server/ajmcp-admin';

// AJMCP menu connection: the gateway URL (shared with Settings → AI) and an AJMCP integration token. The token is never
// sent to the page, only whether one is saved and where it comes from.
export const load: PageServerLoad = async () => {
  const c = ajmcpAdminConfig(await readState());
  return { url: c.url, urlFromEnv: c.from.url === 'env', hasToken: Boolean(c.token), tokenFromEnv: c.from.token === 'env' };
};

export const actions: Actions = {
  save: async ({ request }) => {
    const f = await request.formData();
    const token = String(f.get('token') || '').trim();
    if (token && !/^ajmcpi_[0-9a-f]{64}$/i.test(token)) return fail(400, { error: 'Paste the integration token from AJMCP admin › Connections › Integration tokens (starts with ajmcpi_).' });
    await updateState((s) => {
      if (f.get('clearToken') === 'on') s.integrations.ajmcp.adminToken = '';
      else if (token) s.integrations.ajmcp.adminToken = token; // blank = keep the saved token
    });
    return { message: 'Saved.' };
  },
  test: async () => {
    try {
      const st = await ajmcpAdmin<{ version?: string; sites?: unknown[] }>(await readState(), '/state');
      return { message: `Connected to AJMCP ${st.version || ''} · ${st.sites?.length ?? 0} assistants.` };
    } catch (e) { return fail(400, { error: e instanceof Error ? e.message : 'Connection failed.' }); }
  }
};
