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
