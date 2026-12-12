import 'dart:io';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:timezone/timezone.dart' as tz;

import 'lunch.dart';

/// Hot lunch alerts at 4 PM (next day) and 6 AM (same day), scheduled on the iPhone itself so they arrive with the app
/// closed and no push service. Rescheduled from fresh data whenever the Dashboard loads or the app comes back.
class LunchAlerts {
  LunchAlerts._();
  static const _payload = 'aados.lunch';
  static final _plugin = FlutterLocalNotificationsPlugin();
  static Future<void> _last = Future.value();

  /// Replaces every scheduled lunch alert. Returns false when alerts are turned off for AadOS in iOS Settings.
  static Future<bool> update(List<Lunch> entries) => _queue(() => _update(entries));

  /// Signed out: nothing more to announce on this phone.
  static Future<void> clear() => _queue(_clear);

  // One change at a time, so two refreshes can't interleave their cancel and schedule steps.
  static Future<T> _queue<T>(Future<T> Function() work) {
    final run = _last.then((_) => work());
    _last = run.then((_) {}, onError: (_) {});
    return run;
  }

  static Future<void> _clear() async {
    if (!Platform.isIOS) return;
    for (final p in await _plugin.pendingNotificationRequests()) {
      if (p.payload == _payload) await _plugin.cancel(id: p.id);
    }
  }

  static Future<bool> _update(List<Lunch> entries) async {
    if (!Platform.isIOS) return true;
    await _plugin.initialize(settings: const InitializationSettings(
      iOS: DarwinInitializationSettings(requestAlertPermission: false, requestBadgePermission: false, requestSoundPermission: false),
    ));
    final alerts = lunchAlerts(entries, DateTime.now());
    await _clear();
    if (alerts.isEmpty) return true;
    final ios = _plugin.resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>();
    await ios?.requestPermissions(alert: true, badge: true, sound: true);
    for (final a in alerts) {
      await _plugin.zonedSchedule(
        id: a.id,
        title: a.title,
        body: a.body,
        payload: _payload,
        // The exact instant of 6 AM / 4 PM phone time on that date (daylight saving already applied).
        scheduledDate: tz.TZDateTime.from(a.at, tz.UTC),
        notificationDetails: const NotificationDetails(iOS: DarwinNotificationDetails(presentAlert: true, presentBanner: true, presentList: true, presentSound: true)),
        androidScheduleMode: AndroidScheduleMode.inexactAllowWhileIdle,
      );
    }
    return (await ios?.checkPermissions())?.isAlertEnabled ?? true;
  }
}
