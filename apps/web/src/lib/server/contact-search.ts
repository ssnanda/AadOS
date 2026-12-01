// Pure helpers for the Contacts page: label tiles, paged search, and duplicate detection. Run on the server so the
// browser never receives (or scans) the full contact list. No I/O; unit-tested.
import type { ContactLabel, ContactRecord, Person } from './contacts';

export const PAGE_SIZE = 200;
/** Tile id for contacts that carry none of the account's custom labels. */
export const NO_LABEL = 'none';
export type LabelTile = { id: string; name: string; accountEmail: string; count: number };
export type ContactQuery = { q?: string; letter?: string; label?: string; offset?: number; limit?: number };
export type DuplicateGroup = { key: string; accountId: string; accountEmail: string; records: ContactRecord[]; reasons: string[] };

const labelIds = (labels: ContactLabel[]) => new Set(labels.map((l) => l.resourceName));
const hasLabel = (p: Person, ids: Set<string>) => p.records.some((r) => r.groupIds.some((g) => ids.has(g)));

/** One tile per custom label (people counted from the loaded list) plus the "No label" tile first. */
export function labelTiles(people: Person[], labels: ContactLabel[]): LabelTile[] {
  const ids = labelIds(labels), counts = new Map<string, number>();
  let none = 0;
  for (const p of people) {
    const mine = new Set(p.records.flatMap((r) => r.groupIds).filter((g) => ids.has(g)));
    if (!mine.size) none++;
    for (const g of mine) counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  const multi = new Set(labels.map((l) => l.accountId)).size > 1;
  return [
    { id: NO_LABEL, name: 'No label', accountEmail: '', count: none },
    ...labels.map((l) => ({ id: l.resourceName, name: l.name, accountEmail: multi ? l.accountEmail : '', count: counts.get(l.resourceName) ?? 0 }))
  ];
}

export const contactLetters = (people: Person[]) => [...new Set(people.map((p) => p.name[0]?.toUpperCase()).filter((c) => c && /[A-Z]/.test(c)))].sort();

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9@.+]/g, '');

/** One page of contacts. A search spans every contact; otherwise the label tile (default: no label) filters. */
export function searchPeople(people: Person[], labels: ContactLabel[], query: ContactQuery): { people: Person[]; total: number } {
  const q = (query.q || '').trim(), t = norm(q), digits = q.replace(/\D/g, ''), letter = (query.letter || '').toUpperCase().slice(0, 1);
  const label = q ? '' : query.label ?? NO_LABEL, ids = labelIds(labels);
  const hits = people.filter((p) =>
    (!letter || p.name.toUpperCase().startsWith(letter)) &&
    (!label || (label === NO_LABEL ? !hasLabel(p, ids) : p.records.some((r) => r.groupIds.includes(label)))) &&
    (!t || norm(p.name).includes(t) || p.emails.some((e) => e.toLowerCase().includes(q.toLowerCase())) || (digits.length >= 3 && p.phones.some((ph) => ph.replace(/\D/g, '').includes(digits)))));
  const offset = Math.max(0, Math.floor(query.offset || 0)), limit = Math.min(PAGE_SIZE, Math.max(1, Math.floor(query.limit || PAGE_SIZE)));
  return { people: hits.slice(offset, offset + limit), total: hits.length };
}

// ---- duplicates ----
const phoneKey = (v: string) => v.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').slice(-10);
const nameKey = (v: string) => v.toLowerCase().replace(/\b(upos|lead|ra|contact)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const compactName = (v: string) => nameKey(v).replace(/\s+/g, '');
export function nameSimilarity(a: string, b: string) {
  const x = compactName(a), y = compactName(b); if (!x || !y) return 0;
  if (x === y) return 1;
  // A shared first name is not enough: score the complete normalized names.
  if (Math.min(x.length, y.length) / Math.max(x.length, y.length) < 0.75) return 0;
  let previous = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const current = [i];
    for (let j = 1; j <= y.length; j++) current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    previous = current;
  }
  return 1 - previous[y.length] / Math.max(x.length, y.length);
}
// Fuzzy candidates share a name word (3+ letters) or the first 4 letters of the compact name. Buckets larger than this
// (very common first names) are skipped, which keeps the work near-linear instead of comparing every pair.
const MAX_BUCKET = 60;

/** Possible duplicates within each Google account: same phone, same email, same name, or ≥75% full-name match. */
export function duplicateGroups(records: ContactRecord[], accounts: { id: string; email: string }[]): DuplicateGroup[] {
  const out: DuplicateGroup[] = [];
  for (const account of accounts) {
    const list = records.filter((r) => r.accountId === account.id && r.resourceName), parent = list.map((_, i) => i), why = new Map<number, Set<string>>();
    const find = (i: number): number => parent[i] === i ? i : (parent[i] = find(parent[i]));
    const link = (a: number, b: number, reason: string) => {
      const ra = find(a), rb = find(b); if (ra === rb) return;
      const root = Math.min(ra, rb), other = Math.max(ra, rb); parent[other] = root;
      why.set(root, new Set([...(why.get(ra) ?? []), ...(why.get(rb) ?? []), reason])); why.delete(other);
    };
    const seen = new Map<string, number>();
    const once = (key: string, i: number, reason: string) => { const old = seen.get(key); if (old === undefined) seen.set(key, i); else link(old, i, reason); };
    list.forEach((r, i) => {
      for (const p of r.phones) { const k = phoneKey(p); if (k.length >= 7) once(`p:${k}`, i, 'same phone'); }
      for (const e of r.emails) once(`e:${e.toLowerCase()}`, i, 'same email');
      const c = compactName(r.name); if (c.length >= 4) once(`n:${c}`, i, 'same name');
    });
    const buckets = new Map<string, number[]>();
    list.forEach((r, i) => {
      const c = compactName(r.name); if (c.length < 4) return;
      for (const key of new Set([`s:${c.slice(0, 4)}`, ...nameKey(r.name).split(' ').filter((w) => w.length >= 3).map((w) => `w:${w}`)])) {
        const b = buckets.get(key); if (b) b.push(i); else buckets.set(key, [i]);
      }
    });
    for (const members of buckets.values()) {
      if (members.length < 2 || members.length > MAX_BUCKET) continue;
      for (let a = 0; a < members.length; a++) for (let b = a + 1; b < members.length; b++) {
        const i = members[a], j = members[b]; if (find(i) === find(j)) continue;
        const similarity = nameSimilarity(list[i].name, list[j].name);
        if (similarity >= 0.75) link(i, j, `${Math.round(similarity * 100)}% name match`);
      }
    }
    const sets = new Map<number, ContactRecord[]>();
    list.forEach((r, i) => { const root = find(i), set = sets.get(root); if (set) set.push(r); else sets.set(root, [r]); });
    for (const [root, members] of sets) if (members.length > 1) out.push({ key: members.map((r) => r.resourceName).sort().join('|'), accountId: account.id, accountEmail: account.email, records: members, reasons: [...(why.get(root) ?? [])] });
  }
  return out.sort((a, b) => a.records[0].name.localeCompare(b.records[0].name));
}
