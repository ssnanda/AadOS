import 'dart:async';
import 'package:flutter/material.dart';
import 'lockdown_probe_screen.dart';
import 'sideloop_api.dart';
import 'sideloop_background.dart';

/// ☰ → Sideloop: re-sign and update the apps your self-hosted Sideloop server manages on this iPhone (moved here
/// from TapTether). The Sideloop server stays independent; this is an API client only.
class SideloopScreen extends StatefulWidget {
  const SideloopScreen({super.key});
  @override
  State<SideloopScreen> createState() => _SideloopScreenState();
}

class _SideloopScreenState extends State<SideloopScreen>
    with WidgetsBindingObserver {
  final _api = SideloopApi();
  final _server = TextEditingController();
  final _user = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  bool _initializing = true, _busy = false, _connected = false;
  bool _remember = true, _sendingCode = false, _polling = false;
  String _deviceId = '', _error = '', _message = '', _scanError = '';
  String _sourcesError = '', _activeApp = '', _updatingBundle = '';
  final Set<String> _automaticUpdatesAttempted = {};
  SideloopState? _state;
  List<SideloopPhoneApp>? _inventory;
  List<SideloopSourceApp> _sources = [];
  SideloopJob? _job;
  SideloopAutoStatus? _auto;
  _Action? _pending;
  Timer? _timer, _autoTimer;
  int _pollErrors = 0;
  bool _renewing = false;

  SideloopDevice? get _device {
    final devices = _state?.devices ?? const <SideloopDevice>[];
    for (final device in devices) {
      if (device.udid == _deviceId) return device;
    }
    return devices.isEmpty ? null : devices.first;
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_restore());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _connected) unawaited(_refresh());
  }

  Future<void> _restore() async {
    try {
      final saved = await _api.savedCredentials();
      if (saved != null) {
        _deviceId = await _api.savedDevice() ?? '';
        _server.text = saved.url;
        _user.text = saved.user;
        _password.text = saved.password;
        await _connect();
      }
    } catch (e) {
      if (mounted) setState(() => _error = 'Saved login unavailable: $e');
    } finally {
      if (mounted) setState(() => _initializing = false);
    }
  }

  Future<void> _connect() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = '';
    });
    try {
      await _api.login(_server.text, _user.text, _password.text,
          remember: _remember);
      if (!mounted) return;
      setState(() => _connected = true);
      await _load();
      unawaited(SideloopBackground.instance.schedule());
      unawaited(
          SideloopBackground.instance.requestPermission().catchError((_) {}));
    } catch (e) {
      if (mounted) {
        setState(() {
          _connected = false;
          _error = 'Cannot connect: $e';
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _load() async {
    final state = await _api.state();
    if (!mounted) return;
    final choice = sideloopPreferredDevice(state.devices, _deviceId);
    if (choice.isNotEmpty) {
      unawaited(_api.saveDevice(choice));
    }
    setState(() {
      _state = state;
      _deviceId = choice;
      _scanError = '';
      _sourcesError = '';
      _inventory = null;
    });
    // The iPhone scan can take up to two minutes; run it beside the source
    // catalog and server status so a pending Apple code shows at once.
    final work = <Future<void>>[
      if (choice.isNotEmpty) _scan(choice),
      _loadSources(),
      _loadAuto(),
    ];
    final job = await _api.currentJob();
    if (!mounted) return;
    final running = job?.running == true;
    if (running) {
      setState(() {
        _job = job;
        _activeApp = job!.title;
      });
      _scheduleStatusCheck(job!.id, delay: Duration.zero);
    }
    await Future.wait(work);
    if (!running) unawaited(_startNextAutomaticUpdate());
  }

  Future<void> _scan(String udid) async {
    try {
      final result = await _api.inventory(udid);
      if (mounted && udid == _deviceId) setState(() => _inventory = result);
    } catch (e) {
      if (mounted && udid == _deviceId) {
        setState(() => _scanError = 'iPhone scan failed: $e');
      }
    }
  }

  Future<void> _loadSources() async {
    try {
      final catalog = await _api.sources();
      if (mounted) setState(() => _sources = catalog);
    } catch (e) {
      if (mounted) {
        setState(() {
          _sources = [];
          _sourcesError = 'Sources unavailable: $e';
        });
      }
    }
  }

  Future<void> _loadAuto() async {
    try {
      final status = await _api.autoStatus();
      if (!mounted) return;
      setState(() => _auto = status);
      if (status.running) _watchAuto();
    } catch (_) {
      // Older Sideloop servers have no /api/auto; the card stays hidden.
    }
  }

  /// Renew every app inside the server's window and install source updates
  /// now (the same check the hourly background task asks for).
  Future<void> _renewAll() async {
    if (_renewing || _deviceId.isEmpty) return;
    setState(() {
      _renewing = true;
      _error = '';
      _message = '';
    });
    try {
      final status = await _api.autoRun(_deviceId);
      if (!mounted) return;
      setState(() {
        _auto = status;
        _message = status.paused.isNotEmpty
            ? ''
            : 'Renewal check sent to Sideloop.';
        if (status.paused.isNotEmpty) {
          _error = 'Automatic renewal paused: ${status.paused}';
        }
      });
      _watchAuto();
    } catch (e) {
      if (mounted) setState(() => _error = 'Renew check not sent: $e');
    } finally {
      if (mounted) setState(() => _renewing = false);
    }
  }

  /// Follow the server's automatic job (it starts within ~5 s of a request)
  /// until it finishes, then rescan so new expiries and versions show.
  void _watchAuto([int ticks = 0]) {
    _autoTimer?.cancel();
    // 15 minutes at 5 s; a stuck job never polls forever.
    if (ticks > 180) return;
    _autoTimer = Timer(const Duration(seconds: 5), () async {
      if (!mounted || !_connected) return;
      try {
        final before = _auto;
        final status = await _api.autoStatus();
        if (!mounted) return;
        setState(() => _auto = status);
        final finished = !status.running &&
            status.lastRun != null &&
            status.lastRun != before?.lastRun;
        if (finished) {
          setState(() => _message = status.lastRunFailed
              ? ''
              : (status.lastMessage.isEmpty
                  ? 'Automatic renewal finished.'
                  : status.lastMessage));
          if (status.lastRunFailed) {
            setState(() => _error = [
                  if (status.lastMessage.isNotEmpty) status.lastMessage,
                  ...status.failedUpdates,
                ].join('\n'));
          }
          await _refresh();
          return;
        }
        // Idle with nothing new after ~30 s: the server had nothing to do.
        if (!status.running && ticks >= 6) return;
        _watchAuto(ticks + 1);
      } catch (_) {
        _watchAuto(ticks + 1);
      }
    });
  }

  Future<void> _refresh() async {
    if (!_connected || _busy) return;
    setState(() {
      _busy = true;
      _error = '';
    });
    try {
      await _load();
    } catch (e) {
      if (mounted) setState(() => _error = 'Refresh failed: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool _installed(SideloopApp app) =>
      _inventory?.any((row) => row.matches(app.bundleId)) == true;

  // When the iPhone scan failed, trust Sideloop's own install record; its
  // refresh script re-checks the phone before it signs.
  bool _onPhone(SideloopApp app) => _inventory == null
      ? app.targetFor(_deviceId)?.installation == 'installed'
      : _installed(app);

  bool _canSign(SideloopApp app) =>
      _device?.reachable == true &&
      _onPhone(app) &&
      app.targetFor(_deviceId) != null &&
      !_busy &&
      _job?.running != true &&
      _state?.blocked != true;

  List<SideloopApp> get _apps {
    final result = (_state?.apps ?? []).where((app) {
      final target = app.targetFor(_deviceId);
      if (target == null) return false;
      return _inventory == null
          ? target.installation == 'installed'
          : _installed(app);
    }).toList();
    // Soonest expiry first: that is the app that needs signing again.
    final now = _state?.now ?? 0;
    int left(SideloopApp app) =>
        app.targetFor(_deviceId)?.secondsLeft(now) ?? 1 << 40;
    result.sort((a, b) {
      final order = left(a).compareTo(left(b));
      return order != 0
          ? order
          : a.name.toLowerCase().compareTo(b.name.toLowerCase());
    });
    return result;
  }

  SideloopSourceApp? _availableUpdate(SideloopApp app) {
    final source = sideloopLatestSource(_sources, app.bundleId);
    final installedVersion = _inventory
        ?.where((item) => item.matches(app.bundleId))
        .map((item) => item.version)
        .firstOrNull;
    return source != null &&
            sideloopNewerVersion(
                source.version, installedVersion ?? app.version)
        ? source
        : null;
  }

  Future<void> _startNextAutomaticUpdate() async {
    if (!mounted ||
        _job?.running == true ||
        _device == null ||
        _device!.reachable != true ||
        _inventory == null) {
      return;
    }
    for (final app in _apps) {
      final source = _availableUpdate(app);
      if (source == null) continue;
      final key = '${app.bundleId}:${source.version}:${source.build}';
      if (_automaticUpdatesAttempted.contains(key)) continue;
      _automaticUpdatesAttempted.add(key);
      await _sendAutomaticUpdate(app, source);
      return;
    }
  }

  Future<void> _sendAutomaticUpdate(
      SideloopApp app, SideloopSourceApp source) async {
    final device = _device;
    if (device == null) return;
    setState(() {
      _busy = true;
      _updatingBundle = app.bundleId;
      _activeApp = app.name;
      _error = '';
      _message = 'Updating ${app.name}…';
    });
    try {
      final appId = await _api.reinstallLatest(source, device.udid);
      final id = await _api.reSign(device.udid, appId);
      if (!mounted) return;
      setState(() {
        _job = SideloopJob(id, 'Updating ${app.name}', true, null, 'signin',
            null, false, false, '', null, '');
        _message = '${app.name} update sent.';
      });
      _scheduleStatusCheck(id);
    } catch (e) {
      if (mounted) {
        setState(() {
          _updatingBundle = '';
          _error = '${app.name} update was not started: $e';
        });
        unawaited(_startNextAutomaticUpdate());
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _choose(SideloopApp app, bool latest) {
    if (!_canSign(app)) return;
    final source =
        latest ? sideloopLatestSource(_sources, app.bundleId) : null;
    if (latest && source == null) {
      setState(() => _error = 'No saved source matches this app bundle ID.');
      return;
    }
    setState(() {
      _pending = _Action(app, source);
      _error = '';
      _message = '';
    });
  }

  Future<void> _confirm() async {
    final action = _pending, device = _device;
    if (action == null || device == null || !_canSign(action.app)) return;
    setState(() {
      _busy = true;
      _error = '';
    });
    try {
      var appId = action.app.id;
      if (action.source != null) {
        appId = await _api.reinstallLatest(action.source!, device.udid);
      }
      // The signing request is initiated only after this explicit user action.
      final id = await _api.reSign(device.udid, appId);
      if (!mounted) return;
      setState(() {
        _pending = null;
        _activeApp = action.app.name;
        _job = SideloopJob(id, 'Signing', true, null, 'signin', null, false,
            false, '', null, '');
        _message = action.source == null
            ? 'Re-sign started.'
            : 'Latest IPA saved; signing started.';
      });
      _scheduleStatusCheck(id);
    } catch (e) {
      if (mounted) setState(() => _error = 'Signing not started: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Follow a signing job until it ends: every 2 s while Apple waits for a
  /// code, otherwise every 4 s.
  void _scheduleStatusCheck(String jobId,
      {Duration delay = const Duration(seconds: 3)}) {
    _timer?.cancel();
    _timer = Timer(delay, () => unawaited(_checkSubmittedJob(jobId)));
  }

  Future<void> _checkSubmittedJob(String jobId) async {
    if (!mounted || !_connected) return;
    if (_polling) {
      _scheduleStatusCheck(jobId);
      return;
    }
    _polling = true;
    try {
      final result = await _api.currentJob();
      _pollErrors = 0;
      if (!mounted) return;
      if (result == null || result.id != jobId) {
        // Replaced by a newer job or cleared on the server: rescan.
        setState(() {
          _job = null;
          _updatingBundle = '';
          _message = 'Signing finished. Checking the iPhone…';
        });
        await _refresh();
        return;
      }
      setState(() => _job = result);
      if (result.running) {
        _scheduleStatusCheck(jobId,
            delay: Duration(seconds: result.needsInput ? 2 : 4));
        return;
      }
      final succeeded = result.rc == 0;
      setState(() {
        _updatingBundle = '';
        if (succeeded) {
          _message = '$_activeApp signed and installed.';
        } else {
          _error = 'Signing failed${result.last.isEmpty ? '' : ': ${result.last}'}';
        }
      });
      if (succeeded) {
        setState(() => _job = null);
        await _refresh();
      } else {
        // Keep the failed job panel up until dismissed.
        unawaited(_startNextAutomaticUpdate());
      }
    } catch (e) {
      // A brief Wi-Fi drop must not end monitoring; give up after 5 tries.
      if (++_pollErrors < 5) {
        _scheduleStatusCheck(jobId, delay: const Duration(seconds: 6));
      } else if (mounted) {
        setState(() => _error = 'Lost track of the signing job: $e');
      }
    } finally {
      _polling = false;
    }
  }

  Future<void> _verify() async {
    final job = _job;
    if (_sendingCode ||
        job == null ||
        !job.running ||
        !job.needsInput ||
        !job.acceptsInput ||
        !RegExp(r'^[0-9]{6}$').hasMatch(_code.text.trim())) {
      return;
    }
    setState(() {
      _sendingCode = true;
      _error = '';
    });
    try {
      final current = await _api.currentJob();
      if (current == null ||
          current.id != job.id ||
          !current.running ||
          !current.needsInput ||
          !current.acceptsInput) {
        throw const SideloopException('Apple verification has expired.');
      }
      await _api.sendCode(_code.text.trim());
      _code.clear();
      if (mounted) setState(() => _message = 'Code submitted.');
      _scheduleStatusCheck(job.id, delay: const Duration(seconds: 1));
    } catch (e) {
      if (mounted) setState(() => _error = 'Verification failed: $e');
    } finally {
      if (mounted) setState(() => _sendingCode = false);
    }
  }

  Future<void> _disconnect() async {
    _timer?.cancel();
    _autoTimer?.cancel();
    try {
      await _api.disconnect();
      await SideloopBackground.instance.cancel();
      if (!mounted) return;
      setState(() {
        _connected = false;
        _state = null;
        _inventory = null;
        _sources = [];
        _pending = null;
        _job = null;
        _auto = null;
        _message = '';
        _error = '';
        _password.clear();
      });
    } catch (e) {
      if (mounted) setState(() => _error = 'Disconnect failed: $e');
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _autoTimer?.cancel();
    _api.close();
    _server.dispose();
    _user.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Sideloop'), actions: [
          if (_connected)
            IconButton(
                tooltip: 'Refresh',
                onPressed: _busy ? null : _refresh,
                icon: const Icon(Icons.refresh)),
          // Sideloop's tools live under it (one ☰ entry): Lockdown Probe checks whether this iPhone's own lockdown
          // service answers, for the Sideloop relay.
          PopupMenuButton<String>(
            tooltip: 'More',
            icon: const Icon(Icons.more_horiz),
            onSelected: (v) {
              if (v == 'probe') Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => const LockdownProbeScreen()));
            },
            itemBuilder: (_) => const [
              PopupMenuItem(value: 'probe', child: ListTile(leading: Icon(Icons.lan_outlined), title: Text('Lockdown Probe'), contentPadding: EdgeInsets.zero)),
            ],
          ),
        ]),
        body: _initializing
            ? const Center(child: CircularProgressIndicator())
            : _connected
                ? _dashboard()
                : _login(),
      );

  Widget _problemCard(SideloopProblem problem) {
    final color = problem.isError ? Colors.red : Colors.orange;
    return Container(
      key: const ValueKey('sideloop-device-problem'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        border: Border.all(color: color),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('${problem.isError ? 'ERROR' : 'WARNING'}: ${problem.title}',
            style: TextStyle(color: color, fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        for (var i = 0; i < problem.steps.length; i++)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: SelectableText('${i + 1}. ${problem.steps[i]}'),
          ),
      ]),
    );
  }

  Widget _alerts() =>
      Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (_error.isNotEmpty)
          Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text(_error, style: const TextStyle(color: Colors.red))),
        if (_message.isNotEmpty)
          Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child:
                  Text(_message, style: const TextStyle(color: Colors.green))),
      ]);

  // AutofillGroup + hints let iOS offer the saved Sideloop login from
  // Passwords instead of hand-typing the generated 24-character password.
  Widget _login() => AutofillGroup(
          child: ListView(padding: const EdgeInsets.all(18), children: [
        const Text('Connect your self-hosted Sideloop server.'),
        const SizedBox(height: 18),
        TextField(
            controller: _server,
            onChanged: (_) => setState(() {}),
            keyboardType: TextInputType.url,
            autocorrect: false,
            textCapitalization: TextCapitalization.none,
            decoration: const InputDecoration(
                labelText: 'Server URL',
                hintText: 'http://Your-Mac-Name.local:38080',
                border: OutlineInputBorder())),
        const SizedBox(height: 12),
        TextField(
            controller: _user,
            onChanged: (_) => setState(() {}),
            autocorrect: false,
            enableSuggestions: false,
            smartDashesType: SmartDashesType.disabled,
            smartQuotesType: SmartQuotesType.disabled,
            textCapitalization: TextCapitalization.none,
            autofillHints: const [AutofillHints.username],
            decoration: const InputDecoration(
                labelText: 'Sideloop username',
                border: OutlineInputBorder())),
        const SizedBox(height: 12),
        TextField(
            controller: _password,
            onChanged: (_) => setState(() {}),
            obscureText: true,
            autocorrect: false,
            enableSuggestions: false,
            autofillHints: const [AutofillHints.password],
            decoration: const InputDecoration(
                labelText: 'Sideloop password',
                border: OutlineInputBorder())),
        SwitchListTile(
            title: const Text('Remember securely'),
            subtitle: const Text('Uses system secure storage'),
            value: _remember,
            onChanged: _busy ? null : (v) => setState(() => _remember = v)),
        _alerts(),
        FilledButton(
            onPressed: _busy ||
                    _server.text.trim().isEmpty ||
                    _user.text.trim().isEmpty ||
                    _password.text.isEmpty
                ? null
                : _connect,
            child: Text(_busy ? 'Connecting…' : 'Connect')),
        const SizedBox(height: 14),
        const Text(
            'Use a trusted LAN, private VPN, or HTTPS address. '
            'This is an API connection; it does not create an iPhone tunnel.',
            style: TextStyle(fontSize: 12)),
      ]));

  Widget _dashboard() => RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(padding: const EdgeInsets.all(14), children: [
          _alerts(),
          if (_busy) const LinearProgressIndicator(),
          Card(
              child: Padding(
            padding: const EdgeInsets.all(14),
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const Icon(Icons.dns_outlined),
                const SizedBox(width: 8),
                const Expanded(
                    child: Text('Sideloop server',
                        style: TextStyle(fontWeight: FontWeight.bold))),
                TextButton(
                    onPressed: _busy ? null : _disconnect,
                    child: const Text('Disconnect')),
              ]),
              Text(_server.text, overflow: TextOverflow.ellipsis),
              if ((_state?.devices.length ?? 0) > 0)
                DropdownButtonFormField<String>(
                    key: ValueKey(_deviceId),
                    initialValue: _deviceId,
                    decoration: const InputDecoration(labelText: 'iPhone'),
                    items: _state!.devices
                        .map((d) => DropdownMenuItem(
                            value: d.udid, child: Text(d.name)))
                        .toList(),
                    onChanged: _busy
                        ? null
                        : (id) {
                            if (id != null && id != _deviceId) {
                              setState(() {
                                _deviceId = id;
                                _inventory = null;
                                _pending = null;
                              });
                              unawaited(_api.saveDevice(id));
                              unawaited(_refresh());
                            }
                          }),
              const SizedBox(height: 8),
              Row(children: [
                Icon(
                    _device?.reachable == true
                        ? Icons.check_circle_outline
                        : Icons.info_outline,
                    color: _device?.reachable == true
                        ? Colors.green
                        : Colors.orange),
                const SizedBox(width: 8),
                Expanded(
                    child: Text(_device == null
                        ? 'No registered iPhone'
                        : _device!.reachable
                            ? 'iPhone reachable from server'
                            : 'iPhone offline or connection unverified')),
              ]),
              if (_device?.problem != null) _problemCard(_device!.problem!),
              if (_scanError.isNotEmpty && _device?.problem == null)
                Text(_scanError, style: const TextStyle(color: Colors.orange)),
              if (_sourcesError.isNotEmpty)
                Text(_sourcesError,
                    style: const TextStyle(color: Colors.orange)),
            ]),
          )),
          if (_state?.blocked == true)
            Card(
                child: Padding(
              padding: const EdgeInsets.all(14),
              child: Text(
                  "Apple signing paused. ${_state?.blockedReason ?? ''}. "
                  'Resolve it on the Sideloop dashboard.',
                  style: const TextStyle(color: Colors.red)),
            )),
          if (_pending != null) _confirmation(_pending!),
          if (_job != null) _jobPanel(_job!),
          if (_auto != null) _autoPanel(_auto!),
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 14, 4, 6),
            child: Row(children: [
              const Expanded(
                  child: Text('Installed apps',
                      style: TextStyle(
                          fontSize: 19, fontWeight: FontWeight.bold))),
              TextButton.icon(
                  onPressed: _busy ? null : _refresh,
                  icon: const Icon(Icons.sync),
                  label: const Text('Check updates')),
            ]),
          ),
          if (_apps.isEmpty)
            const Card(
                child: Padding(
              padding: EdgeInsets.all(20),
              child: Text('No confirmed Sideloop-managed apps. '
                  'Connect and scan the iPhone using Sideloop.'),
            )),
          for (final app in _apps) _appPanel(app),
          const SizedBox(height: 12),
          const Text(
              'Re-sign: saved IPA. Update / Reinstall latest: downloads from '
              'the saved source first. Sideloop must reach the iPhone.',
              style: TextStyle(fontSize: 12)),
          const SizedBox(height: 32),
        ]),
      );

  Widget _appPanel(SideloopApp app) {
    final target = app.targetFor(_deviceId);
    final source = sideloopLatestSource(_sources, app.bundleId);
    final installedVersion = _inventory
        ?.where((item) => item.matches(app.bundleId))
        .map((item) => item.version)
        .firstOrNull;
    final newer = source != null &&
        sideloopNewerVersion(source.version, installedVersion ?? app.version);
    final updating = _updatingBundle == app.bundleId;
    return Card(
      color: newer ? Colors.red.withValues(alpha: 0.06) : null,
      shape: newer
          ? RoundedRectangleBorder(
              side: const BorderSide(color: Colors.red, width: 1.5),
              borderRadius: BorderRadius.circular(12),
            )
          : null,
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
                child: Text(app.name,
                    style: const TextStyle(
                        fontWeight: FontWeight.bold, fontSize: 17))),
            Text(target?.remaining(_state?.now ?? 0) ?? 'Expiry unknown',
                style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: _expiryColor(target))),
          ]),
          const SizedBox(height: 4),
          Text('${app.version} · ${app.bundleId}',
              style: Theme.of(context).textTheme.bodySmall),
          Text(
              _inventory == null
                  ? 'Device installation unverified'
                  : _installed(app)
                      ? 'Installed on iPhone'
                      : 'Not installed',
              style: TextStyle(
                  color: _installed(app) ? Colors.green : Colors.orange)),
          if (newer)
            Text('New version available: ${source.version}',
                style: const TextStyle(
                    color: Colors.red, fontWeight: FontWeight.w600)),
          const SizedBox(height: 7),
          Wrap(spacing: 8, runSpacing: 6, children: [
            OutlinedButton(
                onPressed: _canSign(app) ? () => _choose(app, false) : null,
                child: const Text('Re-sign')),
            if (newer)
              FilledButton(
                  onPressed: !updating && _canSign(app)
                      ? () => _choose(app, true)
                      : null,
                  child: Text(
                      updating ? 'Updating…' : 'Update to ${source.version}'))
            else
              OutlinedButton(
                  onPressed: !updating && _canSign(app) && source != null
                      ? () => _choose(app, true)
                      : null,
                  child: Text(updating ? 'Updating…' : 'Reinstall latest')),
          ]),
        ]),
      ),
    );
  }

  Color? _expiryColor(SideloopTarget? target) {
    final left = target?.secondsLeft(_state?.now ?? 0);
    if (left == null) return null;
    if (left <= 86400) return Colors.red;
    if (left <= 2 * 86400) return Colors.orange;
    return null;
  }

  String _ago(int epoch) {
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    final s = now - epoch;
    if (s < 0) {
      final m = (-s) ~/ 60;
      return m < 60 ? 'in $m m' : 'in ${m ~/ 60} h ${m % 60} m';
    }
    if (s < 3600) return '${s ~/ 60} m ago';
    if (s < 86400) return '${s ~/ 3600} h ago';
    return '${s ~/ 86400} d ago';
  }

  /// Server-side automatic renewal: what is due, the last run, Renew now.
  Widget _autoPanel(SideloopAutoStatus auto) {
    final failed = auto.lastRunFailed;
    return Card(
        child: Padding(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const Icon(Icons.autorenew),
          const SizedBox(width: 8),
          const Expanded(
              child: Text('Automatic renewal',
                  style: TextStyle(fontWeight: FontWeight.bold))),
          FilledButton.tonal(
              onPressed: _renewing ||
                      auto.running ||
                      _job?.running == true ||
                      _device?.reachable != true ||
                      _state?.blocked == true
                  ? null
                  : _renewAll,
              child: Text(auto.running
                  ? 'Running…'
                  : _renewing
                      ? 'Sending…'
                      : 'Renew now')),
        ]),
        if (auto.running) ...[
          const SizedBox(height: 6),
          const LinearProgressIndicator(),
        ],
        if (auto.paused.isNotEmpty)
          Text('Paused: ${auto.paused}',
              style: const TextStyle(color: Colors.orange)),
        if (auto.lastRun != null)
          Text(
              'Last run ${_ago(auto.lastRun!)}: '
              '${failed ? 'failed' : 'ok'}'
              '${auto.lastMessage.isEmpty ? '' : ' · ${auto.lastMessage}'}',
              style: TextStyle(color: failed ? Colors.red : null)),
        for (final line in auto.failedUpdates)
          Text(line, style: const TextStyle(color: Colors.red, fontSize: 12)),
        if (auto.due.isNotEmpty)
          Text(
              'Due (under ${auto.renewBelowDays ?? 6} d): '
              '${auto.due.map((d) => d.app).toSet().join(', ')}',
              style: const TextStyle(fontSize: 12)),
        if (!auto.running && auto.nextRun != null && auto.nextRun! > 0)
          Text('Next check ${_ago(auto.nextRun!)}',
              style: Theme.of(context).textTheme.bodySmall),
      ]),
    ));
  }

  Widget _confirmation(_Action action) => Card(
          child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(
              action.source != null
                  ? 'Confirm Reinstall latest'
                  : 'Confirm Re-sign',
              style:
                  const TextStyle(fontWeight: FontWeight.bold, fontSize: 18)),
          Text(action.app.name),
          const SizedBox(height: 8),
          Text(action.source == null
              ? 'Sign the saved IPA and reinstall it on this iPhone.'
              : 'Download the latest IPA from ${action.source!.sourceName} '
                  '(same version is allowed), preserve the previous saved IPA, '
                  'then sign and install it.'),
          const SizedBox(height: 6),
          const Text('Apple may request a six-digit verification code. '
              'Failed signing is not automatically retried.'),
          const SizedBox(height: 12),
          Wrap(spacing: 8, children: [
            FilledButton(
                onPressed: _busy ? null : _confirm,
                child: Text(_busy ? 'Preparing…' : 'Confirm')),
            TextButton(
                onPressed: _busy ? null : () => setState(() => _pending = null),
                child: const Text('Cancel')),
          ]),
        ]),
      ));

  Widget _jobPanel(SideloopJob job) => Card(
          child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(_activeApp.isEmpty ? 'Signing job' : _activeApp,
              style:
                  const TextStyle(fontWeight: FontWeight.bold, fontSize: 17)),
          Text(job.running
              ? (job.stage.isEmpty ? 'Signing…' : job.stage)
              : job.rc == 0
                  ? 'Installation completed'
                  : 'Installation failed'),
          const SizedBox(height: 8),
          if (job.running) ...[
            job.fraction != null && job.fraction! > 0
                ? LinearProgressIndicator(value: job.fraction!.clamp(0.0, 1.0))
                : const LinearProgressIndicator(),
            if (job.delivery == 'reported_sent')
              const Text('Apple reports sending a verification code.'),
            if (job.needsInput && job.acceptsInput) ...[
              Text(job.secondsLeft == null
                  ? 'Enter the six-digit Apple verification code'
                  : 'Enter the six-digit Apple verification code '
                      '(${job.secondsLeft}s remaining)'),
              TextField(
                  controller: _code,
                  onChanged: (_) => setState(() {}),
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  decoration:
                      const InputDecoration(labelText: 'Verification code')),
              FilledButton(
                  onPressed: _sendingCode ||
                          !RegExp(r'^[0-9]{6}$').hasMatch(_code.text.trim())
                      ? null
                      : _verify,
                  child: Text(_sendingCode ? 'Submitting…' : 'Verify')),
            ],
            TextButton(
                onPressed: () async {
                  try {
                    await _api.cancelJob();
                    _timer?.cancel();
                    if (mounted) {
                      setState(() {
                        _job = null;
                        _updatingBundle = '';
                        _message = 'Signing attempt cancelled.';
                      });
                      unawaited(_refresh());
                    }
                  } catch (e) {
                    if (mounted) setState(() => _error = 'Cancel failed: $e');
                  }
                },
                child: const Text('Cancel signing attempt')),
          ] else
            TextButton(
                onPressed: () => setState(() {
                      _job = null;
                      _activeApp = '';
                    }),
                child: const Text('Dismiss')),
          if (job.last.isNotEmpty)
            Text(job.last, style: Theme.of(context).textTheme.bodySmall),
        ]),
      ));
}

class _Action {
  const _Action(this.app, this.source);
  final SideloopApp app;
  final SideloopSourceApp? source;
}

List<int>? _versionParts(String value) {
  if (!RegExp(r'^[0-9]+(\.[0-9]+)*$').hasMatch(value)) return null;
  return value.split('.').map(int.parse).toList();
}

bool sideloopNewerVersion(String candidate, String current) {
  final a = _versionParts(candidate), b = _versionParts(current);
  if (a == null || b == null) return false;
  for (var i = 0; i < a.length || i < b.length; i++) {
    final left = i < a.length ? a[i] : 0;
    final right = i < b.length ? b[i] : 0;
    if (left != right) return left > right;
  }
  return false;
}

SideloopSourceApp? sideloopLatestSource(
    List<SideloopSourceApp> sources, String bundleId) {
  SideloopSourceApp? latest;
  for (final source in sources) {
    if (source.bundleId != bundleId) continue;
    if (latest == null ||
        sideloopNewerVersion(source.version, latest.version)) {
      latest = source;
    }
  }
  return latest;
}
