import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dayLabel, groupTrips, parseTravel, senderBrand, touches } from '../src/lib/travel.ts';
import { classify } from '../src/lib/server/categories.ts';

const now = new Date('2026-12-10T12:00:00Z');

test('Sixt car rental: pickup, return, place and booking number', () => {
  const p = parseTravel({
    subject: 'Your booking at San Juan Airport (Puerto Rico) is confirmed: #9742531142', sender: '"SIXT" <booking@sixt.com>',
    text: 'Silver | Manage booking | 9742531142 Your booking is confirmed! Your itinerary Pickup on Dec 19, 2026 at 10:30 pm San Juan Airport (Puerto Rico) See directions Return on Dec 26, 2026 at 9:00 am San Juan Airport (Puerto Rico) See directions'
  }, now);
  assert.equal(p.kind, 'car');
  assert.deepEqual([p.startLabel, p.startDate, p.startTime], ['Pickup', '2026-12-19', '10:30 PM']);
  assert.deepEqual([p.endLabel, p.endDate, p.endTime], ['Return', '2026-12-26', '9:00 AM']);
  assert.equal(p.location, 'San Juan Airport (Puerto Rico)');
  assert.equal(p.confirmation, '9742531142');
});

test('hotel check-in / check-out without a year on check-out', () => {
  const p = parseTravel({ subject: 'Reservation confirmed - Hilton Garden Inn', sender: 'Hilton <reservations@hilton.com>', text: 'Confirmation number: 84512233 Check-in: Fri, Jan 2, 2027 3:00 PM Check-out: Sun, Jan 4 11:00 AM' }, now);
  assert.equal(p.kind, 'hotel');
  assert.deepEqual([p.startDate, p.startTime, p.endDate, p.endTime], ['2027-01-02', '3:00 PM', '2027-01-04', '11:00 AM']);
  assert.equal(p.confirmation, '84512233');
});

test('flight: route, times, record locator', () => {
  const p = parseTravel({ subject: 'Your trip confirmation', sender: 'Delta <delta@t.delta.com>', text: 'Flight DL 1234 ATL → SJU Departs Dec 19 4:15 PM Arrives Dec 19 9:05 PM. Confirmation #: ABCDEF' }, now);
  assert.equal(p.kind, 'flight');
  assert.equal(p.route, 'ATL → SJU');
  assert.deepEqual([p.startDate, p.startTime, p.endTime], ['2026-12-19', '4:15 PM', '9:05 PM']);
  assert.equal(p.confirmation, 'ABCDEF');
});

test('cancellations are flagged', () => {
  assert.equal(parseTravel({ subject: 'Your reservation has been cancelled', text: 'Pickup on Dec 19, 2026' }, now).cancelled, true);
});

test('touches: starts in the window or is under way', () => {
  const p = parseTravel({ subject: 'x', sender: 'booking@sixt.com', text: 'Pickup on Dec 19, 2026 at 10:30 pm Return on Dec 26, 2026' }, now);
  assert.equal(touches(p, '2026-12-13', '2026-12-19'), true);
  assert.equal(touches(p, '2026-12-22', '2026-12-28'), true);
  assert.equal(touches(p, '2026-12-27', '2027-01-02'), false);
});

test('dayLabel', () => {
  assert.equal(dayLabel('2026-12-10', '2026-12-10'), 'Today');
  assert.equal(dayLabel('2026-12-11', '2026-12-10'), 'Tomorrow');
  assert.match(dayLabel('2026-12-13', '2026-12-10'), /in 3 days/);
});

test('travel vendor booking email is classified Travel, not Personal', () => {
  const c = classify({ subject: 'Your booking at San Juan Airport (Puerto Rico) is confirmed: #9742531142', sender: '"SIXT" <booking@sixt.com>', summary: '' });
  assert.ok(c.includes('Travel'));
  assert.ok(!c.includes('Personal'));
});

test('Airbnb mentioning "United States" or "navigate" is a stay, not a flight; check-in time after the date', () => {
  const p = parseTravel({ subject: 'Reservation confirmed for PR Where Memories are made', sender: 'Airbnb <automated@airbnb.com>', text: 'Navigate to your listing in Puerto Rico, United States. Check-in Sun, Dec 20 After 3:00 PM Checkout Fri, Dec 25 By 11:00 AM Guests 2 adults, 3 children Confirmation code HM8PBJRMJ2' }, now);
  assert.equal(p.kind, 'hotel');
  assert.deepEqual([p.startDate, p.startTime, p.endDate, p.endTime], ['2026-12-20', '3:00 PM', '2026-12-25', '11:00 AM']);
  assert.equal(p.location, '');
  assert.equal(p.endLocation, '');
  assert.equal(p.confirmation, 'HM8PBJRMJ2');
});

test('payment reminders are notices, not trips', () => {
  assert.equal(parseTravel({ subject: 'Reminder: $1,257.25 will be charged on December 12', sender: 'Airbnb <express@airbnb.com>', text: '' }, now).notice, true);
});

test('car return place drops trailing notes', () => {
  const p = parseTravel({ subject: 'Booking', sender: 'booking@sixt.com', text: 'Pickup on Dec 19, 2026 at 10:30 pm San Juan Airport (Puerto Rico) See directions Return on Dec 31, 2026 at 10:00 am San Juan Airport (Puerto Rico) Shuttle service Please note, a shuttle' }, now);
  assert.equal(p.endLocation, '');
});

test('senderBrand and groupTrips', () => {
  assert.equal(senderBrand('booking@sixt.com'), 'Sixt');
  assert.equal(senderBrand('"Frontier Airlines" <x@flyfrontier.com>'), 'Frontier Airlines');
  const mk = (subject: string, text: string, sender: string) => ({ ...parseTravel({ subject, sender, text }, now), subject });
  const trips = groupTrips([
    mk('car', 'Pickup on Dec 19, 2026 at 10:30 pm San Juan Airport (Puerto Rico) See directions Return on Dec 31, 2026', 'booking@sixt.com'),
    mk('stay', 'Check-in Dec 20, 2026 Checkout Dec 25, 2026', 'a@airbnb.com'),
    mk('later', 'Pickup on Mar 20, 2027', 'booking@sixt.com')
  ]);
  assert.equal(trips.length, 2);
  assert.equal(trips[0].items.length, 2);
  assert.equal(trips[0].end, '2026-12-31');
  assert.equal(trips[0].place, 'San Juan Airport (Puerto Rico)');
});

test('newsletter mentioning a trip is not auto-tagged Travel', () => {
  const c = classify({ subject: 'Opening another location in 2027? Count the doors first.', sender: 'Alex <alex@evo.tech>', summary: 'Plan your trip to our new store. Unsubscribe' });
  assert.ok(!c.includes('Travel'));
});
