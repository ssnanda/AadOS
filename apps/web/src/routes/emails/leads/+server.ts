import { json } from '@sveltejs/kit';
import { readState } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { leadContacts } from '$lib/server/lead-contacts';
import { addToAjops, ajcoreConfigured } from '$lib/server/ajops-leads';
import { residentialBulk } from '$lib/server/mail-tools';
import { rateLimited } from '$lib/server/ai/service';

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
    if (b?.op === 'allInOne') {
      // All-in-one (after the owner confirmed the preview): add to AJOps, then the residential reply only for
      // emails whose prospect is in AJOps. The page then moves the replied emails to Trash (with Undo).
      if (!locals.user?.owner) return json({ error: 'Only the owner can do this.' }, { status: 403 });
      if (rateLimited('send-bulk', 3)) return json({ error: 'Too many bulk sends in a minute.' }, { status: 429 });
      const a = await addToAjops(scoped, keys, true);
      const inAjops = a.results.filter((r) => r.status === 'created' || r.status === 'exists').map((r) => r.key);
      const replies = inAjops.length ? (await residentialBulk(inAjops, true)).results : [];
      return json({ ajops: a.results, replies, ajopsUrl: a.ajopsUrl });
    }
    return json({ contacts: await leadContacts(scoped, keys, b?.force === true), ajops });
  } catch (e) { return json({ error: e instanceof Error ? e.message : 'Lookup failed.' }, { status: 400 }); }
};
