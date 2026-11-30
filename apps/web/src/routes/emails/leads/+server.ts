import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { leadContacts } from '$lib/server/lead-contacts';

// Leads tab: prospect contacts for the shown rows. Read-only on the mailboxes; results are saved locally.
// `force` (one key, from the row's ↻) retries an unresolved Zillow lookup without waiting a day.
export const POST = async ({ request, locals }) => {
  const b = await request.json().catch(() => null);
  const keys = Array.isArray(b?.keys) ? [...new Set(b.keys.map((k: unknown) => String(k).slice(0, 300)))].slice(0, 100) as string[] : [];
  if (!keys.length) return json({ contacts: {} });
  try {
    return json({ contacts: await leadContacts(scopeState(await readState(), locals.user), keys, b?.force === true) });
  } catch (e) { return json({ error: e instanceof Error ? e.message : 'Lookup failed.' }, { status: 400 }); }
};
