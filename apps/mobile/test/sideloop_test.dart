import 'package:flutter_test/flutter_test.dart';
import 'package:aados_mobile/sideloop/sideloop_api.dart';
import 'package:aados_mobile/sideloop/sideloop_screen.dart';

void main() {
  test('iPhone named S is the default Sideloop device', () {
    final devices = [
      SideloopDevice('other', 'Other iPhone', true),
      SideloopDevice('s-phone', 'S', false),
    ];
    expect(sideloopPreferredDevice(devices, null), 's-phone');
    expect(sideloopPreferredDevice(devices, 'other'), 's-phone');
  });

  test('Sideloop URL accepts LAN and private VPN endpoints', () {
    expect(SideloopApi.validateServer('http://100.106.150.135:38080').host,
        '100.106.150.135');
    expect(
        SideloopApi.validateServer('https://sideloader.example.com').scheme,
        'https');
    for (final invalid in [
      'ftp://example.com',
      'http://u:password@example.com',
      'https://example.com/path',
      'https://example.com/?token=secret',
    ]) {
      expect(
          () => SideloopApi.validateServer(invalid), throwsFormatException);
    }
  });

  test('inventory matches device-specific signed bundle IDs', () {
    final row = SideloopPhoneApp('com.example.app.ABC1234567', '2.3');
    expect(row.matches('com.example.app'), isTrue);
    expect(row.matches('com.example.other'), isFalse);
    expect(
        SideloopPhoneApp('com.example.app.suffix', '2.3')
            .matches('com.example.app'),
        isFalse);
  });

  test('snapshot does not infer reachable devices or signing status', () {
    final snapshot = SideloopState.fromJson({
      'now': 1770000000,
      'registered': [
        {
          'udid': 'UDID',
          'name': 'iPhone',
          'live': {'reachable': false}
        }
      ],
      'signing_guard': {
        'blocked': true,
        'message': 'Apple verification failed'
      },
      'apps': [
        {
          'id': 'com.example.app',
          'bundle_id': 'com.example.app',
          'name': 'Example',
          'version': '1.3',
          'targets': [
            {
              'udid': 'UDID',
              'signature': {'expiry': 1770000000 + 7200},
              'installation': {'state': 'installed'},
            }
          ]
        }
      ],
    });
    expect(snapshot.blocked, isTrue);
    expect(snapshot.devices.single.reachable, isFalse);
    expect(snapshot.apps.single.targetFor('udid')?.remaining(snapshot.now),
        '2 h 0 m left');
    expect(snapshot.apps.single.targetFor('missing'), isNull);
  });

  test(
      'latest source comparison supports dotted versions and same-version reinstall',
      () {
    expect(sideloopNewerVersion('1.10', '1.9'), isTrue);
    expect(sideloopNewerVersion('1.2.0', '1.2'), isFalse);
    expect(sideloopNewerVersion('1.2', '2.0'), isFalse);
    final candidates = [
      const SideloopSourceApp('old', 'repo', 'com.example.app', '1.0', '1'),
      const SideloopSourceApp('new', 'repo', 'com.example.app', '1.5', '3'),
      const SideloopSourceApp('other', 'repo', 'com.unrelated.app', '9', '1'),
    ];
    expect(
        sideloopLatestSource(candidates, 'com.example.app')?.sourceId, 'new');
    expect(sideloopLatestSource(candidates, 'com.unlisted.app'), isNull);
    // Same version is still eligible as a Reinstall latest source.
    expect(
        sideloopLatestSource([
          const SideloopSourceApp(
              'same', 'repo', 'com.example.app', '1.0', '1')
        ], 'com.example.app')
            ?.sourceId,
        'same');
  });

  test('Apple challenge is represented separately from signed job completion',
      () {
    final job = SideloopJob.fromJson({
      'id': 'abc',
      'title': 'Sign App',
      'running': true,
      'stage': 'signin',
      'needs_input': true,
      'accepts_input': true,
      'verification_delivery': 'reported_sent',
      'verification_seconds_remaining': 43,
    });
    expect(job.needsInput, isTrue);
    expect(job.acceptsInput, isTrue);
    expect(job.delivery, 'reported_sent');
    expect(job.rc, isNull);
  });
}
