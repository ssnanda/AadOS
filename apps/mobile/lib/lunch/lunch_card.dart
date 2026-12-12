import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../calendar/calendar_api.dart' show ymd;
import '../core/theme.dart';
import 'lunch.dart';

/// Dashboard: red "time to order" reminders, then the hot lunch for today (from 4 PM: the next day). Same as the web.
class LunchCard extends StatelessWidget {
  const LunchCard({super.key, required this.data, required this.alertsOn, required this.onMonth, required this.onReminder});
  final LunchData data;
  final bool alertsOn;
  final VoidCallback onMonth;
  final void Function(LunchReminder) onReminder;

  static int _days(DateTime from, DateTime to) => DateTime.utc(to.year, to.month, to.day).difference(DateTime.utc(from.year, from.month, from.day)).inDays;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme, now = DateTime.now(), date = lunchDay(now), n = _days(now, date);
    final list = data.on(ymd(date));
    final next = list.isEmpty ? data.entries.where((e) => e.date.compareTo(ymd(date)) > 0).firstOrNull : null;
    final shown = [...list, if (next != null) ...data.on(next.date)];
    final color = shown.any((e) => !e.paid) ? AppColors.action : AppColors.follow;
    String pretty(String d) => DateFormat('EEE, MMM d').format(DateTime.parse(d));
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final r in data.reminders)
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          child: Material(
            color: const Color(0xFFD92D2D),
            borderRadius: BorderRadius.circular(12),
            child: ListTile(
              onTap: () => onReminder(r),
              leading: const Icon(Icons.restaurant, color: Colors.white),
              title: Text(r.title, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 15)),
              subtitle: Text(
                [
                  r.deadline.isEmpty ? 'Deadline in the email' : 'Closes ${pretty(r.deadline)}${r.deadlineTime.isEmpty ? '' : ', ${r.deadlineTime}'}',
                  if (r.held) 'order is only on hold',
                ].join(' · '),
                style: const TextStyle(color: Colors.white),
              ),
              trailing: r.deadline.isEmpty
                  ? null
                  : Text(
                      switch (_days(now, DateTime.parse(r.deadline))) { <= 0 => 'Last day', 1 => '1 day left', final d => '$d days left' },
                      style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800, fontSize: 12),
                    ),
            ),
          ),
        ),
      if (shown.isNotEmpty || data.unreadable > 0)
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
          child: Material(
            color: color.withValues(alpha: 0.08),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: color.withValues(alpha: 0.35))),
            child: ListTile(
              onTap: onMonth,
              leading: Icon(Icons.lunch_dining_outlined, color: color),
              title: Text('Hot lunch ${n == 0 ? 'today' : n == 1 ? 'tomorrow' : DateFormat('EEE, MMM d').format(date)}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
              subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(lunchText(list), style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: cs.onSurface)),
                if (next != null) Text('Next · ${pretty(next.date)}: ${lunchText(data.on(next.date))}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                if (data.unreadable > 0) Text("${data.unreadable} order email${data.unreadable == 1 ? '' : 's'} couldn't be read", style: const TextStyle(fontSize: 12, color: AppColors.danger)),
                if (!alertsOn) const Text('Alerts are off: iOS Settings › AadOS › Notifications', style: TextStyle(fontSize: 12, color: AppColors.danger)),
              ]),
              trailing: const Icon(Icons.chevron_right),
            ),
          ),
        ),
    ]);
  }
}
