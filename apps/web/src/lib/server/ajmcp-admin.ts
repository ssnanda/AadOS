// Server-side client for the AJMCP admin API (the AJMCP menu). Auth: an integration token from AJMCP admin ›
// Connections › Integration tokens (`ajmcpi_…`), sent as a bearer header. AJMCP limits that token to reads plus a
// fixed list of actions (docs/API.md in ajmcp-server); the token never reaches the browser.
import { env } from '$env/dynamic/private';
import type { AadOSState } from './aados-store';
import { ajmcpAdminConfig } from './integrations';
import { validBaseUrl } from './ai/ajmcp';

export class AjmcpAdminError extends Error {
  status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; this.name = 'AjmcpAdminError'; }
}

const FRIENDLY: Record<string, string> = {
  unauthorized: 'AJMCP rejected the integration token (revoked or mistyped). Create a new one in AJMCP admin › Connections.',
  not_allowed_for_integration_token: 'AJMCP does not allow this action for integration tokens.',
  github_not_configured: 'GitHub sync is not set up in AJMCP.',
  not_found: 'AJMCP does not have this endpoint (update AJMCP to a version with integration tokens).'
};

export function ajmcpAdminReady(state: Pick<AadOSState, 'integrations'>) {
  const c = ajmcpAdminConfig(state);
  return Boolean(c.url && c.token);
}

/** One admin API call. `path` is relative to /admin/api (e.g. "/state"). */
export async function ajmcpAdmin<T = any>(state: Pick<AadOSState, 'integrations'>, path: string, method: 'GET' | 'PUT' | 'POST' | 'DELETE' = 'GET', body?: unknown, timeoutMs = 20_000): Promise<T> {
  const c = ajmcpAdminConfig(state);
  if (!c.url || !c.token) throw new AjmcpAdminError('AJMCP is not connected (Settings → AJMCP).');
  const hosts = (env.AADOS_ALLOW_HTTP_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
  if (!validBaseUrl(c.url, hosts)) throw new AjmcpAdminError('The AJMCP URL must start with https://');
  let res: Response;
  try {
    res = await fetch(`${c.url}/admin/api${path}`, {
      method,
      // Writes must be JSON for AJMCP's same-origin guard; no Origin header is sent server-side.
      headers: { authorization: `Bearer ${c.token}`, accept: 'application/json', ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}) },
      ...(method !== 'GET' ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (e) {
    throw new AjmcpAdminError(e instanceof Error && e.name === 'TimeoutError' ? 'AJMCP did not answer in time.' : 'AJMCP is unreachable.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = String((data as { error?: unknown })?.error || `HTTP ${res.status}`);
    throw new AjmcpAdminError(FRIENDLY[code] || `AJMCP: ${code.replace(/_/g, ' ')}`, res.status);
  }
  return data as T;
}

/** Everything the AJMCP page shows, fetched in parallel. A section that fails carries its error instead of data. */
export async function ajmcpOverview(state: Pick<AadOSState, 'integrations'>) {
  const part = async <T>(path: string, timeoutMs?: number): Promise<{ data: T | null; error: string }> => {
    try { return { data: await ajmcpAdmin<T>(state, path, 'GET', undefined, timeoutMs), error: '' }; }
    catch (e) { return { data: null, error: e instanceof Error ? e.message : 'failed' }; }
  };
  const [admin, activity, sessions, spam, followups, github, cli, tools] = await Promise.all([
    part<any>('/state'), part<any>('/activity'), part<any>('/sessions'), part<any>('/spam'), part<any>('/followups'),
    part<any>('/github'), part<any>('/cli'), part<any>('/tool-versions', 30_000)
  ]);
  return { admin, activity, sessions, spam, followups, github, cli, tools };
}

/** The actions the AJMCP menu offers (each maps to one route AJMCP allows for integration tokens). */
export const AJMCP_ACTIONS = {
  'github-push': ['POST', '/github/push-all'],
  'github-pull': ['POST', '/github/pull-all'],
  'github-push-chats': ['POST', '/github/push-chats'],
  'github-tag': ['POST', '/github/tags'],
  master: ['PUT', '/master'],
  'site-enable': ['PUT', '/sites/:id'],
  'spam-status': ['POST', '/spam/status'],
  'followup-cancel': ['POST', '/followups/cancel'],
  'session-reset': ['POST', '/sessions/reset'],
  'activity-clear': ['DELETE', '/activity']
} as const;
export type AjmcpAction = keyof typeof AJMCP_ACTIONS;

/**
 * Creates (or replaces) AadOS' own site token on one AJMCP assistant, like AJOps' Connect: signs in with the AJMCP
 * admin login (used once for this call, never stored or logged) and asks for a token labelled per AadOS feature,
 * so features never replace each other's tokens. The integration token cannot do this (AJMCP keeps tokens
 * session-only).
 */
export async function ajmcpCreateSiteToken(state: Pick<AadOSState, 'integrations'>, username: string, password: string, assistant: string, label: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-_]{1,63}$/.test(assistant)) throw new AjmcpAdminError('Choose an assistant.');
  const url = ajmcpAdminConfig(state).url;
  if (!url) throw new AjmcpAdminError('Set the AJMCP gateway URL in Settings → AI first.');
  const hosts = (env.AADOS_ALLOW_HTTP_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
  if (!validBaseUrl(url, hosts)) throw new AjmcpAdminError('The AJMCP URL must start with https://');
  const send = async (path: string, init: RequestInit) => {
    try { const res = await fetch(`${url}/admin/api${path}`, { ...init, signal: AbortSignal.timeout(20_000) }); return { res, data: (await res.json().catch(() => ({}))) as Record<string, unknown> }; }
    catch { throw new AjmcpAdminError('AJMCP is unreachable.'); }
  };
  const login = await send('/login', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ username, password, remember: false }) });
  if (login.res.status === 429) throw new AjmcpAdminError('Too many sign-in attempts; wait a minute.', 429);
  if (!login.res.ok) throw new AjmcpAdminError(login.data.error === 'invalid_credentials' ? 'Wrong AJMCP admin username or password.' : `AJMCP sign-in failed (HTTP ${login.res.status}).`, login.res.status);
  const cookie = (login.res.headers.get('set-cookie') || '').split(';')[0];
  if (!cookie.startsWith('ajmcp_session=')) throw new AjmcpAdminError('AJMCP sign-in failed.');
  const clean = label.replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 40) || 'AadOS';
  const made = await send(`/sites/${assistant}/tokens`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', cookie }, body: JSON.stringify({ label: clean, replace: true }) });
  if (made.res.status === 404) throw new AjmcpAdminError('AJMCP has no assistant with that id.', 404);
  if (!made.res.ok || typeof made.data.token !== 'string') throw new AjmcpAdminError(`AJMCP did not issue a token (HTTP ${made.res.status}${typeof made.data.error === 'string' ? `, ${made.data.error}` : ''}).`, made.res.status);
  return made.data.token;
}

/** Lets a feature's site token revoke itself on disconnect (AJMCP: DELETE /v1/access-token). Best effort. */
export async function ajmcpRevokeSiteToken(state: Pick<AadOSState, 'integrations'>, token: string): Promise<boolean> {
  const url = ajmcpAdminConfig(state).url;
  if (!url || !token) return false;
  try {
    const res = await fetch(`${url}/v1/access-token`, { method: 'DELETE', headers: { authorization: `Bearer ${token}`, accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    return res.ok || res.status === 401;
  } catch { return false; }
}
