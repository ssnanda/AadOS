import { readState, updateState } from './aados-store';
import * as asana from './asana';
import type { Task } from '$lib/asana-model';

type Patch = Record<string, unknown>;
export type Change = { id: string; at: number; user: string; workspace: string; gid: string; label: string; before: Patch; after: Patch };
const fresh = (x: Change) => Date.now() - x.at < 86400000;
// PostgreSQL jsonb can reorder keys, including nested recurrence fields.
const canonical = (value: unknown) => JSON.stringify(value, (_, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(k => [k, item[k]])) : item);
const equal = (a: unknown, b: unknown) => canonical(a) === canonical(b);

function snapshot(t: Task, keys: string[]): Patch {
  const data: Patch = {};
  for (const k of keys) {
    switch (k) {
      case 'section': data.section = t.sectionGid; break;
      case 'completed': data.completed = t.completed; break;
      case 'due_at': case 'due_on':
        if (t.dueAt) data.due_at = t.dueAt;
        else Object.assign(data, { due_on: t.dueOn, due_at: null });
        break;
      case 'notes': case 'html_notes':
        if (t.htmlNotes) data.html_notes = asana.richTextForAsana(t.htmlNotes);
        else data.notes = t.notes;
        break;
      case 'name': data.name = t.name; break;
      case 'assignee': data.assignee = t.assignee?.gid ?? null; break;
      case 'recurrence': data.recurrence = t.recurrence; break;
    }
  }
  return data;
}

export function tracker(c: asana.Conn, user: string) {
  const mine = (x: Change) => fresh(x) && x.workspace === c.workspace && x.user === user;
  async function save(old: Task, next: Task, keys: string[]) {
    const before = snapshot(old, keys), after = snapshot(next, keys);
    if (equal(before, after) || before.section === null) return;
    const action = keys.includes('section') ? 'Moved to ' + next.sectionName :
      keys.includes('completed') ? next.completed ? 'Completed' : 'Reopened' :
      keys.some(k => k.startsWith('due_')) ? 'Due date ' + (old.dueAt || old.dueOn || 'none') + ' → ' + (next.dueAt || next.dueOn || 'none') :
      'Edited ' + keys.join(', ').replace('html_notes', 'notes');
    const entry = { id: crypto.randomUUID(), at: Date.now(), user, workspace: c.workspace, gid: old.gid, label: action + ' · ' + old.name, before, after };
    await updateState(s => { s.taskHistory = [entry, ...(s.taskHistory || []).filter(fresh)]; });
  }
  return {
    async list() {
      const entries = (await readState()).taskHistory || [];
      if (entries.some(x => !fresh(x))) await updateState(s => { s.taskHistory = s.taskHistory?.filter(fresh); });
      return entries.filter(mine).map(({ id, at, label }) => ({ id, at, label, recent: Date.now() - at < 120000 }));
    },
    async update(gid: string, patch: Patch | ((task: Task) => Patch)) {
      const old = await asana.getTask(c, gid);
      const data = typeof patch === 'function' ? patch(old) : patch;
      const next = await asana.updateTask(c, gid, data);
      await save(old, next, Object.keys(data));
      return next;
    },
    async move(section: string, gid: string) {
      const old = await asana.getTask(c, gid);
      await asana.moveToSection(c, section, gid);
      await save(old, await asana.getTask(c, gid), ['section']);
    },
    async undo(id: string) {
      const x = (await readState()).taskHistory?.find(e => e.id === id && mine(e));
      if (!x) throw new asana.AsanaError('Change expired or already undone.');
      const current = await asana.getTask(c, x.gid);
      if (!equal(snapshot(current, Object.keys(x.after)), x.after)) throw new asana.AsanaError('Task changed again. Review the latest changes first.');
      if (typeof x.before.section === 'string') await asana.moveToSection(c, x.before.section, x.gid);
      else await asana.updateTask(c, x.gid, x.before);
      await updateState(s => { s.taskHistory = s.taskHistory?.filter(e => e.id !== id && fresh(e)); });
    }
  };
}
