import 'package:intl/intl.dart';

import '../calendar/calendar_api.dart' show ymd;
import '../core/ui.dart' show mapOf, maps, numOf, str;

/// One ordered lunch (from /api/mobile/emails/lunch). Not [paid] = on hold, no receipt yet.
class Lunch {
  const Lunch({required this.date, required this.item, required this.price, required this.paid});
  Lunch.fromJson(Map<String, dynamic> j) : date = str(j['date']), item = str(j['item']), price = numOf(j['price']).toDouble(), paid = j['paid'] == true;
  final String date, item;
  final double price;
  final bool paid;
}

/// "January ordering is open": shown in red until that month is paid or ordering closes (the server decides).
class LunchReminder {
  LunchReminder.fromJson(Map<String, dynamic> j)
      : subject = str(j['subject']), monthName = str(j['monthName']), deadline = str(j['deadline']), deadlineTime = str(j['deadlineTime']), held = j['held'] == true;
  final String subject, monthName, deadline, deadlineTime;
  final bool held;
  String get title => [held ? 'Pay for' : 'Order', monthName, 'hot lunch'].where((x) => x.isNotEmpty).join(' ');
}

class LunchData {
  LunchData.fromJson(Object? json)
      : entries = [for (final x in maps(mapOf(json)['entries'])) Lunch.fromJson(x)],
        reminders = [for (final x in maps(mapOf(json)['reminders'])) LunchReminder.fromJson(x)],
        unreadable = maps(mapOf(json)['unreadable']).length,
        href = str(mapOf(json)['href']);
  final List<Lunch> entries;
  final List<LunchReminder> reminders;
  final int unreadable;
  /// The web month schedule (Aad → Lunch).
  final String href;

  List<Lunch> on(String date) => [for (final e in entries) if (e.date == date) e];
}

DateTime _plus(DateTime d, int days, [int hour = 0]) => DateTime(d.year, d.month, d.day + days, hour);

/// The day whose lunch to show: today until 4 PM, then the next day; weekends move on to Monday (as on the web).
DateTime lunchDay(DateTime now) {
  var d = _plus(now, now.hour >= 16 ? 1 : 0);
  while (d.weekday > DateTime.friday) {
    d = _plus(d, 1);
  }
  return d;
}

String lunchText(List<Lunch> list) => list.isEmpty
    ? 'None ordered'
    : list.map((e) => '${e.item} · ${NumberFormat.simpleCurrency(name: 'USD').format(e.price)}${e.paid ? '' : ' (on hold, no receipt)'}').join(', ');

class LunchAlert {
  const LunchAlert(this.id, this.at, this.title, this.body);
  final int id;
  final DateTime at;
  final String title, body;
}

/// Alerts still to come, soonest first: 4 PM the day before and 6 AM the same day (phone time), for every weekday of a
/// week that has a lunch ordered. A day without one says so; weeks with no lunch at all (holidays) stay quiet.
List<LunchAlert> lunchAlerts(List<Lunch> entries, DateTime now, {int max = 40}) {
  final days = <String>{};
  for (final e in entries) {
    final d = DateTime.tryParse(e.date);
    if (d == null) continue;
    days.add(e.date);
    for (var i = 0; i < 5; i++) {
      days.add(ymd(_plus(d, i + 1 - d.weekday)));
    }
  }
  final out = <LunchAlert>[];
  for (final day in days) {
    final d = DateTime.parse(day), body = lunchText([for (final e in entries) if (e.date == day) e]);
    final id = (d.year * 10000 + d.month * 100 + d.day) * 10;
    out.add(LunchAlert(id, _plus(d, -1, 16), 'Hot lunch tomorrow', body));
    out.add(LunchAlert(id + 1, _plus(d, 0, 6), 'Hot lunch today', body));
  }
  out.removeWhere((a) => !a.at.isAfter(now));
  out.sort((a, b) => a.at.compareTo(b.at));
  return out.take(max).toList();
}
