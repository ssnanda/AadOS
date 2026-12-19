import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../asana/asana_api.dart' show AsanaTask;
import '../calendar/calendar_api.dart' show CalEvent, CalendarApi, ymd;

import '../core/format.dart';
import '../core/scope.dart';
import '../core/theme.dart';
import '../core/ui.dart' show maps, mapOf, str;
import '../jobs/jobs_api.dart';
import '../jobs/jobs_card.dart';
import '../jobs/jobs_screen.dart';
import '../lunch/lunch.dart';
import '../lunch/lunch_alerts.dart';
import '../lunch/lunch_card.dart';
import '../messages/messages_screen.dart';
import '../more/web_section_screen.dart';
import '../email/mail_api.dart';
import '../email/models.dart';
import '../email/widgets.dart';
import '../more/more_screen.dart' show MenuButton, MoreButton;

/// Home: Background Jobs (owner), School hot lunch (order reminder, today's or tomorrow's lunch), Saved (coupons, gift cards, what expires soon, travel in the next 7 days), Views (with unread), Today (the rest of today's events and the Asana tasks due),
/// mail metrics, then sections the bottom bar does not already show (Messages, AJMCP activity) and Benefits (collapsed).
/// Mail tiles open Mail; section tiles open their tab or page. Asana and the SM tabs carry their counts on the bottom bar.
/// Uses the inbox API with no account picked, so its counts cover every mailbox (the "recent" list keeps the call small).
class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key, required this.mail, required this.onOpen, required this.onTab, required this.asanaDue, required this.sharedUnread, this.calendar, this.asanaTasks, this.onRefresh});
  final MailApi mail;
  /// null without calendar permission (no events in Today).
  final CalendarApi? calendar;
  /// Asana tasks due today or overdue (loaded by the Asana tab at start).
  final ValueListenable<List<AsanaTask>>? asanaTasks;
  /// Pull to refresh: the shell refreshes the shared-mailbox and Asana counts too.
  final VoidCallback? onRefresh;
  final void Function(InboxQuery) onOpen;
  /// Switch to a bottom tab ('asana', 'shared' …).
  final void Function(String) onTab;
  final ValueListenable<int> asanaDue;
  /// Shared-mailbox unread per side ('nanda', 'wozig'; '' = neither).
  final ValueListenable<Map<String, int>> sharedUnread;

  @override
  State<DashboardScreen> createState() => DashboardScreenState();
}

class DashboardScreenState extends State<DashboardScreen> {
  static const _query = InboxQuery(view: 'recent');
  InboxPage? _data;
  String _error = '';
  bool _loading = false;
  int? _messages, _ajmcp, _ajmcpProblems; // null = not loaded / not available
  List<CalEvent>? _events; // what is left of today; null = not loaded
  List<_Trip>? _trips; // travel today … next 7 days; null = not loaded / not available
  List<Job>? _jobs; // background jobs (owner); null = not loaded / not available
  LunchData? _lunch; // school hot lunch; null = not loaded / not available
  bool _lunchAlertsOn = true;
  bool _benefitsOpen = false;
  static const _benefitsKey = 'dashboard.benefitsOpen';

  @override
  void initState() {
    super.initState();
    SharedPreferences.getInstance().then((p) {
      if (mounted) setState(() => _benefitsOpen = p.getBool(_benefitsKey) ?? false);
    });
    reload();
  }

  void _toggleBenefits() {
    setState(() => _benefitsOpen = !_benefitsOpen);
    SharedPreferences.getInstance().then((p) => p.setBool(_benefitsKey, _benefitsOpen));
  }

  /// Fresh counts (the shell calls this whenever the tab is shown). [sync] first checks the mailboxes for new mail.
  Future<void> reload({bool sync = false}) async {
    if (_loading) return;
    setState(() => _loading = true);
    _loadSections();
    try {
      if (sync) await widget.mail.liveSync(const InboxQuery(), force: true);
      final d = await widget.mail.list(_query);
      if (mounted) setState(() { _data = d; _error = ''; });
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// School hot lunch, and the phone's 6 AM / 4 PM alerts from it (the shell also calls this when the app comes back).
  /// A failed load keeps what is shown and what is scheduled.
  Future<void> loadLunch() async {
    final s = SessionScope.read(context);
    if (!(s.user?.can('emails') ?? true)) return;
    final token = s.token;
    try {
      final d = LunchData.fromJson(await s.api.get('/api/mobile/emails/lunch', timeout: const Duration(seconds: 60)));
      if (!mounted || s.token != token) return; // signed out meanwhile: schedule nothing
      setState(() => _lunch = d);
      final on = await LunchAlerts.update(d.entries);
      if (mounted) setState(() => _lunchAlertsOn = on);
    } catch (_) {/* offline, or a server without this yet */}
  }

  int _count(String key) => _data?.counts[key] ?? 0;

  /// Messages unread and AJMCP activity, each on its own (slow or missing ones never hold up the mail counts).
  void _loadSections() {
    final s = SessionScope.read(context);
    final user = s.user;
    final cal = widget.calendar;
    if (cal != null) {
      final now = DateTime.now();
      cal.page(view: 'day', date: ymd(now)).then((p) {
        final today = p.days.where((d) => d.date == ymd(now)).expand((d) => d.events).where((e) => e.allDay || e.end.isAfter(now)).toList()
          ..sort((a, b) => a.allDay != b.allDay ? (a.allDay ? -1 : 1) : a.start.compareTo(b.start));
        final seen = <String>{};
        if (mounted) setState(() => _events = today.where((e) => seen.add('${e.title}|${e.startRaw}')).toList());
      }).catchError((_) {});
    }
    loadLunch();
    if (user?.can('emails') ?? true) {
      // Travel-category emails parsed on the server (same as the web Dashboard and Travel page).
      s.api.get('/api/mobile/emails/travel', timeout: const Duration(seconds: 60)).then((r) {
        if (mounted) setState(() => _trips = [for (final x in maps(mapOf(r)['trips'])) _Trip.fromJson(x)]);
      }).catchError((_) {});
    }
    if (user?.can('messages') ?? true) {
      s.api.get('/messages/data', timeout: const Duration(seconds: 60)).then((r) {
        if (mounted) setState(() => _messages = ((mapOf(r)['unread'] as List?) ?? const []).length);
      }).catchError((_) {});
    }
    if (user?.owner ?? false) {
      _loadJobs();
      s.api.post('/ajmcp/api', {'op': 'activity'}).then((r) {
        final entries = maps(mapOf(mapOf(r)['activity'])['entries']);
        bool bad(Map<String, dynamic> e) => e['running'] != true && ((num.tryParse(str(e['status'])) ?? 0) >= 400 || str(e['error']).isNotEmpty);
        if (mounted) setState(() { _ajmcp = entries.length; _ajmcpProblems = entries.where(bad).length; });
      }).catchError((_) {});
    }
  }

  Future<void> _loadJobs() async {
    try {
      final jobs = await JobsApi(SessionScope.read(context).api).load();
      if (mounted) setState(() => _jobs = jobs);
    } catch (_) {/* offline, or a server without this yet */}
  }

  Future<void> _openJobs() async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => JobsScreen(api: JobsApi(SessionScope.read(context).api))));
    if (mounted) _loadJobs();
  }

  void _push(Widget Function() page) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => page()));

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context), d = _data;
    final checked = d?.accounts.map((a) => a.lastChecked).whereType<DateTime>().fold<DateTime?>(null, (p, x) => p == null || x.isAfter(p) ? x : p);
    final errors = d?.accounts.where((a) => a.lastError.isNotEmpty).toList() ?? const <MailAccount>[];
    Widget header(String text) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 6),
          child: Text(text, style: t.textTheme.labelSmall?.copyWith(letterSpacing: 1, fontWeight: FontWeight.w700)),
        );
    final metrics = <(IconData, String, int, InboxQuery, Color)>[
      (Icons.mark_email_unread_outlined, 'Unread', _count('unread'), const InboxQuery(), AppColors.accent),
      // Property tiles (same views as the inbox's top strip).
      (Icons.home_work_outlined, 'Leads', _count('leads'), const InboxQuery(view: 'leads'), AppColors.follow),
      (Icons.print_outlined, 'Scanned Docs', _count('scans'), const InboxQuery(view: 'scans'), Colors.blueGrey),
      (Icons.account_balance_outlined, 'Rentec ACH failures', _count('rentec'), const InboxQuery(view: 'rentec'), AppColors.action),
      (Icons.payments_outlined, 'P2P to post', _count('cashapp'), const InboxQuery(view: 'cashapp'), AppColors.action),
      // Credit-card alerts marked Dispute (on the web); hidden at zero like the other metrics.
      (Icons.report_problem_outlined, 'Dispute', _count('disputes'), const InboxQuery(view: 'disputes'), AppColors.danger),
    ];
    // Saved coupons / gift cards (counts) and those expiring in the next 30 days, soonest first.
    final today = ymd(DateTime.now()), soon = ymd(DateTime.now().add(const Duration(days: 30)));
    final coupons = d?.savedCoupons ?? const <SavedEmailValue>[], gifts = d?.savedGiftCards ?? const <SavedEmailValue>[];
    bool exp(SavedEmailValue x) => x.expiresOn.isNotEmpty && x.expiresOn.compareTo(today) >= 0 && x.expiresOn.compareTo(soon) <= 0;
    final expiring = [for (final x in coupons) if (exp(x)) ('coupon', x), for (final x in gifts) if (exp(x)) ('gift-card', x)]
      ..sort((a, b) => a.$2.expiresOn.compareTo(b.$2.expiresOn));
    return Scaffold(
      appBar: AppBar(
        leading: const MenuButton(),
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Dashboard'),
          Text(
            _loading ? 'Updating…' : '${_count('unread')} unread${checked != null ? ' · checked ${shortTime(checked)}' : ''}',
            style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.onSurfaceVariant),
          ),
        ]),
        actions: const [MoreButton()],
      ),
      body: RefreshIndicator(
        onRefresh: () {
          widget.onRefresh?.call();
          return reload(sync: true);
        },
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            if (_loading && d == null) const LinearProgressIndicator(minHeight: 2),
            Wrap(children:[
              for(final (target,label,icon) in [
                (DashboardTarget.attention,'Needs your attention · Weekly review',Icons.checklist),
                if(SessionScope.of(context).user?.can('assistant')??false)
                  (DashboardTarget.briefing,'AI briefing',Icons.auto_awesome),
              ]) TextButton.icon(icon:Icon(icon),label:Text(label),onPressed:()=>_push(()=>WebSectionScreen(session:SessionScope.read(context),title:label,path:'/',target:target))),
            ]),
            if (_jobs case final jobs? when jobs.isNotEmpty) JobsCard(jobs: jobs, onTap: _openJobs),
            if (_lunch case final lunch?)
              LunchCard(
                data: lunch,
                alertsOn: _lunchAlertsOn,
                onMonth: () => _push(() => WebSectionScreen(session: SessionScope.read(context), title: 'Hot lunch', path: lunch.href)),
                onReminder: (r) => widget.onOpen(InboxQuery(view: 'all', q: r.subject)),
              ),
            if (d != null && (coupons.isNotEmpty || gifts.isNotEmpty || (_trips?.isNotEmpty ?? false)))
              _SavedCard(
                coupons: coupons.length,
                giftCards: gifts.length,
                expiring: expiring,
                trips: _trips,
                onSaved: (kind, [q = '']) => widget.onOpen(InboxQuery(view: 'all', saved: kind, q: q)),
                onTravel: () => _push(() => WebSectionScreen(session: SessionScope.read(context), title: 'Travel', path: '/travel')),
              ),
            // Views: one expandable list with unread counts.
            if ((d?.views ?? const []).isNotEmpty)
              ExpansionTile(
                leading: const Icon(Icons.dashboard_customize_outlined),
                title: const Text('Views', style: TextStyle(fontWeight: FontWeight.w700)),
                initiallyExpanded: true,
                shape: const Border(),
                childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                children: [
                  Align(
                    alignment: Alignment.centerLeft,
                    child: Wrap(spacing: 8, runSpacing: 8, children: [
                      for (final v in d!.views)
                        ActionChip(
                          avatar: Icon(viewIcon(v.parser), size: 18),
                          label: Text.rich(TextSpan(children: [
                            TextSpan(text: v.name),
                            if (v.unread > 0) TextSpan(text: '  ${v.unread}', style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.accent)),
                          ])),
                          onPressed: () => widget.onOpen(InboxQuery(view: 'all', pipeline: v.id)),
                        ),
                    ]),
                  ),
                ],
              ),
            if (_error.isNotEmpty) _Notice(_error),
            for (final a in errors) _Notice('${a.email}: ${a.lastError}'),
            if (widget.calendar != null || widget.asanaTasks != null)
              ValueListenableBuilder<List<AsanaTask>>(
                valueListenable: widget.asanaTasks ?? ValueNotifier(const []),
                builder: (context, tasks, _) => _TodayCard(
                  events: _events,
                  tasks: tasks,
                  showEvents: widget.calendar != null,
                  onCalendar: () => widget.onTab('calendar'),
                  onAsana: () => widget.onTab('asana'),
                ),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
              child: GridView.count(
                crossAxisCount: 2,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: 8,
                crossAxisSpacing: 8,
                childAspectRatio: 2.4,
                children: [
                  // Like the inbox strip: a metric with nothing in it is hidden.
                  for (final (icon, label, n, q, color) in metrics)
                    if (n > 0) _Metric(icon: icon, label: label, count: n, color: color, onTap: () => widget.onOpen(q)),
                ],
              ),
            ),
            header('SECTIONS'),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: ListenableBuilder(
                listenable: Listenable.merge([widget.asanaDue, widget.sharedUnread]),
                builder: (context, _) {
                  // Asana, SM NAC and SM W are not repeated here: the bottom bar shows them, with their counts, whenever
                  // they have something.
                  final s = SessionScope.of(context), user = s.user, owner = user?.owner ?? false;
                  final tiles = <Widget>[
                    if (user?.can('messages') ?? true) _Section(icon: Icons.sms_outlined, label: 'Messages', count: _messages ?? 0, color: AppColors.accent, onTap: () => _push(() => MessagesScreen(api: s.api))),
                    if (owner)
                      _Section(
                        icon: Icons.hub_outlined,
                        label: (_ajmcpProblems ?? 0) > 0 ? 'AJMCP · $_ajmcpProblems problem${_ajmcpProblems == 1 ? '' : 's'}' : 'AJMCP activity',
                        count: _ajmcp ?? 0,
                        color: (_ajmcpProblems ?? 0) > 0 ? AppColors.danger : AppColors.ai,
                        onTap: () => _push(() => WebSectionScreen(session: s, title: 'AJMCP', path: '/ajmcp')),
                      ),
                  ];
                  return GridView.count(
                    crossAxisCount: 2,
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    mainAxisSpacing: 8,
                    crossAxisSpacing: 8,
                    childAspectRatio: 2.4,
                    children: tiles,
                  );
                },
              ),
            ),
            // Benefits: one tile with a sub-tile per benefit; each opens the web Benefits page on that benefit.
            if (SessionScope.of(context).user?.can('benefits') ?? true)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
                child: _BenefitsCard(expanded: _benefitsOpen, onToggle: _toggleBenefits, open: (id, label) {
                  final s = SessionScope.read(context);
                  _push(() => WebSectionScreen(session: s, title: label, path: id.isEmpty ? '/benefits' : '/benefits?c=$id'));
                }),
              ),
          ],
        ),
      ),
    );
  }
}

/// The Benefits dashboard tile. Ids match CATEGORIES in apps/web/src/lib/finance/benefits.ts.
class _BenefitsCard extends StatelessWidget {
  const _BenefitsCard({required this.open, required this.expanded, required this.onToggle});
  final void Function(String id, String label) open;
  /// Collapsed: one row (the grid rarely changes); the choice is remembered on this phone.
  final bool expanded;
  final VoidCallback onToggle;

  static const _items = <(String, IconData, String)>[
    ('medical', Icons.local_hospital_outlined, 'Health'),
    ('vision', Icons.visibility_outlined, 'Vision'),
    ('dental', Icons.sentiment_satisfied_alt_outlined, 'Dental'),
    ('hsa', Icons.savings_outlined, 'HSA'),
    ('fsa', Icons.account_balance_wallet_outlined, 'FSAs'),
    ('life', Icons.favorite_border, 'Life'),
    ('disability', Icons.accessible_outlined, 'Disability'),
    ('eap', Icons.support_agent_outlined, 'EAP'),
    ('legal', Icons.gavel_outlined, 'Legal'),
    ('voluntary', Icons.umbrella_outlined, 'Voluntary'),
  ];

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    const color = AppColors.accent;
    return Material(
      color: t.colorScheme.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: t.dividerColor.withValues(alpha: 0.4))),
      clipBehavior: Clip.antiAlias,
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          onTap: onToggle,
          child: Padding(
            padding: EdgeInsets.fromLTRB(12, 10, 8, expanded ? 6 : 10),
            child: Row(children: [
              const Icon(Icons.health_and_safety_outlined, color: color, size: 24),
              const SizedBox(width: 10),
              const Expanded(child: Text('Benefits', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15))),
              TextButton(
                onPressed: () => open('', 'Benefits'),
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
                child: Text('Overview', style: t.textTheme.labelMedium?.copyWith(color: color, fontWeight: FontWeight.w700)),
              ),
              Icon(expanded ? Icons.expand_less : Icons.expand_more, color: color, size: 22),
            ]),
          ),
        ),
        if (expanded)
        Padding(
          padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
          child: GridView.count(
            crossAxisCount: 5,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 4,
            crossAxisSpacing: 4,
            childAspectRatio: 0.95,
            children: [
              for (final (id, icon, label) in _items)
                InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () => open(id, label),
                  child: Ink(
                    decoration: BoxDecoration(color: color.withValues(alpha: 0.06), borderRadius: BorderRadius.circular(10)),
                    child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                      Icon(icon, color: color, size: 22),
                      const SizedBox(height: 4),
                      Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: t.colorScheme.onSurface)),
                    ]),
                  ),
                ),
            ],
          ),
        ),
      ]),
    );
  }
}

/// Today: what is left of today's events (now / in N min for the next ones) and the Asana tasks due today or overdue.
class _TodayCard extends StatelessWidget {
  const _TodayCard({required this.events, required this.tasks, required this.showEvents, required this.onCalendar, required this.onAsana});
  final List<CalEvent>? events;
  final List<AsanaTask> tasks;
  final bool showEvents;
  final VoidCallback onCalendar, onAsana;

  static String _when(CalEvent e, DateTime now) {
    if (e.allDay) return 'All day';
    if (!e.start.isAfter(now)) return 'Now';
    final m = e.start.difference(now).inMinutes;
    return m < 60 ? 'In $m min' : DateFormat.jm().format(e.start);
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context), cs = t.colorScheme, now = DateTime.now(), today = ymd(now);
    final evs = events ?? const <CalEvent>[], shown = evs.take(4).toList(), topTasks = tasks.take(3).toList();
    Widget row({required Widget lead, required String title, String sub = '', Color? subColor, required VoidCallback onTap}) => InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(width: 64, child: lead),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5)),
                  if (sub.isNotEmpty) Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: subColor ?? cs.onSurfaceVariant)),
                ]),
              ),
            ]),
          ),
        );
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      decoration: BoxDecoration(color: cs.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: t.dividerColor.withValues(alpha: 0.4))),
      padding: const EdgeInsets.only(bottom: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
          child: Row(children: [
            const Icon(Icons.today_outlined, color: AppColors.accent, size: 22),
            const SizedBox(width: 10),
            const Text('Today', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15)),
            const SizedBox(width: 8),
            Text(DateFormat('EEE, MMM d').format(now), style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
          ]),
        ),
        if (showEvents) ...[
          if (events == null) const Padding(padding: EdgeInsets.fromLTRB(12, 4, 12, 4), child: LinearProgressIndicator(minHeight: 2)),
          if (events != null && evs.isEmpty) row(lead: Icon(Icons.event_available_outlined, size: 18, color: cs.onSurfaceVariant), title: 'No more events today', onTap: onCalendar),
          for (final e in shown)
            row(
              lead: Text(_when(e, now), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: _when(e, now) == 'Now' || _when(e, now).startsWith('In ') ? AppColors.accent : cs.onSurfaceVariant)),
              title: e.title,
              sub: e.location,
              onTap: onCalendar,
            ),
          if (evs.length > shown.length) row(lead: const SizedBox(), title: '+${evs.length - shown.length} more events', subColor: AppColors.accent, onTap: onCalendar),
        ],
        if (topTasks.isNotEmpty) ...[
          const Divider(height: 8, indent: 12, endIndent: 12),
          for (final task in topTasks)
            row(
              lead: Text(
                task.dueDay == today ? 'Due today' : 'Overdue',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: task.dueDay == today ? const Color(0xFF1E8E4E) : AppColors.danger),
              ),
              title: task.name,
              sub: task.dueDay == today ? '' : 'Due ${task.dueDay}',
              onTap: onAsana,
            ),
          if (tasks.length > topTasks.length) row(lead: const SizedBox(), title: '+${tasks.length - topTasks.length} more in Asana', onTap: onAsana),
        ],
      ]),
    );
  }
}

class _Metric extends StatelessWidget {
  const _Metric({required this.icon, required this.label, required this.count, required this.color, required this.onTap});
  final IconData icon;
  final String label;
  final int count;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Material(
      color: t.colorScheme.surface,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: t.dividerColor.withValues(alpha: 0.4))),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(children: [
            Icon(icon, color: color, size: 22),
            const SizedBox(width: 8),
            Expanded(child: Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13))),
            Text('$count', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800, color: color)),
          ]),
        ),
      ),
    );
  }
}

/// A section tile: icon with a count badge, and the name.
class _Section extends StatelessWidget {
  const _Section({required this.icon, required this.label, required this.count, required this.color, required this.onTap});
  final IconData icon;
  final String label;
  final int count;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    return Material(
      color: color.withValues(alpha: 0.07),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: color.withValues(alpha: 0.3))),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          child: Row(children: [
            Badge(
              isLabelVisible: count > 0,
              label: Text(count > 999 ? '999+' : '$count'),
              backgroundColor: color,
              textColor: Colors.white,
              offset: const Offset(10, -8),
              child: Icon(icon, color: color, size: 26),
            ),
            const SizedBox(width: 14),
            Expanded(child: Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13, color: t.colorScheme.onSurface))),
          ]),
        ),
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Container(
        width: double.infinity,
        margin: const EdgeInsets.fromLTRB(12, 8, 12, 0),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        decoration: BoxDecoration(color: AppColors.danger.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(8)),
        child: Text(text, style: const TextStyle(color: AppColors.danger, fontSize: 12.5)),
      );
}

/// One trip from /api/mobile/emails/travel (dates YYYY-MM-DD, times as written in the email).
class _Trip {
  _Trip.fromJson(Map<String, dynamic> j)
      : key = str(j['key']), kind = str(j['kind']), subject = str(j['subject']), sender = str(j['sender']),
        startDate = str(j['startDate']), startTime = str(j['startTime']), startLabel = str(j['startLabel']),
        endDate = str(j['endDate']), endTime = str(j['endTime']), endLabel = str(j['endLabel']),
        location = str(j['location']), route = str(j['route']), confirmation = str(j['confirmation']);
  final String key, kind, subject, sender, startDate, startTime, startLabel, endDate, endTime, endLabel, location, route, confirmation;

  IconData get icon => switch (kind) { 'flight' => Icons.flight, 'car' => Icons.directions_car_outlined, 'hotel' => Icons.hotel_outlined, 'train' => Icons.train_outlined, _ => Icons.luggage_outlined };
  String get kindLabel => switch (kind) { 'flight' => 'Flight', 'car' => 'Car rental', 'hotel' => 'Stay', 'train' => 'Train', _ => 'Trip' };
}

/// Days from today to a YYYY-MM-DD day (negative = past).
int _daysTo(String day) {
  final d = DateTime.tryParse(day), n = DateTime.now();
  return d == null ? 0 : DateTime(d.year, d.month, d.day).difference(DateTime(n.year, n.month, n.day)).inDays;
}

/// 'Today', 'Tomorrow', or 'Fri, Dec 19' (with 'in N days' inside a week).
String _dayLabel(String day) {
  final d = DateTime.tryParse(day);
  if (d == null) return '';
  final n = _daysTo(day), pretty = DateFormat('EEE, MMM d').format(d);
  return n == 0 ? 'Today' : n == 1 ? 'Tomorrow' : n > 1 && n < 7 ? '$pretty · in $n days' : pretty;
}

String _senderName(String s) {
  final n = s.replaceAll(RegExp(r'<.*>'), '').replaceAll('"', '').trim();
  return n.isEmpty ? s : n;
}

/// Saved coupons / gift cards with counts, what expires in the next 30 days (red inside a week), and travel today …
/// the next 7 days (the web Dashboard shows the same strip).
class _SavedCard extends StatelessWidget {
  const _SavedCard({required this.coupons, required this.giftCards, required this.expiring, required this.trips, required this.onSaved, required this.onTravel});
  final int coupons, giftCards;
  final List<(String, SavedEmailValue)> expiring;
  final List<_Trip>? trips;
  final void Function(String kind, [String q]) onSaved;
  final VoidCallback onTravel;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context), cs = t.colorScheme, shown = expiring.take(6).toList(), list = trips ?? const <_Trip>[];
    Widget chip(IconData icon, String label, String count, Color color, VoidCallback onTap) => ActionChip(
          avatar: Icon(icon, size: 18, color: color),
          label: Text.rich(TextSpan(children: [TextSpan(text: label), TextSpan(text: '  $count', style: TextStyle(fontWeight: FontWeight.w800, color: color))])),
          onPressed: onTap,
        );
    Widget row({required IconData icon, required Color color, required String title, required String sub, required String trail, required VoidCallback onTap}) => InkWell(
          onTap: onTap,
          child: Container(
            margin: const EdgeInsets.fromLTRB(12, 0, 12, 4),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
            decoration: BoxDecoration(color: color.withValues(alpha: 0.06), borderRadius: BorderRadius.circular(8), border: Border(left: BorderSide(color: color, width: 3))),
            child: Row(children: [
              Icon(icon, size: 18, color: color),
              const SizedBox(width: 8),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                  if (sub.isNotEmpty) Text(sub, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                ]),
              ),
              const SizedBox(width: 8),
              Text(trail, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w800, color: color)),
            ]),
          ),
        );
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      decoration: BoxDecoration(color: cs.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: t.dividerColor.withValues(alpha: 0.4))),
      padding: const EdgeInsets.only(top: 8, bottom: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
          child: Wrap(spacing: 8, runSpacing: 6, children: [
            chip(Icons.local_offer_outlined, 'Coupons', '$coupons', AppColors.star, () => onSaved('coupon')),
            chip(Icons.card_giftcard_outlined, 'Gift cards', '$giftCards', AppColors.star, () => onSaved('gift-card')),
            if (expiring.isNotEmpty) chip(Icons.hourglass_bottom, 'Expiring soon', '${expiring.length}', AppColors.danger, () => onSaved(expiring.first.$1)),
            chip(Icons.flight_outlined, 'Travel · 7 days', trips == null ? '…' : '${list.length}', AppColors.accent, onTravel),
          ]),
        ),
        for (final (kind, x) in shown)
          () {
            final n = _daysTo(x.expiresOn);
            return row(
              icon: kind == 'gift-card' ? Icons.card_giftcard_outlined : Icons.local_offer_outlined,
              color: n <= 7 ? AppColors.danger : AppColors.action,
              title: _senderName(x.sender),
              sub: x.subject,
              trail: n == 0 ? 'Expires today' : n == 1 ? 'Expires tomorrow' : '${DateFormat('MMM d').format(DateTime.parse(x.expiresOn))} · ${n}d',
              onTap: () => onSaved(kind, x.subject),
            );
          }(),
        if (expiring.length > shown.length)
          Padding(padding: const EdgeInsets.fromLTRB(14, 0, 12, 4), child: Text('+${expiring.length - shown.length} more expiring', style: const TextStyle(fontSize: 12, color: AppColors.accent, fontWeight: FontWeight.w700))),
        for (final trip in list)
          row(
            icon: trip.icon,
            color: _daysTo(trip.startDate) <= 0 ? AppColors.danger : AppColors.accent,
            title: '${trip.startLabel.isEmpty ? trip.kindLabel : trip.startLabel} ${_dayLabel(trip.startDate)}${trip.startTime.isEmpty ? '' : ' ${trip.startTime}'}',
            sub: [trip.route, trip.location].where((x) => x.isNotEmpty).join(' · ').isEmpty ? trip.subject : [trip.route, trip.location].where((x) => x.isNotEmpty).join(' · '),
            trail: trip.endDate.isEmpty ? (trip.confirmation.isEmpty ? '' : '#${trip.confirmation}') : '${trip.endLabel.isEmpty ? 'Ends' : trip.endLabel} ${_dayLabel(trip.endDate)}',
            onTap: onTravel,
          ),
      ]),
    );
  }
}
