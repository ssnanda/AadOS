import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLunch, lunchDay, lunchKind, parseOpen, parseOrder, type LunchEmail } from '../src/lib/lunch.ts';

// Layouts below are assumed, not copied from a real orgsonline.org email.
const FP = 'Lunch <fp@orgsonline.org>';
const order = (over: Partial<LunchEmail> = {}): LunchEmail => ({ key: 'a:1', subject: 'Your Lunch Order Confirmation', sender: FP, receivedAt: '2026-11-18T15:00:00Z',
  text: 'Order Date: 11/18/2026 Order #: 5512 Order Details Date Item Price 12/01/2026 Cheese Pizza $4.50 12/02/2026 (Wed) Chicken Sandwich 1 $6.25 Total: $10.75', ...over });
const receipt = (over: Partial<LunchEmail> = {}): LunchEmail => ({ key: 'a:2', subject: 'Corvian Community School Online Lunch System Receipt', sender: FP, receivedAt: '2026-11-18T15:05:00Z', text: 'Thank you. Amount Paid: $10.75', ...over });
const open: LunchEmail = { key: 'a:3', subject: 'January Hot Lunch Ordering is Now Open!', sender: 'School <news@example.org>', receivedAt: '2026-12-10T15:00:00Z',
  text: 'January Hot Lunch ordering is now open, and will remain open through Thursday, December 17, at 11:59 p.m.' };
const at = (date: string, minutes = 600) => ({ date, minutes });

test('today until 4 PM, then the next day; weekends show Monday', () => {
  assert.equal(lunchDay('2026-12-10', 15.99), '2026-12-10');
  assert.equal(lunchDay('2026-12-10', 16), '2026-12-11');
  assert.equal(lunchDay('2026-12-11', 16), '2026-12-14'); // Friday evening
  assert.equal(lunchDay('2026-12-12', 9), '2026-12-14');
});

test('kinds', () => {
  assert.deepEqual([order(), receipt(), open].map(lunchKind), ['order', 'receipt', 'open']);
  assert.equal(lunchKind({ sender: 'x@notorgsonline.org', subject: 'Your Lunch Order Confirmation' }), '');
});

test('order lines: date, item, price; the order date is not a lunch', () => {
  assert.deepEqual(parseOrder(order().text, order().receivedAt), [{ date: '2026-12-01', item: 'Cheese Pizza', price: 4.5 }, { date: '2026-12-02', item: 'Chicken Sandwich', price: 6.25 }]);
  assert.deepEqual(parseOrder('Tuesday, January 5 - Cheese Pizza $4.50 $4.50 Milk $1.00 Friday, January 8 Taco $5.00', '2026-12-12T12:00:00Z').map((l) => [l.date, l.item, l.price]),
    [['2027-01-05', 'Cheese Pizza', 4.5], ['2027-01-05', 'Milk', 1], ['2027-01-08', 'Taco', 5]]);
});

test('price before date is refused instead of shifted to the wrong day', () => {
  const text = 'Cheese Pizza $4.50 12/01/2026 Taco $5.00 12/02/2026 Total: $9.50';
  assert.deepEqual(parseOrder(text, order().receivedAt), []);
  assert.equal(buildLunch([order({ text })], at('2026-12-01')).unreadable.length, 1);
});

test('a hold becomes paid only with its receipt', () => {
  assert.ok(buildLunch([order()], at('2026-12-01')).entries.every((e) => !e.paid));
  assert.ok(buildLunch([order(), receipt()], at('2026-12-01')).entries.every((e) => e.paid));
  // A receipt from before the order pays nothing.
  assert.ok(buildLunch([order(), receipt({ receivedAt: '2026-11-17T15:00:00Z' })], at('2026-12-01')).entries.every((e) => !e.paid));
});

test('a receipt pays the order before it even when total, order number or sender differ', () => {
  for (const over of [{ text: 'Amount Paid: $11.25' }, { text: 'Order #: 99871 Total: $10.75' }, { text: '' }, { sender: 'Payments <no-reply@example.com>' }])
    assert.ok(buildLunch([order(), receipt(over)], at('2026-12-01')).entries.every((e) => e.paid), JSON.stringify(over));
});

test('a loose receipt does not take an order another receipt matches exactly', () => {
  const b = order({ key: 'b:1', receivedAt: '2026-11-18T15:02:00Z', text: 'Order #: 5513 12/03/2026 Taco $5.00 Total: $5.00' });
  const d = buildLunch([order(), b, receipt({ key: 'r:1', receivedAt: '2026-11-18T15:04:00Z', text: 'Thanks' }), receipt({ key: 'r:2', text: 'Order #: 5513 Total: $5.00' })], at('2026-12-01'));
  assert.ok(d.entries.every((e) => e.paid));
});

test('an abandoned hold does not duplicate the paid order', () => {
  const d = buildLunch([order(), order({ key: 'a:9', receivedAt: '2026-11-18T15:03:00Z' }), receipt()], at('2026-12-01'));
  assert.deepEqual(d.entries.map((e) => [e.orderKey, e.paid]), [['a:9', true], ['a:9', true]]);
});

test('ordering-open reminder: deadline, then cleared by a paid order or the deadline', () => {
  assert.deepEqual(parseOpen(open), { month: '2027-01', monthName: 'January', deadline: '2026-12-17', deadlineTime: '11:59 PM' });
  const jan = order({ key: 'a:4', receivedAt: '2026-12-11T15:00:00Z', text: '1/05/2027 Cheese Pizza $4.50 Total $4.50' });
  const paid = receipt({ key: 'a:5', receivedAt: '2026-12-11T15:10:00Z', text: 'Total $4.50' });
  assert.equal(buildLunch([open, order(), receipt()], at('2026-12-11')).reminders.length, 1);
  assert.equal(buildLunch([open, jan], at('2026-12-11')).reminders[0].held, true);
  assert.equal(buildLunch([open, jan, paid], at('2026-12-11')).reminders.length, 0);
  assert.equal(buildLunch([open, jan, { ...paid, text: 'Paid $4.75 incl. fee' }], at('2026-12-11')).reminders.length, 0);
  assert.equal(buildLunch([open], at('2026-12-17', 1439)).reminders.length, 1);
  assert.equal(buildLunch([open], at('2026-12-18')).reminders.length, 0);
});
