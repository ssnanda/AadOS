import { receiptField, inSellerBlock } from '../receipt-property.ts';
export type PurchaseDetails = { vendor: string; total: string; po: string; propertyAddress: string; order?: string; outcome?: 'parsed' | 'missing' | 'failed' | 'skipped'; parser?: number; bill?: UtilityBill };
/** What a utility bill names besides its amount. Dates as printed (MM/DD/YY). */
export type UtilityBill = { customer: string; account: string; due: string; billed: string; /** A consolidated statement: every account on it (`account` is then empty). */ accounts?: { number: string; amount: string }[] };
/** Stored with each result, so emails an older parser left without details can be read again (OUTDATED in shared-store.ts).
 *  2: Duke Energy consolidated statements. */
export const PARSER_VERSION = 2;

const empty = (vendor = ''): PurchaseDetails => ({ vendor, total: '', po: '', propertyAddress: '' });
const decode = (s: string) => s.replace(/&#x([0-9a-f]{1,6});/gi, (_, n) => `&#${parseInt(n, 16)};`).replace(/&#(?:8203|8204|8205|65279|173);|&(?:shy|zwnj|zwj);|[\u200b-\u200d\ufeff\u00ad]/gi, '').replace(/&nbsp;|&#160;|\u00a0/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) <= 0x10ffff ? Number(n) : 0xfffd));
export const readableEmailText = (html: string, text: string) => (text || decode(html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, ' '))).replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

const oneLine = (v = '') => v.replace(/\s+/g, ' ').replace(/^[#:\-\s]+|[|,;\s]+$/g, '').trim().slice(0, 240);
const money = (v = '') => {
  const n = v.replace(/,/g, '').match(/\d+(?:\.\d{2})?/)?.[0];
  return n ? `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '';
};
const street = /\b\d{1,6}\s+[A-Z0-9][A-Z0-9.'’\- ]{1,80}\b(?:ST(?:REET)?|AVE(?:NUE)?|RD|ROAD|DR(?:IVE)?|LN|LANE|BLVD|BOULEVARD|CT|COURT|PL(?:ACE)?|PKWY|PARKWAY|HWY|HIGHWAY|WAY|TRL|TRAIL|CIR(?:CLE)?|TER(?:RACE)?)(?:\s*(?:#|APT|UNIT|STE|SUITE)\s*[A-Z0-9-]+)?\b/i;
const labeled = (text: string, labels: string) => text.match(new RegExp(`(?:^|\\n)\\s*(?:${labels})\\s*(?:#|number|no\\.?)?\\s*[:\\-]?\\s*([^\\n]{2,240})`, 'im'))?.[1] || '';

export type PurchaseVendor = 'lowes' | 'home-depot' | 'floor-decor' | 'charlotte-water' | 'duke-energy';
export const VENDOR_NAMES: Record<PurchaseVendor, string> = { lowes: "Lowe's", 'home-depot': 'Home Depot', 'floor-decor': 'Floor & Decor', 'charlotte-water': 'Charlotte Water', 'duke-energy': 'Duke Energy' };

export function purchaseVendor(from: string, subject = ''): '' | PurchaseVendor {
  const hay = `${from} ${subject}`.toLowerCase();
  // By sender only: other mail can mention the city or its water bill.
  if (/\bcustomercare@ci\.charlotte\.nc\.us\b/i.test(from)) return 'charlotte-water';
  if (/\blowe['’]?s\b|@[^\s>]*lowes\.com\b/.test(hay)) return 'lowes';
  if (/\bhome\s*depot\b|@[^\s>]*homedepot\.com\b/.test(hay)) return 'home-depot';
  if (/\bfloor\s*(?:&|and)\s*d[eé]cor\b|@[^\s>]*flooranddecor\.com\b/.test(hay)) return 'floor-decor';
  if (/duke[ -]?energy/.test(hay)) return 'duke-energy';
  return '';
}

// Home Depot prints customer and store addresses next to, or above, the job.
// Read only the value on the PO / Job Name baseline, never an adjacent row.
function depotJob(line: string) {
  const value = line.match(/\bP\.?\s*O\.?\s*\/\s*Job\s*Name\b\s*[:#-]?\s*(.*)$/i)?.[1] ?? '';
  const job = oneLine(value.split(/\b(?:Location|Store Phone|Runner Name|Carryout|Customer Information|Item Description|Sales Person|Receipt #|Order #)\b/i)[0]);
  return job.length <= 100 && !/^(?:n\/a|none|null)$/i.test(job) ? job : '';
}

export async function depotPdf(bytes: Uint8Array): Promise<PurchaseDetails> {
  const { getDocumentProxy, extractText } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const rows: { y: number; cells: { x: number; text: string }[] }[] = [];
    for (const item of (await page.getTextContent()).items) {
      if (!('str' in item) || !item.str.trim()) continue;
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      if (x < viewport.width * 0.48 || y > viewport.height * 0.5) continue;
      let row = rows.find(r => Math.abs(r.y - y) <= 3);
      if (!row) { row = { y, cells: [] }; rows.push(row); }
      row.cells.push({ x, text: item.str.trim() });
    }
    const job = rows.map(r => depotJob(r.cells.sort((a,b) => a.x - b.x).map(c => c.text).join(' '))).find(Boolean) || '';
    const { text } = await extractText(pdf, { mergePages: true });
    const source = Array.isArray(text) ? text.join('\n') : text;
    if (!source.trim()) throw new Error('Home Depot PDF has no text layer');
    return { ...parsePurchase(source, 'home-depot'), po: job, propertyAddress: job };
  } finally { await pdf.destroy(); }
}

/** Charlotte Water eBill: label and value share a line, or sit in neighbouring table cells. The email body has everything. */
function waterBill(text: string): PurchaseDetails {
  const flat = text.replace(/\s+/g, ' ');
  const date = (label: string) => flat.match(new RegExp(`\\b${label}\\s*:?\\s*(\\d{1,2}/\\d{1,2}/\\d{2,4})\\b`, 'i'))?.[1] || '';
  const bill = {
    customer: oneLine(flat.match(/\bCustomer Name\s*:?\s*(.{2,160}?)[\s,]*\bAccount Number\b/i)?.[1]),
    account: flat.match(/\bAccount Number\s*:?\s*(\d[\d-]{3,30}\d)/i)?.[1] || '',
    due: date('Due Date'), billed: date('Bill Date')
  };
  // A credit ("-12.00") is not an amount due, so it stays empty.
  const total = money(flat.match(/\bAmount Due\s*:?\s*\$?\s*(\d[\d,]*(?:\.\d{2})?)(?![\d.]*\d)/i)?.[1]);
  return { ...empty(VENDOR_NAMES['charlotte-water']), total, ...(Object.values(bill).some(Boolean) ? { bill } : {}) };
}

const DAY = '(?:\\d{1,2}/\\d{1,2}/\\d{2,4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.? \\d{1,2}(?:,? \\d{4})?)';
/** Every amount on a line in cents, credits ("-$5.00", "($5.00)", "$5.00 CR") below zero. */
const amountsIn = (line: string) => [...line.matchAll(/([(-]\s?)?\$?\s?(-\s?)?(\d[\d,]*\.\d{2})(?!\d)(\)|-(?!\s?[$\d])|\s?CR\b)?/gi)]
  .map((x) => Math.round(Number(x[3].replace(/,/g, '')) * 100) * (x[1] || x[2] || x[4] ? -1 : 1));
/** Text of a PDF as it reads on the page, one line per row of print, so a table's account and amount stay together. */
export async function pdfLines(bytes: Uint8Array): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(bytes)), out: string[] = [];
  try {
    for (let n = 1; n <= Math.min(pdf.numPages, 40); n++) {
      const page = await pdf.getPage(n), viewport = page.getViewport({ scale: 1 });
      const rows: { y: number; cells: { x: number; text: string }[] }[] = [];
      for (const item of (await page.getTextContent()).items) {
        if (!('str' in item) || !item.str.trim()) continue;
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        let row = rows.find((r) => Math.abs(r.y - y) <= 3);
        if (!row) { row = { y, cells: [] }; rows.push(row); }
        row.cells.push({ x, text: item.str.trim() });
      }
      for (const r of rows.sort((a, b) => a.y - b.y)) out.push(r.cells.sort((a, b) => a.x - b.x).map((c) => c.text).join(' '));
    }
  } finally { await pdf.destroy(); }
  return out.join('\n');
}
const spaced = (digits: string) => new RegExp(`(?<!\\d)${[...digits].join('[ -]?')}(?!\\d)`);
const isHeading = (line: string) => /\baccount\b/i.test(line) && /\bamount due\b/i.test(line) && !/\d/.test(line);
/** Duke Energy bill notice or PDF. `known`: the owner's listed account numbers; they are found anywhere in the text, whatever
 *  the layout. Otherwise the number after an "account" label, or "…1234" when only the last digits are shown. A consolidated
 *  statement names several accounts: each is kept with the amount printed on its line. */
function dukeBill(text: string, known: string[]): PurchaseDetails {
  const flat = text.replace(/\s+/g, ' ');
  // Duke's account numbers are 12 digits starting with 91, so accounts missing from the list are seen too.
  const numbers = [...new Set([
    ...known.map((k) => k.replace(/\D/g, '')).filter((d) => d.length >= 8 && spaced(d).test(flat)),
    ...[...flat.matchAll(/(?<!\d)91\d{2}[ -]?\d{4}[ -]?\d{4}(?!\d)/g)].map((x) => x[0].replace(/\D/g, ''))
  ])];
  if (numbers.length > 1) return dukeStatement(text, flat, numbers);
  // The same table with a single account: its values sit under headings, not beside labels.
  const table = numbers.length && text.split('\n').some(isHeading) ? dukeStatement(text, flat, numbers) : undefined;
  const label = '\\baccount(?: ?(?:number|no\\.?|#))?(?: is)? ?[:#]? ?';
  const full = flat.match(new RegExp(`${label}(\\d{4}[ -]?\\d{4}[ -]?\\d{4}|\\d{8,11})(?!\\d)`, 'i'))?.[1];
  const last = flat.match(new RegExp(`${label}(?:\\(?ending (?:in|with) ?:? ?|[x*•.…][x*•.… -]*)(\\d{4,6})(?!\\d)`, 'i'))?.[1];
  const bill = {
    customer: '',
    account: numbers[0] || (full ? full.replace(/\D/g, '') : last ? '…' + last : ''),
    due: table?.bill?.due || flat.match(new RegExp(`\\bdue(?: date| on| by)? ?:? ?(${DAY})`, 'i'))?.[1] || '',
    billed: table?.bill?.billed || flat.match(new RegExp(`\\b(?:bill(?:ing)?|statement) date ?:? ?(${DAY})`, 'i'))?.[1] || ''
  };
  const amount = (labels: string) => flat.match(new RegExp(`(?<!previous |past )\\b(?:${labels})\\b(?: is| of| on| by|:)? ?(?:${DAY})? ?:? ?\\$ ?(\\d[\\d,]*\\.\\d{2})`, 'i'))?.[1];
  const total = table?.total || money(amount('total amount due') || amount('amount due|total due|amount|bill total|current charges'));
  return { ...empty(VENDOR_NAMES['duke-energy']), total, ...(Object.values(bill).some(Boolean) ? { bill } : {}) };
}
/** The table's headings say which amount and date is which ("Account Number, Billing Date, Prior Balance, Amount Due, Due
 *  Date"). Without them, a value is kept only where a line leaves no doubt. The total is the sum when every account has an
 *  amount, else the statement's own total line. */
function dukeStatement(text: string, flat: string, numbers: string[]): PurchaseDetails {
  const lines = text.split('\n'), cents = new Map<string, number>(), due = new Set<string>(), billed = new Set<string>(), totals = new Set<number>();
  const heading = lines.find(isHeading) ?? '';
  const order = (labels: RegExp) => [...heading.matchAll(labels)].map((x) => x[0].toLowerCase());
  const money$ = order(/(?:(?:prior|previous|past due|current) )?balance|(?:prior|previous|past|total) amount due|amount due|payments?|(?:current |new )?charges/gi), dates$ = order(/(?:bill(?:ing)?|statement|due) date/gi);
  const only = <T>(list: T[]) => (new Set(list).size === 1 ? list[0] : undefined);
  for (const line of lines) {
    const here = numbers.filter((d) => spaced(d).test(line)), found = amountsIn(line), days = line.match(new RegExp(DAY, 'gi')) ?? [];
    if (here.length === 1) {
      const at = money$.findIndex((l) => /^(?:total )?amount due$/.test(l)), amount = at >= 0 && found.length === money$.length ? found[at] : found.length === 1 ? found[0] : undefined;
      if (amount !== undefined && !cents.has(here[0])) cents.set(here[0], amount);
      if (dates$.length && days.length === dates$.length) days.forEach((d, i) => (dates$[i] === 'due date' ? due : billed).add(d));
      else if (days.length === 1) due.add(days[0]);
    } else if (!here.length && found.length === 1 && /\btotal\b/i.test(line)) totals.add(found[0]);
  }
  const show = (c: number) => (c < 0 ? '-' : '') + money((Math.abs(c) / 100).toFixed(2));
  const total = cents.size === numbers.length ? [...cents.values()].reduce((x, y) => x + y, 0) : only([...totals]);
  return {
    ...empty(VENDOR_NAMES['duke-energy']), total: total === undefined ? '' : show(total),
    bill: {
      customer: '', account: '', due: only([...due]) ?? '',
      billed: only([...billed]) ?? flat.match(new RegExp(`\\b(?:bill(?:ing)?|statement) date ?:? ?(${DAY})`, 'i'))?.[1] ?? '',
      accounts: numbers.map((number) => ({ number, amount: cents.has(number) ? show(cents.get(number)!) : '' }))
    }
  };
}

/** Extract stable invoice facts. A property-style PO is itself the property identifier; otherwise use an address label. */
export function parsePurchase(text: string, vendor: PurchaseVendor, accounts: string[] = []): PurchaseDetails {
  const out = empty(VENDOR_NAMES[vendor]);
  const source = text.replace(/\u0000/g, '').slice(0, 2_000_000);
  if (vendor === 'charlotte-water') return waterBill(source);
  if (vendor === 'duke-energy') return dukeBill(source, accounts);
  const floorPayment = vendor === 'floor-decor'
    ? source.match(/requesting payment for an order\s*\(\s*([^;)\n]+)(?:;[^)]*)?\)/i)
    : null;
  // Lowe's calls the customer's PO/property identifier "Customer Code" on emailed register receipts.
  const poLabels = { lowes: 'P\\.?O\\.?|purchase order|job name|customer code', 'home-depot': 'P\\.?O\\.?\\s*/\\s*job name|purchase order|P\\.?O\\.?|job name', 'floor-decor': 'P\\.?O\\.?|purchase order|job name|project name' }[vendor];
  const job = vendor === 'floor-decor' ? source.match(/\bPRO\s+Job\s*Name\s*[:#-]?\s*([^\r\n]{2,100})/i)?.[1] : undefined;
  out.po = receiptField(oneLine(job || labeled(source, poLabels)));
  if (/^(?:sold from|store (?:address|location)|order information)\b/i.test(out.po)) out.po = '';
  // Exact/qualified total lines only: do not mistake "Total # of items", "Total Tax" or "Total Savings" for the charge.
  // Lowe's payment rows can start with card digits. Require a monetary value
  // directly after the label, and prefer the order total over any tender.
  const vendorTotal = vendor === 'lowes'
    ? source.match(/^\s*(?:order|grand|invoice|transaction)\s+total\s*[:\-]?\s*\$?\s*([\d,]+\.\d{2})\b/im)?.[1]
      // Register receipts print the invoice number first: "INVOICE 12345 TOTAL: 10.00".
      || source.match(/^\s*invoice\s*#?\s*\d+\s+total\s*[:\-]?\s*\$?\s*([\d,]+\.\d{2})\b/im)?.[1]
      || source.match(/^\s*(?:total(?: charged| paid)?|amount (?:paid|charged|due))\s*[:\-]?\s*\$?\s*([\d,]+\.\d{2})\b/im)?.[1]
      // Sales receipts print Fulfillment, Tender and Payment side by side, so "Total:" can follow other columns on its line.
      || [...source.matchAll(/(?<!\bsub[ -]?)\btotal\s*:\s*\$\s*([\d,]+\.\d{2})\b/gi)].at(-1)?.[1]
      || source.match(/^\s*payment\s*[:\-]?\s*\$?\s*([\d,]+\.\d{2})\b/im)?.[1] || ''
    : vendor === 'home-depot' ? source.match(/\bcharged\s+\$?\s*([\d,]+\.\d{2})/i)?.[1] || ''
    // Floor & Decor order confirmations and emailed store receipts.
    : source.match(/\bgrand\s*total\s*[:$]?\s*\$?\s*([\d,]+\.\d{2})\b/i)?.[1]
      || labeled(source, 'order total|grand total|retail total|total paid|amount paid|balance paid')
      || source.match(/requesting payment[\s\S]{0,300}?purchase of\s*\$?\s*([\d,]+\.\d{2})/i)?.[1] || '';
  const total = vendor === 'lowes' ? vendorTotal : vendorTotal || labeled(source, 'grand total|order total|invoice total|total charged|amount (?:paid|charged|due)|total(?!\\s*(?:#|tax|savings))');
  out.total = money(total);
  // Some HTML receipts put the amount in the next table cell after a heading.
  if (!out.total) out.total = money(source.match(/(?:^|\n)\s*(?:grand total|order total|invoice total|total charged|amount paid|total)\s*[:#-]?\s*\$?\s*([\d,]+\.\d{2})\b/i)?.[1]);
  // Some receipts name the order only in the body. Two different numbers are ambiguous, so use neither.
  if (vendor === 'lowes') {
    const numbers = new Set([...source.matchAll(/order\s*(?:number|no\.?|#)\s*[:#]?\s*(\d{9,20})\b/gi)].map((x) => x[1]));
    if (numbers.size === 1) out.order = [...numbers][0];
  }
  if (vendor === 'home-depot') {
    const jobName = source.split(/\r?\n/).map(depotJob).find(Boolean) || '';
    return { ...out, po: jobName, propertyAddress: jobName };
  }
  const labeledAddress = oneLine(labeled(source, 'property address|job site(?: address)?|project address|delivery address|ship(?:ping)? to'));
  // The owner's store POs commonly contain the property name/address (including shorthand such as "314 HP").
  const poProperty = out.po.match(street)?.[0] || (/^(?=.*[a-z])(?=.*(?:\s|\d)).{3,80}$/i.test(out.po) ? out.po : '');
  // Lowe's uses adjacent Sold To / Sold From columns. Only trust a matching store
  // address if the customer explicitly supplied it as a PO.
  const address = labeledAddress.match(street)?.[0] || labeledAddress;
  const store = vendor === 'lowes' && (inSellerBlock(source,address) || /^(?:sold from|store (?:location|address))\b/i.test(address));
  out.propertyAddress = receiptField(oneLine(poProperty || (!store && address) || floorPayment?.[1] || ''));
  return out;
}

export function mergePurchase(...parts: PurchaseDetails[]): PurchaseDetails {
  const first = parts.find((p) => p.vendor) || empty();
  const order = parts.find((p) => p.order)?.order, bills = parts.flatMap((p) => p.bill ?? []);
  const accounts = bills.find((b) => b.accounts?.length)?.accounts;
  const field = (k: 'customer' | 'account' | 'due' | 'billed') => bills.find((b) => b[k])?.[k] || '';
  // The PDF can print the whole account number where the email shows only its end.
  const bill = bills.length ? { customer: field('customer'), account: accounts ? '' : bills.find((b) => /^\d/.test(b.account))?.account || field('account'), due: field('due'), billed: field('billed'), ...(accounts ? { accounts } : {}) } : undefined;
  return { ...(order ? { order } : {}), ...(bill ? { bill } : {}), vendor: first.vendor, total: parts.find((p) => p.total)?.total || '', po: parts.find((p) => p.po)?.po || '', propertyAddress: parts.find((p) => p.propertyAddress)?.propertyAddress || '' };
}
