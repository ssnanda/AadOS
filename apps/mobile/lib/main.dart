import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:workmanager/workmanager.dart';

import 'app.dart';
import 'core/session.dart';
import 'sideloop/sideloop_background.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final session = Session();
  runApp(AadOSApp(session: session));
  session.restore();
  unawaited(_startBackground());
}

/// Sideloop's hourly renewal check (scheduled only while a Sideloop login is saved). Never blocks startup.
Future<void> _startBackground() async {
  if (!Platform.isIOS && !Platform.isAndroid) return;
  try {
    await Workmanager().initialize(aadosBackgroundDispatcher);
    await SideloopBackground.instance.schedule();
  } catch (_) {/* background refresh unavailable; the Sideloop screen still works */}
}
