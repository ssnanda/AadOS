import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../core/format.dart';
import '../core/scope.dart';
import '../core/theme.dart';
import '../core/ui.dart' show maps, mapOf, str;
import '../messages/messages_screen.dart';
import '../more/web_section_screen.dart';
import '../email/mail_api.dart';
import '../email/models.dart';
import '../email/widgets.dart';
import '../more/more_screen.dart' show MenuButton, MoreButton;

/// Home: Views, mail metrics, then the other sections with their counts (Asana due, Shared mailboxes unread,
/// Messages unread, AJMCP activity). Mail tiles open Mail; section tiles open their tab or page.
/// Uses the inbox API with no account picked, so its counts cover every mailbox (the "recent" list keeps the call small).
class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key, required this.mail, required this.onOpen, required this.onTab, required this.asanaDue, required this.sharedUnread});
  final MailApi mail;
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

  @override
  void initState() {
    super.initState();
    reload();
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

  int _count(String key) => _data?.counts[key] ?? 0;

  /// Messages unread and AJMCP activity, each on its own (slow or missing ones never hold up the mail counts).
  void _loadSections() {
    final s = SessionScope.read(context);
    final user = s.user;
    if (user?.can('messages') ?? true) {
      s.api.get('/messages/data', timeout: const Duration(seconds: 60)).then((r) {
        if (mounted) setState(() => _messages = ((mapOf(r)['unread'] as List?) ?? const []).length);
      }).catchError((_) {});
    }
    if (user?.owner ?? false) {
      s.api.post('/ajmcp/api', {'op': 'activity'}).then((r) {
        final entries = maps(mapOf(mapOf(r)['activity'])['entries']);
        bool bad(Map<String, dynamic> e) => e['running'] != true && ((num.tryParse(str(e['status'])) ?? 0) >= 400 || str(e['error']).isNotEmpty);
        if (mounted) setState(() { _ajmcp = entries.length; _ajmcpProblems = entries.where(bad).length; });
      }).catchError((_) {});
    }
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
      (Icons.local_offer_outlined, 'Coupons', d?.savedCoupons.length ?? 0, const InboxQuery(view: 'all', saved: 'coupon'), AppColors.star),
      (Icons.card_giftcard_outlined, 'Gift Cards', d?.savedGiftCards.length ?? 0, const InboxQuery(view: 'all', saved: 'gift-card'), AppColors.star),
    ];
    return Scaffold(
      appBar: AppBar(
        leading: const MenuButton(),
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Dashboard'),
          Text(
            _loading ? 'Updating…' : '${_count('all')} emails${checked != null ? ' · checked ${shortTime(checked)}' : ''}',
            style: t.textTheme.labelSmall?.copyWith(color: t.colorScheme.onSurfaceVariant),
          ),
        ]),
        actions: const [MoreButton()],
      ),
      body: RefreshIndicator(
        onRefresh: () => reload(sync: true),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.only(bottom: 24),
          children: [
            if (_loading && d == null) const LinearProgressIndicator(minHeight: 2),
            // Views are part of the Dashboard, at the top: one expandable list, no counts.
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
                        ActionChip(avatar: Icon(viewIcon(v.parser), size: 18), label: Text(v.name), onPressed: () => widget.onOpen(InboxQuery(view: 'all', pipeline: v.id))),
                    ]),
                  ),
                ],
              ),
            if (_error.isNotEmpty) _Notice(_error),
            for (final a in errors) _Notice('${a.email}: ${a.lastError}'),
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
                  final s = SessionScope.of(context), user = s.user, owner = user?.owner ?? false;
                  final tiles = <Widget>[
                    if (user?.can('asana') ?? true) _Section(icon: Icons.task_alt_outlined, label: 'Asana due', count: widget.asanaDue.value, color: AppColors.action, onTap: () => widget.onTab('asana')),
                    if (user?.can('emails') ?? true) ...[
                      _Section(icon: Icons.move_to_inbox_outlined, label: 'SM NAC', count: widget.sharedUnread.value['nanda'] ?? 0, color: Colors.blue.shade600, onTap: () => widget.onTab('nanda')),
                      _Section(icon: Icons.inbox_outlined, label: 'SM W', count: widget.sharedUnread.value['wozig'] ?? 0, color: Colors.blue.shade600, onTap: () => widget.onTab('wozig')),
                    ],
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
            if (SessionScope.of(context).user?.can('finance') ?? true)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
                child: _BenefitsCard(open: (id, label) {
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
  const _BenefitsCard({required this.open});
  final void Function(String id, String label) open;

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
          onTap: () => open('', 'Benefits'),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 8, 6),
            child: Row(children: [
              const Icon(Icons.health_and_safety_outlined, color: color, size: 24),
              const SizedBox(width: 10),
              const Expanded(child: Text('Benefits', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 15))),
              Text('Overview', style: t.textTheme.labelMedium?.copyWith(color: color, fontWeight: FontWeight.w700)),
              const Icon(Icons.chevron_right, color: color, size: 20),
            ]),
          ),
        ),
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
