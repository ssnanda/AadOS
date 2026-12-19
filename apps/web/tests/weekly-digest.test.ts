import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAjmcpClient } from '../src/lib/server/ai/ajmcp.ts';
import { CHUNK_CHARS, briefBasis, buildDigest, digestDue, emptyDigest, parseBrief, parseReview, reviewPrompt, type EmailReview, type ReviewItem } from '../src/lib/server/ai/weekly-digest.ts';
import { pastDue } from '../src/lib/digest-defaults.ts';
import { buildTopics, isPaid, knownTopics, schoolYear, topicId } from '../src/lib/server/ai/digest-history.ts';

const item = (x: Partial<ReviewItem>): ReviewItem => ({ kind: 'fyi', title: 'T', detail: '', due: '', audience: '', ...x });
const review = (receivedAt: string, items: ReviewItem[], x: Partial<EmailReview> = {}): EmailReview => ({ fp: 'f', relevant: 'yes', reason: '', items, at: receivedAt, chunks: 1, truncated: false, attachments: [], email: { subject: `S ${receivedAt}`, sender: 'School <a@school.test>', receivedAt: `${receivedAt}T12:00:00.000Z`, toChild: false }, ...x });
const ask = item({ kind: 'action', title: 'Pay for the trip', topic: 'Museum trip', amountDue: 18, due: '2026-03-13' });

test('review: money, receipt and topic are parsed; junk amounts are dropped', () => {
  const r = parseReview('```json\n{"relevant":"yes","reason":"x","items":[{"kind":"fyi","title":"Paid","topic":"Museum trip","amount_due":null,"amount_paid":"$1,018.50","paid_date":"2026-03-05","receipt":"55AB"},{"kind":"action","title":"Pay","amount_due":-4,"paid_date":"soon"}]}\n```')!;
  assert.deepEqual([r.items[0].topic, r.items[0].amountPaid, r.items[0].amountDue, r.items[0].paidDate, r.items[0].receipt], ['Museum trip', 1018.5, undefined, '2026-03-05', '55AB']);
  assert.deepEqual([r.items[1].amountDue, r.items[1].paidDate, r.items[1].topic], [undefined, undefined, undefined]);
});

test('small-piece prompt stays under the 6000 character chat limit', () => {
  const p = reviewPrompt('f'.repeat(400), { subject: 's'.repeat(300), sender: 'x'.repeat(200), receivedAt: '2026-03-01T00:00:00Z', to: 't'.repeat(300), toChild: true }, `[Attachment: ${'n'.repeat(80)}]\n${'c'.repeat(CHUNK_CHARS)}`, 10, 20, '2026-03-02');
  assert.ok(p.length < 6000, String(p.length));
});

test('topics: one per thing over several emails; the receipt settles the amount and counts once', () => {
  const reviews = { a: review('2026-03-02', [ask]), b: review('2026-03-05', [item({ topic: 'museum trip', amountPaid: 18, receipt: '55AB' })]), c: review('2026-03-06', [item({ topic: 'Museum Trip 2026', amountPaid: 18 })]) };
  const [t, ...rest] = buildTopics(reviews, '2026-03-07');
  assert.equal(rest.length, 0);
  assert.deepEqual([t.emails.length, t.owed, t.paid, t.payments.length, t.payments[0].receipt], [3, 0, 18, 1, '55AB']);
  assert.equal(isPaid(ask, new Map([[t.id, t]])), true);
  assert.equal(knownTopics(reviews).length, 1);
});

test('topics: an unpaid amount is owed; last year\'s payment does not settle it; "Other" never claims money', () => {
  const reviews = { old: review('2025-03-05', [item({ topic: 'Museum trip', amountPaid: 18 })]), now: review('2026-03-02', [ask]), x: review('2026-03-03', [item({ kind: 'action', amountDue: 5 })]), no: review('2026-03-04', [], { relevant: 'no' }) };
  const topics = buildTopics(reviews, '2026-03-07'), trip = topics.find((t) => t.id === topicId('Museum trip'))!;
  assert.deepEqual([trip.status, trip.owed, trip.owedBy, trip.years], ['due', 18, '2026-03-13', ['2025–26', '2024–25']]);
  assert.equal(topics.find((t) => t.id === 'other')!.owed, 0);
  assert.equal(isPaid(ask, new Map(topics.map((t) => [t.id, t]))), false);
  assert.equal(buildTopics(reviews, '2026-12-01').find((t) => t.id === trip.id)!.owed, 0);
  assert.equal(schoolYear('2026-08-01'), '2026–27');
});

test('digest: an earlier review stays visible while its email waits to be read again', () => {
  const state = { ...emptyDigest(), reviews: { a: review('2026-03-02', [ask]) } };
  const email = { key: 'a', subject: 'S', sender: 'x', receivedAt: '2026-03-02T12:00:00.000Z', href: '' };
  const d = buildDigest([email], state, { a: 'changed' }, '2026-03-03', Date.parse('2026-03-03T12:00:00Z'));
  assert.deepEqual([d.actions.length, d.pending.length], [1, 1]);
  assert.match(briefBasis(d, '2026-03-03'), /Pay for the trip \| \$18/);
  assert.deepEqual(parseBrief('{"brief":["a","",  "b"]}'), ['a', 'b']);
  assert.equal(parseBrief('no'), null);
});

test('digest: a break and a sign-up deadline from an old email stay until they pass', () => {
  const now = Date.parse('2026-12-20T12:00:00Z'), e = { key: 'a:1', subject: 'Calendar', sender: 's', receivedAt: '2026-08-15T12:00:00Z', href: '' };
  const items = [item({ kind: 'date', title: 'Winter break starts', due: '2026-12-19' }), item({ kind: 'date', title: 'School resumes after winter break', due: '2027-01-04' }), item({ kind: 'action', title: 'Select clubs', due: '2027-01-03' }), item({ title: 'Old news' })];
  const state = { ...emptyDigest(), reviews: { 'a:1': { fp: 'x', relevant: 'yes', reason: '', items, at: '', chunks: 1, truncated: false, attachments: [] } as EmailReview } };
  const d = buildDigest([e], state, { 'a:1': 'x' }, '2026-12-20', now);
  assert.deepEqual([d.actions.map((i) => i.title), d.dates.map((i) => i.title), d.fyi.length], [['Select clubs'], ['School resumes after winter break'], 0]);
});

test('digest: a past-due action is kept 30 days and set apart; money owed stays open; a passed date goes', () => {
  const now = Date.parse('2026-12-20T12:00:00Z'), e = { key: 'a:1', subject: 'S', sender: 's', receivedAt: '2026-11-01T12:00:00Z', href: '' };
  const items = [item({ kind: 'action', title: 'Deliver items', due: '2026-12-14' }), item({ kind: 'action', title: 'Pay lunch', due: '2026-12-17', amountDue: 57 }), item({ kind: 'action', title: 'Long gone', due: '2026-11-10' }), item({ kind: 'date', title: 'Concert', due: '2026-12-18' })];
  const d = buildDigest([e], { ...emptyDigest(), reviews: { 'a:1': review('2026-11-01', items) } }, { 'a:1': 'f' }, '2026-12-20', now);
  assert.deepEqual([d.actions.map((i) => [i.title, pastDue(i, '2026-12-20')]), d.dates.length], [[['Deliver items', true], ['Pay lunch', false]], 0]);
  assert.equal(pastDue({ kind: 'action', due: '2026-12-20' }, '2026-12-20'), false);
  const basis = briefBasis(d, '2026-12-20');
  assert.match(basis, /Pay lunch/); assert.doesNotMatch(basis, /Deliver items/);
});

test('schedule: the backlog goes on at every pass; afterwards hourly', () => {
  const now = Date.parse('2026-12-18T12:00:00Z'), ago = (min: number) => new Date(now - min * 60_000).toISOString();
  assert.deepEqual([digestDue(ago(1), true, now), digestDue(ago(43), false, now), digestDue(ago(58), false, now), digestDue('', false, now)], [true, false, true, true]);
});

test('task: internal job without a transcript; own instructions only when asked', async () => {
  const seen: any[] = [];
  const c = createAjmcpClient({ baseUrl: 'https://ai.example.test', token: 'TOKEN-123', fetchImpl: async (url, init) => { seen.push({ url, body: JSON.parse(String(init?.body)) }); return new Response(JSON.stringify({ type: 'text', text: '{"x":1}', provider: 'p', model: 'm' })); } });
  assert.equal((await c.task('job', true)).reply, '{"x":1}'); await c.task('job');
  assert.equal(seen[0].url, 'https://ai.example.test/v1/assistant');
  assert.deepEqual([seen[0].body.task, seen[0].body.ownInstructions, seen[0].body.purpose, seen[1].body.ownInstructions], [true, true, 'email-review', undefined]);
  await assert.rejects(c.task('x'.repeat(80_000)), (e: any) => e.kind === 'too_large');
});
