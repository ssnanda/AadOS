import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/app_badge.dart';
import '../core/api.dart';
import '../core/scope.dart';
import '../core/session.dart';
import '../core/ui.dart';
import '../email/inbox_controller.dart';
import '../finance/finance_screen.dart';
import '../jobs/jobs_api.dart';
import '../jobs/jobs_screen.dart';
import '../messages/messages_screen.dart';
import '../settings/emails_settings.dart';
import '../settings/family_settings.dart';
import '../settings/general_settings.dart';
import '../settings/integration_settings.dart';
import '../settings/settings_api.dart';
import '../settings/views_settings.dart';
import '../sideloop/sideloop_screen.dart';
import 'web_section_screen.dart';

/// One More entry. `permission` '' = everyone; `owner` = owner only (the Settings pages).
class MoreEntry {
  const MoreEntry(this.id, this.icon, this.title, this.subtitle, this.build, {this.permission = '', this.owner = false, this.short = '', this.section = false});
  final String id, title, subtitle, permission;
  /// One-word label for the bottom bar (a two-line label overlaps its icon on iOS); '' = [title].
  final String short;
  /// A section (Messages, Finance…) rather than a settings page: sections fill free bottom-bar slots first.
  final bool section;
  final IconData icon;
  final bool owner;
  String get barLabel => short.isEmpty ? title : short;
  final Widget Function(Session) build;
  bool visibleTo(Session s) => owner ? (s.user?.owner ?? false) : (permission.isEmpty || (s.user?.can(permission) ?? true));
}

/// Everything in More: sections (Calendar and Asana are bottom tabs) and the Settings pages, in one list.
/// The order is the starting order; after that, entries move up the more often they are opened on this phone.
final moreEntries = <MoreEntry>[
  MoreEntry('jobs', Icons.sync, 'Background Jobs', 'Status, queue, run all, logs', (s) => JobsScreen(api: JobsApi(s.api)), owner: true, short: 'Jobs'),
  MoreEntry('rules', Icons.rule, 'Rules', 'Suggestions, AadOS rules, Gmail filters', (s) => WebSectionScreen(session: s, title: 'Rules', path: '/settings/rules'), owner: true, section: true),
  MoreEntry('ajmcp', Icons.hub_outlined, 'AJMCP', 'Activity, assistants, GitHub sync', (s) => WebSectionScreen(session: s, title: 'AJMCP', path: '/ajmcp'), owner: true, section: true),
  MoreEntry('messages', Icons.sms_outlined, 'Messages', '', (s) => MessagesScreen(api: s.api), permission: 'messages', section: true),
  MoreEntry('finance', Icons.account_balance_outlined, 'Finance', '', (s) => FinanceScreen(api: s.api), permission: 'finance', section: true),
  MoreEntry('contacts', Icons.contacts, 'Contacts', '', (s) => WebSectionScreen(session: s, title: 'Contacts', path: '/contacts'), section: true, permission: 'contacts'),
  MoreEntry('documents', Icons.folder, 'Documents', '', (s) => WebSectionScreen(session: s, title: 'Documents', path: '/documents'), section: true, permission: 'documents'),
  MoreEntry('documents/onedrive', Icons.cloud, 'OneDrive', '', (s) => WebSectionScreen(session: s, title: 'OneDrive', path: '/documents/onedrive'), section: true, permission: 'documents'),
  MoreEntry('assistant', Icons.auto_awesome, 'Assistant', '', (s) => WebSectionScreen(session: s, title: 'Assistant', path: '/assistant'), section: true, permission: 'assistant'),
  MoreEntry('travel', Icons.flight, 'Travel', '', (s) => WebSectionScreen(session: s, title: 'Travel', path: '/travel'), section: true, permission: 'emails'),
  MoreEntry('benefits', Icons.health_and_safety, 'Benefits', '', (s) => WebSectionScreen(session: s, title: 'Benefits', path: '/benefits'), section: true, permission: 'benefits'),
  MoreEntry('settings/statuses', Icons.flag, 'Statuses', '', (s) => WebSectionScreen(session: s, title: 'Statuses', path: '/settings/statuses'), owner: true),
  MoreEntry('settings/parsing', Icons.code, 'Parsing Logic', '', (s) => WebSectionScreen(session: s, title: 'Parsing Logic', path: '/settings/parsing'), owner: true),
  MoreEntry('settings/email-views', Icons.email, 'Email views', '', (s) => WebSectionScreen(session: s, title: 'Email views', path: '/settings/email-views'), owner: true),
  MoreEntry('settings/dashboard', Icons.dashboard, 'Dashboard', '', (s) => WebSectionScreen(session: s, title: 'Dashboard', path: '/settings/dashboard'), owner: true),
  MoreEntry('settings/ajops', Icons.business, 'AJOps', '', (s) => WebSectionScreen(session: s, title: 'AJOps', path: '/settings/ajops'), owner: true),
  MoreEntry('settings/github', Icons.sync, 'GitHub', '', (s) => WebSectionScreen(session: s, title: 'GitHub', path: '/settings/github'), owner: true),
  MoreEntry('settings/microsoft365', Icons.window, 'Microsoft 365', '', (s) => WebSectionScreen(session: s, title: 'Microsoft 365', path: '/settings/microsoft365'), owner: true),
  MoreEntry('emails', Icons.mail_outline, 'Mail & People', 'Accounts and connections', (_) => const EmailSettingsScreen(), owner: true, short: 'Accounts'),
  MoreEntry('views', Icons.view_agenda_outlined, 'Dashboard views', '', (_) => const ViewsSettingsScreen(), owner: true, short: 'Views'),
  MoreEntry('general', Icons.tune, 'General', 'Time zone, password, sessions', (_) => const GeneralSettingsScreen(), owner: true),
  MoreEntry('family', Icons.family_restroom, 'Family', '', (_) => const FamilySettingsScreen(), owner: true),
  MoreEntry('messages-settings', Icons.settings_outlined, 'Messages settings', 'BlueBubbles server', (_) => const MessagesSettingsScreen(), owner: true, short: 'BlueBubbles'),
  MoreEntry('ai', Icons.auto_awesome_outlined, 'AI', 'AJMCP gateway, triage', (_) => const AiSettingsScreen(), owner: true),
  MoreEntry('ajmcp-settings', Icons.key_outlined, 'AJMCP settings', 'Integration token', (s) => WebSectionScreen(session: s, title: 'AJMCP settings', path: '/settings/ajmcp'), owner: true, short: 'AJMCP key'),
  MoreEntry('storage', Icons.inventory_2_outlined, 'Storage', 'Documents bucket', (_) => const StorageSettingsScreen(), owner: true),
  // Self-hosted Sideloop (app re-signing); Lockdown Probe is inside it (⋯). Moved from TapTether 2026-12-05.
  MoreEntry('sideloop', Icons.install_mobile_outlined, 'Sideloop', 'Re-sign and update sideloaded apps', (_) => const SideloopScreen(), owner: true, section: true),
];

const _usesKey = 'more.usage.v1';

/// The More entries this user can open, most opened on this phone first (ties keep the starting order) — the order
/// More shows, also used to fill free bottom-bar slots and the ☰ menu.
Future<List<MoreEntry>> moreByUse(Session s) async {
  var uses = <String, int>{};
  try {
    final raw = (await SharedPreferences.getInstance()).getString(_usesKey);
    if (raw != null) uses = (jsonDecode(raw) as Map).map((k, v) => MapEntry('$k', (v as num).toInt()));
  } catch (_) {/* starting order */}
  final order = {for (var i = 0; i < moreEntries.length; i++) moreEntries[i].id: i};
  return [for (final e in moreEntries) if (e.visibleTo(s)) e]
    ..sort((a, b) {
      final d = (uses[b.id] ?? 0).compareTo(uses[a.id] ?? 0);
      return d != 0 ? d : order[a.id]!.compareTo(order[b.id]!);
    });
}

/// Counts one opening of a More entry (More, the ☰ menu and bottom-bar slots all count).
Future<void> noteMoreUse(String id) async {
  final prefs = await SharedPreferences.getInstance();
  var uses = <String, dynamic>{};
  try {
    uses = Map<String, dynamic>.from(jsonDecode(prefs.getString(_usesKey) ?? '{}') as Map);
  } catch (_) {/* start fresh */}
  uses[id] = ((uses[id] as num?) ?? 0).toInt() + 1;
  await prefs.setString(_usesKey, jsonEncode(uses));
}

/// The home shell's Scaffold, so any tab's ☰ button can open its menu drawer.
final homeScaffoldKey = GlobalKey<ScaffoldState>();

/// Top-left ☰ on every main tab: opens the whole menu (tabs, every More entry, settings).
class MenuButton extends StatelessWidget {
  const MenuButton({super.key});
  @override
  Widget build(BuildContext context) => IconButton(tooltip: 'Menu', icon: const Icon(Icons.menu), onPressed: () => homeScaffoldKey.currentState?.openDrawer());
}

class MoreScreen extends StatefulWidget {
  const MoreScreen({super.key});
  @override
  State<MoreScreen> createState() => _MoreScreenState();
}

class _MoreScreenState extends State<MoreScreen> {
  static const _key = _usesKey, _recentKey = 'more.recent.v1';
  Map<String, int> _uses = {};
  List<String> _recent = []; // ids, most recently opened first
  String _mailWarning = ''; // accounts that need reconnecting (shown on Mail & People)

  @override
  void initState() {
    super.initState();
    _loadUses();
    WidgetsBinding.instance.addPostFrameCallback((_) => _loadMail());
  }

  Future<void> _loadUses() async {
    final prefs = await SharedPreferences.getInstance();
    final raw = prefs.getString(_key), recent = prefs.getStringList(_recentKey) ?? [];
    if (!mounted) return;
    try {
      setState(() {
        if (raw != null) _uses = (jsonDecode(raw) as Map).map((k, v) => MapEntry('$k', (v as num).toInt()));
        _recent = recent;
      });
    } catch (_) {/* start fresh */}
  }

  Future<void> _loadMail() async {
    final s = SessionScope.read(context);
    if (!(s.user?.owner ?? false)) return;
    try {
      final d = await SettingsApi(s).load('emails');
      final broken = maps(d['accounts']).where((a) => str(a['lastError']).isNotEmpty).map((a) => str(a['email'])).toList();
      if (mounted) setState(() => _mailWarning = broken.isEmpty ? '' : '${broken.length} need${broken.length == 1 ? 's' : ''} reconnecting: ${broken.join(', ')}');
    } on ApiException {
      // No warning shown.
    }
  }

  Future<void> _open(MoreEntry e, Session s) async {
    setState(() {
      _uses = {..._uses, e.id: (_uses[e.id] ?? 0) + 1};
      _recent = [e.id, ..._recent.where((id) => id != e.id)].take(10).toList();
    });
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_key, jsonEncode(_uses));
    await prefs.setStringList(_recentKey, _recent);
    if (!mounted) return;
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => e.build(s)));
    if (e.id == 'emails') _loadMail();
  }

  @override
  Widget build(BuildContext context) {
    final session = SessionScope.of(context);
    final user = session.user;
    final t = Theme.of(context);
    final owner = user?.owner ?? false;
    final visible = [for (final e in moreEntries) if (e.owner ? owner : (e.permission.isEmpty || (user?.can(e.permission) ?? true))) e];
    // Most opened first; ties keep the starting order.
    final order = {for (var i = 0; i < moreEntries.length; i++) moreEntries[i].id: i};
    visible.sort((a, b) {
      final d = (_uses[b.id] ?? 0).compareTo(_uses[a.id] ?? 0);
      return d != 0 ? d : order[a.id]!.compareTo(order[b.id]!);
    });
    // Last 3 opened (newest first), from what this user can see.
    final byId = {for (final e in visible) e.id: e};
    final recent = [for (final id in _recent) if (byId[id] != null) byId[id]!].take(3).toList();
    Widget tile(MoreEntry e) => ListTile(leading: Icon(e.icon), title: Text(e.title), trailing: const Icon(Icons.history, size: 18), onTap: () => _open(e, session));
    Widget header(String s) => Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text(s, style: t.textTheme.labelSmall?.copyWith(letterSpacing: 1, fontWeight: FontWeight.w700)));
    return Scaffold(
      appBar: AppBar(title: const Text('More')),
      body: ListView(children: [
        if (recent.isNotEmpty) ...[
          header('RECENT'),
          for (final e in recent) tile(e),
          const Divider(),
        ],
        header('ALL · MOST USED FIRST'),
        for (final e in visible)
          ListTile(
            leading: Icon(e.icon, color: e.id == 'emails' && _mailWarning.isNotEmpty ? t.colorScheme.error : null),
            title: Text(e.title),
            subtitle: e.id == 'emails' && _mailWarning.isNotEmpty
                ? Text(_mailWarning, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: t.colorScheme.error))
                : e.subtitle.isEmpty ? null : Text(e.subtitle),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => _open(e, session),
          ),
        const Divider(),
        header('ACCOUNT'),
        ListTile(leading: const Icon(Icons.person_outline), title: Text(user?.name ?? 'Signed in'), subtitle: Text(Uri.parse(session.server).host)),
        FutureBuilder<PackageInfo>(
          future: PackageInfo.fromPlatform(),
          builder: (_, s) => ListTile(
            leading: const Icon(Icons.info_outline),
            title: Text('App ${s.data?.version ?? ''}${s.data != null ? ' (${s.data!.buildNumber})' : ''}'),
            subtitle: session.serverVersion.isNotEmpty ? Text('Server v${session.serverVersion}') : null,
          ),
        ),
        ListTile(
          leading: Icon(Icons.logout, color: t.colorScheme.error),
          title: Text('Sign out', style: TextStyle(color: t.colorScheme.error)),
          onTap: () async {
            final ok = await showDialog<bool>(
              context: context,
              builder: (c) => AlertDialog(
                title: const Text('Sign out of AadOS on this device?'),
                actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Sign out'))],
              ),
            );
            if (ok != true) return;
            await InboxController.clearCache();
            await AppBadge.clear();
            await WebSectionScreen.clearCookies();
            await session.signOut();
          },
        ),
      ]),
    );
  }
}

/// Top-right button on every tab: More moved out of the bottom bar to make room for SM NAC and SM W.
class MoreButton extends StatelessWidget {
  const MoreButton({super.key});
  @override
  Widget build(BuildContext context) => IconButton(
        tooltip: 'More',
        icon: const Icon(Icons.apps),
        onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const MoreScreen())),
      );
}
