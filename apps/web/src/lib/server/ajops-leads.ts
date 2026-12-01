// Leads tab → AJOps Leads. AadOS calls AJCore's REST API on the master site (the same /ops/leads endpoint AJOps
// uses), authenticated with a WordPress Application Password of a user with Ops access (Settings → AJOps).
// Nothing is created unless the owner clicks. A prospect whose email or phone (last 10 digits) already exists in
// AJOps is linked to that lead instead of creating a duplicate (AJCore itself does no duplicate check on create).
import { readState, updateState, type AadOSState, type AjcoreConfig } from './aados-store';
import { buildRows } from './inbox';
import { leadContacts } from './lead-contacts';

export const ajcoreConfigured = (c: AjcoreConfig) => Boolean(c.url && c.username && c.appPassword);
const digits10 = (p: string) => p.replace(/\D/g, '').slice(-10);

async function ajcore<T>(c: AjcoreConfig, path: string, init: RequestInit = {}): Promise<T> {
  if (!ajcoreConfigured(c)) throw new Error('AJOps is not connected (Settings → AJOps).');
  const res = await fetch(`${c.url}/wp-json/ajcore/v1${path}`, {
    ...init, signal: AbortSignal.timeout(20_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', 'x-ajcore-client': 'aados/1.0', authorization: `Basic ${Buffer.from(`${c.username}:${c.appPassword.replace(/\s+/g, '')}`).toString('base64')}`, ...(init.headers as Record<string, string>) }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`AJCore ${res.status}: ${String(body?.message || body?.code || 'request failed').slice(0, 200)}`);
  return body as T;
}

type RawLead = { id: number; name?: string; email?: string; phone?: string; merged_into_lead_id?: number };
const listLeads = async (c: AjcoreConfig) => (await ajcore<{ leads?: RawLead[] }>(c, '/ops/leads?per_page=2000')).leads ?? [];

/** AJCore sites (Settings → AJOps site picker); each site's leads follow that site's pipeline in AJOps. */
export async function listAjcoreSites(c: AjcoreConfig): Promise<{ uuid: string; domain: string; master: boolean }[]> {
  const r = await ajcore<{ sites?: { site_uuid: string; domain: string; is_master: boolean }[] }>(c, '/ops/sites');
  return (r.sites ?? []).map((x) => ({ uuid: x.site_uuid, domain: x.domain, master: Boolean(x.is_master) })).sort((a, b) => a.domain.localeCompare(b.domain));
}

/** AJOps staff (Settings → AJOps "Assign new leads to"). */
export async function listAjcoreStaff(c: AjcoreConfig): Promise<{ id: number; name: string }[]> {
  const r = await ajcore<{ staff?: { id: number; display_name: string; ops_access?: boolean; is_admin?: boolean }[] }>(c, '/ops/staff');
  return (r.staff ?? []).filter((x) => x.ops_access !== false || x.is_admin).map((x) => ({ id: x.id, name: x.display_name }));
}

/** Settings → AJOps "Save": proves the URL, user and password work and the user has Ops access. */
export async function testAjcore(c: AjcoreConfig) { await ajcore(c, '/ops/leads?per_page=1'); }

/** Fills phone/email on an existing AJOps lead (AJCore PATCH changes only the fields sent). */
export async function patchAjopsLead(id: number, fields: { phone?: string; email?: string }) {
  const c = (await readState()).integrations.ajcore;
  if (!ajcoreConfigured(c) || (!fields.phone && !fields.email)) return;
  await ajcore(c, `/ops/leads/${id}`, { method: 'PATCH', body: JSON.stringify(fields) });
}

/**
 * Settings → AJOps "Move leads": every AJOps lead AadOS created (emails carrying an ajopsId) is moved to the chosen
 * site (and given the chosen assignee), and its name is corrected from the current parse (earlier versions saved "X Phone: … Email: …" or a relay
 * address). Only site_uuid and name are sent; AJOps edits to other fields are untouched.
 */
export async function moveAadosLeads(siteUuid: string): Promise<{ moved: number; failed: string[] }> {
  const s = await readState(), c = s.integrations.ajcore;
  if (!ajcoreConfigured(c)) throw new Error('AJOps is not connected.');
  if (!siteUuid) throw new Error('Pick a site first.');
  const byId = new Map<number, string>(); // AJOps id → best name seen
  for (const i of s.items) if (i.lead?.ajopsId && !byId.get(i.lead.ajopsId)) byId.set(i.lead.ajopsId, /@|\b(phone|e-?mail)\s*:/i.test(i.lead.name) ? '' : i.lead.name);
  let moved = 0; const failed: string[] = [];
  for (const [id, name] of byId) {
    try { await ajcore(c, `/ops/leads/${id}`, { method: 'PATCH', body: JSON.stringify({ site_uuid: siteUuid, ...(name ? { name } : {}), ...(c.assigneeId ? { assigned_user_id: c.assigneeId } : {}) }) }); moved++; }
    catch (e) { failed.push(`#${id}: ${e instanceof Error ? e.message : 'failed'}`); }
  }
  return { moved, failed };
}

export type AjopsResult = { key: string; status: 'created' | 'exists' | 'skipped' | 'failed'; id: number; name: string; error: string };

/** Adds the selected lead emails' prospects to AJOps (one at a time) and remembers the AJOps lead id on each email. */
export async function addToAjops(scoped: AadOSState, keys: string[], requirePhoneForCreate = false): Promise<{ results: AjopsResult[]; ajopsUrl: string }> {
  const c = (await readState()).integrations.ajcore;
  const contacts = await leadContacts(scoped, keys);
  const rows = new Map(buildRows({ pipelines: scoped.pipelines, accounts: scoped.accounts, items: scoped.items }).filter((r) => keys.includes(r.key)).map((r) => [r.key, r]));
  const existing = (await listLeads(c)).filter((l) => !l.merged_into_lead_id);
  const byEmail = new Map(existing.filter((l) => l.email).map((l) => [l.email!.toLowerCase(), l.id]));
  const byPhone = new Map(existing.filter((l) => digits10(l.phone || '').length === 10).map((l) => [digits10(l.phone!), l.id]));
  const results: AjopsResult[] = [];
  const saved = new Map<string, number>(); // item id → AJOps id
  for (const key of keys) {
    const row = rows.get(key), lead = contacts[key];
    const name = lead?.name || row?.sender.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim() || '';
    try {
      if (!row || !lead) throw new Error('Email not found.');
      if (lead.ajopsId) { results.push({ key, status: 'exists', id: lead.ajopsId, name, error: '' }); continue; }
      if (lead.scam) { results.push({ key, status: 'skipped', id: 0, name, error: `Likely scam: ${lead.scam}` }); continue; }
      // Zillow before the helper has read the contact page: use Zillow's relay address (mail to it reaches the renter).
      const relay = lead.source === 'zillow' ? (row.sender.match(/[\w.+-]+@convo\.zillow\.com/i) || [''])[0].toLowerCase() : '';
      const leadEmail = lead.email || relay;
      if (!lead.phone && !leadEmail) { results.push({ key, status: 'skipped', id: 0, name, error: 'No phone or email found for this prospect.' }); continue; }
      const email = leadEmail.toLowerCase(), phone = digits10(lead.phone);
      const match = (email && byEmail.get(email)) || (phone && byPhone.get(phone)) || 0;
      if (match) { saved.set(row.id, match); results.push({ key, status: 'exists', id: match, name, error: '' }); continue; }
      if (requirePhoneForCreate && !phone) { results.push({ key, status: 'skipped', id: 0, name, error: 'No phone number found for AJOps.' }); continue; }
      const source = lead.source === 'zillow' ? 'Zillow' : lead.source === 'rent.com' ? 'Rent.com' : 'Email lead';
      const notes = `Added from AadOS (Leads tab).\nEmail: ${row.subject}\nReceived: ${row.receivedAt}${relay && !lead.email ? `\nEmail is Zillow's relay address (forwards to the renter).${lead.url ? `\nPhone: ${lead.url}` : ''}` : ''}`;
      const created = await ajcore<{ lead?: { id: number } }>(c, '/ops/leads', { method: 'POST', body: JSON.stringify({ name: name || 'Unknown prospect', email: leadEmail, phone: lead.phone, source, notes, status: 'new', ...(c.siteUuid ? { site_uuid: c.siteUuid } : {}), ...(c.assigneeId ? { assigned_user_id: c.assigneeId } : {}) }) });
      const id = Number(created.lead?.id) || 0;
      if (!id) throw new Error('AJCore did not return a lead id.');
      if (email) byEmail.set(email, id);
      if (phone) byPhone.set(phone, id); // a second email from the same prospect in this batch links, not duplicates
      saved.set(row.id, id);
      results.push({ key, status: 'created', id, name, error: '' });
    } catch (e) { results.push({ key, status: 'failed', id: 0, name, error: e instanceof Error ? e.message : 'Failed.' }); }
  }
  if (saved.size) await updateState((s) => { for (const i of s.items) { const id = saved.get(i.id); if (id && i.lead) i.lead.ajopsId = id; } });
  return { results, ajopsUrl: c.ajopsUrl };
}
