import { json } from '@sveltejs/kit';
import * as F from '$lib/server/finance/db';
import { normalizeBenefits } from '$lib/finance/benefits';

// Saves the whole Benefits record (small). Access is checked by the /benefits section rule in hooks.
export const POST = async ({ request }) => {
  const b = await request.json().catch(() => ({}));
  if (b.op !== 'save') return json({ error: 'Unknown action.' }, { status: 400 });
  try {
    await F.setSetting(await F.db(), 'benefits', normalizeBenefits(b.benefits));
    return json({ ok: true });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Save failed.' }, { status: 500 });
  }
};
