import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { ajmcpAdmin, ajmcpOverview, AJMCP_ACTIONS, MASTER_KEYS, USAGE_KEYS, type AjmcpAction } from '$lib/server/ajmcp-admin';

// AJMCP menu actions and refresh. Only the actions in AJMCP_ACTIONS are forwarded (AJMCP enforces the same list).
const s = (v: unknown, max = 200) => String(v ?? '').slice(0, max);
const SITE_ID = /^[a-z0-9][a-z0-9-_]{1,63}$/;

export const POST = async ({ request }) => {
  const b = await request.json().catch(() => ({}));
  const state = await readState();
  try {
    if (b.op === 'refresh') return json(await ajmcpOverview(state));
    if (b.op === 'activity') return json({ activity: await ajmcpAdmin(state, '/activity') });
    // Home's 20-second refresh: what is running, the switch (usage, health), and activity, in one round trip.
    if (b.op === 'live') {
      const [activity, workload, master] = await Promise.all([ajmcpAdmin(state, '/activity'), ajmcpAdmin(state, '/workload'), ajmcpAdmin(state, '/master')]);
      return json({ activity, workload, master });
    }
    // Re-reads one subscription's usage now (AJMCP otherwise checks on its own schedule).
    if (b.op === 'usage') {
      if (!(USAGE_KEYS as readonly string[]).includes(b.provider)) return json({ error: 'Unknown provider.' }, { status: 400 });
      return json(await ajmcpAdmin(state, `/usage?provider=${b.provider}&refresh=1`, 'GET', undefined, 60_000));
    }
    const op = s(b.op, 40) as AjmcpAction;
    if (!(op in AJMCP_ACTIONS)) return json({ error: 'Unknown action.' }, { status: 400 });
    const [method, route] = AJMCP_ACTIONS[op];
    let path: string = route; let body: unknown = {};
    switch (op) {
      case 'github-tag': body = { name: s(b.name, 100), message: s(b.message, 500) }; break;
      // AJMCP replaces the whole master setting: send the current per-tool models back so only the provider changes.
      // `order`: 1st = what the switch runs, then who takes over ('' first = per assistant). Models are kept as they are.
      case 'master': {
        const order = (Array.isArray(b.order) ? b.order : [b.provider]).map((k: unknown) => s(k, 20));
        if (order.some((k: string, i: number) => (k === '' ? i !== 0 : !(MASTER_KEYS as readonly string[]).includes(k))) || new Set(order).size !== order.length) throw new Error('Invalid master order.');
        const cur = await ajmcpAdmin<{ models?: Record<string, string> }>(state, '/master');
        body = { provider: order[0] || '', models: cur.models || {}, fallback: order.filter(Boolean) };
        break;
      }
      case 'site-enable': if (!SITE_ID.test(s(b.id))) throw new Error('Invalid assistant.'); path = `/sites/${s(b.id)}`; body = { disabled: b.disabled === true }; break;
      case 'spam-status': if (!['restore', 'spam'].includes(b.status)) throw new Error('Invalid spam action.'); body = { key: s(b.key, 300), status: b.status }; break;
      case 'followup-cancel': body = { id: s(b.id, 80) }; break;
      case 'session-reset': body = { site: s(b.site, 64), key: s(b.key, 80) }; break;
    }
    const result = await ajmcpAdmin<Record<string, unknown>>(state, path, method, body, op.startsWith('github') ? 60_000 : 20_000);
    // GitHub push/pull/tags answer 200 with { ok:false, error } when git itself failed.
    if (result && result.ok === false) return json({ error: `GitHub: ${s(result.error, 300)}`, result }, { status: 502 });
    return json({ ok: true, result });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'AJMCP request failed.' }, { status: 400 });
  }
};
