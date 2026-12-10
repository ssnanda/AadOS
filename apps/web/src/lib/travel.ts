// Travel itinerary parsing from booking emails (car rental, hotel, flight, train). Deterministic heuristics over the
// email's flattened text (subject + body, whitespace collapsed); every value is a best-effort suggestion.
// Pure module: no framework imports, so it can be unit-tested with `node --test` and used in the browser.

export type TravelKind = 'car' | 'hotel' | 'flight' | 'train' | 'other';
export type TravelPlan = {
  kind: TravelKind;
  /** Start / end as local (destination) day YYYY-MM-DD and display time ('10:30 PM', '' when none). */
  startDate: string; startTime: string; startLabel: string;
  endDate: string; endTime: string; endLabel: string;
  location: string; endLocation: string; route: string;
  confirmation: string; cancelled: boolean;
  /** A payment reminder, receipt, review request or other notice about a booking: never a trip on its own. */
  notice: boolean;
};

export const TRAVEL_KINDS: Record<TravelKind, { label: string; icon: string }> = {
  flight: { label: 'Flight', icon: '✈' }, car: { label: 'Car rental', icon: '🚗' }, hotel: { label: 'Stay', icon: '🏨' },
  train: { label: 'Train', icon: '🚆' }, other: { label: 'Trip', icon: '🧳' }
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const WD = '(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\\.?,?\\s+)?';
const TIME = '(?:\\s*(?:,|at|@|-|–|from)?\\s*(\\d{1,2}(?::\\d{2})?\\s*[ap]\\.?\\s?m\\.?|\\d{1,2}:\\d{2}(?!\\s*[ap]\\.?m)(?:\\s*h)?))?';
// Month-day-year, day-month-year, M/D/Y and ISO, each optionally followed by a time.
const DATE_RES = [
  new RegExp(`${WD}${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?${TIME}`, 'i'),
  new RegExp(`${WD}(\\d{1,2})\\.?\\s+${MON}(?:,?\\s+(20\\d{2}))?${TIME}`, 'i'),
  new RegExp(`${WD}(\\d{1,2})\\/(\\d{1,2})\\/(\\d{2,4})${TIME}`, 'i'),
  new RegExp(`(20\\d{2})-(\\d{2})-(\\d{2})(?:T|\\s+)?${TIME}`, 'i')
];

const pad = (n: number) => String(n).padStart(2, '0');
const valid = (y: number, m: number, d: number) => { const t = new Date(Date.UTC(y, m, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d ? `${y}-${pad(m + 1)}-${pad(d)}` : ''; };
/** No year given: this year, or next year when that day is more than 60 days past (bookings are for the future). */
const withYear = (m: number, d: number, now: Date) => { const y = now.getUTCFullYear(), t = valid(y, m, d); return t && now.getTime() - Date.parse(t) > 60 * 86_400_000 ? valid(y + 1, m, d) : t; };
const cleanTime = (t?: string) => {
  if (!t) return '';
  const s = t.toLowerCase().replace(/\s|\./g, '').replace(/h$/, '');
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?([ap]m)?$/);
  if (!m) return '';
  let h = +m[1]; const min = m[2] || '00';
  if (!m[3]) { if (h > 23 || +min > 59) return ''; const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${h}:${min} ${ap}`; }
  return h >= 1 && h <= 12 ? `${h}:${min} ${m[3].toUpperCase()}` : '';
};

type Found = { date: string; time: string; index: number; length: number };
/** The first date (with an optional time) in `text`, or null. */
export function findDate(text: string, now = new Date()): Found | null {
  let best: Found | null = null;
  DATE_RES.forEach((re, i) => {
    const m = text.match(re);
    if (!m || m.index === undefined) return;
    let date = '';
    if (i === 0) date = m[3] ? valid(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2]) : withYear(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2], now);
    else if (i === 1) date = m[3] ? valid(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1]) : withYear(MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1], now);
    else if (i === 2) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; date = valid(y, +m[1] - 1, +m[2]); }
    else date = valid(+m[1], +m[2] - 1, +m[3]);
    if (date && (!best || m.index < best.index)) best = { date, time: cleanTime(m[4]), index: m.index, length: m[0].length };
  });
  return best;
}

// Label → date within a short window after it ("Pickup on Dec 19, 2026 at 10:30 pm", "Check-in: Fri, Dec 19").
const LABELS: Record<Exclude<TravelKind, 'other'>, { start: RegExp; end: RegExp; startLabel: string; endLabel: string }> = {
  car: { start: /\b(pick[- ]?up)\b/gi, end: /\b(return|drop[- ]?off)\b/gi, startLabel: 'Pickup', endLabel: 'Return' },
  hotel: { start: /\b(check[- ]?in)\b/gi, end: /\b(check[- ]?out)\b/gi, startLabel: 'Check-in', endLabel: 'Check-out' },
  flight: { start: /\b(depart(?:ure|s|ing)?|leaves?)\b/gi, end: /\b(arriv(?:al|es|e|ing))\b/gi, startLabel: 'Departs', endLabel: 'Arrives' },
  train: { start: /\b(depart(?:ure|s|ing)?|leaves?)\b/gi, end: /\b(arriv(?:al|es|e|ing))\b/gi, startLabel: 'Departs', endLabel: 'Arrives' }
};
const STOP = /\b(see directions|get directions|directions|view map|map|phone|tel\.?|return|drop[- ]?off|pick[- ]?up|check[- ]?(?:in|out)|arriv\w*|depart\w*|manage|modify|cancel|your vehicle|vehicle|car group|total|price|payment|address|hours|opening|confirmation|booking|reservation|flight|seat|gate|terminal|guests?|adults?|children|invite|show more|get the app|shuttle|please|note|after|before|by)\b|[|•·#]/i;
// A time shortly after a date that had none: "Sun, Dec 20 After 3:00 PM", "Fri, Dec 25 · By 11:00 AM".
const LATE_TIME = /^[\s,·–-]*(?:(?:after|by|before|from|at|starting)\s*)?(\d{1,2}(?::\d{2})?\s*[ap]\.?\s?m\.?)/i;

function labelled(text: string, re: RegExp, now: Date) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90);
    const lead = after.match(/^[\s:–-]*(?:date|time|on|at|from|details?)?[\s:–-]*/i)?.[0].length ?? 0;
    const d = findDate(after, now);
    if (!d || d.index > lead + 25) continue;
    // A place right after the date, e.g. "… at 10:30 pm San Juan Airport (Puerto Rico) See directions".
    let rest = text.slice(m.index + m[0].length + d.index + d.length, m.index + m[0].length + d.index + d.length + 120).replace(/^[\s,:–-]+/, '');
    const late = d.time ? null : rest.match(LATE_TIME);
    if (late) { d.time = cleanTime(late[1]); rest = rest.slice(late[0].length).replace(/^[\s,:·–-]+/, ''); }
    const stop = rest.search(STOP);
    const place = (stop >= 0 ? rest.slice(0, stop) : rest.slice(0, 70)).trim().replace(/[\s,;:–-]+$/, '');
    const ok = /^[A-Z]/.test(place) && place.length >= 3 && place.length <= 80 && !findDate(place, now) && !/^(after|by|before|from|guests?|your|the|this|we|you)\b/i.test(place);
    return { ...d, at: m.index, location: ok ? place : '' };
  }
  return null;
}

// Sender domains decide first (an Airbnb email that mentions "United States" is still a stay).
const KIND_BY_DOMAIN: [TravelKind, RegExp][] = [
  ['car', /\b(sixt|hertz|avis|enterprise|budget|nationalcar|alamo|thrifty|dollar|turo|europcar|foxrentacar|paylesscar)\.\w+/i],
  ['hotel', /\b(airbnb|vrbo|marriott|hilton|hyatt|ihg|choicehotels|wyndham|bestwestern|hotels|booking)\.\w+/i],
  ['train', /\b(amtrak|brightline|eurostar)\.\w+/i],
  ['flight', /\b(delta|united|aa|southwest|jetblue|alaskaair|spirit|flyfrontier|frontierairlines|aircanada|britishairways|lufthansa|iflyfrontier)\.\w+/i]
];
const senderDomain = (sender: string) => (sender.match(/@([\w.-]+)/)?.[1] || '').toLowerCase();

/** The email's kind: its sender's domain first, then whole words in the subject and text. */
export function travelKind(text: string, sender = ''): TravelKind {
  const domain = senderDomain(sender);
  for (const [kind, re] of KIND_BY_DOMAIN) if (domain && re.test(domain)) return kind;
  const s = `${sender} ${text}`;
  if (/\b(rental car|car rental|rent a car|pick[- ]?up location|your vehicle|car group)\b/i.test(s)) return 'car';
  if (/\b(amtrak|train (?:ticket|reservation)|rail pass|eurostar|brightline)\b/i.test(s)) return 'train';
  if (/\b(flight|boarding pass|airline|airways|e-?ticket|seat \d+[a-f])\b/i.test(s)) return 'flight';
  if (/\b(hotel|check[- ]?in|check[- ]?out|airbnb|vrbo|resort|your stay|nights?)\b/i.test(s)) return 'hotel';
  return 'other';
}

/** Display name for a sender: its name, else the brand from its domain ("booking@sixt.com" → "Sixt"). */
export function senderBrand(sender: string): string {
  const name = sender.replace(/<.*>/, '').replace(/"/g, '').trim();
  if (name && !name.includes('@')) return name;
  const parts = senderDomain(sender || name).split('.');
  const brand = parts.length >= 2 ? parts[parts.length - 2] : parts[0] || '';
  return brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : name;
}

const NOTICE = /\b(will be charged|payment (?:reminder|received|due|confirm\w*|processed)|receipt|refund|invoice|how was|rate your|review your|leave a review|survey|feedback|earn (?:miles|points)|statement)\b/i;

export function parseTravel(input: { subject: string; sender?: string; text: string }, now = new Date()): TravelPlan {
  const text = `${input.subject} · ${input.text}`.replace(/\s+/g, ' ');
  const kind = travelKind(text, input.sender);
  const plan: TravelPlan = { kind, startDate: '', startTime: '', startLabel: '', endDate: '', endTime: '', endLabel: '', location: '', endLocation: '', route: '', confirmation: '', cancelled: /\b(cancel(?:l)?ed|cancellation (?:confirm|notice))\b/i.test(input.subject), notice: NOTICE.test(input.subject) };
  const body = input.text.replace(/\s+/g, ' ');
  const order: Exclude<TravelKind, 'other'>[] = kind === 'other' ? ['car', 'hotel', 'flight'] : [kind];
  for (const k of order) {
    const L = LABELS[k], s = labelled(body, L.start, now);
    if (!s) continue;
    const e = labelled(body.slice(s.at + 1), L.end, now);
    // Stays: the text after a check-in date is times and guest counts, not a place.
    Object.assign(plan, { kind: kind === 'other' ? k : kind, startDate: s.date, startTime: s.time, startLabel: L.startLabel, location: k === 'hotel' ? '' : s.location });
    if (e && e.date >= s.date) Object.assign(plan, { endDate: e.date, endTime: e.time, endLabel: L.endLabel, endLocation: k !== 'hotel' && e.location && !e.location.startsWith(s.location || '\u0000') ? e.location : '' });
    break;
  }
  if (!plan.startDate) { const d = findDate(text, now); if (d) Object.assign(plan, { startDate: d.date, startTime: d.time }); }
  // Route: "ATL → SJU", "Orlando (MCO) to San Juan (SJU)", or "MCO 6:15 AM … SJU 9:45 AM".
  const route = text.match(/\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/) || text.match(/\(([A-Z]{3})\)[^()]{1,50}?\(([A-Z]{3})\)/) || text.match(/\b([A-Z]{3})\s+\d{1,2}:\d{2}\s*[AP]M\b.{1,80}?\b([A-Z]{3})\s+\d{1,2}:\d{2}\s*[AP]M\b/);
  if (route && route[1] !== route[2] && !/^(THE|AND|FOR|YOU|USD|EST|PST|CST|MST|AST|UTC)$/.test(route[1]) && !/^(THE|AND|FOR|YOU|USD|EST|PST|CST|MST|AST|UTC)$/.test(route[2])) plan.route = `${route[1]} → ${route[2]}`;
  // A flight without a labelled time: the first time right after the route ("MCO 6:15 AM").
  if (plan.kind === 'flight' && !plan.startTime && plan.route) { const t = text.match(new RegExp(`\\b${plan.route.slice(0, 3)}\\s+(\\d{1,2}:\\d{2}\\s*[AP]M)\\b`)); if (t) plan.startTime = cleanTime(t[1]); }
  // First code that looks like one: has a digit, or is a 6-letter record locator ("ABCDEF").
  const looks = (c: string) => /\d/.test(c) || /^[A-Z]{6}$/.test(c);
  const codes = [...input.subject.matchAll(/#\s?([A-Z0-9]{5,14})\b/gi), ...text.matchAll(/\b(?:confirmation|booking|reservation|record locator|conf\.?|itinerary)\s*(?:number|no\.?|code|#|id)?\s*(?:is)?\s*[:#]?\s*([A-Z0-9]{5,14})\b/gi)].map((m) => m[1]);
  plan.confirmation = (codes.find(looks) || '').toUpperCase();
  return plan;
}

/** Whether a plan touches the days [from, to] (YYYY-MM-DD, inclusive): it starts in them or is under way. */
export const touches = (p: TravelPlan, from: string, to: string) => Boolean(p.startDate) && p.startDate <= to && (p.endDate || p.startDate) >= from;

/** 'Today', 'Tomorrow', 'In 3 days' (within a week) or 'Fri, Dec 19' for a YYYY-MM-DD day, relative to `today`. */
export function dayLabel(day: string, today: string): string {
  if (!day) return '';
  const diff = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  const pretty = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) });
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : diff > 1 && diff < 7 ? `${pretty} · in ${diff} days` : pretty;
}

/** Minutes after midnight for a display time ('10:30 PM' → 1350); 0 when none, so untimed items sort first in a day. */
export const minutes = (t: string) => { const m = t.match(/^(\d{1,2}):(\d{2}) ([AP])M$/); return m ? ((+m[1] % 12) + (m[3] === 'P' ? 12 : 0)) * 60 + +m[2] : 0; };

const nextDay = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
export type Trip<T> = { start: string; end: string; items: T[]; place: string };
/**
 * Bookings grouped into trips: sorted by start, an item joins the trip when it starts no later than the day after the trip
 * so far ends (car Dec 19–31, flight Dec 20, stays Dec 20–25 and Dec 25–31 = one trip). `place` is the first place found.
 */
export function groupTrips<T extends TravelPlan & { subject: string }>(entries: T[]): Trip<T>[] {
  const sorted = entries.filter((e) => e.startDate).sort((a, b) => a.startDate.localeCompare(b.startDate) || minutes(a.startTime) - minutes(b.startTime));
  const trips: Trip<T>[] = [];
  for (const e of sorted) {
    const last = trips[trips.length - 1], end = e.endDate || e.startDate;
    if (last && e.startDate <= nextDay(last.end)) { last.items.push(e); if (end > last.end) last.end = end; }
    else trips.push({ start: e.startDate, end, items: [e], place: '' });
  }
  for (const t of trips) t.place = t.items.map((e) => e.route.split(' → ')[1] || e.location).find(Boolean) || '';
  return trips;
}

/**
 * The stored category list after adding or removing Travel. Stored categories replace the automatic ones, so the current
 * list is kept and only Travel changes; removing the last one stores 'Other' so auto-detection cannot add Travel back.
 */
export function travelCategories(current: string[] | undefined, on: boolean): string {
  const rest = (current || []).filter((c) => c !== 'Travel' && c !== 'Other');
  return (on ? [...rest, 'Travel'] : rest.length ? rest : ['Other']).join(',');
}
