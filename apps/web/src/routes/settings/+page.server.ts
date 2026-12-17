import { fail, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { updateState } from '$lib/server/aados-store';
import { validZone } from '$lib/calendar/model';
import { createSession, ownerPasswordHash, SESSION_COOKIE, sessionCookieOptions, setOwnerPasswordHash } from '$lib/server/auth';
import { hashPassword, verifyPassword } from '$lib/server/password.js';
import { rateLimited } from '$lib/server/ai/service';
import { env } from '$env/dynamic/private';
import { readState } from '$lib/server/aados-store';
import { buildRows } from '$lib/server/inbox';
import { billBoxes, checkCommunities } from '$lib/community-accounts';
import { PAYMENT_TAGS, profileOf, tagKey } from '$lib/shared-groups';
import { boxes } from '$lib/server/shared-store';
import { communitiesChanged, sharedDb } from '$lib/server/shared-sync';
import { compareCounts, dbReadMode, fetchDbCounts, type Comparison } from '$lib/server/db-compare';

/** Parsing Logic: the saved rule, every Zoho shared mailbox to choose from, and the tags to pick. */
async function parsing() {
  const state = await readState(), chosen = billBoxes(state.communityBoxes), names = new Map(chosen.map((n) => [tagKey(n), n])), tags = new Set<string>();
  try {
    for (const b of await boxes(await sharedDb(), state.accounts.filter((a) => a.provider === 'zoho').map((a) => a.id))) {
      const key = tagKey(b.name);
      if (names.has(key)) for (const t of b.tags) if (!PAYMENT_TAGS.includes(tagKey(t.name))) tags.add(t.name);
      names.set(key, names.get(key) ?? b.name);
    }
  } catch { /* no stored mailboxes: the saved choice still shows */ }
  return { list: state.communityAccounts ?? [], chosen, boxes: [...names.values()].sort((a, b) => a.localeCompare(b)), tags: [...tags].sort((a, b) => a.localeCompare(b)) };
}
const startParsing = () => void communitiesChanged().catch((e) => console.warn('[aados] community labels:', e instanceof Error ? e.message : e));

// Legacy state stays authoritative. In `compare` mode we also read the PostgreSQL mirror and report differences.
export const load: PageServerLoad = async () => {
  const mode = dbReadMode(env.AADOS_DB_READ);
  const prefs = (await readState()).prefs;
  const rules = await parsing();
  if (mode === 'off') return { prefs, rules, db: { mode, error: '', comparison: null as Comparison | null } };
  try {
    const state = await readState();
    const rows = buildRows({ pipelines: state.pipelines, accounts: state.accounts, items: state.items });
    const perAccount: Record<string, number> = {};
    for (const r of rows) perAccount[r.accountId] = (perAccount[r.accountId] || 0) + 1;
    const legacy = { accounts: state.accounts.length, messages: rows.length, unread: rows.filter((r) => r.unread).length, tasks: state.tasks.length, perAccount };
    const db = await fetchDbCounts(fetch, env.AADOS_API_URL || '', env.AADOS_INTERNAL_API_TOKEN || '');
    return { prefs, rules, db: { mode, error: '', comparison: compareCounts(legacy, db) } };
  } catch (cause) {
    return { prefs, rules, db: { mode, error: cause instanceof Error ? cause.message : 'Comparison failed', comparison: null as Comparison | null } };
  }
};

export const actions: Actions = {
  // Parsing Logic (ParsingLogicEditor): mailboxes, and the community tag per bill account number.
  parsing: async ({ request }) => {
    let raw: { boxes?: unknown; list?: unknown };
    try { raw = JSON.parse(String((await request.formData()).get('rules') || '')); } catch { return fail(400, { error: 'Bad parsing rules.' }); }
    if (!raw || !Array.isArray(raw.boxes)) return fail(400, { error: 'Bad mailbox choice.' });
    const chosen = billBoxes(raw.boxes), { list, error } = checkCommunities(raw.list, chosen.flatMap((n) => profileOf(n).statuses.flatMap((x) => [x.key, x.name.toLowerCase()])));
    if (error) return fail(400, { error });
    await updateState((state) => { state.communityAccounts = list; state.communityBoxes = chosen; });
    startParsing();
    return { list, chosen };
  },
  runParsing: async () => { startParsing(); return { started: true }; },
  password: async ({ request, cookies, url }) => {
    if (rateLimited('password-change', 5)) return fail(429, { pwError: 'Too many attempts; wait a minute.' });
    const f = await request.formData();
    const current = String(f.get('current') || ''), next = String(f.get('next') || ''), confirm = String(f.get('confirm') || '');
    if (!(await verifyPassword(current, ownerPasswordHash()))) { await new Promise((r) => setTimeout(r, 500)); return fail(400, { pwError: 'Current password is incorrect.' }); }
    if (next.length < 12) return fail(400, { pwError: 'Use at least 12 characters.' });
    if (next.length > 200) return fail(400, { pwError: 'Use at most 200 characters.' });
    if (next !== confirm) return fail(400, { pwError: 'The new passwords do not match.' });
    if (next === current) return fail(400, { pwError: 'Choose a different password.' });
    setOwnerPasswordHash(await hashPassword(next));
    // All other sessions are now invalid (they were signed with the old hash); keep this browser signed in.
    const secure = url.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
    cookies.set(SESSION_COOKIE, createSession(), sessionCookieOptions(secure));
    return { pwSaved: true };
  },
  prefs: async ({ request }) => {
    const f = await request.formData();
    const timeZone = String(f.get('timeZone') || '').trim();
    if (!validZone(timeZone)) return fail(400, { error: 'Unknown time zone (use an IANA name such as America/New_York).' });
    await updateState((s) => { s.prefs = { ...s.prefs, timeZone, weekStart: f.get('weekStart') === '1' ? 1 : 0 }; });
    return { saved: true };
  }
};
