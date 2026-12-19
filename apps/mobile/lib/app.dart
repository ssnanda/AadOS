import 'dart:async';

import 'package:flutter/material.dart';

import 'asana/asana_api.dart';
import 'asana/asana_screen.dart';
import 'calendar/calendar_api.dart';
import 'calendar/calendar_screen.dart';
import 'core/app_badge.dart';
import 'core/login_screen.dart';
import 'core/scope.dart';
import 'core/shake.dart';
import 'core/session.dart';
import 'core/theme.dart';
import 'dashboard/dashboard_screen.dart';
import 'email/inbox_controller.dart';
import 'email/inbox_screen.dart';
import 'email/mail_api.dart';
import 'email/models.dart';
import 'lunch/lunch_alerts.dart';
import 'more/more_screen.dart' show MoreEntry, MoreScreen, homeScaffoldKey, moreByUse, noteMoreUse;
import 'shared/shared_screen.dart' show SharedApi, SharedListScreen, SharedListScreenState, sharedBoxesOf, sharedGroups;

final navigatorKey = GlobalKey<NavigatorState>();

class AadOSApp extends StatefulWidget {
  const AadOSApp({super.key, required this.session});
  final Session session;

  @override
  State<AadOSApp> createState() => _AadOSAppState();
}

class _AadOSAppState extends State<AadOSApp> {
  bool _wasSignedIn = false;

  @override
  void initState() {
    super.initState();
    widget.session.addListener(_sessionChanged);
  }

  // Signed out (or the token expired): close everything above the root so the sign-in screen shows.
  void _sessionChanged() {
    final now = widget.session.signedIn;
    if (_wasSignedIn && !now) {
      navigatorKey.currentState?.popUntil((r) => r.isFirst);
      LunchAlerts.clear().ignore();
    }
    _wasSignedIn = now;
  }

  @override
  void dispose() {
    widget.session.removeListener(_sessionChanged);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return SessionScope(
      session: widget.session,
      child: MaterialApp(
        title: 'AadOS',
        navigatorKey: navigatorKey,
        debugShowCheckedModeBanner: false,
        theme: buildTheme(Brightness.light),
        darkTheme: buildTheme(Brightness.dark),
        home: ListenableBuilder(
          listenable: widget.session,
          builder: (context, _) {
            final s = widget.session;
            if (!s.ready) return const Scaffold(body: Center(child: CircularProgressIndicator()));
            if (!s.signedIn) return const LoginScreen();
            // A new token (sign-in) gets a fresh home with its own API client.
            return HomeShell(key: ValueKey(s.token), session: s);
          },
        ),
      ),
    );
  }
}

/// Bottom navigation, six slots: Dashboard, Mail, SM NAC, SM W (the two sides' shared mailboxes), Asana and Calendar (with
/// Conference Room). Mail, the SM tabs and Asana show only while they have a count (or are open); the free slots go to
/// the most-opened More entries. ☰ (top left on each tab, or swipe from the left edge) opens the whole menu; More
/// (settings, sign out) stays the top-right button. Shared, Asana and Calendar show only with their permission.
class HomeShell extends StatefulWidget {
  const HomeShell({super.key, required this.session});
  final Session session;

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> with WidgetsBindingObserver {
  late final MailApi _mail = MailApi(widget.session.api);
  late final InboxController _inbox = InboxController(_mail);
  late final CalendarApi _calendar = CalendarApi(widget.session.api);
  late final AsanaApi _asana = AsanaApi(widget.session.api);
  final _dashboard = GlobalKey<DashboardScreenState>();
  final _asanaTab = GlobalKey<AsanaScreenState>();
  final _asanaDue = ValueNotifier<int>(0);
  final _asanaTasks = ValueNotifier<List<AsanaTask>>(const []); // due/overdue, for the Dashboard's Today card
  // Unread in Zoho shared mailboxes per side ('nanda', 'wozig'; '' = mailboxes in neither).
  final _sharedUnread = ValueNotifier<Map<String, int>>(const {});
  final _sharedTabs = {for (final g in sharedGroups) g.id: GlobalKey<SharedListScreenState>()};
  int get _sharedTotal => _sharedUnread.value.values.fold(0, (a, b) => a + b);
  Timer? _sharedTimer;
  late final ShakeDetector _shake = ShakeDetector(_promptUndo);
  bool _undoOpen = false;
  String _tab = 'dashboard';
  final Set<String> _opened = {'dashboard', 'mail', 'asana'}; // Asana loads at start for its due badge; Calendar when opened

  bool get _canCalendar => widget.session.user?.can('calendar') ?? true;
  bool get _canAsana => widget.session.user?.can('asana') ?? true;
  bool get _canShared => widget.session.user?.can('emails') ?? true;
  /// Every screen the shell can show (bar or ☰ menu); More entries are `more:<id>`.
  List<String> get _tabs => ['dashboard', 'mail', if (_canShared) ...sharedGroups.map((g) => g.id), if (_canAsana) 'asana', if (_canCalendar) 'calendar', for (final e in _more) 'more:${e.id}'];
  List<MoreEntry> _more = [];
  static const _slots = 6;

  /// The bottom bar: tabs with something to do (or open), then the most-opened More entries in the free slots.
  List<String> _bar() {
    final shared = _sharedUnread.value;
    bool show(String t) => t == _tab || switch (t) {
          'mail' => _inbox.unreadAll > 0 || _inbox.count('disputes') > 0,
          'nanda' || 'wozig' => (shared[t] ?? 0) > 0,
          'asana' => _asanaDue.value > 0,
          _ => !t.startsWith('more:'),
        };
    final bar = _tabs.where((t) => !t.startsWith('more:') && show(t)).toList();
    if (_tab.startsWith('more:')) bar.add(_tab);
    // Sections (Messages, Finance…) before settings pages; each group most-opened first.
    for (final e in [..._more.where((e) => e.section), ..._more.where((e) => !e.section)]) {
      if (bar.length >= _slots) break;
      if (!bar.contains('more:${e.id}')) bar.add('more:${e.id}');
    }
    return bar;
  }

  MoreEntry? _entry(String t) => t.startsWith('more:') ? _more.where((e) => 'more:${e.id}' == t).firstOrNull : null;

  Future<void> _loadMore() async {
    final list = await moreByUse(widget.session);
    if (mounted) setState(() => _more = list);
  }

  void _select(String t) {
    if (t.startsWith('more:') && t != _tab) noteMoreUse(t.substring(5));
    setState(() {
      _tab = t;
      _opened.add(t);
    });
    if (t == 'dashboard') _dashboard.currentState?.reload();
    if (t == 'asana') _asanaTab.currentState?.reload();
    _sharedTabs[t]?.currentState?.reload();
    if (t == 'dashboard' || _sharedTabs.containsKey(t)) _loadShared();
  }

  /// A Dashboard metric, view or inbox: open it in Mail.
  void _openInMail(InboxQuery q) {
    _inbox.open(q);
    _select('mail');
  }

  // Home-screen icon: all unread mail (every account and folder) + shared mailboxes + Asana tasks due (overdue or today)
  // + credit-card disputes (already read, so not in the unread count). One number is all iOS allows.
  void _badge() {
    AppBadge.set(_inbox.unreadAll + _sharedTotal + _asanaDue.value + _inbox.count('disputes'));
  }

  /// Shared mailboxes' unread total (Zoho; slower, so every 5 minutes and on resume). Errors keep the last number.
  Future<void> _loadShared() async {
    if (!(widget.session.user?.can('emails') ?? true)) return;
    try {
      final r = await SharedApi(widget.session.api).op('boxes', {'fresh': false}, timeout: const Duration(seconds: 60));
      final n = <String, int>{};
      for (final b in sharedBoxesOf(r)) {
        n[b.group] = (n[b.group] ?? 0) + b.unread;
      }
      _sharedUnread.value = n;
    } catch (_) {/* no shared mailboxes or offline */}
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _inbox.addListener(_badge);
    _sharedUnread.addListener(_badge);
    _asanaDue.addListener(_badge);
    _inbox.start();
    _shake.start();
    _loadShared();
    _loadMore();
    _sharedTimer = Timer.periodic(const Duration(minutes: 5), (_) => _loadShared());
  }

  /// Shake to undo: shows the newest delete / mark read / mark unread and undoes it on confirm.
  Future<void> _promptUndo() async {
    final ctx = navigatorKey.currentContext;
    if (_undoOpen || ctx == null) return;
    _undoOpen = true;
    try {
      if (_tab == 'asana') {
        await _asanaTab.currentState?.history(shake: true);
        return;
      }
      if(_sharedTabs.containsKey(_tab)){
        await _sharedTabs[_tab]?.currentState?.undoTags();
        return;
      }
      if (_tab != 'mail') return;
      final info = await _mail.latestUndo();
      if (!mounted || _tab != 'mail') return;
      final c = navigatorKey.currentContext;
      if (c == null || !c.mounted) return;
      final messenger = ScaffoldMessenger.maybeOf(c);
      if (info == null) { messenger?.showSnackBar(const SnackBar(content: Text('Nothing to undo.'))); return; }
      final ok = await showDialog<bool>(
        context: c,
        builder: (d) => AlertDialog(
          title: Text(info.op == 'delete' ? 'Undo delete?' : 'Undo?'),
          content: Text(info.label),
          actions: [TextButton(onPressed: () => Navigator.pop(d, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Undo'))],
        ),
      );
      if (ok != true) return;
      final message = await _mail.undo(info.id);
      await _inbox.load(quiet: true);
      messenger?.showSnackBar(SnackBar(content: Text(message)));
    } catch (e) {
      final c = navigatorKey.currentContext;
      if (c != null && c.mounted) ScaffoldMessenger.maybeOf(c)?.showSnackBar(SnackBar(content: Text('Undo failed: $e')));
    } finally {
      _undoOpen = false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Live sync pauses in the background and runs again when the app comes back (like the web's visibility check).
    // It keeps running on every tab so the icon and Mail badges stay current.
    _inbox.setVisible(state == AppLifecycleState.resumed);
    if (state == AppLifecycleState.resumed) {
      _shake.start();
      _loadShared();
      _dashboard.currentState?.loadLunch(); // also reschedules the lunch alerts
      _sharedTabs[_tab]?.currentState?.reload();
      _asanaTab.currentState?.reload(); // keeps the Asana badge and list current
    } else {
      _shake.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _shake.stop();
    _sharedTimer?.cancel();
    _sharedUnread.removeListener(_badge);
    _asanaDue.removeListener(_badge);
    _sharedUnread.dispose();
    _inbox.removeListener(_badge);
    _inbox.dispose();
    _asanaDue.dispose();
    _asanaTasks.dispose();
    AppBadge.clear(); // signed out (or token replaced): no stale count on the icon
    super.dispose();
  }

  Widget _screen(String t) => switch (t) {
        'mail' => InboxScreen(inbox: _inbox),
        'calendar' => CalendarTab(api: _calendar),
        'asana' => AsanaScreen(key: _asanaTab, api: _asana, onCount: (n) => _asanaDue.value = n, onDue: (l) => _asanaTasks.value = l),
        'nanda' || 'wozig' => SharedListScreen(key: _sharedTabs[t], api: widget.session.api, group: sharedGroups.firstWhere((g) => g.id == t), onChanged: _loadShared),
        _ when t.startsWith('more:') => _entry(t)?.build(widget.session) ?? const SizedBox(),
        _ => DashboardScreen(
            key: _dashboard,
            mail: _mail,
            calendar: _canCalendar ? _calendar : null,
            onOpen: _openInMail,
            onTab: _select,
            asanaDue: _asanaDue,
            asanaTasks: _asanaTasks,
            sharedUnread: _sharedUnread,
            // Pull to refresh on the Dashboard also refreshes the shared-mailbox and Asana counts.
            onRefresh: () {
              _loadShared();
              _asanaTab.currentState?.reload();
            },
          ),
      };

  /// Icon, label and count of a tab, for the bar and the ☰ menu.
  ({IconData icon, IconData selected, String label, int count, Color? color}) _look(String t) {
    final shared = _sharedUnread.value, e = _entry(t);
    return switch (t) {
      'mail' => (icon: Icons.mail_outline, selected: Icons.mail, label: 'Mail', count: _inbox.unreadAll, color: null),
      'nanda' || 'wozig' => (
          icon: t == 'nanda' ? Icons.move_to_inbox_outlined : Icons.inbox_outlined,
          selected: t == 'nanda' ? Icons.move_to_inbox : Icons.inbox,
          label: sharedGroups.firstWhere((g) => g.id == t).nav,
          count: shared[t] ?? 0,
          color: Colors.blue.shade600
        ),
      'calendar' => (icon: Icons.calendar_month_outlined, selected: Icons.calendar_month, label: 'Calendar', count: 0, color: null),
      'asana' => (icon: Icons.task_alt_outlined, selected: Icons.task_alt, label: 'Asana', count: _asanaDue.value, color: null),
      _ when e != null => (icon: e.icon, selected: e.icon, label: e.barLabel, count: 0, color: null),
      _ => (icon: Icons.dashboard_outlined, selected: Icons.dashboard, label: 'Dashboard', count: 0, color: null),
    };
  }

  Widget _count(int n, Widget icon, {Color? color}) =>
      Badge(isLabelVisible: n > 0, label: Text(n > 999 ? '999+' : '$n'), backgroundColor: color, textColor: color == null ? null : Colors.white, child: icon);

  /// ☰: every tab (with its count, hidden ones included), every More entry, then More (settings, sign out).
  Widget _drawer(BuildContext context) => NavigationDrawer(
        selectedIndex: null,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(28, 16, 16, 8),
            child: Text('AadOS', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
          ),
          for (final t in _tabs) ...[
            if (t.startsWith('more:') && !_tabs[_tabs.indexOf(t) - 1].startsWith('more:')) const Divider(indent: 28, endIndent: 28),
            Builder(builder: (_) {
              final l = _look(t);
              return ListTile(
                selected: t == _tab,
                leading: _count(l.count, Icon(t == _tab ? l.selected : l.icon), color: l.color),
                title: Text(l.label),
                contentPadding: const EdgeInsets.symmetric(horizontal: 28),
                onTap: () {
                  Navigator.pop(context);
                  _select(t);
                },
              );
            }),
          ],
          const Divider(indent: 28, endIndent: 28),
          ListTile(
            leading: const Icon(Icons.apps),
            title: const Text('Settings & account'),
            contentPadding: const EdgeInsets.symmetric(horizontal: 28),
            onTap: () async {
              Navigator.pop(context);
              await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MoreScreen()));
              _loadMore(); // More reorders by use
            },
          ),
        ],
      );

  @override
  Widget build(BuildContext context) {
    final tabs = _tabs;
    final index = tabs.indexOf(_tab).clamp(0, tabs.length - 1);
    return Scaffold(
      key: homeScaffoldKey,
      drawer: ListenableBuilder(listenable: Listenable.merge([_inbox, _asanaDue, _sharedUnread]), builder: (context, _) => _drawer(context)),
      body: IndexedStack(index: index, children: [for (final t in tabs) KeyedSubtree(key: ValueKey(t), child: _opened.contains(t) ? _screen(t) : const SizedBox())]),
      bottomNavigationBar: ListenableBuilder(
        listenable: Listenable.merge([_inbox, _asanaDue, _sharedUnread]),
        builder: (context, _) {
          final bar = _bar();
          return NavigationBar(
            height: 64,
            selectedIndex: bar.indexOf(_tab).clamp(0, bar.length - 1),
            onDestinationSelected: (i) => _select(bar[i]),
            labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
            destinations: [
              for (final t in bar)
                () {
                  final l = _look(t);
                  return NavigationDestination(icon: _count(l.count, Icon(l.icon), color: l.color), selectedIcon: _count(l.count, Icon(l.selected), color: l.color), label: l.label);
                }(),
            ],
          );
        },
      ),
    );
  }
}
