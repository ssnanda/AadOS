// Leads tab: prospect contact details (name, phone, email) pulled from lead emails.
// - Rent.com (and similar): the details are labelled in the body ("Name:", "Phone:", "Email:").
// - Zillow: the body links to a "phone contact info" page on zillow.com, which blocks server requests. The row
//   links to it; opening it in the owner's Chrome with the Zillow helper extension sends the details back
//   (saveBrowserContact).
// Results are saved on the item (`lead`), so each email is looked up once. Mailboxes are only read.
import { readState, updateState, type AadOSState, type PipelineItem } from './aados-store';
import { bodyKey, fetchBodies, jobsFor, remember } from './email-bodies';
import { buildRows } from './inbox';
import { htmlToText } from './ai/email-ai';

export type LeadContact = NonNullable<PipelineItem['lead']>;
const PLATFORM = /(zillow|trulia|hotpads|rent\.com|rentpath|apartments\.com|apartmentlist|zumper|realtor\.com|rentec|intlord|redfin|facebook|craigslist|example)\b/i;

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#x2F;/gi, '/').replace(/&#47;/g, '/').replace(/&quot;/g, '"');
const cleanPhone = (s: string) => { const d = s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : ''; };
const goodEmail = (e: string) => /^[\w.+'-]+@[\w-]+(\.[\w-]+)+$/.test(e) && !PLATFORM.test(e.split('@')[1] || '') && !/^(no-?reply|mail|info|support|notifications?)@/i.test(e);
const displayName = (sender: string) => sender.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim();

/** Labelled details in the email itself, plus the Zillow contact link if there is one. */
export function extractContact(html: string, text: string, sender: string): Omit<LeadContact, 'checkedAt'> {
  const body = text || htmlToText(html);
  const label = (re: RegExp) => (body.match(re)?.[1] || '').trim();
  // Stop at the next label: some bodies come through as one line ("Name: X Phone: … Email: …").
  const name = label(/\bName\s*:\s*\n?\s*([^\n]{2,60}?)(?=\s+(?:Phone|Mobile|Cell|Tel|E-?mail|Move-in|Message|Address)\b|\s*\n|\s*$)/i);
  let phone = cleanPhone(label(/\b(?:Phone|Mobile|Cell|Tel)(?:\s*number)?\s*:\s*\n?\s*([+()\d][\d\s().+-]{6,20})/i));
  let email = label(/\bE-?mail(?:\s*address)?\s*:\s*\n?\s*([\w.+'-]+@[\w.-]+\.\w+)/i).toLowerCase();
  if (!phone) phone = cleanPhone(decode(html.match(/href=["']tel:([^"']+)["']/i)?.[1] || ''));
  if (!goodEmail(email)) email = [...html.matchAll(/href=["']mailto:([^"'?]+)/gi)].map((m) => decode(m[1]).toLowerCase()).find(goodEmail) || '';
  // Zillow: the anchor whose text mentions contact info (may be a tracking redirect), or a direct inquiry-contact URL.
  let url = '';
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode(m[1]), label = htmlToText(m[2]).toLowerCase();
    if (/inquiry-contact/.test(href) || /contact info/.test(label)) { url = href; break; }
  }
  const zillow = /zillow/i.test(sender) || /zillow\.com/i.test(url) || /@convo\.zillow\.com/i.test(sender);
  return { name: name || (zillow ? displayName(sender) : ''), phone, email: goodEmail(email) ? email : '', url: /^https:\/\//i.test(url) ? url : '', source: zillow ? 'zillow' : /rent\.com/i.test(sender) ? 'rent.com' : 'email', error: '' };
}

const zillowHost = (u: string) => { try { const h = new URL(u).hostname.toLowerCase(); return h === 'zillow.com' || h.endsWith('.zillow.com'); } catch { return false; } };
const normName = (n: string) => n.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Zillow contact read in the owner's own Chrome by the AadOS Zillow helper extension (apps/zillow-helper): Zillow
 * blocks server requests, but the owner's logged-in browser can open the page. Matched to unresolved Zillow lead
 * emails by inquiry id (when the stored link carries it), else by the prospect's full name, preferring the inquiry
 * date in the URL. Every unresolved email of that prospect gets the contact.
 */
export async function saveBrowserContact(input: { url: string; name: string; phone: string; email: string }): Promise<{ matched: number }> {
  if (!zillowHost(input.url)) throw new Error('Only zillow.com contact pages are accepted.');
  const phone = cleanPhone(input.phone), email = goodEmail(input.email.toLowerCase()) ? input.email.toLowerCase() : '';
  if (!phone && !email) throw new Error('No phone or email on the page.');
  const u = new URL(input.url);
  const inquiry = u.searchParams.get('inquiryId') || '';
  const date = u.searchParams.get('date') || ''; // MM/DD/YY
  const name = normName(input.name);
  let matched = 0;
  await updateState((s) => {
    const open = s.items.filter((i) => i.lead?.source === 'zillow' && !(i.lead.phone && i.lead.email));
    let hits = inquiry ? open.filter((i) => i.lead!.url.includes(inquiry)) : [];
    if (!hits.length && name.includes(' ')) {
      hits = open.filter((i) => normName(i.lead!.name) === name);
      const sameDay = hits.filter((i) => { const d = new Date(i.receivedAt); return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${String(d.getFullYear()).slice(2)}` === date; });
      if (sameDay.length) hits = [...new Set([...sameDay, ...hits])];
    }
    for (const i of hits) { i.lead = { ...i.lead!, phone: i.lead!.phone || phone, email: i.lead!.email || email, error: '', checkedAt: new Date().toISOString() }; matched++; }
  });
  return { matched };
}

// Saved results are reused; ↻ (force) re-reads an email that has no phone/email yet.
// A name saved by the earlier parser that ran into the next label ("X Phone: …") is re-read once.
const fresh = (c: LeadContact | undefined, force: boolean) => Boolean(c) && !/\b(phone|e-?mail)\s*:/i.test(c!.name) && (Boolean(c!.phone || c!.email) || !force);

/** Contacts for the given row keys (scoped state). Missing ones are looked up now (bodies read, 3 at a time) and saved. */
export async function leadContacts(scoped: AadOSState, keys: string[], force = false): Promise<Record<string, LeadContact>> {
  const rows = buildRows({ pipelines: scoped.pipelines, accounts: scoped.accounts, items: scoped.items }).filter((r) => keys.includes(r.key));
  const out: Record<string, LeadContact> = {};
  const want = new Map<string, string>(); // item id → row key
  for (const r of rows) {
    const item = scoped.items.find((i) => i.id === r.id);
    if (item?.lead && fresh(item.lead, force && keys.length === 1)) out[r.key] = item.lead; else if (item) want.set(item.id, r.key);
  }
  if (!want.size) return out;
  const state = await readState();
  const items = state.items.filter((i) => want.has(i.id));
  const found = new Map<string, LeadContact>();
  await fetchBodies(state, jobsFor(state, items), async ({ item }, body) => {
    remember(bodyKey(item.pipelineId, item.messageId), body);
    const c = extractContact(body.html, body.text, item.sender);
    if (c.source === 'zillow' && c.url && !c.phone && !c.email) c.error = 'Open the Zillow contact page; the AadOS Zillow helper sends the details back.';
    found.set(item.id, { ...c, checkedAt: new Date().toISOString() });
  });
  // Keep what was learned elsewhere (AJOps id, contact from the Zillow helper) when an email is re-read.
  if (found.size) await updateState((s) => { for (const i of s.items) { const c = found.get(i.id); if (c) i.lead = { ...c, phone: c.phone || i.lead?.phone || '', email: c.email || i.lead?.email || '', ...(i.lead?.ajopsId ? { ajopsId: i.lead.ajopsId } : {}) }; } });
  for (const [id, c] of found) { const i = state.items.find((x) => x.id === id); if (i?.lead) { c.phone ||= i.lead.phone; c.email ||= i.lead.email; if (i.lead.ajopsId) c.ajopsId = i.lead.ajopsId; } }
  for (const [id, c] of found) out[want.get(id)!] = c;
  return out;
}
