import 'package:aados_mobile/lunch/lunch.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const pizza = Lunch(date: '2026-12-15', item: 'Cheese Pizza', price: 4.5, paid: true); // a Tuesday

  test('today until 4 PM, then the next day; weekends show Monday', () {
    expect(lunchDay(DateTime(2026, 12, 10, 15, 59)), DateTime(2026, 12, 10));
    expect(lunchDay(DateTime(2026, 12, 10, 16)), DateTime(2026, 12, 11));
    expect(lunchDay(DateTime(2026, 12, 11, 16)), DateTime(2026, 12, 14));
    expect(lunchDay(DateTime(2026, 12, 12, 9)), DateTime(2026, 12, 14));
  });

  test('alerts at 4 PM the day before and 6 AM the same day, for the ordered week only', () {
    final a = lunchAlerts([pizza], DateTime(2026, 12, 11, 9));
    expect(a.length, 10);
    expect(a.map((x) => x.id).toSet().length, 10);
    expect([a[0].at, a[0].body], [DateTime(2026, 12, 13, 16), 'None ordered']); // Sunday, for Monday
    expect([a[2].at, a[2].title, a[2].body], [DateTime(2026, 12, 14, 16), 'Hot lunch tomorrow', r'Cheese Pizza · $4.50']);
    expect([a[3].at, a[3].title, a[3].body], [DateTime(2026, 12, 15, 6), 'Hot lunch today', r'Cheese Pizza · $4.50']);
  });

  test('past alerts are dropped, holds are marked, nothing ordered is quiet', () {
    expect(lunchAlerts([pizza], DateTime(2026, 12, 15, 6)).first.at, DateTime(2026, 12, 15, 16));
    expect(lunchText(const [Lunch(date: '2026-12-15', item: 'Taco', price: 5, paid: false)]), contains('on hold'));
    expect(lunchAlerts(const [], DateTime(2026, 12, 11)), isEmpty);
  });
}
