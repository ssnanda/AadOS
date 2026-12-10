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
const STOP = /\b(see directions|get directions|directions|view map|map|phone|tel\.?|return|drop[- ]?off|pick[- ]?up|check[- ]?(?:in|out)|arriv\w*|depart\w*|manage|modify|cancel|your vehicle|vehicle|car group|total|price|payment|address|hours|opening|confirmation|booking|reservation|flight|seat|gate|terminal)\b|[|•·#]/i;

function labelled(text: string, re: RegExp, now: Date) {
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 90);
    const lead = after.match(/^[\s:–-]*(?:date|time|on|at|from|details?)?[\s:–-]*/i)?.[0].length ?? 0;
    const d = findDate(after, now);
    if (!d || d.index > lead + 25) continue;
    // A place right after the date, e.g. "… at 10:30 pm San Juan Airport (Puerto Rico) See directions".
    const rest = text.slice(m.index + m[0].length + d.index + d.length, m.index + m[0].length + d.index + d.length + 120).replace(/^[\s,:–-]+/, '');
    const stop = rest.search(STOP);
    const place = (stop >= 0 ? rest.slice(0, stop) : rest.slice(0, 70)).trim().replace(/[\s,;:–-]+$/, '');
    return { ...d, at: m.index, location: /^[A-Z]/.test(place) && place.length >= 3 && place.length <= 80 && !findDate(place, now) ? place : '' };
  }
  return null;
}

/** The email's kind from its sender, subject and wording. */
export function travelKind(text: string, sender = ''): TravelKind {
  const s = `${sender} ${text}`;
  if (/\b(sixt|hertz|avis|enterprise|budget|nationalcar|national car|alamo|thrifty|dollar rent|turo|rental car|car rental|rent a car|pick[- ]?up location|vehicle)\b/i.test(s)) return 'car';
  if (/\b(amtrak|train|rail|eurostar|brightline)\b/i.test(s)) return 'train';
  if (/\b(flight|boarding pass|airline|airways|delta|united|american airlines|southwest|jetblue|alaska air|spirit|frontier|e-?ticket|gate|seat \d)/i.test(s)) return 'flight';
  if (/\b(hotel|check[- ]?in|check[- ]?out|marriott|hilton|hyatt|ihg|airbnb|vrbo|booking\.com|resort|suites?|inn|your stay|nights?)\b/i.test(s)) return 'hotel';
  return 'other';
}

export function parseTravel(input: { subject: string; sender?: string; text: string }, now = new Date()): TravelPlan {
  const text = `${input.subject} · ${input.text}`.replace(/\s+/g, ' ');
  const kind = travelKind(text, input.sender);
  const plan: TravelPlan = { kind, startDate: '', startTime: '', startLabel: '', endDate: '', endTime: '', endLabel: '', location: '', endLocation: '', route: '', confirmation: '', cancelled: /\b(cancel(?:l)?ed|cancellation (?:confirm|notice))\b/i.test(input.subject) };
  const body = input.text.replace(/\s+/g, ' ');
  const order: Exclude<TravelKind, 'other'>[] = kind === 'other' ? ['car', 'hotel', 'flight'] : [kind];
  for (const k of order) {
    const L = LABELS[k], s = labelled(body, L.start, now);
    if (!s) continue;
    const e = labelled(body.slice(s.at + 1), L.end, now);
    Object.assign(plan, { kind: kind === 'other' ? k : kind, startDate: s.date, startTime: s.time, startLabel: L.startLabel, location: s.location });
    if (e && e.date >= s.date) Object.assign(plan, { endDate: e.date, endTime: e.time, endLabel: L.endLabel, endLocation: e.location !== s.location ? e.location : '' });
    break;
  }
  if (!plan.startDate) { const d = findDate(text, now); if (d) Object.assign(plan, { startDate: d.date, startTime: d.time }); }
  const route = text.match(/\b([A-Z]{3})\s*(?:→|->|–|—|-|to)\s*([A-Z]{3})\b/);
  if (route && !/^(THE|AND|FOR|YOU)$/.test(route[1])) plan.route = `${route[1]} → ${route[2]}`;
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
