import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { leadContacts } from '$lib/server/lead-contacts';
import { addToAjops, ajcoreConfigured } from '$lib/server/ajops-leads';

// Leads tab: prospect contacts for the shown rows (read-only on the mailboxes; results saved locally), and
// op "ajops": add the given rows' prospects to AJOps Leads (only on the owner's click).
// `force` (one key, from the row's ↻) retries an unresolved Zillow lookup without waiting a day.
export const POST = async ({ request, locals }) => {
  const b = await request.json().catch(() => null);
  const keys = Array.isArray(b?.keys) ? [...new Set(b.keys.map((k: unknown) => String(k).slice(0, 300)))].slice(0, 100) as string[] : [];
  const raw = await readState();
  const ajops = { configured: ajcoreConfigured(raw.integrations.ajcore), url: raw.integrations.ajcore.ajopsUrl };
  if (!keys.length) return json({ contacts: {}, ajops });
  try {
    const scoped = scopeState(raw, locals.user);
    if (b?.op === 'ajops') {
      if (!locals.user?.owner) return json({ error: 'Only the owner can add leads to AJOps.' }, { status: 403 });
      return json(await addToAjops(scoped, keys));
    }
    return json({ contacts: await leadContacts(scoped, keys, b?.force === true), ajops });
  } catch (e) { return json({ error: e instanceof Error ? e.message : 'Lookup failed.' }, { status: 400 }); }
};
