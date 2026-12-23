import 'dart:io';

import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:workmanager/workmanager.dart';

import 'sideloop_api.dart';

/// iOS BGAppRefresh identifier, listed in ios/Runner/Info.plist (BGTaskSchedulerPermittedIdentifiers) and registered
/// in AppDelegate.swift. iOS decides when it actually runs.
const sideloopBackgroundJob = 'com.aadnanda.aados.sideloop-refresh';
const _notifiedKey = 'aados.sideloop.notified.v1';
const _lastCheckKey = 'aados.sideloop.background.result.v1';
const _expiryNotifiedKey = 'aados.sideloop.expiry-notified.v1';

/// Workmanager's background entry point (a separate Dart isolate). Sideloop is AadOS's only background task.
@pragma('vm:entry-point')
void aadosBackgroundDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    if (task == sideloopBackgroundJob || task == Workmanager.iOSBackgroundTask) return SideloopBackground.instance.run();
    return true;
  });
}

/// Background "phone is here" check: signs in with the saved Sideloop
/// login, asks the server to renew due apps and install source updates, and
/// alerts only when a renewal or update failed or signing is paused.
class SideloopBackground {
  SideloopBackground._();
  static final SideloopBackground instance = SideloopBackground._();
  static const _store = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );
  final _notifications = FlutterLocalNotificationsPlugin();
  bool _initialized = false;

  /// Register (or cancel) the periodic task to match the saved login.
  Future<void> schedule() async {
    if (!Platform.isIOS && !Platform.isAndroid) return;
    final api = SideloopApi();
    try {
      if (await api.savedCredentials() == null) {
        await Workmanager().cancelByUniqueName(sideloopBackgroundJob);
        return;
      }
      await Workmanager().registerPeriodicTask(
        sideloopBackgroundJob,
        sideloopBackgroundJob,
        frequency: const Duration(hours: 1),
        constraints: Constraints(networkType: NetworkType.connected),
      );
    } finally {
      api.close();
    }
  }

  Future<void> cancel() async {
    if (!Platform.isIOS && !Platform.isAndroid) return;
    await Workmanager().cancelByUniqueName(sideloopBackgroundJob);
  }

  /// Ask for alert permission while the app is in the foreground.
  Future<void> requestPermission() async {
    await _init();
    if (Platform.isIOS) {
      await _notifications.resolvePlatformSpecificImplementation<
          IOSFlutterLocalNotificationsPlugin>()
          ?.requestPermissions(alert: true, badge: false, sound: true);
    } else if (Platform.isAndroid) {
      await _notifications.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
    }
  }

  /// Background entry point. Returns false only on an unexpected error.
  Future<bool> run() async {
    final api = SideloopApi();
    try {
      final saved = await api.savedCredentials();
      if (saved == null) return true;
      await api.login(saved.url, saved.user, saved.password);
      final state = await api.state();
      final device =
          sideloopPreferredDevice(state.devices, await api.savedDevice());
      final status = await api.autoRun(device);
      await reportFailures(status, state);
      await reportExpiring(state, device);
      await _store.write(key: _lastCheckKey,
          value: '${DateTime.now().toIso8601String()} ok');
      return true;
    } on SideloopException catch (e) {
      // Off the Mac's network is normal; never alert for "unreachable".
      await _store.write(key: _lastCheckKey,
          value: '${DateTime.now().toIso8601String()} $e');
      return true;
    } catch (e) {
      await _store.write(key: _lastCheckKey,
          value: '${DateTime.now().toIso8601String()} error');
      return false;
    } finally {
      api.close();
    }
  }

  /// Notify once per failure: a failed last run, failed updates, or a
  /// signing pause after a failed Apple attempt.
  Future<void> reportFailures(
      SideloopAutoStatus status, SideloopState state) async {
    String? title, body, key;
    if (state.blocked) {
      title = 'Sideloop signing is paused';
      body = state.blockedReason.isEmpty
          ? 'A signing attempt failed. Open Sideloop to review and resume.'
          : state.blockedReason;
      key = 'blocked:${state.blockedReason}';
    } else if (status.lastRunFailed) {
      final failed = status.failedUpdates;
      title = failed.isNotEmpty
          ? 'Sideloop update failed' : 'Sideloop renewal failed';
      body = failed.isNotEmpty ? failed.join('\n') : status.lastMessage;
      key = 'run:${status.lastRun}';
    }
    if (key == null) {
      await _store.delete(key: _notifiedKey);
      return;
    }
    if (await _store.read(key: _notifiedKey) == key) return;
    await _init();
    await _notifications.show(
      id: 0x51de10ad,
      title: title,
      body: body,
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails(
          'aados_sideloop', 'Sideloop renewals',
          channelDescription: 'Failed automatic app renewals or updates.',
          importance: Importance.high, priority: Priority.high,
        ),
        iOS: DarwinNotificationDetails(
          presentAlert: true, presentBanner: true,
          presentList: true, presentSound: true,
        ),
      ),
    );
    await _store.write(key: _notifiedKey, value: key);
  }

  /// One alert per signing when an app has under a day left, so a phone that
  /// keeps missing the Sideloop network is noticed before the app stops opening.
  Future<void> reportExpiring(SideloopState state, String device) async {
    final soon = <String>[];
    final keys = <String>[];
    for (final app in state.apps) {
      final left = app.targetFor(device)?.secondsLeft(state.now);
      if (left == null || left > 86400) continue;
      soon.add('${app.name.isEmpty ? app.bundleId : app.name}: '
          '${app.targetFor(device)!.remaining(state.now)}');
      keys.add('${app.id}@${app.targetFor(device)!.expiry}');
    }
    if (soon.isEmpty) {
      await _store.delete(key: _expiryNotifiedKey);
      return;
    }
    keys.sort();
    final key = keys.join(',');
    if (await _store.read(key: _expiryNotifiedKey) == key) return;
    await _init();
    await _notifications.show(
      id: 0x51de10ae,
      title: 'Sideloop: sign again soon',
      body: '${soon.join('\n')}\nOpen Sideloop on the Mac\'s network and tap Renew now.',
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails(
          'aados_sideloop', 'Sideloop renewals',
          channelDescription: 'Failed automatic app renewals or updates.',
          importance: Importance.high, priority: Priority.high,
        ),
        iOS: DarwinNotificationDetails(
          presentAlert: true, presentBanner: true,
          presentList: true, presentSound: true,
        ),
      ),
    );
    await _store.write(key: _expiryNotifiedKey, value: key);
  }

  Future<void> _init() async {
    if (_initialized) return;
    await _notifications.initialize(settings: const InitializationSettings(
      android: AndroidInitializationSettings('@mipmap/ic_launcher'),
      iOS: DarwinInitializationSettings(
        requestAlertPermission: false,
        requestBadgePermission: false,
        requestSoundPermission: false,
      ),
    ));
    _initialized = true;
  }
}
