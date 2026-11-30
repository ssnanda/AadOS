import { fail, type Actions } from '@sveltejs/kit';
import { randomBytes } from 'node:crypto';
import type { PageServerLoad } from './$types';
import { defaultAjcore, readState, updateState } from '$lib/server/aados-store';
import { ajcoreConfigured, listAjcoreSites, listAjcoreStaff, moveAadosLeads, testAjcore } from '$lib/server/ajops-leads';

// AJOps link for Leads → AJOps (owner only). AJCore master-site URL + a WordPress Application Password of a user
// with Ops access. Stored encrypted with the other integration secrets; the password never reaches the browser.
export const load: PageServerLoad = async ({ url }) => {
  const s = await readState(), c = s.integrations.ajcore;
  // Zillow helper: the owner pastes this origin + token into the extension's options (owner-only page).
  let sites: { uuid: string; domain: string; master: boolean }[] = [], sitesError = '';
  let staff: { id: number; name: string }[] = [];
  if (ajcoreConfigured(c)) {
    try { sites = await listAjcoreSites(c); } catch (e) { sitesError = e instanceof Error ? e.message : 'Could not load sites.'; }
    staff = await listAjcoreStaff(c).catch(() => []);
  }
  const aadosLeads = new Set(s.items.map((i) => i.lead?.ajopsId).filter(Boolean)).size;
  return { aadosLeads, sites, sitesError, staff, assigneeId: c.assigneeId, url: c.url, username: c.username, hasPassword: Boolean(c.appPassword), siteUuid: c.siteUuid, ajopsUrl: c.ajopsUrl, helperToken: s.integrations.leadHelper.token, origin: url.origin };
};

const clean = (v: FormDataEntryValue | null) => String(v || '').trim().replace(/\/+$/, '');
export const actions: Actions = {
  save: async ({ request }) => {
    const f = await request.formData();
    const before = (await readState()).integrations.ajcore;
    const next = { url: clean(f.get('url')).replace(/\/wp-json.*$/, ''), username: String(f.get('username') || '').trim(), appPassword: String(f.get('appPassword') || '').trim() || before.appPassword, siteUuid: String(f.get('siteUuid') || '').trim(), ajopsUrl: clean(f.get('ajopsUrl')), assigneeId: Math.max(0, Number(f.get('assigneeId')) || 0) };
    if (!/^https:\/\/[^\s/]+/i.test(next.url)) return fail(400, { error: 'Enter the AJCore master site URL (https://…).' });
    if (next.ajopsUrl && !/^https?:\/\/[^\s]+$/i.test(next.ajopsUrl)) return fail(400, { error: 'AJOps URL must start with https://.' });
    if (!next.username || !next.appPassword) return fail(400, { error: 'Enter the WordPress username and Application Password.' });
    try { await testAjcore(next); } catch (e) { return fail(400, { error: e instanceof Error ? e.message : 'Could not reach AJCore.' }); }
    await updateState((s) => { s.integrations.ajcore = next; });
    return { saved: true };
  },
  moveLeads: async () => {
    try { const r = await moveAadosLeads((await readState()).integrations.ajcore.siteUuid); return r.failed.length ? fail(400, { error: `Moved ${r.moved}; failed ${r.failed.join('; ')}` }) : { movedLeads: r.moved }; }
    catch (e) { return fail(400, { error: e instanceof Error ? e.message : 'Move failed.' }); }
  },
  helperToken: async () => { await updateState((s) => { s.integrations.leadHelper.token = randomBytes(24).toString('base64url'); }); return { helper: true }; },
  disconnect: async () => { await updateState((s) => { s.integrations.ajcore = defaultAjcore(); }); return { disconnected: true }; }
};
