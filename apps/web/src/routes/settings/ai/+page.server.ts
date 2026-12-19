import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { AiError, describeError } from '$lib/server/ai/ajmcp';
import { env } from '$env/dynamic/private';
import { aiConfigured, client, gatewayHost, recordAi } from '$lib/server/ai/service';
import { normalizeBaseUrl, validBaseUrl } from '$lib/server/ai/ajmcp';
import { ajmcpConfig } from '$lib/server/integrations';
import { backlogOf, digestError, digestProgress, readDays, runDigest, stopDigest } from '$lib/server/ai/weekly-digest-service';

export const load: PageServerLoad = async () => {
  const state = await readState();
  const cfg = ajmcpConfig(state);
  // The token is never sent to the page: only whether one is saved and where it comes from.
  // Focused AI: the folders AJMCP reads in full, each with its own switch and instructions.
  const link = state.integrations.ajmcp.features?.digest;
  const focused = state.pipelines.filter((p) => p.parser === 'digest' && !p.system).map((p) => {
    const d = state.digests?.[p.id], reviews = Object.values(d?.reviews || {}), on = p.aiRead ?? state.ai.emailBodies;
    return { id: p.id, name: p.name, folder: p.folders.map((f) => f.name).join(' + '), on, days: readDays(p), focus: p.focus || '', read: reviews.filter((r) => !r.error).length, failed: reviews.filter((r) => r.error).length, waiting: on ? backlogOf(state, p).length : 0, last: d?.lastRun || '', error: on ? digestError(state, p) : '', progress: digestProgress(p.id) };
  });
  return { focused, assistant: link?.token ? link.assistant : '', gateway: { url: cfg.url, urlFromEnv: cfg.from.url === 'env', hasToken: Boolean(cfg.token), tokenFromEnv: cfg.from.token === 'env' }, ai: state.ai, status: state.aiStatus, configured: aiConfigured(state), host: gatewayHost(state) };
};

const bool = (f: FormData, k: string) => f.get(k) === 'on';
export const actions: Actions = {
  gateway: async ({ request }) => {
    const f = await request.formData();
    const submittedUrl = String(f.get('url') || '').trim();
    const url = normalizeBaseUrl(submittedUrl);
    const token = String(f.get('token') || '').trim();
    const hosts = (env.AADOS_ALLOW_HTTP_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
    if (url && !validBaseUrl(url, hosts)) return fail(400, { error: 'The gateway URL must start with https://' });
    if (token && (token.length < 16 || /\s/.test(token))) return fail(400, { error: 'That does not look like an AJMCP token.' });
    await updateState((s) => {
      s.integrations.ajmcp.url = url;
      if (f.get('clearToken') === 'on') s.integrations.ajmcp.token = '';
      else if (token) s.integrations.ajmcp.token = token; // blank = keep the saved token
    });
    return { message: submittedUrl !== url ? `Gateway settings saved as ${url}. The admin-page suffix was removed.` : 'Gateway settings saved.' };
  },
  save: async ({ request }) => {
    const f = await request.formData();
    await updateState((s) => {
      s.ai = { enabled: bool(f, 'enabled'), background: bool(f, 'background'), emailBodies: bool(f, 'emailBodies'), share: { email: bool(f, 'shareEmail'), calendar: bool(f, 'shareCalendar'), documents: bool(f, 'shareDocuments'), finance: bool(f, 'shareFinance') } };
    });
    return { saved: true };
  },
  // Works even while AI is disabled: only the capabilities endpoint is called (no personal data is sent).
  test: async () => {
    try {
      const caps = await client(await readState(), { ignoreDisabled: true }).capabilities();
      if (!caps.endpoints.includes('/v1/chat')) throw new AiError('forbidden', 'token cannot chat');
      await updateState((s) => { s.aiStatus = { ...s.aiStatus, provider: caps.provider || s.aiStatus.provider, gatewayVersion: caps.version, checkedAt: new Date().toISOString(), lastError: '' }; });
      await recordAi({ ok: true, provider: caps.provider || undefined });
      return { tested: true, message: `Connected to AJMCP ${caps.version || ''} as “${caps.id}”${caps.provider ? ` (provider: ${caps.provider})` : ''}.` };
    } catch (e) {
      await recordAi({ ok: false, error: e });
      return fail(400, { error: describeError(e) });
    }
  },
  focused: async ({ request }) => {
    const f = await request.formData(), id = String(f.get('id') || ''), focus = String(f.get('focus') || '').trim().slice(0, 400);
    try {
      await updateState((s) => {
        const p = s.pipelines.find((x) => x.id === id && x.parser === 'digest');
        if (!p) throw new Error('Folder not found.');
        p.aiRead = bool(f, 'on');
        if (focus) p.focus = focus; else delete p.focus;
      });
    } catch (e) { return fail(400, { error: e instanceof Error ? e.message : 'Could not save.' }); }
    if (!bool(f, 'on')) stopDigest(id);
    if (f.get('read') === '1') { void runDigest(id); return { message: 'Saved. Reading in the background.' }; }
    return { message: 'Saved.' };
  }
};
