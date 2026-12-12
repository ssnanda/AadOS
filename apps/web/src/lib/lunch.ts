// School hot lunch, read from email. Pure; unit-tested.
//  - "Your Lunch Order Confirmation" (orgsonline.org) holds the order: date, item and price per lunch.
//  - "… Online Lunch System Receipt" (orgsonline.org) is the proof of payment; until it arrives the order is only a hold.
//  - "January Hot Lunch Ordering is Now Open!" (school) starts the reminder to order, with its deadline.
// Input is flattened email text (no line breaks), so rows are found by their date and price. An email that can't be
// read confidently yields no lines and is reported as unreadable; nothing is guessed.

export type LunchLine = { date: string; item: string; price: number };
export type LunchEntry = LunchLine & { paid: boolean; orderKey: string };
export type LunchEmail = { key: string; subject: string; sender: string; receivedAt: string; text: string };
export type LunchReminder = { key: string; subject: string; month: string; monthName: string; deadline: string; deadlineTime: string; held: boolean };
export type LunchData = {
  today: string; entries: LunchEntry[]; reminders: LunchReminder[];
  /** When the newest receipt email arrived; '' = none found. */
  lastReceipt: string;
  /** Confirmations whose items could not be read. */
  unreadable: { key: string; subject: string; receivedAt: string }[];
  /** Confirmations whose items don't add up to the total in the email. */
  mismatched: { key: string; subject: string; sum: number; total: number }[];
};

const DAY = 86_400_000;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTH = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
const WEEKDAY = '(?:Mon|Tue|Tues|Wed|Wednes|Thu|Thur|Thurs|Fri|Sat|Satur|Sun)(?:day)?';
const DATE = `20\\d{2}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}/(?:20)?\\d{2}(?!\\d)|${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?!\\d)(?:,?\\s+20\\d{2})?`;
const PRICE = /(?:\$\s?|\b)(\d{1,4}\.\d{2})(?!\d)/g;
const flat = (s: string) => s.replace(/[\s ]+/g, ' ').trim();
const cents = (n: number) => Math.round(n * 100);

const fromLunchSystem = (e: Pick<LunchEmail, 'sender'>) => /@(?:[\w-]+\.)*orgsonline\.org\b/i.test(e.sender);
export function lunchKind(e: Pick<LunchEmail, 'sender' | 'subject'>): 'order' | 'receipt' | 'open' | '' {
  // The receipt may come from a payment sender, so its subject is enough.
  if (/\blunch system receipt\b/i.test(e.subject)) return 'receipt';
  if (fromLunchSystem(e)) return /\breceipt\b/i.test(e.subject) ? 'receipt' : /\border confirmation\b/i.test(e.subject) ? 'order' : '';
  if (/^\s*(?:re|fwd?)\s*:/i.test(e.subject) || /\bclosed\b/i.test(e.subject)) return '';
  return /\bhot lunch\b.*\border/i.test(e.subject) || /\border.*\bhot lunch\b/i.test(e.subject) ? 'open' : '';
}

/** One date as written → YYYY-MM-DD; without a year, the year that puts it closest to when the email arrived. */
export function toIso(raw: string, receivedAt: string): string {
  let y = 0, m = 0, d = 0, r: RegExpMatchArray | null;
  if ((r = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/))) [y, m, d] = [+r[1], +r[2], +r[3]];
  else if ((r = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/))) [m, d, y] = [+r[1], +r[2], +r[3] < 100 ? 2000 + +r[3] : +r[3]];
  else if ((r = raw.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?$/i))) {
    m = MONTHS.findIndex((x) => x.slice(0, 3).toLowerCase() === r![1].toLowerCase()) + 1; d = +r[2]; y = +(r[3] || 0);
  }
  if (!m || !d) return '';
  if (!y) {
    const ref = Date.parse(receivedAt), base = new Date(ref).getUTCFullYear();
    y = [base - 1, base, base + 1].sort((a, b) => Math.abs(Date.UTC(a, m - 1, d) - ref) - Math.abs(Date.UTC(b, m - 1, d) - ref))[0];
  }
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : '';
}

const cleanItem = (s: string) => s
  .replace(new RegExp(`^[\\s\\-–—:|,()]*(?:${WEEKDAY}\\b)?[\\s\\-–—:|,()]*`, 'i'), '')
  .replace(/^(?:item|description)\s*:\s*/i, '')
  .replace(/[\s\-–—:|,]*\b(?:(?:unit )?price|cost|amount)\s*:?\s*$/i, '')
  .replace(/[\s\-–—:|,]*(?:\b(?:qty|quantity)\s*:?\s*\d+|\bx\s*\d+|\s\d{1,2})\s*$/i, '')
  .replace(/^[\s\-–—:|,]+|[\s\-–—:|,(]+$/g, '');
const NOT_ITEM = /^(?:sub|grand|order)?\s*-?total\b|^(?:tax|fees?|balance|amount|payment|convenience|processing|service|discount|credit)\b/i;
// A date that describes the order, not a lunch ("Order Date: 12/1/2026", "Placed on …").
const META_DATE = new RegExp(`(?:\\b(?:order(?:ed)?|placed|purchased?|payment|paid|pay|printed|due|submitted|transaction)\\s*(?:date|on|by)\\s*:?|\\b(?:printed|submitted|placed|due|through|until|before)\\s*:?)\\s*(?:${WEEKDAY},?)?\\s*$`, 'i');

/** Lunches in an order email: each lunch date, then its item(s) and price(s). [] when the layout isn't recognised. */
export function parseOrder(text: string, receivedAt: string): LunchLine[] {
  const t = flat(text), earliest = new Date(Date.parse(receivedAt) - DAY).toISOString().slice(0, 10);
  const dates = [...t.matchAll(new RegExp(`\\b(?:${DATE})`, 'gi'))];
  const out: LunchLine[] = [];
  let lastHadLine = true;
  dates.forEach((m, i) => {
    const date = toIso(m[0], receivedAt);
    if (!date || date < earliest || META_DATE.test(t.slice(Math.max(0, m.index - 60), m.index))) return;
    const segment = t.slice(m.index + m[0].length, dates[i + 1]?.index ?? t.length);
    let from = 0, found: LunchLine | null = null;
    for (const p of segment.matchAll(PRICE)) {
      const item = cleanItem(segment.slice(from, p.index));
      from = p.index + p[0].length;
      if (NOT_ITEM.test(item)) break;
      if (/[a-z]{2}/i.test(item) && item.length <= 90) out.push((found = { date, item, price: Number(p[1]) }));
      else if (found && !item) found.price = Number(p[1]); // unit price, then the line's amount
      else break;
    }
    lastHadLine = Boolean(found);
  });
  // Prices that come before their date would attach to the wrong day: the last date then has nothing after it.
  return lastHadLine ? out : [];
}

const orderNo = (text: string) => { const n = flat(text).match(/\border\s*(?:#|no\.?|number|id)\s*:?\s*#?\s*([A-Z0-9][A-Z0-9-]{2,})/i)?.[1] || ''; return /\d/.test(n) ? n.toUpperCase() : ''; };
/** The last "Total" of an email (not a subtotal); 0 when it has none. */
const totalOf = (text: string) => Number([...flat(text).matchAll(/(?<!sub)(?<!sub[ -])\btotal\b[^$\d]{0,25}\$?\s?(\d{1,5}\.\d{2})/gi)].at(-1)?.[1] || 0);
function paidAmounts(text: string): Set<number> {
  const t = flat(text).replace(/(\d),(?=\d{3}\.)/g, '$1');
  const labelled = [...t.matchAll(/\b(?:total|amount|paid|charged)\b[^$\d]{0,25}\$?\s?(\d{1,5}\.\d{2})/gi)].map((m) => cents(Number(m[1])));
  const all = [...t.matchAll(PRICE)].map((m) => cents(Number(m[1])));
  return new Set([...labelled, ...(all.length ? [Math.max(...all)] : [])]);
}

type Order = { email: LunchEmail; lines: LunchLine[]; no: string; total: number; sum: number; paid: boolean };
const lineKey = (l: LunchLine) => `${l.date}|${l.item.toLowerCase()}`;
/**
 * Marks orders paid. The site sends a receipt only after payment, so every receipt pays one order: the newest earlier
 * one with the same order number, items or total; else (fees, another layout) the newest earlier one still on hold.
 */
function settle(orders: Order[], receipts: LunchEmail[]) {
  const held = (r: LunchEmail, days: number) => orders.filter((o) => { const age = Date.parse(r.receivedAt) - Date.parse(o.email.receivedAt); return !o.paid && age >= -10 * 60_000 && age <= days * DAY; })
    .sort((a, b) => b.email.receivedAt.localeCompare(a.email.receivedAt));
  const unmatched: LunchEmail[] = [];
  // Exact matches of every receipt first, so a loose one never takes another receipt's order.
  for (const r of [...receipts].sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))) {
    const no = orderNo(r.text), amounts = paidAmounts(r.text), open = held(r, 30);
    const lines = new Set(parseOrder(r.text, r.receivedAt).map(lineKey));
    const hit = open.find((o) => no && o.no === no)
      ?? open.find((o) => !(no && o.no) && o.lines.length && o.lines.every((l) => lines.has(lineKey(l))))
      ?? open.find((o) => !(no && o.no) && [o.total, o.sum].some((n) => n > 0 && amounts.has(cents(n))));
    if (hit) hit.paid = true; else unmatched.push(r);
  }
  for (const r of unmatched) { const hit = held(r, 7)[0]; if (hit) hit.paid = true; }
}

/** "…open through Thursday, December 17, at 11:59 p.m." → date and time. */
export function parseOpen(e: LunchEmail): { month: string; monthName: string; deadline: string; deadlineTime: string } {
  const t = flat(e.text);
  const name = e.subject.match(new RegExp(`\\b${MONTH}\\b`, 'i'))?.[0] || t.match(new RegExp(`\\b(${MONTH})\\s+hot lunch`, 'i'))?.[1] || '';
  const mid = name ? toIso(`${name} 15`, e.receivedAt) : '';
  const m = t.match(new RegExp(`\\b(?:through|thru|until|till?|by|closes?(?: on)?|deadline(?: is)?|ends?(?: on)?)\\s*:?\\s+(?:${WEEKDAY},?\\s+)?(${DATE})(?:,?\\s*(?:at|@)?\\s*(\\d{1,2})(?::(\\d{2}))?\\s*([ap])\\.?\\s?m\\b)?`, 'i'));
  return {
    month: mid.slice(0, 7), monthName: mid ? MONTHS[Number(mid.slice(5, 7)) - 1] : '',
    deadline: m ? toIso(m[1], e.receivedAt) : '',
    deadlineTime: m?.[2] ? `${m[2]}:${m[3] || '00'} ${m[4].toUpperCase()}M` : ''
  };
}
/** The day whose lunch to show: today until 4 PM, then the next day; weekends move on to Monday. */
export function lunchDay(today: string, hour: number): string {
  const d = new Date(`${today}T12:00:00Z`);
  if (hour >= 16) d.setUTCDate(d.getUTCDate() + 1);
  while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const minutesOf = (time: string) => { const m = time.match(/^(\d+):(\d+) ([AP])M$/); return m ? (Number(m[1]) % 12 + (m[3] === 'P' ? 12 : 0)) * 60 + Number(m[2]) : 24 * 60 - 1; };

/** `now`: the date and minutes since midnight in the owner's time zone. */
export function buildLunch(emails: LunchEmail[], now: { date: string; minutes: number }): LunchData {
  const of = (kind: string) => emails.filter((e) => lunchKind(e) === kind);
  const orders: Order[] = of('order').map((email) => {
    const lines = parseOrder(email.text, email.receivedAt);
    return { email, lines, no: orderNo(email.text), total: totalOf(email.text), sum: lines.reduce((s, l) => s + l.price, 0), paid: false };
  });
  settle(orders, of('receipt'));
  const entries: LunchEntry[] = [], seen = new Set<string>();
  // Paid orders first, then the newest hold: a hold placed again (or paid later) doesn't list the same lunch twice.
  for (const o of [...orders].sort((a, b) => Number(b.paid) - Number(a.paid) || b.email.receivedAt.localeCompare(a.email.receivedAt))) {
    const fresh = o.paid ? o.lines : o.lines.filter((l) => !seen.has(lineKey(l)));
    for (const l of fresh) entries.push({ ...l, paid: o.paid, orderKey: o.email.key });
    for (const l of fresh) seen.add(lineKey(l));
  }
  entries.sort((a, b) => a.date.localeCompare(b.date) || a.item.localeCompare(b.item));

  // One reminder per month (its newest email) until that month has a paid order or ordering closes.
  const reminders: LunchReminder[] = [], months = new Set<string>();
  for (const e of of('open').sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))) {
    const p = parseOpen(e);
    if (months.has(p.month)) continue;
    months.add(p.month);
    const closed = p.deadline ? p.deadline < now.date || (p.deadline === now.date && now.minutes > minutesOf(p.deadlineTime))
      : Date.parse(`${now.date}T12:00:00Z`) - Date.parse(e.receivedAt) > 14 * DAY;
    const inMonth = entries.filter((l) => p.month && l.date.startsWith(p.month));
    if (closed || inMonth.some((l) => l.paid)) continue;
    reminders.push({ key: e.key, subject: e.subject, ...p, held: inMonth.length > 0 });
  }
  reminders.sort((a, b) => (a.deadline || '9999').localeCompare(b.deadline || '9999'));
  return {
    today: now.date, entries, reminders,
    lastReceipt: of('receipt').map((e) => e.receivedAt).sort().at(-1) || '',
    unreadable: orders.filter((o) => !o.lines.length).map(({ email }) => ({ key: email.key, subject: email.subject, receivedAt: email.receivedAt })),
    mismatched: orders.filter((o) => o.lines.length && o.total && cents(o.total) !== cents(o.sum)).map((o) => ({ key: o.email.key, subject: o.email.subject, sum: o.sum, total: o.total }))
  };
}
