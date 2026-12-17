import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState, type AadOSState } from '$lib/server/aados-store';
import { boxRules, ruleOf } from '$lib/community-accounts';
import { checkStatuses, profileOf, profilesOf, SHOP_DEFAULT, tagKey } from '$lib/shared-groups';
import { boxes } from '$lib/server/shared-store';
import { runEnrichment, sharedDb } from '$lib/server/shared-sync';
import { rulesSaved } from '$lib/server/rules-sync';

/** Every shared mailbox: its statuses now, the starting ones, and what can be ticked: its Zoho tags (without Parsing Logic's)
 *  and the statuses of every mailbox. A built-in status that is a Zoho tag nowhere is left out (QUOTE when Zoho has QUOTES). */
async function mailboxes(state: AadOSState) {
  const own = profilesOf(state.statusRules), found = new Map<string, Map<string, { name: string; color: string }>>((state.statusRules ?? []).map((r) => [r.box, new Map()]));
  try {
    for (const b of await boxes(await sharedDb(), state.accounts.filter((a) => a.provider === 'zoho').map((a) => a.id))) {
      const tags = found.get(b.name) ?? new Map();
      for (const t of b.tags) tags.set(tagKey(t.name), { name: t.name, color: t.color });
      found.set(b.name, tags);
    }
  } catch { /* no stored mailboxes: the saved lists still show */ }
  const rules = boxRules(state), real = new Set([...[...found.values()].flatMap((tags) => [...tags.keys()]), ...(state.statusRules ?? []).flatMap((r) => r.statuses.map((t) => t.key))]);
  const known = [...found.keys()].flatMap((n) => [...own(n).statuses, ...profileOf(n).statuses]).filter((t) => t.key !== SHOP_DEFAULT && real.has(t.key));
  return [...found].map(([name, tags]) => {
    const base = profileOf(name), parsed = new Set((ruleOf(name, rules)?.list ?? []).map((c) => tagKey(c.tag)));
    const list = new Map([...own(name).statuses, ...known].reverse().map((t) => [t.key, { key: t.key, name: t.name, color: t.color, zoho: false }]));
    for (const [k, t] of tags) if (!parsed.has(k)) list.set(k, { key: k, name: t.name, color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color.toLowerCase() : '#6b7280', zoho: true });
    return { name, statuses: own(name).statuses, start: base.statuses, locked: base.locked ?? [], computed: base.computed ?? '', choices: [...list.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const load: PageServerLoad = async () => ({ boxes: await mailboxes(await readState()) });

export const actions: Actions = {
  save: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('statuses') || '')); } catch { raw = null; }
    if (!Array.isArray(raw)) return fail(400, { error: 'Bad statuses.' });
    const rules = boxRules(await readState());
    const { saved, error } = checkStatuses(raw, (box) => ruleOf(box, rules)?.list.map((c) => c.tag) ?? []);
    if (error) return fail(400, { error });
    await updateState((state) => { state.statusRules = saved; });
    const github = await rulesSaved();
    // Subject words may match mail that is already here.
    const run = saved.some((r) => r.statuses.some((t) => t.auto?.length));
    if (run) void runEnrichment('shop', true).catch((e) => console.warn('[aados] status tagging:', e instanceof Error ? e.message : e));
    return { run, github };
  }
};
