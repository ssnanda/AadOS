import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { env } from '$env/dynamic/private';
import { readState, updateState, type AadOSState } from '$lib/server/aados-store';
import { ajmcpAdminConfig, ajmcpConfig } from '$lib/server/integrations';
import { ajmcpAdmin, ajmcpCreateSiteToken, ajmcpRevokeSiteToken } from '$lib/server/ajmcp-admin';
import { createAjmcpClient, describeError } from '$lib/server/ai/ajmcp';
import { AI_FEATURES, isAiFeature } from '$lib/server/ai/features';

const httpHosts = () => (env.AADOS_ALLOW_HTTP_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
/** Which assistant a token belongs to (AJMCP /v1/capabilities), quickly; '' when unknown. */
async function whoIs(url: string, token: string) {
  if (!url || !token) return '';
  try { return (await createAjmcpClient({ baseUrl: url, token, httpHosts: httpHosts(), timeoutMs: 5000, retries: 0 }).capabilities()).id; }
  catch { return ''; }
}

// AJMCP menu connection: the gateway URL (shared with Settings → AI) and an AJMCP integration token. Tokens are never
// sent to the page, only whether one is saved and where it comes from. Assistants: which AJMCP assistant each AadOS
// AI feature uses (like AJOps › Settings › AI); a feature without one uses the default token from Settings → AI.
export const load: PageServerLoad = async () => {
  const state = await readState();
  const c = ajmcpAdminConfig(state);
  const def = ajmcpConfig(state);
  const links = state.integrations.ajmcp.features || {};
  const [assistants, defaultAssistant] = await Promise.all([
    c.url && c.token
      ? ajmcpAdmin<{ sites?: { id: string; name?: string; disabled?: boolean }[] }>(state, '/state', 'GET', undefined, 10_000)
        .then((st) => ({ list: (st.sites || []).map((s) => ({ id: s.id, name: s.name || '', disabled: Boolean(s.disabled) })), error: '' }))
        .catch((e) => ({ list: [] as { id: string; name: string; disabled: boolean }[], error: e instanceof Error ? e.message : 'failed' }))
      : Promise.resolve({ list: [], error: '' }),
    whoIs(def.url, def.token)
  ]);
  return {
    url: c.url, urlFromEnv: c.from.url === 'env', hasToken: Boolean(c.token), tokenFromEnv: c.from.token === 'env',
    assistants: assistants.list, assistantsError: assistants.error, defaultAssistant, hasDefault: Boolean(def.token),
    features: AI_FEATURES.map((f) => ({ id: f.id, label: f.label, assistant: links[f.id]?.assistant || '', hint: links[f.id]?.hint || '', connected: Boolean(links[f.id]?.token) }))
  };
};

const featureOf = (f: FormData) => { const v = String(f.get('feature') || ''); return isAiFeature(v) ? v : null; };
const linkOf = (s: AadOSState, id: string) => s.integrations.ajmcp.features?.[id];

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
  },
  // Issue AadOS' own token on the chosen assistant for one feature (admin login used once, never saved).
  connect: async ({ request }) => {
    const f = await request.formData();
    const feature = featureOf(f);
    if (!feature) return fail(400, { error: 'Unknown feature.' });
    const assistant = String(f.get(`assistant_${feature}`) || '').trim();
    const username = String(f.get('username') || '').trim(), password = String(f.get('password') || '');
    if (!assistant) return fail(400, { error: 'Choose an assistant.' });
    if (!username || !password) return fail(400, { error: 'Enter the AJMCP admin login to connect.' });
    const state = await readState();
    const old = linkOf(state, feature)?.token || '';
    try {
      const token = await ajmcpCreateSiteToken(state, username, password, assistant, `AadOS ${feature}`);
      await updateState((s) => {
        s.integrations.ajmcp.features = { ...(s.integrations.ajmcp.features || {}), [feature]: { assistant, token, hint: token.slice(-4), connectedAt: new Date().toISOString() } };
      });
      // Switching assistants: the token on the previous assistant is no longer used (same assistant: already replaced).
      if (old && linkOf(state, feature)?.assistant !== assistant) await ajmcpRevokeSiteToken(state, old);
      return { message: `${AI_FEATURES.find((x) => x.id === feature)!.label} → ${assistant}.` };
    } catch (e) { return fail(400, { error: e instanceof Error ? e.message : 'Connect failed.' }); }
  },
  testFeature: async ({ request }) => {
    const feature = featureOf(await request.formData());
    if (!feature) return fail(400, { error: 'Unknown feature.' });
    const state = await readState();
    const cfg = ajmcpConfig(state, feature);
    try {
      const caps = await createAjmcpClient({ baseUrl: cfg.url, token: cfg.token, httpHosts: httpHosts(), timeoutMs: 10_000, retries: 0 }).capabilities();
      return { message: `${AI_FEATURES.find((x) => x.id === feature)!.label}: answered as “${caps.id}”${caps.provider ? ` (${caps.provider})` : ''}.` };
    } catch (e) { return fail(400, { error: describeError(e) }); }
  },
  // Back to the default token; the feature's own token revokes itself on AJMCP.
  disconnect: async ({ request }) => {
    const feature = featureOf(await request.formData());
    if (!feature) return fail(400, { error: 'Unknown feature.' });
    const state = await readState();
    const token = linkOf(state, feature)?.token || '';
    await updateState((s) => { const m = { ...(s.integrations.ajmcp.features || {}) }; delete m[feature]; s.integrations.ajmcp.features = m; });
    const revoked = token ? await ajmcpRevokeSiteToken(state, token) : true;
    return { message: revoked ? 'Disconnected; uses the default assistant.' : 'Disconnected locally; revoke the “AadOS …” token on the assistant in AJMCP admin.' };
  }
};
