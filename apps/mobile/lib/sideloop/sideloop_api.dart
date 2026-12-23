import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Private client for your self-hosted Sideloop server (moved here from TapTether, 2026-12-05). Apple credentials,
/// provisioning material, pairing records and any VPN credentials stay on the Sideloop server; this phone keeps only
/// the server address and login, in the Keychain.
class SideloopApi {
  SideloopApi({FlutterSecureStorage? storage}) : _storage = storage ?? _backgroundReadable;
  static const _serverKey = 'aados.sideloop.server.v1';
  static const _userKey = 'aados.sideloop.username.v1';
  static const _passwordKey = 'aados.sideloop.password.v1';
  static const _deviceKey = 'aados.sideloop.device.v1';
  // Background refresh runs while the phone may be locked, so the login is readable after the first unlock.
  static const _backgroundReadable = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );
  final FlutterSecureStorage _storage;
  final HttpClient _client = HttpClient()
    ..connectionTimeout = const Duration(seconds: 12);
  Uri? _server;
  String _cookie = '';

  static Uri validateServer(String value) {
    final uri = Uri.tryParse(value.trim());
    if (uri == null ||
        (uri.scheme != 'http' && uri.scheme != 'https') ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment ||
        (uri.path.isNotEmpty && uri.path != '/')) {
      throw const FormatException('Enter a valid Sideloop server address.');
    }
    // On the iPhone, loopback is the phone itself, never the Sideloop host.
    final host = uri.host.toLowerCase();
    if (host == 'localhost' ||
        host.startsWith('127.') ||
        host == '::1' ||
        host == '[::1]' ||
        host == '0.0.0.0') {
      throw const FormatException(
          "Use the Sideloop computer's LAN or VPN IP address, not localhost.");
    }
    return uri.replace(path: '/');
  }

  Future<SideloopCredentials?> savedCredentials() async {
    final url = await _storage.read(key: _serverKey);
    final username = await _storage.read(key: _userKey);
    final password = await _storage.read(key: _passwordKey);
    if (url == null ||
        username == null ||
        password == null ||
        url.isEmpty ||
        username.isEmpty ||
        password.isEmpty) {
      return null;
    }
    return SideloopCredentials(url, username, password);
  }

  Future<void> login(String server, String user, String password,
      {bool remember = true}) async {
    _server = validateServer(server);
    _cookie = '';
    // Sideloop compares usernames exactly; iOS suggestions append a space.
    final username = user.trim();
    try {
      await _request('POST', '/api/auth/login',
          body: {'username': username, 'password': password});
      final auth = await _request('GET', '/api/auth');
      if (auth['logged_in'] != true) {
        throw const SideloopException('Sideloop did not accept the login.');
      }
      if (remember) {
        await _storage.write(key: _serverKey, value: _server.toString());
        await _storage.write(key: _userKey, value: username);
        await _storage.write(key: _passwordKey, value: password);
      } else {
        await clearCredentials();
      }
    } catch (_) {
      _cookie = '';
      rethrow;
    }
  }

  Future<void> clearCredentials() async {
    await _storage.delete(key: _serverKey);
    await _storage.delete(key: _userKey);
    await _storage.delete(key: _passwordKey);
    await _storage.delete(key: _deviceKey);
  }

  /// The iPhone chosen on the Sideloop screen; background checks use it.
  Future<String?> savedDevice() => _storage.read(key: _deviceKey);
  Future<void> saveDevice(String udid) async {
    if (udid.isNotEmpty) await _storage.write(key: _deviceKey, value: udid);
  }

  /// Tell Sideloop this phone is on its network: renew what is due and
  /// check saved sources for newer versions now. Returns watcher status.
  Future<SideloopAutoStatus> autoRun(String device) async =>
      SideloopAutoStatus.fromJson(
          await _request('POST', '/api/auto/run', body: {'device': device}));

  Future<SideloopAutoStatus> autoStatus() async =>
      SideloopAutoStatus.fromJson(await _request('GET', '/api/auto'));

  Future<void> disconnect() async {
    _server = null;
    _cookie = '';
    await clearCredentials();
  }

  Future<SideloopState> state() async =>
      SideloopState.fromJson(await _request('GET', '/api/state'));

  Future<List<SideloopPhoneApp>> inventory(String udid) async {
    final path =
        Uri(path: '/api/device/apps', queryParameters: {'device': udid})
            .toString();
    final data =
        await _request('GET', path, timeout: const Duration(seconds: 120));
    return (data['apps'] as List? ?? const [])
        .whereType<Map>()
        .map((item) => SideloopPhoneApp.fromJson(_asMap(item)))
        .toList();
  }

  Future<List<SideloopSourceApp>> sources() async {
    final data = await _request('GET', '/api/sources',
        timeout: const Duration(seconds: 90));
    final result = <SideloopSourceApp>[];
    for (final entry in data['sources'] as List? ?? const []) {
      if (entry is! Map) continue;
      final source = _asMap(entry);
      for (final raw in source['apps'] as List? ?? const []) {
        if (raw is! Map) continue;
        final item = _asMap(raw);
        final bundle = _text(item['bundleIdentifier']);
        if (bundle.isEmpty) continue;
        result.add(SideloopSourceApp(
            _text(source['id']),
            _text(source['name']),
            bundle,
            _text(item['version']),
            _text(item['buildVersion'])));
      }
    }
    return result;
  }

  Future<String> reinstallLatest(
      SideloopSourceApp source, String device) async {
    // Download only: user separately confirms the signing attempt. The server
    // checks the phone inventory and rejects a different IPA bundle identifier.
    final result = await _request('POST', '/api/sources/install',
        body: {
          'source': source.sourceId,
          'bundleIdentifier': source.bundleId,
          'device': device,
          'reinstall_latest': true,
          'install_now': false,
        },
        timeout: const Duration(minutes: 5));
    final app = _text(result['app_id']);
    if (app.isEmpty) {
      throw const SideloopException('Sideloop did not import the IPA.');
    }
    return app;
  }

  Future<String> reSign(String device, String app) async {
    final result = await _request('POST', '/api/refresh', body: {
      'device': device,
      'app': app,
      'force': true,
    });
    final id = _text(result['job']);
    if (id.isEmpty) {
      throw const SideloopException('No signing job was created.');
    }
    return id;
  }

  Future<SideloopJob?> currentJob() async {
    final result = await _request('GET', '/api/job');
    final value = result['job'];
    return value is Map ? SideloopJob.fromJson(_asMap(value)) : null;
  }

  Future<void> sendCode(String code) async {
    if (!RegExp(r'^[0-9]{6}$').hasMatch(code)) {
      throw const FormatException('Enter exactly six digits.');
    }
    await _request('POST', '/api/job/input', body: {'text': code});
  }

  Future<void> cancelJob() async {
    await _request('POST', '/api/job/cancel', body: {});
  }

  Future<Map<String, dynamic>> _request(String method, String path,
      {Map<String, Object?>? body,
      Duration timeout = const Duration(seconds: 25)}) async {
    final server = _server;
    if (server == null) {
      throw const SideloopException('Connect to Sideloop first.');
    }
    try {
      final request =
          await _client.openUrl(method, server.resolve(path)).timeout(timeout);
      request.followRedirects =
          false; // Never forward an authenticated request off-server.
      request.headers.set('X-Requested-With', 'sideloop');
      request.headers.set(HttpHeaders.acceptHeader, 'application/json');
      if (_cookie.isNotEmpty) {
        request.headers.set(HttpHeaders.cookieHeader, _cookie);
      }
      if (body != null) {
        // Send a fixed Content-Length. Without it dart:io uses chunked
        // transfer encoding, which Sideloop's server read as an empty body
        // (empty username/password -> "wrong password").
        final bytes = utf8.encode(jsonEncode(body));
        request.headers.contentType = ContentType.json;
        request.contentLength = bytes.length;
        request.add(bytes);
      }
      final response = await request.close().timeout(timeout);
      if (response.cookies.isNotEmpty) {
        _cookie = response.cookies
            .map((value) => "${value.name}=${value.value}")
            .join('; ');
      }
      final text = await utf8.decoder.bind(response).join().timeout(timeout);
      Map<String, dynamic> data;
      try {
        final value = jsonDecode(text);
        data = value is Map ? _asMap(value) : <String, dynamic>{};
      } on FormatException {
        throw const SideloopException('Invalid response from Sideloop.');
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        final message = _text(data['error']);
        throw SideloopException(message.isNotEmpty
            ? message
            : "Sideloop HTTP ${response.statusCode}");
      }
      return data;
    } on SideloopException {
      rethrow;
    } on TimeoutException {
      throw const SideloopException('Sideloop did not respond in time.');
    } on SocketException {
      throw const SideloopException(
          'Sideloop unreachable. Check Wi-Fi or the private VPN.');
    } on HandshakeException {
      throw const SideloopException(
          'Server TLS certificate could not be verified.');
    }
  }

  void close() => _client.close(force: true);
}

class SideloopCredentials {
  const SideloopCredentials(this.url, this.user, this.password);
  final String url;
  final String user;
  final String password;
}

class SideloopException implements Exception {
  const SideloopException(this.message);
  final String message;
  @override
  String toString() => message;
}

Map<String, dynamic> _asMap(Map source) =>
    source.map((key, value) => MapEntry(key.toString(), value));
String _text(Object? value) => value?.toString() ?? '';
int? _number(Object? value) =>
    value is num ? value.toInt() : int.tryParse(_text(value));
Map<String, dynamic> _child(Object? value) =>
    value is Map ? _asMap(value) : <String, dynamic>{};

class SideloopState {
  SideloopState(
      this.now, this.devices, this.apps, this.blocked, this.blockedReason);
  final int now;
  final List<SideloopDevice> devices;
  final List<SideloopApp> apps;
  final bool blocked;
  final String blockedReason;
  factory SideloopState.fromJson(Map<String, dynamic> json) {
    final guard = _child(json['signing_guard']);
    return SideloopState(
      _number(json['now']) ?? DateTime.now().millisecondsSinceEpoch ~/ 1000,
      (json['registered'] as List? ?? const [])
          .whereType<Map>()
          .map((item) => SideloopDevice.fromJson(_asMap(item)))
          .toList(),
      (json['apps'] as List? ?? const [])
          .whereType<Map>()
          .map((item) => SideloopApp.fromJson(_asMap(item)))
          .toList(),
      guard['blocked'] == true,
      _text(guard['message']),
    );
  }
}

/// Prefer the iPhone named "S". Otherwise retain a valid saved selection,
/// then fall back to the first reachable device and finally the first device.
String sideloopPreferredDevice(
    List<SideloopDevice> devices, String? saved) {
  for (final device in devices) {
    if (device.name.trim() == 'S') return device.udid;
  }
  if (saved != null && devices.any((d) => d.udid == saved)) return saved;
  for (final device in devices) {
    if (device.reachable) return device.udid;
  }
  return devices.isEmpty ? '' : devices.first.udid;
}

class SideloopDevice {
  SideloopDevice(this.udid, this.name, this.reachable, [this.problem]);
  final String udid;
  final String name;
  final bool reachable;

  /// Server-written explanation when Sideloop cannot reach this iPhone.
  final SideloopProblem? problem;
  factory SideloopDevice.fromJson(Map<String, dynamic> json) {
    final live = _child(json['live']);
    final udid = _text(json['udid']);
    final problem = json['problem'];
    return SideloopDevice(
        udid,
        _text(json['name']).isEmpty ? udid : _text(json['name']),
        live['reachable'] == true,
        problem is Map ? SideloopProblem.fromJson(_asMap(problem)) : null);
  }
}

/// ERROR/WARNING with the cause and numbered fix steps (from the server).
class SideloopProblem {
  const SideloopProblem(this.isError, this.title, this.steps);
  final bool isError;
  final String title;
  final List<String> steps;
  factory SideloopProblem.fromJson(Map<String, dynamic> json) =>
      SideloopProblem(_text(json['level']) == 'error', _text(json['title']),
          (json['steps'] as List? ?? const []).map(_text).toList());
}

class SideloopApp {
  SideloopApp(this.id, this.bundleId, this.name, this.version, this.targets);
  final String id;
  final String bundleId;
  final String name;
  final String version;
  final List<SideloopTarget> targets;
  factory SideloopApp.fromJson(Map<String, dynamic> json) => SideloopApp(
        _text(json['id']),
        _text(json['bundle_id']),
        _text(json['name']),
        _text(json['version']),
        (json['targets'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => SideloopTarget.fromJson(_asMap(item)))
            .toList(),
      );
  SideloopTarget? targetFor(String udid) {
    for (final target in targets) {
      if (target.udid.toLowerCase() == udid.toLowerCase()) return target;
    }
    return null;
  }
}

class SideloopTarget {
  SideloopTarget(this.udid, this.expiry, this.installation);
  final String udid;
  final int? expiry;
  final String installation;
  factory SideloopTarget.fromJson(Map<String, dynamic> json) {
    return SideloopTarget(
        _text(json['udid']),
        _number(_child(json['signature'])['expiry']),
        _text(_child(json['installation'])['state']));
  }
  /// Seconds of signing left, or null when Sideloop has no expiry.
  int? secondsLeft(int now) => expiry == null ? null : expiry! - now;

  String remaining(int now) {
    final seconds = expiry == null ? null : expiry! - now;
    if (seconds == null) return 'Signing expiry unavailable';
    if (seconds <= 0) return 'Signing expired';
    final days = seconds ~/ 86400;
    final hours = (seconds % 86400) ~/ 3600;
    final minutes = (seconds % 3600) ~/ 60;
    if (days > 0) return '$days d $hours h left';
    if (hours > 0) return '$hours h $minutes m left';
    return '$minutes m left';
  }
}

class SideloopPhoneApp {
  SideloopPhoneApp(this.bundleId, this.version);
  final String bundleId;
  final String version;
  factory SideloopPhoneApp.fromJson(Map<String, dynamic> json) =>
      SideloopPhoneApp(_text(json['bundle_id']), _text(json['version']));
  bool matches(String source) {
    if (bundleId == source) return true;
    if (!bundleId.startsWith('$source.')) return false;
    final tail = bundleId.substring(source.length + 1);
    return RegExp(r'^[A-Z0-9]{10}$').hasMatch(tail);
  }
}

class SideloopSourceApp {
  const SideloopSourceApp(
      this.sourceId, this.sourceName, this.bundleId, this.version, this.build);
  final String sourceId;
  final String sourceName;
  final String bundleId;
  final String version;
  final String build;
}

class SideloopJob {
  SideloopJob(
      this.id,
      this.title,
      this.running,
      this.rc,
      this.stage,
      this.fraction,
      this.needsInput,
      this.acceptsInput,
      this.delivery,
      this.secondsLeft,
      this.last);
  final String id;
  final String title;
  final bool running;
  final int? rc;
  final String stage;
  final double? fraction;
  final bool needsInput;
  final bool acceptsInput;
  final String delivery;
  final int? secondsLeft;
  final String last;
  factory SideloopJob.fromJson(Map<String, dynamic> json) => SideloopJob(
        _text(json['id']),
        _text(json['title']),
        json['running'] == true,
        _number(json['rc']),
        _text(json['stage']),
        json['fraction'] is num ? (json['fraction'] as num).toDouble() : null,
        json['needs_input'] == true,
        json['accepts_input'] == true,
        _text(json['verification_delivery']),
        _number(json['verification_seconds_remaining']),
        _text(json['last']),
      );
}

/// Server-side automatic renewal/update status (GET/POST /api/auto).
class SideloopAutoStatus {
  SideloopAutoStatus(this.paused, this.running, this.lastRun, this.lastRc,
      this.lastMessage, this.lastUpdates,
      [this.nextRun, this.due = const [], this.renewBelowDays]);
  final String paused;
  final bool running;
  final int? lastRun;
  final int? lastRc;
  final String lastMessage;
  final List<String> lastUpdates;

  /// When the server's watcher next checks for due renewals (epoch seconds).
  final int? nextRun;

  /// Apps inside the server's renewal window (soonest first).
  final List<SideloopDue> due;
  final int? renewBelowDays;

  factory SideloopAutoStatus.fromJson(Map<String, dynamic> json) =>
      SideloopAutoStatus(
        _text(json['paused']),
        json['running'] == true,
        _number(json['last_run']),
        _number(json['last_rc']),
        _text(json['last_message']),
        (json['last_updates'] as List? ?? const []).map(_text).toList(),
        _number(json['next_run']),
        (json['due'] as List? ?? const [])
            .whereType<Map>()
            .map((item) => SideloopDue.fromJson(_asMap(item)))
            .toList(),
        _number(json['renew_below_days']),
      );

  /// Update results that did not install ("bundle version: reason").
  List<String> get failedUpdates =>
      lastUpdates.where((line) => !line.endsWith(': installed')).toList();

  bool get lastRunFailed =>
      lastRun != null && ((lastRc ?? 0) != 0 || failedUpdates.isNotEmpty);
}

/// One app/device pair the server will renew (GET /api/auto → due).
class SideloopDue {
  const SideloopDue(this.app, this.device, this.expiry);
  final String app;
  final String device;
  final int? expiry;
  factory SideloopDue.fromJson(Map<String, dynamic> json) => SideloopDue(
      _text(json['app']), _text(json['device']), _number(json['expiry']));
}
