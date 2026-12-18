import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkStatuses, checkViews, GREEN, hidesAtZero, marketingRule, RED, subjectRule, profileOf, profilesOf, statusTags } from '../src/lib/shared-groups.ts';

type Posted = { name: string; red?: boolean; color?: string; auto?: string[]; except?: string[] };
const post = (box: string, change: (s: Posted[]) => Posted[] = (s) => s) => ({ box, statuses: change(profileOf(box).statuses.map(({ name, red, auto, except }) => ({ name, red, auto, except }))) });

test('unchanged lists are not stored, so the starting ones keep applying', () => {
  assert.deepEqual(checkStatuses(['shop', 'invoice', 'Z-Invoice', 'insurance', 'hoa'].map((b) => post(b))), { saved: [], error: '' });
  assert.equal(profilesOf([])('z-invoice'), profileOf('z-invoice'));
});
test('a new status, order, red and removal', () => {
  const { saved, error } = checkStatuses([post('z-invoice', (s) => [{ name: ' On  Hold ', red: true }, ...s.filter((t) => t.name !== 'QUOTE')]), { box: 'hoa', statuses: [{ name: 'OPEN', color: 'red' }, { name: '' }] }]);
  assert.equal(error, '');
  const own = profilesOf(saved), z = own('Z-Invoice');
  assert.deepEqual(z.statuses[0], { key: 'on hold', name: 'On Hold', red: true, color: RED });
  assert.ok(!statusTags(z).includes('quote') && statusTags(z).includes('not an invoice'));
  assert.deepEqual([z.allBefore, z.parser], ['paid', 'invoice'], 'All follows the last red status');
  assert.equal(own('z-invoice'), z, 'the same object every time');
  assert.deepEqual([own('hoa').statuses, own('hoa').allBefore], [[{ key: 'open', name: 'OPEN', red: false, color: GREEN }], 'open']);
  assert.equal(own('invoice'), profileOf('invoice'));
});
test('All follows the red statuses; without red ones, it stays in front of its status or leads the row', () => {
  const { saved } = checkStatuses([post('z-invoice', (s) => s.filter((t) => t.name !== 'UNPAID')), post('invoice', (s) => s.slice(1)), post('insurance', (s) => s.filter((t) => t.name !== 'PAID').map((t) => ({ ...t, red: false })))]);
  assert.deepEqual(['z-invoice', 'invoice', 'insurance'].map((b) => profilesOf(saved)(b).allBefore), ['paid', 'paid', 'posted']);
});
test('what cannot be stored', () => {
  assert.match(checkStatuses([post('shop', (s) => s.slice(1))]).error, /^shop: VERIFIED/);
  assert.match(checkStatuses([post('invoice', (s) => s.map((t) => ({ ...t, auto: ['Board packet'] })))]).error, /under both/);
  assert.match(checkStatuses([post('invoice', (s) => [...s, { name: 'not-an invoice' }])]).error, /twice/);
  assert.match(checkStatuses([post('invoice', (s) => [...s, { name: 'AA' }])], () => ['aa']).error, /Parsing Logic/);
});
test('JUNK replaced by INFO, with its subject words', () => {
  const { saved, error } = checkStatuses([post('z-invoice', (s) => s.map((t) => (t.name === 'JUNK' ? { ...t, name: 'INFO', auto: ['AquaTech  Visit Summary, Board packet'] } : t)))]);
  assert.equal(error, '');
  const z = profilesOf(saved)('z-invoice');
  assert.deepEqual(z.statuses.at(-1), { key: 'info', name: 'INFO', red: false, color: GREEN, auto: ['AquaTech Visit Summary', 'Board packet'] });
  assert.ok(!statusTags(z).includes('junk'));
});
test('red: unticking UNPAID is stored; lists from before red keep the starting colors', () => {
  const { saved } = checkStatuses([post('z-invoice', (s) => s.map((t) => (t.name === 'UNPAID' ? { ...t, red: false } : t)))]);
  assert.equal(profilesOf(saved)('z-invoice').statuses[0].color, GREEN);
  const old = [{ box: 'z-invoice', statuses: profileOf('z-invoice').statuses.map(({ key, name }) => ({ key, name, color: '#123456' })) }] as unknown as Parameters<typeof profilesOf>[0];
  assert.deepEqual(profilesOf(old)('z-invoice').statuses.filter((t) => t.red).map((t) => t.name), ['UNPAID', 'PENDING-BOARD']);
  assert.ok(profilesOf(old)('z-invoice').statuses.every((t) => t.color === (t.red ? RED : GREEN)));
});
test('views: own order stored only where it differs; Unread and All mail stay; No Status needs statuses', () => {
  assert.deepEqual(checkViews([{ box: 'z-invoice', views: profileOf('z-invoice').views }]), []);
  const saved = checkViews([{ box: 'z-invoice', views: ['unread', 'nolabel', 'bogus', 'unread'] }, { box: 'hoa', views: ['nolabel', 'today'] }]);
  assert.deepEqual(saved, [{ box: 'z-invoice', views: ['unread', 'nolabel', 'all'] }, { box: 'hoa', views: ['nolabel', 'today', 'unread', 'all'] }]);
  const own = profilesOf([], saved);
  assert.deepEqual([own('Z-Invoice').views, own('hoa').views], [['unread', 'nolabel', 'all'], ['today', 'unread', 'all']]);
});
test('views: Hide at 0 unticked is stored (never for All mail) and keeps the view in the row', () => {
  const saved = checkViews([{ box: 'z-invoice', views: profileOf('z-invoice').views, showEmpty: ['nolabel', 'all', 'week', 'nope'] }]);
  assert.deepEqual(saved, [{ box: 'z-invoice', views: profileOf('z-invoice').views, showEmpty: ['nolabel', 'week'] }]);
  const p = profilesOf([], saved)('z-invoice');
  assert.deepEqual(['nolabel', 'unread', 'week', 'all'].map((v) => hidesAtZero(p, v as never)), [false, true, false, false]);
});

// PostgreSQL's word edges, as JavaScript has them.
const matcher = (r: { has: string; not: string }) => { const js = (p: string) => new RegExp(p.replace(/\\[mM]/g, '\\b'), 'i'); return (subject: string) => js(r.has).test(subject) && !js(r.not).test(subject); };
test('phrases: side by side, * for anything between, short words whole', () => {
  const z = matcher(subjectRule(profileOf('z-invoice').statuses.find((t) => t.key === 'junk')));
  assert.deepEqual(['AquaTech Pool Service Visit Summary', 'AquaTech invoice', 'Visit Summary AquaTech'].map(z), [true, false, false]);
  assert.deepEqual(['Wholesale list', 'Summer SALE!', 'Two offers', 'a.b'].map(matcher(subjectRule({ auto: ['sale', 'offer', 'a.b'] }))), [false, true, true, true]);
  assert.equal(matcher(subjectRule({}))('anything'), false, 'no words, no match');
});
test('Shop marketing words match what the patterns in code matched', () => {
  const was = matcher({
    has: String.raw`(earned|earn|bonus|your) points|rewards?|% off|\msale\M|\msave\M|deals?\M|\moffer|coupon|promo|survey|feedback|how did we do|rate (your|us)|review (your|us)|tell us|newsletter|exclusive|limited.time|free (shipping|delivery)|don.t miss|last chance|ends (today|tonight|soon)|\mnew arrivals|inspiration|ideas for|welcome to|\mjoin\M|sign up|members? (only|perk)|credit card|financing|buying power|gift card`,
    not: String.raw`receipt|invoice|order (#|number|confirm|status)|your order|purchase (#|confirm|is pending)|\mpo\M|ready for pick.?up|delivery (scheduled|update)|shipped|refund|return (#|receipt)|quote|card expir|added a (credit |debit )?card`
  }), now = matcher(marketingRule());
  const subjects = ['20% OFF everything', 'Get 10% off your next order', 'Save 10% on your order', 'You earned points', 'Bonus Points inside', 'MyLowe’s Rewards update', 'Today’s deals', 'A deal for you', 'Special offers', 'Don’t miss this', "Don't miss out", 'Limited-time savings', 'Limited time only', 'Members Only event', 'Member perks', 'Gift cards for dad', 'Apply for a Credit Card', 'How did we do?', 'Rate your purchase', 'Tell us what you think', 'Ends tonight', 'New Arrivals', 'Welcome to Pro', 'Join us', 'Sign up today',
    'Your sales receipt', 'Your Order #123', 'Order confirmation', 'Order Number 55 shipped', 'Sale order # 5', 'PO 42 offer', 'Your item is ready for pick-up', 'Ready for pickup: free delivery', 'Delivery update', 'Refund for your purchase', 'Return # 8 survey', 'Quote 12 exclusive', 'Your card expires: credit card', 'You added a debit card offer', 'Purchase confirmation promo', 'Invoice and coupon', 'Hello', 'Tracking number'];
  assert.deepEqual(subjects.filter((x) => was(x) !== now(x)), []);
  assert.ok(subjects.some(now) && !subjects.every(now));
});
test('Shop words can be changed', () => {
  const { saved, error } = checkStatuses([post('shop', (s) => s.map((t) => (t.name === 'JUNK' ? { ...t, auto: ['pool party'], except: ['order #'] } : t)))]);
  assert.equal(error, '');
  const now = matcher(marketingRule(saved));
  assert.deepEqual(['Pool party', 'Pool party order #1', '20% off'].map(now), [true, false, false]);
});
