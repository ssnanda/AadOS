import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import * as store from '../src/lib/server/shared-store.ts';
import { profileOf, subjectRule } from '../src/lib/shared-groups.ts';

// Real PostgreSQL (skipped unless AADOS_TEST_DATABASE_URL names a *_test database). Own schema; the DDL mirrors
// apps/api/priv/repo/migrations/20261202000001_create_shared_mail.exs.
const url = process.env.AADOS_TEST_DATABASE_URL;
const skip = !url || !/_test$/.test(new URL(url).pathname) ? 'AADOS_TEST_DATABASE_URL not set' : false;
let pool: pg.Pool;
const DDL = `
DROP TABLE IF EXISTS shared_boxes, shared_messages;
CREATE TABLE shared_boxes (account_id text, address text, name text NOT NULL DEFAULT '', tags jsonb NOT NULL DEFAULT '[]', members jsonb NOT NULL DEFAULT '[]', people jsonb NOT NULL DEFAULT '{}', total int NOT NULL DEFAULT -1, unread int NOT NULL DEFAULT -1, listed_at bigint NOT NULL DEFAULT 0, synced_at bigint NOT NULL DEFAULT 0, tags_at bigint NOT NULL DEFAULT 0, walk_start int, walk_began bigint NOT NULL DEFAULT 0, walked_at bigint NOT NULL DEFAULT 0, error text NOT NULL DEFAULT '', PRIMARY KEY (account_id, address));
CREATE TABLE shared_messages (account_id text, address text, message_id text, received_at bigint NOT NULL DEFAULT 0, unread boolean NOT NULL DEFAULT false, subject text NOT NULL DEFAULT '', sender text NOT NULL DEFAULT '', recipients text NOT NULL DEFAULT '', summary text NOT NULL DEFAULT '', attachments boolean NOT NULL DEFAULT false, threads int NOT NULL DEFAULT 0, tags text[] NOT NULL DEFAULT '{}', assignees text[] NOT NULL DEFAULT '{}', gone boolean NOT NULL DEFAULT false, changed_at bigint NOT NULL DEFAULT 0, seen_at bigint NOT NULL DEFAULT 0, status_seen boolean NOT NULL DEFAULT false, PRIMARY KEY (account_id, address, message_id));`;
before(async () => {
  if (skip) return;
  const admin = new pg.Pool({ connectionString: url, max: 1 });
  await admin.query('CREATE SCHEMA IF NOT EXISTS node_shared'); await admin.end();
  pool = new pg.Pool({ connectionString: url, max: 4, options: '-c search_path=node_shared' });
  await pool.query(DDL);
});
after(async () => { if (pool) await pool.end(); });

const A = { accountId: 'z', address: 'vo@x.com' }, B = { accountId: 'z', address: 'hoa@x.com' };
const mail = (id: string, at: number, more: Partial<store.StoredMessage> = {}): store.StoredMessage => ({ id, subject: `Subject ${id}`, from: 'Ann <ann@x.com>', to: 'vo@x.com', summary: '100% done', at, unread: true, attachments: false, tags: [], assignees: [], threadCount: 0, ...more });
const ids = (r: { rows: store.FeedRow[] }) => r.rows.map((m) => m.id);

test('subject words: matching subjects that never had a status', { skip }, async () => {
  const J = { accountId: 'j', address: 'j@x.com' }, rule = subjectRule(profileOf('z-invoice').statuses.find((t) => t.key === 'junk'));
  await store.saveMessages(pool, J.accountId, J.address, [mail('new', 3, { subject: 'AquaTech Pool Service Visit Summary' }), mail('paid', 2, { subject: 'AquaTech Pool Service Visit Summary', tags: ['p'] }), mail('bill', 1, { subject: 'AquaTech invoice' }), mail('reply', 0, { subject: 'Re: AquaTech Pool Service Visit Summary' })], 10);
  assert.deepEqual((await store.subjectCandidates(pool, J.accountId, J.address, ['p'], rule, 50)).map((m) => m.id), ['new']);
});

test('shared mailbox copy', { skip }, async () => {
  const T = 10_000_000;
  await store.listBoxes(pool, 'z', [{ address: A.address, name: 'VO' }, { address: B.address, name: 'hoa' }], T);
  await store.saveBox(pool, 'z', A.address, { tags: [{ id: '1', name: 'DONE', color: '#000000' }], syncedAt: T, walkStart: 180 });
  assert.equal(await store.saveMessages(pool, 'z', A.address, [mail('a', 100), mail('b', 300), mail('b', 300)], T), 2);
  assert.equal(await store.saveMessages(pool, 'z', B.address, [mail('c', 200, { unread: false, attachments: true })], T), 1);
  assert.equal(await store.saveMessages(pool, 'z', A.address, [mail('a', 100)], T), 0, 'known email is not new');
  const boxes = await store.boxes(pool, ['z']);
  assert.deepEqual(boxes.map((b) => [b.name, b.waiting, b.walkStart]), [['hoa', 0, null], ['VO', 2, 180]]);
  assert.equal(boxes[1].tags[0].name, 'DONE');

  // Newest first across mailboxes, paged without gaps or repeats.
  const first = await store.feed(pool, { boxes: [A, B], limit: 2 });
  assert.deepEqual([ids(first), first.more], [['b', 'c'], true]);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A, B], limit: 2, before: { at: 200, id: 'c' } })), ['a']);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A, B], limit: 9, unreadOnly: true })), ['b', 'a']);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A, B], limit: 9, text: '100% subject', sender: 'ann', from: 150, to: 250, attachments: true })), ['c']);

  // Zoho's tag lists are the truth, except for an email just changed here.
  await store.applyLabels(pool, 'z', A.address, [{ id: 'a', tags: ['1'], who: ['7'] }, { id: 'b', tags: ['1'], who: ['?'] }], true, T + 1);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A], limit: 9, tags: ['1'], who: '7' })), ['a']);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A], limit: 9, who: '?', members: ['7'] })), ['b']);
  assert.deepEqual(ids(await store.feed(pool, { boxes: [A, B], limit: 9, who: 'none' })), ['c']);
  assert.deepEqual(await store.tally(pool, [A, B], ['7']), { tag: { 1: 2 }, who: { 7: 1, '?': 1 }, none: 1, rest: 1 });
  await store.changeMessage(pool, 'z', A.address, 'a', { unread: false, removeTags: ['1'] }, T + 10);
  await store.changeMessage(pool, 'z', A.address, 'b', { gone: true }, T + 10);
  await store.applyLabels(pool, 'z', A.address, [{ id: 'a', tags: ['1'], who: [] }], true, T + 20);
  await store.saveMessages(pool, 'z', A.address, [mail('a', 100), mail('b', 300)], T + 20);
  const now = await store.feed(pool, { boxes: [A], limit: 9 });
  assert.deepEqual(now.rows.map((m) => [m.id, m.unread, m.tags]), [['a', false, []]], 'a sync already under way does not undo a change');
  await store.changeMessage(pool, 'z', A.address, 'a', { addTags: ['1', '1'] }, T + 30);
  assert.deepEqual((await store.feed(pool, { boxes: [A], limit: 9 })).rows[0].tags, ['1']);

  // Later syncs win again: marked unread in Zoho, then read there, then a history walk drops what Zoho no longer has.
  await store.saveMessages(pool, 'z', A.address, [mail('a', 100)], T + 100_000);
  assert.equal((await store.boxes(pool, ['z']))[1].waiting, 1);
  await store.markOthersRead(pool, 'z', A.address, [], T + 100_001);
  assert.equal((await store.boxes(pool, ['z']))[1].waiting, 0);
  await store.dropUnseen(pool, 'z', A.address, T + 50_000);
  assert.deepEqual((await pool.query("SELECT message_id FROM shared_messages WHERE address = $1", [A.address])).rows.map((r) => r.message_id), ['a']);
  await store.keepAccounts(pool, ['other']);
  assert.equal((await store.boxes(pool, ['z'])).length, 0);
});
