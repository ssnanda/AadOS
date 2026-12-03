import type { PageServerLoad } from './$types';
import { hasDatabase } from '$lib/server/aados-store';
import { db, getSetting } from '$lib/server/finance/db';
import { BENEFITS_2027, normalizeBenefits } from '$lib/finance/benefits';

// Benefits: one JSON record in fin_settings ('benefits'). Same permission as Finance (see SECTIONS in lib/server/auth.ts).
export const load: PageServerLoad = async () => {
  if (!hasDatabase()) return { available: false as const, error: 'Benefits needs PostgreSQL storage.' };
  try {
    const q = await db();
    return { available: true as const, benefits: normalizeBenefits(await getSetting(q, 'benefits', BENEFITS_2027)) };
  } catch (e) {
    return { available: false as const, error: e instanceof Error ? e.message : 'Benefits is unavailable.' };
  }
};
