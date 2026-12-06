import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRows, queryInbox, messageKey } from '../src/lib/server/inbox.ts';
import { classify, detectAction } from '../src/lib/server/categories.ts';

const acct = (id: string, provider: 'gmail' | 'zoho', email: string) => ({ id, provider, email, remoteId: '', accessToken: 'SECRET', refreshToken: 'SECRET', expiresAt: 0, folders: [] });
const pipe = (id: string, accountId: string, system = false) => ({ id, name: id, source: 'gmail' as const, accountId, folderId: 'x', folderName: 'x', folders: [], parser: 'generic' as const, enabled: true, cursor: 0, lastSync: '', lastError: '', system });
const item = (pipelineId: string, messageId: string, over: Record<string, unknown> = {}) => ({ id: `${pipelineId}:${messageId}`, pipelineId, messageId, subject: 'Hello', sender: 'Ann <ann@example.com>', receivedAt: '2026-11-10T10:00:00Z', summary: '', kind: 'other', stage: 'new' as const, facts: {}, ...over });

const accounts = [acct('gmail-a', 'gmail', 'a@gmail.com'), acct('gmail-b', 'gmail', 'b@gmail.com'), acct('zoho-a', 'zoho', 'z@zoho.com')];
const pipelines = [pipe('inbox-gmail-a', 'gmail-a', true), pipe('shop', 'gmail-a'), pipe('inbox-gmail-b', 'gmail-b', true), pipe('inbox-zoho-a', 'zoho-a', true)];

test('same message in an inbox feed and a custom view is one row', () => {
  const rows = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1'), item('shop', 'm1')] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].copyIds.length, 2);
  assert.deepEqual(rows[0].pipelines, ['shop']);
  assert.equal(rows[0].inInbox, true);
});

test('identical message ids in different accounts stay separate (account isolation)', () => {
  const rows = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1'), item('inbox-gmail-b', 'm1')] });
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].accountId, rows[1].accountId);
  assert.equal(messageKey('gmail-a', 'm1'), 'gmail-a:m1');
});

test('rows never expose credentials', () => {
  const rows = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1')] });
  assert.ok(!JSON.stringify(rows).includes('SECRET'));
});

test('unread: the mailbox decides; a local "seen" does not hide unread mail; any read copy makes it read', () => {
  const seen = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1', { unread: true }), item('shop', 'm1', { unread: true, seen: true })] });
  assert.equal(seen[0].unread, true);
  const read = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1', { unread: true }), item('shop', 'm1', { unread: false })] });
  assert.equal(read[0].unread, false);
});

test('filters, search, pagination and counts', () => {
  const items = Array.from({ length: 120 }, (_, i) => item(i % 2 ? 'inbox-gmail-a' : 'inbox-zoho-a', `m${i}`, { receivedAt: new Date(Date.UTC(2026, 10, 1) + i * 3600_000).toISOString(), subject: i === 7 ? 'Dentist appointment' : `Note ${i}`, unread: i % 3 === 0 }));
  const rows = buildRows({ pipelines, accounts, items });
  const now = Date.UTC(2026, 10, 12);
  const first = queryInbox(rows, { view: 'all', pageSize: 50 }, now);
  assert.equal(first.total, 120); assert.equal(first.rows.length, 50); assert.equal(first.pages, 3);
  assert.equal(first.rows[0].messageId, 'm119'); // newest first
  assert.equal(queryInbox(rows, { page: 3, pageSize: 50 }, now).rows.length, 20);
  assert.equal(queryInbox(rows, { page: 99, pageSize: 50 }, now).page, 3); // clamped
  assert.equal(queryInbox(rows, { q: 'dentist' }, now).total, 1);
  assert.equal(queryInbox(rows, { q: 'z@zoho.com', view: 'all' }, now).total, 60); // search across account identity
  assert.equal(queryInbox(rows, { account: 'zoho-a', view: 'all' }, now).total, 60);
  assert.equal(queryInbox(rows, { view: 'unread' }, now).total, 40);
  assert.equal(queryInbox(rows, { from: '2026-11-02', to: '2026-11-02', view: 'all' }, now).total, 24);
  assert.equal(queryInbox(rows, { view: 'all', account: 'gmail-a' }, now).counts.all, 60);
});

test('search scope can be limited to subject or indexed body', () => {
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-gmail-a', 'subject', { subject: 'LinkedIn notice', summary: '' }),
    item('inbox-gmail-a', 'body', { subject: 'Zoho notice', summary: '' })
  ] });
  const bodyHits = new Set(['gmail-a\u0000body']);
  assert.deepEqual(queryInbox(rows, { q: 'linkedin', searchScope: 'subject' }, undefined, bodyHits).rows.map((r) => r.messageId), ['subject']);
  assert.deepEqual(queryInbox(rows, { q: 'linkedin', searchScope: 'body' }, undefined, bodyHits).rows.map((r) => r.messageId), ['body']);
  assert.deepEqual(queryInbox(rows, { q: 'linkedin' }, undefined, bodyHits).rows.map((r) => r.messageId).sort(), ['body', 'subject']);
});

test('list-header column filters narrow the list, a search included', () => {
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-gmail-a', 'a', { sender: 'Fidelity <alerts@fidelity.com>', subject: 'Card debit posted', summary: '' }),
    item('inbox-gmail-a', 'b', { sender: 'Chase <no-reply@chase.com>', subject: 'Card debit posted', summary: '' }),
    item('inbox-gmail-a', 'c', { sender: 'Fidelity <alerts@fidelity.com>', subject: 'Statement ready', summary: '' })
  ] });
  const ids = (q: Parameters<typeof queryInbox>[1]) => queryInbox(rows, q).rows.map((r) => r.messageId).sort();
  assert.deepEqual(ids({ view: 'all', subject: 'DEBIT' }), ['a', 'b']);
  assert.deepEqual(ids({ view: 'all', subject: 'debit', sender: 'fidelity' }), ['a']);
  assert.deepEqual(ids({ view: 'all', q: 'card', sender: 'chase' }), ['b']);
  assert.deepEqual(ids({ view: 'all', mailbox: 'no-such-mailbox' }), []);
  const bodyFilter = new Set([`${rows.find((r) => r.messageId === 'c')!.accountId}\u0000c`]);
  assert.deepEqual(queryInbox(rows, { view: 'all', body: 'ready' }, undefined, undefined, undefined, bodyFilter).rows.map((r) => r.messageId), ['c']);
  assert.deepEqual(ids({ view: 'all', body: 'ready' }), []);
});

test('thread count and thread filter', () => {
  const rows = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1', { threadId: 't1' }), item('inbox-gmail-a', 'm2', { threadId: 't1' }), item('inbox-gmail-a', 'm3', { threadId: 't2' })] });
  assert.equal(rows.find((r) => r.messageId === 'm1')!.threadCount, 2);
  assert.equal(queryInbox(rows, { view: 'all', thread: 't1' }).total, 2);
});

test('credit-card disputes use their own queue, not the retired To-do state', () => {
  const sender = 'Cardmember Service Account Alerts <fidelityealerts@alert.fidelityrewards.com>';
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-gmail-a', 'disputed', { sender, subject: 'Fidelity Credit Card Debit Posted', summary: 'A debit of $50.00', disputed: true }),
    item('inbox-gmail-a', 'old-todo', { sender, subject: 'Fidelity Credit Card Debit Posted', summary: 'A debit of $20.00', actionState: 'actionable' })
  ] });
  assert.deepEqual(queryInbox(rows, { view: 'disputes' }).rows.map((r) => r.messageId), ['disputed']);
  assert.equal(queryInbox(rows, { view: 'all' }).counts.disputes, 1);
  assert.deepEqual(queryInbox(rows, { view: 'cc' }).rows.map((r) => r.messageId), ['old-todo']);
  assert.equal(queryInbox(rows, { view: 'all' }).counts.cc, 1);
});

test('Not sure is its own CC queue; Dispute wins over it', () => {
  const sender = 'Cardmember Service Account Alerts <fidelityealerts@alert.fidelityrewards.com>';
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-gmail-a', 'unsure', { sender, subject: 'Fidelity Credit Card Debit Posted', summary: 'A debit of $5.00', unsure: true }),
    item('inbox-gmail-a', 'both', { sender, subject: 'Fidelity Credit Card Debit Posted', summary: 'A debit of $6.00', unsure: true, disputed: true }),
    item('inbox-gmail-a', 'plain', { sender, subject: 'Fidelity Credit Card Debit Posted', summary: 'A debit of $7.00' })
  ] });
  assert.deepEqual(queryInbox(rows, { view: 'unsure' }).rows.map((r) => r.messageId), ['unsure']);
  assert.deepEqual(queryInbox(rows, { view: 'cc' }).rows.map((r) => r.messageId), ['plain']);
  const c = queryInbox(rows, { view: 'all' }).counts;
  assert.equal(c.unsure, 1); assert.equal(c.disputes, 1); assert.equal(c.cc, 1);
});

test('categories are rule-based and honour manual override', () => {
  assert.ok(classify({ subject: 'Your order #12345 has shipped', sender: 'orders@store.com', summary: '' }).includes('Orders and Deliveries'));
  assert.ok(classify({ subject: 'Your statement is ready', sender: 'billing@bank.com', summary: 'Amount due $40 by Nov 30' }).includes('Bills'));
  assert.ok(classify({ subject: 'Weekly newsletter', sender: 'news@site.com', summary: 'unsubscribe' }).includes('Newsletters'));
  assert.deepEqual(classify({ subject: 'x', sender: 'a@b.com', summary: '', categories: ['Travel'] }), ['Travel']);
  assert.deepEqual(classify({ subject: 'random', sender: '', summary: '' }), ['Other']);
});

test('Needs Reply: questions yes; bulk, outgoing and dismissed no; local override wins', () => {
  const ctx = { accountEmail: 'me@x.com' };
  assert.equal(detectAction({ subject: 'Can you send the form by Friday?', sender: 'Sam <sam@y.com>', summary: '' }, ctx)?.kind, 'reply');
  assert.equal(detectAction({ subject: 'Can you send the form?', sender: 'me@x.com', summary: '' }, ctx), null);
  assert.equal(detectAction({ subject: 'Big sale?', sender: 'no-reply@shop.com', summary: 'unsubscribe' }, ctx), null);
  assert.equal(detectAction({ subject: 'Can you call me?', sender: 'sam@y.com', summary: '', actionState: 'dismissed' }, ctx), null);
  assert.equal(detectAction({ subject: 'FYI', sender: 'sam@y.com', summary: '', actionState: 'actionable' }, ctx)?.kind, 'reply');
  assert.equal(detectAction({ subject: 'Payment due Nov 30', sender: 'billing@bank.com', summary: '' }, ctx)?.kind, 'financial');
});

test('Needs Reply view and count exclude reviewed messages', () => {
  const rows = buildRows({ pipelines, accounts, items: [item('inbox-gmail-a', 'm1', { subject: 'Can you help?' }), item('inbox-gmail-a', 'm2', { subject: 'Can you help?', actionState: 'reviewed' })] });
  const result = queryInbox(rows, { view: 'needs-reply' });
  assert.equal(result.total, 1); assert.equal(result.counts.needsReply, 1);
});

test('payment tabs use local handled/posted state and recognize legacy Cash App sender names', () => {
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-zoho-a', 'rentec-open', { sender: 'Rentec Online Payments', subject: 'ACH Payment Failed [Tenant]', unread: false }),
    item('inbox-zoho-a', 'rentec-handled', { sender: 'Rentec Online Payments', subject: 'ACH Payment Returned [Tenant]', unread: true, posted: '2026-11-29T10:00:00Z' }),
    item('inbox-zoho-a', 'cash-open', { sender: 'Cash App', subject: 'Alex sent you $1,250.00', unread: false }),
    item('inbox-zoho-a', 'cash-received', { sender: 'cash@square.com', subject: 'Payment received - SunnyC Today For Rent +$337.00', unread: false }),
    item('inbox-zoho-a', 'cash-sent', { sender: 'cash@square.com', subject: 'Payment sent - Store $25.00', unread: true }),
    item('inbox-zoho-a', 'cash-statement', { sender: 'cash@square.com', subject: 'Your October statements', unread: true }),
    item('inbox-zoho-a', 'zelle-in', { sender: 'Truist Alerts <alertnotifications@message.truist.com>', subject: 'Money was sent to you with Zelle', to: 'mansasinghllc@gmail.com', unread: false }),
    item('inbox-zoho-a', 'zelle-posted', { sender: 'Truist Alerts <alertnotifications@message.truist.com>', subject: 'Money was sent to you with Zelle', to: 'mansasinghllc@gmail.com', unread: false, posted: '2026-11-29T10:00:00Z' }),
    item('inbox-zoho-a', 'zelle-other', { sender: 'Truist Alerts <alertnotifications@message.truist.com>', subject: 'Money was sent to you with Zelle', to: 'someone@example.com', unread: false })
  ] });
  const rentec = queryInbox(rows, { view: 'rentec' });
  assert.equal(rentec.counts.rentec, 1);
  assert.deepEqual(rentec.rows.map((r) => r.messageId), ['rentec-open']);
  assert.deepEqual(queryInbox(rows, { view: 'rentec', read: 'all' }).rows.map((r) => r.messageId), ['rentec-open', 'rentec-handled']);
  const cash = queryInbox(rows, { view: 'cashapp' });
  assert.equal(cash.counts.cashapp, 3);
  assert.deepEqual(cash.rows.map((r) => r.messageId), ['cash-open', 'cash-received', 'zelle-in']);
  assert.deepEqual(queryInbox(rows, { view: 'cashapp', read: 'all' }).rows.map((r) => r.messageId), ['cash-open', 'cash-received', 'zelle-in', 'zelle-posted']);
  // Searching on P2P stays in P2P: unposted by default, posted added with read=all, everything else excluded.
  assert.deepEqual(queryInbox(rows, { view: 'cashapp', q: 'zelle' }).rows.map((r) => r.messageId), ['zelle-in']);
  assert.deepEqual(queryInbox(rows, { view: 'cashapp', q: 'zelle', read: 'all' }).rows.map((r) => r.messageId), ['zelle-in', 'zelle-posted']);
});

import { extractDue } from '../src/lib/server/dates.ts';
test('due-date extraction', () => {
  const now = new Date('2026-11-16T12:00:00Z'); // Monday
  assert.equal(extractDue('Amount due by Nov 30', now), '2026-11-30');
  assert.equal(extractDue('due 12/05/2026', now), '2026-12-05');
  assert.equal(extractDue('due 2026-12-01', now), '2026-12-01');
  assert.equal(extractDue('pay by Friday', now), '2026-11-20');
  assert.equal(extractDue('pay tomorrow', now), '2026-11-17');
  assert.equal(extractDue('Jan 5', now), '2027-01-05'); // already past 30d? no: Jan 5 this year is >30d past -> next year
  assert.equal(extractDue('Feb 31', now), '');
  assert.equal(extractDue('nothing here', now), '');
  assert.equal(detectAction({ subject: 'Payment due Nov 30', sender: 'billing@bank.com', summary: '' }, { now })?.due, '2026-11-30');
});

test('smart views: recent = newest 10, people, needs attention, bills, bulk', () => {
  const now = Date.UTC(2026, 10, 17, 12);
  const at = (h: number) => new Date(now - h * 3600_000).toISOString();
  const items = [
    item('inbox-gmail-a', 'p1', { subject: 'Can you call me?', sender: 'Mom <mom@family.test>', receivedAt: at(1) }),
    item('inbox-gmail-a', 'b1', { subject: 'Your statement is ready', sender: 'billing@bank.test', summary: 'Amount due by Nov 30', receivedAt: at(2) }),
    item('inbox-gmail-a', 'n1', { subject: 'Weekly newsletter', sender: 'news@site.test', summary: 'unsubscribe', receivedAt: at(3) }),
    item('inbox-gmail-a', 'old', { subject: 'Can you help?', sender: 'Old Friend <old@x.test>', receivedAt: at(24 * 40) }),
    ...Array.from({ length: 12 }, (_, i) => item('inbox-gmail-a', `f${i}`, { subject: `Promo ${i} 50% off sale`, sender: 'deals@shop.test', receivedAt: at(100 + i) }))
  ];
  const rows = buildRows({ pipelines, accounts, items, now: new Date(now) });
  const recent = queryInbox(rows, { view: 'recent' }, now);
  assert.equal(recent.rows.length, 10); assert.equal(recent.rows[0].messageId, 'p1'); assert.equal(recent.pages, 1); assert.equal(recent.counts.recent, 10);
  const ids = (view: any) => queryInbox(rows, { view, pageSize: 200 }, now).rows.map((r) => r.messageId);
  assert.ok(ids('people').includes('p1')); assert.ok(!ids('people').includes('n1'));
  assert.ok(ids('attention').includes('p1')); assert.ok(!ids('attention').includes('old')); // older than 14 days
  assert.ok(ids('bills').includes('b1'));
  assert.ok(ids('bulk').includes('n1')); assert.ok(ids('bulk').includes('f0')); assert.ok(!ids('bulk').includes('p1'));
});

test('folders: per-account folder counts and folder filter', async () => {
  const { buildRows, queryInbox, folderSummary } = await import('../src/lib/server/inbox.ts');
  const accounts = [{ id: 'z1', provider: 'zoho' as const, email: 'a@x', remoteId: '', accessToken: '', refreshToken: '', expiresAt: 0, folders: [{ id: 'f-in', name: 'Inbox', path: 'Inbox', type: 'Inbox' }, { id: 'f-news', name: 'News', path: 'News', type: '' }] }];
  const pipelines = [{ id: 'inbox-z1', name: 'Inbox', source: 'zoho' as const, accountId: 'z1', folderId: 'f-in', folderName: 'Inbox', folders: [], parser: 'generic' as const, enabled: true, cursor: 0, lastSync: '', lastError: '', system: true }];
  const it = (id: string, folderId: string, unread: boolean) => ({ id: `inbox-z1:${id}`, pipelineId: 'inbox-z1', messageId: id, subject: id, sender: 's', receivedAt: '2026-11-01T00:00:00Z', summary: '', kind: 'other', stage: 'new', unread, folderId, facts: {} });
  const items = [it('1', 'f-in', true), it('2', 'f-in', false), it('3', 'f-news', false)] as never[];
  const sum = folderSummary({ pipelines, accounts, items } as never);
  assert.deepEqual(sum.z1.map((f) => [f.name, f.total, f.unread]), [['Inbox', 2, 1], ['News', 1, 0]]);
  const rows = buildRows({ pipelines, accounts, items } as never);
  assert.equal(queryInbox(rows, { view: 'all', account: 'z1', folder: 'f-news' }).total, 1);
  assert.equal(queryInbox(rows, { view: 'unread', account: 'z1', folder: 'f-in' }).total, 1);
});

test('Rentec application notices are not leads', () => {
  const rows = buildRows({ pipelines, accounts, items: [
    item('inbox-zoho-a', 'rentec-app', { sender: 'applications@rentecdirect.com', subject: 'Application Received - Nevin - 5675 Seths Dr. [Davis, Jonie]' })
  ] });
  const leads = queryInbox(rows, { view: 'leads' });
  assert.equal(leads.counts.leads, 0);
  assert.deepEqual(leads.rows, []);
});
