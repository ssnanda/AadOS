// Leads tab: prospect contact details (name, phone, email) pulled from lead emails.
// - Rent.com (and similar): the details are labelled in the body ("Name:", "Phone:", "Email:").
// - Zillow: the body links to a "phone contact info" page on zillow.com; the server opens that link once (same as the
//   owner clicking it) and reads the phone/email from the page. If Zillow blocks or renders it client-side, the
//   link itself is kept so the row offers one click to open it.
// Results are saved on the item (`lead`), so each email is looked up once. Mailboxes are only read.
import { readState, updateState, type AadOSState, type PipelineItem } from './aados-store';
import { bodyKey, fetchBodies, jobsFor, remember } from './email-bodies';
import { buildRows } from './inbox';
import { htmlToText } from './ai/email-ai';

export type LeadContact = NonNullable<PipelineItem['lead']>;
const RETRY_MS = 24 * 60 * 60 * 1000; // an unresolved Zillow lookup is tried again after a day (or on ↻)
const PLATFORM = /(zillow|trulia|hotpads|rent\.com|rentpath|apartments\.com|apartmentlist|zumper|realtor\.com|rentec|intlord|redfin|facebook|craigslist|example)\b/i;

const decode = (s: string) => s.replace(/&amp;/g, '&').replace(/&#x2F;/gi, '/').replace(/&#47;/g, '/').replace(/&quot;/g, '"');
const cleanPhone = (s: string) => { const d = s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : ''; };
const goodEmail = (e: string) => /^[\w.+'-]+@[\w-]+(\.[\w-]+)+$/.test(e) && !PLATFORM.test(e.split('@')[1] || '') && !/^(no-?reply|mail|info|support|notifications?)@/i.test(e);
const displayName = (sender: string) => sender.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim();

/** Labelled details in the email itself, plus the Zillow contact link if there is one. */
export function extractContact(html: string, text: string, sender: string): Omit<LeadContact, 'checkedAt'> {
  const body = text || htmlToText(html);
  const label = (re: RegExp) => (body.match(re)?.[1] || '').trim();
  const name = label(/\bName\s*:\s*\n?\s*([^\n]{2,60})/i);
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

/** Opens the Zillow contact link (Zillow hosts only, redirects checked one by one) and reads phone/email from the page. */
export async function zillowContact(start: string): Promise<{ phone: string; email: string; error: string }> {
  let url = start;
  for (let hop = 0; hop < 5; hop++) {
    if (!zillowHost(url)) return { phone: '', email: '', error: 'Link is not on zillow.com.' };
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', accept: 'text/html,application/xhtml+xml', 'accept-language': 'en-US,en;q=0.9' } });
    const next = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && next) { url = new URL(next, url).toString(); continue; }
    const html = await res.text();
    if (!res.ok || /px-captcha|captcha|access to this page has been denied/i.test(html)) return { phone: '', email: '', error: `Zillow blocked the automatic lookup (HTTP ${res.status}).` };
    const raw = decode(html).replace(/\\u002[dD]/g, '-').replace(/\\u0040/g, '@');
    const visible = htmlToText(html);
    const phone = cleanPhone(raw.match(/href=["']tel:([^"']+)["']/i)?.[1] || '') || cleanPhone(visible.match(/\(?\b\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/)?.[0] || '') || cleanPhone(raw.match(/"(?:phone|phoneNumber|renterPhone)"\s*:\s*"([^"]+)"/i)?.[1] || '');
    const email = [...raw.matchAll(/mailto:([^"'?&\s]+)/gi), ...raw.matchAll(/"(?:email|emailAddress|renterEmail)"\s*:\s*"([^"]+)"/gi)].map((m) => m[1].toLowerCase()).find(goodEmail) || '';
    return { phone, email, error: phone || email ? '' : 'Zillow page loaded but showed no contact details.' };
  }
  return { phone: '', email: '', error: 'Too many redirects.' };
}

const fresh = (c: LeadContact | undefined, force: boolean) => Boolean(c) && (c!.phone || c!.email || !c!.url || (!force && Date.now() - Date.parse(c!.checkedAt) < RETRY_MS));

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
    if (c.source === 'zillow' && c.url && !(c.phone && c.email)) {
      const z = await zillowContact(c.url).catch((e) => ({ phone: '', email: '', error: e instanceof Error ? e.message : 'Lookup failed.' }));
      c.phone ||= z.phone; c.email ||= z.email; c.error = c.phone || c.email ? '' : z.error;
    }
    found.set(item.id, { ...c, checkedAt: new Date().toISOString() });
  });
  if (found.size) await updateState((s) => { for (const i of s.items) { const c = found.get(i.id); if (c) i.lead = c; } });
  for (const [id, c] of found) out[want.get(id)!] = c;
  return out;
}
