import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { boxRules, checkRules } from '$lib/community-accounts';
import { profilesOf, statusTags, tagKey } from '$lib/shared-groups';
import { boxes } from '$lib/server/shared-store';
import { communitiesChanged, parsingProgress, readAllBills, readingBills, sharedDb } from '$lib/server/shared-sync';
import { rulesSaved } from '$lib/server/rules-sync';

const start = (work = communitiesChanged) => void work().catch((e) => console.warn('[aados] community labels:', e instanceof Error ? e.message : e));

export const load: PageServerLoad = async () => {
  const state = await readState(), profileOf = profilesOf(state.statusRules), found = new Map<string, Set<string>>();
  try {
    for (const b of await boxes(await sharedDb(), state.accounts.filter((a) => a.provider === 'zoho').map((a) => a.id))) {
      const tags = found.get(b.name) ?? new Set<string>(), statuses = statusTags(profileOf(b.name));
      for (const t of b.tags) if (!statuses.includes(tagKey(t.name))) tags.add(t.name);
      found.set(b.name, tags);
    }
  } catch { /* no stored mailboxes: the saved rules still show */ }
  return { rules: boxRules(state), progress: await parsingProgress().catch(() => ({})) as Record<string, { total: number; done: number }>, reading: readingBills(), boxes: [...found].map(([name, tags]) => ({ name, tags: [...tags].sort((a, b) => a.localeCompare(b)) })).sort((a, b) => a.name.localeCompare(b.name)) };
};

export const actions: Actions = {
  save: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('rules') || '')); } catch { raw = null; }
    if (!Array.isArray(raw)) return fail(400, { error: 'Bad parsing rules.' });
    const profileOf = profilesOf((await readState()).statusRules);
    const { rules, error } = checkRules(raw, (box) => profileOf(box).statuses.flatMap((x) => [x.key, x.name.toLowerCase()]));
    if (error) return fail(400, { error });
    await updateState((state) => { state.parsingRules = rules; });
    const github = await rulesSaved();
    start();
    // The sync may have brought in other mailboxes' lists.
    return { rules: boxRules(await readState()), github };
  },
  run: async () => { start(readAllBills); return { started: true }; }
};
