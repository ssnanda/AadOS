import { receiptField, sameField, inSellerBlock } from '$lib/receipt-property';

type Mail = {
  id: string; accountId: string; address: string; subject: string; from: string; summary: string; at: number;
  manualTotal?: string;
  purchase?: { order?: string; total: string; po: string; propertyAddress: string; vendor: string };
};

const cleanField = (s?: string) => !s || /^(n\/?a|none|null|-)$/i.test(s.trim()) ? '' : s.trim();

// Zoho's summaries drop the space between HTML blocks: "Out For DeliveryPlaced 09/10/2026ORDER # 1".
const unglueOrder = (s: string) => s.replace(/([a-z\d])(?=(?:Order|ORDER)\b)/g, '$1 ');
/** Summary text for the list: glued words split, entities decoded, store menu links dropped. */
export function cleanSummary(s = '') {
  return s.replace(/&nbsp;|&#(?:32|160);|&#x(?:20|a0);|[\u200b-\u200f\u2060\ufeff\u00ad\u034f]/gi, ' ')
    .replace(/&quot;|&#34;/gi, '"').replace(/&#39;|&apos;|&rsquo;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&')
    .replace(/^\s*TOOLS\s+BATHROOM\s+DAILY DEALS\s+APPLIANCES\s*/, '')
    .replace(/([a-z]{3})([A-Z][a-z]{2})/g, '$1 $2').replace(/([a-z]{3})(?=(?:ORDER|INVOICE|PO)\b)/g, '$1 ').replace(/(\d{4})([A-Z][A-Za-z]{3})/g, '$1 $2')
    .replace(/\s+/g, ' ').trim();
}
/** The key of a correction saved for one email, before (or without) a known order number. */
export const messageKey = (m: { accountId: string; address: string; id: string }) => JSON.stringify([m.accountId, m.address, 'message', m.id]);

export function receiptInfo(m: Mail) {
  const domain = m.from.match(/@([\w.-]+)/)?.[1]?.toLowerCase() || '';
  const brand = domain.match(/(?:^|\.)(lowes|homedepot|flooranddecor)\.com$/)?.[1];
  const vendor = brand === 'lowes' ? "Lowe's" : brand === 'homedepot' ? 'Home Depot' :
    brand === 'flooranddecor' ? 'Floor & Decor' : m.purchase?.vendor || m.from || '—';
  const order = /\border(?:\s+(?:number|no\.?|id))?\s*[!:(#-]*\s*#?([a-z0-9-]{5,})\b/gi;
  const explicit = [...unglueOrder(m.subject + ' ' + m.summary).matchAll(order)].find(x => /\d{4}/.test(x[1]));
  // Pickup notifications often put the order number in parentheses after the store name.
  // Stores also write "Track Them Now #1" and "receipt for # 1". "PO#" is the customer's own reference, never the order.
  const named = (brand ? /\b(?:order|pick\s*up|receipt|track|items?)\b/i : /\b(?:order|pick\s*up)\b/i).test(m.subject);
  const pickup = named ? m.subject.replace(/\bP\.?O\.?\s*#\s*\S+/gi, ' ').match(/#\s*([a-z0-9-]*\d{5,})\b/i) : null;
  const number = ((explicit || pickup)?.[1] || m.purchase?.order || '').toUpperCase();
  const receipt = /\b(?:receipts?|e-?receipt|invoice)\b/i.test(m.subject) && !/\b(?:pending|ready for pickup|reminder)\b/i.test(m.subject);
  // Shipping updates list $0.00 fees, not a charge. A zero entered by hand stays.
  const parsedTotal = cleanField(m.purchase?.total);
  const total = m.manualTotal || (/[1-9]/.test(parsedTotal) ? parsedTotal : '');
  const amount = total ? Number(total.replace(/[$,\s]/g, '')) : NaN;
  const po = receiptField(cleanField(m.purchase?.po));
  const extracted = receiptField(cleanField(m.purchase?.propertyAddress));
  // Older cached Lowe's records sometimes contain the seller's street alone.
  const uncertain = brand === 'lowes' && !po && inSellerBlock(m.summary,extracted);
  const property = uncertain ? '' : extracted;
  const combined = sameField(po,property);
  const scope = JSON.stringify([m.accountId, m.address, brand || domain || vendor]);
  const key = number ? scope + ':' + number : '';
  const correctionKey = key || messageKey(m);
  // Equal amounts alone are weak evidence. Require the same order or a property and calendar day.
  const fingerprint = receipt && (key || (property && Number.isFinite(amount))) ?
    key || JSON.stringify([scope, property.toLowerCase(), amount, new Date(m.at).toDateString()]) : '';
  return { correctionKey, vendor, uncertain, number, key, receipt, total, amount, property, po, combined, fingerprint };
}

export function propertySuggestions<T extends { name: string; id: string }>(m: Mail, tags: T[], applied: string[]) {
  const info = receiptInfo(m);
  const address = [info.property, info.po, m.subject].find(v => /\b\d{2,6}(?:\s+[a-z]|$)/i.test(v)) || '';
  const number = address.match(/\b(\d{2,6})\s+[a-z]/i)?.[1] || address.match(/^\s*(\d{2,6})\s*$/)?.[1];
  if (!number || tags.some(t => applied.includes(t.id) && /^\d/.test(t.name))) return [];
  const hits = tags.filter(t => t.name.match(/^\d+/)?.[0] === number);
  const exact = hits.filter(t => t.name === number || address.toLowerCase().includes(t.name.toLowerCase()));
  return exact.length ? exact : hits.length === 1 ? hits : [];
}

export const quickFilters = {
  untagged: 'Untagged', property: 'Missing property', total: 'Missing total',
  duplicate: 'Possible duplicates', receipt: 'Receipts only', pdf: 'Has PDF'
};
export type Quick = keyof typeof quickFilters;
export const emptyReview = () => ({
  flags: [] as Quick[], query: '', min: '', max: '', sort: 'date', ascending: false, grouped: true
});

// Count one amount per identified order, even with grouping turned off.
// Prefer receipts over order updates. Do not guess between conflicting totals.
export function filteredTotal(entries: ReturnType<typeof receiptInfo>[]) {
  const buckets = new Map<string, Set<number>>();
  const receipts = new Set<string>();
  let missing = 0, conflicts = 0, cents = 0, counted = 0;
  for (const [i,d] of entries.entries()) {
    const key = d.key || 'message-' + i;
    if (!buckets.has(key)) buckets.set(key,new Set());
    if (!Number.isFinite(d.amount)) continue;
    if (d.receipt && !receipts.has(key)) {
      buckets.get(key)!.clear();
      receipts.add(key);
    }
    if (d.receipt || !receipts.has(key)) buckets.get(key)!.add(Math.round(d.amount * 100));
  }
  for (const amounts of buckets.values()) {
    if (!amounts.size) missing++;
    else if (amounts.size > 1) conflicts++;
    else { cents += [...amounts][0]; counted++; }
  }
  return { missing, conflicts, counted, value: (cents / 100).toLocaleString('en-US',{style:'currency',currency:'USD'}) };
}
