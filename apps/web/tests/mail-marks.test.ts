import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepingMarks } from '../src/lib/server/mail-marks.ts';

const copy = (pipelineId: string, messageId: string, extra: object = {}) => ({ id: `${pipelineId}:${messageId}`, pipelineId, messageId, accountId: 'g', ...extra });
const state = (...items: object[]) => ({ pipelines: [{ id: 'p', accountId: 'g' }, { id: 'q', accountId: 'g' }], items }) as any;
const purge = (s: any) => keepingMarks(s, (x) => { x.items = []; });
const sync = (s: any, ...items: object[]) => keepingMarks(s, (x) => { x.items.push(...items as any[]); });

const ALL = {
  posted: 'T1', disputed: true, savedValue: { kind: 'coupon', expiresOn: '2027-01-01', savedAt: 'T0' }, followUp: 'T2', importance: 'high',
  actionState: 'reviewed', categories: ['Bills'], seen: true, lead: { name: 'A', phone: '1', email: '', url: '', source: 'email', error: '', checkedAt: 'T3', ajopsId: 7 }
};

test('everything set by hand survives a purge and a later sync', async () => {
  const s = state(copy('p', '1', ALL), copy('p', '2', { unsure: true, savedValueDismissed: true }), copy('p', '3'));
  await purge(s);
  assert.deepEqual(Object.keys(s.mailMarks), ['g:1', 'g:2']);
  await sync(s, copy('p', '1'), copy('p', '2'), copy('p', '3'));
  assert.deepEqual(s.items, [copy('p', '1', ALL), copy('p', '2', { unsure: true, savedValueDismissed: true }), copy('p', '3')]);
});

test('changes and clears by hand are remembered', async () => {
  const s = state(copy('p', '1', { posted: 'T1', importance: 'high' }), copy('p', '2', { unsure: true }));
  await keepingMarks(s, (x: any) => { delete x.items[0].posted; x.items[0].importance = 'normal'; delete x.items[1].unsure; x.items[1].disputed = true; });
  await purge(s);
  await sync(s, copy('p', '1'), copy('p', '2'));
  assert.deepEqual(s.items, [copy('p', '1', { importance: 'normal' }), copy('p', '2', { disputed: true })]);
});

test('marking unread again forgets that it was opened', async () => {
  const s = state(copy('p', '1', { seen: true }));
  await keepingMarks(s, (x: any) => { x.items[0].seen = false; });
  assert.deepEqual(s.mailMarks ?? {}, {});
  assert.equal(s.items[0].seen, false);
});

test('removing one view keeps the mark on the copy in another', async () => {
  const s = state(copy('p', '1', { posted: 'T1' }), copy('q', '1'));
  await keepingMarks(s, (x: any) => { x.pipelines.shift(); x.items = x.items.filter((i: any) => i.pipelineId !== 'p'); });
  assert.equal(s.items[0].posted, 'T1');
});

test('a lead id saved in place is kept, also when the contact is looked up again', async () => {
  const s = state(copy('p', '1', { lead: { name: 'A', phone: '' } }));
  await keepingMarks(s, (x: any) => { x.items[0].lead.ajopsId = 7; });
  await keepingMarks(s, (x: any) => { x.items[0].lead = { name: 'A', phone: '1' }; });
  await purge(s);
  await sync(s, copy('p', '1'));
  assert.deepEqual(s.items[0].lead, { name: 'A', phone: '1', ajopsId: 7 });
});

test('a state without marks stays untouched', async () => {
  const s = state(copy('p', '1'));
  await keepingMarks(s, () => {});
  assert.deepEqual(s, state(copy('p', '1')));
});
