import { json } from '@sveltejs/kit';
import { timingSafeEqual } from 'node:crypto';
import { readState } from '$lib/server/aados-store';
import { saveBrowserContact } from '$lib/server/lead-contacts';
import { patchAjopsLead } from '$lib/server/ajops-leads';
import { rateLimited } from '$lib/server/ai/service';

// The AadOS Zillow helper extension (apps/zillow-helper) posts a Zillow contact it read in the owner's logged-in Chrome.
// Public path (no session cookie: it is SameSite=Strict); authenticated by the helper token from Settings → AJOps.
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
export const POST = async ({ request }) => {
  const token = (await readState()).integrations.leadHelper.token;
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || !given || !same(given, token)) return json({ error: 'Invalid helper token.' }, { status: 401 });
  if (rateLimited('lead-helper', 60)) return json({ error: 'Too many requests.' }, { status: 429 });
  const b = await request.json().catch(() => null);
  const str = (v: unknown, n: number) => String(v ?? '').slice(0, n);
  try {
    const r = await saveBrowserContact({ url: str(b?.url, 2000), name: str(b?.name, 120), phone: str(b?.phone, 40), email: str(b?.email, 200) });
    // Leads already in AJOps get the phone (and the real email in place of Zillow's relay address).
    let ajopsUpdated = 0, ajopsError = '';
    for (const u of r.ajops) { try { await patchAjopsLead(u.id, u); ajopsUpdated++; } catch (e) { ajopsError = e instanceof Error ? e.message : 'AJOps update failed.'; } }
    return json({ matched: r.matched, ajopsUpdated, ajopsError });
  } catch (e) { return json({ error: e instanceof Error ? e.message : 'Failed.' }, { status: 400 }); }
};
