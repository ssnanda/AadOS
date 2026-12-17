// What the owner does to an email in AadOS lives on its stored copies, so removing a copy (Purge emails, Clear data, a removed
// view, mail that left its folder) used to lose it for good. It is also kept in `state.mailMarks`, by message, and put back
// when the email is stored again. Every save goes through this (aados-store.ts updateState).
// A new local-only field on PipelineItem belongs in FIELDS. Pure (type-only imports) so it is unit-tested with `node --test`.
import type { AadOSState, PipelineItem } from './aados-store';

const FIELDS = ['posted', 'disputed', 'unsure', 'savedValue', 'savedValueDismissed', 'followUp', 'importance', 'actionState', 'categories', 'lead', 'seen'] as const;
type Field = (typeof FIELDS)[number];
/** Local-only fields of one message. */
export type MailMarks = Partial<Pick<PipelineItem, Field>>;
type Loose = Record<string, any>;

const clone = <T>(v: T): T => (typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v);
const isSet = (v: unknown) => v !== undefined && v !== null && v !== false && v !== '' && !(Array.isArray(v) && !v.length);

/** The set fields of a copy as JSON (a change may edit `lead` in place), or null when it has none. */
function snapshot(item: PipelineItem): Loose | null {
  let out: Loose | null = null;
  for (const f of FIELDS) if (isSet(item[f])) (out ??= {})[f] = JSON.stringify(item[f]);
  return out;
}

/** Runs `change` on the state, then brings the kept marks and the stored copies back in step. */
export async function keepingMarks(state: AadOSState, change: (state: AadOSState) => void | Promise<void>): Promise<void> {
  const marks = new Map<string, Loose>(Object.entries(state.mailMarks || {}));
  const markOf = (key: string) => marks.get(key) || marks.set(key, {}).get(key)!;
  // "account:message", the same key as an inbox row.
  const keyer = () => {
    const owner = new Map(state.pipelines.map((p) => [p.id, p.accountId]));
    return (item: PipelineItem) => `${item.accountId || owner.get(item.pipelineId) || ''}:${item.messageId}`;
  };
  let keyOf = keyer();
  const existed = new Set<string>(), before = new Map<string, Loose>();
  for (const item of state.items) {
    existed.add(item.id);
    const old = snapshot(item);
    if (!old) continue;
    before.set(item.id, old);
    const mark = markOf(keyOf(item));
    for (const f in old) if (!(f in mark)) mark[f] = JSON.parse(old[f]);
  }

  await change(state);

  keyOf = keyer();
  const cleared: [string, string][] = [], held = new Set<string>();
  for (const item of state.items) {
    const old = before.get(item.id), now = snapshot(item);
    if (!old && !now) continue;
    const key = keyOf(item);
    for (const f of FIELDS) {
      const a = old?.[f], b = now?.[f];
      if (b !== undefined) held.add(`${f} ${key}`);
      if (a === b) continue;
      // Still here without it: the owner took it off.
      if (b === undefined) { cleared.push([key, f]); continue; }
      const mark = markOf(key);
      // A copy just stored only fills gaps; an edited copy is the latest word.
      if (!existed.has(item.id) && f in mark) continue;
      const ajopsId = f === 'lead' ? mark.lead?.ajopsId : undefined;
      mark[f] = JSON.parse(b);
      if (ajopsId && !mark.lead.ajopsId) mark.lead.ajopsId = ajopsId; // never add the same lead to AJOps twice
    }
  }
  for (const [key, f] of cleared) if (!held.has(`${f} ${key}`)) delete marks.get(key)?.[f];
  for (const [key, mark] of marks) if (!Object.keys(mark).length) marks.delete(key);
  if (marks.size) for (const item of state.items) {
    const mark = marks.get(keyOf(item));
    if (mark) for (const f in mark) if (!isSet(item[f as Field])) (item as Loose)[f] = clone(mark[f]);
  }
  if (marks.size || state.mailMarks) state.mailMarks = Object.fromEntries(marks);
}
