import 'package:flutter/material.dart';
import '../core/actions.dart';

import '../core/format.dart';
import '../core/ui.dart' show maps, str, guarded;
import '../core/scope.dart';
import '../core/theme.dart';
import '../more/web_section_screen.dart';
import 'inbox_controller.dart';
import 'models.dart';
import 'mail_filters.dart';
import 'reader_screen.dart';
import 'rule_screen.dart';
import 'widgets.dart';
import '../more/more_screen.dart' show MenuButton, MoreButton;

class InboxScreen extends StatefulWidget {
  const InboxScreen({super.key, required this.inbox});
  final InboxController inbox;

  @override
  State<InboxScreen> createState() => _InboxScreenState();
}

class _InboxScreenState extends State<InboxScreen> {
  final _scroll = ScrollController();
  final _search = TextEditingController();
  final Set<String> _selected = {};
  bool _searching = false;

  InboxController get c => widget.inbox;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.extentAfter < 600) c.loadMore();
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  void _open(InboxQuery q) {
    _selected.clear();
    if (_scroll.hasClients) _scroll.jumpTo(0);
    c.open(q);
  }

  String get _title {
    final q = c.query, d = c.data;
    if (q.q.isNotEmpty) return '“${q.q}”';
    if (q.folder.isNotEmpty)
      return (d?.folderName.isNotEmpty ?? false)
          ? d!.folderName.replaceFirst(
              RegExp(r'^inbox/', caseSensitive: false),
              '',
            )
          : 'Folder';
    if (q.saved.isNotEmpty && q.pipeline.isEmpty) return q.saved == 'coupon' ? 'Coupons' : 'Gift Cards';
    if (q.pipeline.isNotEmpty) {
      final name = d?.views.where((v) => v.id == q.pipeline).firstOrNull?.name ?? 'View';
      final tile = _tiles.where((t) => t.key == q.tileKey).firstOrNull;
      return tile == null ? name : '$name · ${tile.label}';
    }
    final view = _viewNames[q.view];
    if (view != null && q.view != 'unread') return view;
    if (q.account.isNotEmpty)
      return d?.accounts
              .where((a) => a.id == q.account)
              .firstOrNull
              ?.email
              .split('@')
              .first ??
          'Inbox';
    return 'All inboxes';
  }

  static const _decisions={'recognized':'Recognized · Delete','dispute':'Dispute','clear-dispute':'Clear dispute','unsure':'Not sure','clear-unsure':'Clear Not sure'};
  static const _leads={'ajops':'Add to AJOps','residentialBulk':'Residential reply','allInOne':'AJOps + Reply + Delete'};

  bool _processing=false;
  Future<void> _process(String op,List<String> keys) async {
    final label=_leads[op]??_decisions[op]!;
    final api=c.mail.api;
    final preview=op=='residentialBulk'||op=='allInOne';
    final limit=preview?50:op=='ajops'?100:500;
    if(keys.length>limit){notice(context,'Select up to $limit emails at a time');return;}
    String detail=c.rows.where((r)=>keys.contains(r.key)).map((r)=>r.subject).join('\n');
    if(preview){
      final result=await guarded(context,()=>api.post('/emails/tools',{'op':'residentialBulk','keys':keys,'send':false}));
      if(result==null||!mounted)return;
      final rows=maps(result['results']);
      keys=[for(final r in rows)if(r['status']=='ready')str(r['key'])];
      detail=[str(result['templateTitle']),str(result['from']),for(final r in rows)"${r['status']} · ${r['to']} ${str(r['cc'])}\n${r['subject']} ${str(r['error'])}"].join('\n');
      if(keys.isEmpty){notice(context,detail);return;}
    }
    if(await editFields(context,'$label (${keys.length})',{},detail:detail,action:label)==null||!mounted)return;
    final summary=await guarded<String>(context,()async{
      if(op=='recognized')return c.delete(keys);
      if(!_leads.containsKey(op))return c.mail.mark(op,keys);
      final result=await api.post(op=='residentialBulk'?'/emails/tools':'/emails/leads',{'op':op,'keys':keys,if(op=='residentialBulk')'send':true},timeout:const Duration(minutes:3));
      final rows=[...maps(result['results']),...maps(result['ajops']),...maps(result['replies'])];
      final sent=[for(final r in maps(result['replies']))if(r['status']=='sent'&&keys.contains(r['key']))str(r['key'])];
      final warning=sent.isEmpty?'':await c.delete(sent);
      return [for(final r in rows)"${str(r['to'])} ${r['status']} ${str(r['error'])}",if(warning.isNotEmpty)warning].join('\n');
    });
    if(!mounted||summary==null)return;
    setState(_selected.clear);
    if(summary.isNotEmpty)notice(context,summary);
    await c.load();
  }

  Future<void> _bulk(String op) async {
    final keys = _selected.toList();
    if (keys.isEmpty) return;
    if (_decisions.containsKey(op) || _leads.containsKey(op)) {
      if(_processing)return;
      _processing=true;
      try{await _process(op,keys);}finally{_processing=false;}
      return;
    }
    // Rule from the selection: the server finds what the emails have in common. Selection stays.
    if (op == 'rule') { await RuleScreen.open(context, c.mail, keys); return; }
    if (op == 'save-coupon' || op == 'save-gift-card') {
      final expiry = await pickSavedExpiry(context, what: op == 'save-coupon' ? 'coupon' : 'gift card');
      if (expiry == null || !mounted) return;
      setState(_selected.clear);
      final msg = await c.saveValues(keys, kind: op == 'save-coupon' ? 'coupon' : 'gift-card', expiry: expiry);
      if (mounted) toast(context, msg.isNotEmpty ? msg : 'Saved ${keys.length} as ${op == 'save-coupon' ? 'coupon' : 'gift card'}${keys.length == 1 ? '' : 's'}.');
      return;
    }
    if (op == 'delete' && keys.length > 1) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (d) => AlertDialog(
          title: Text('Move ${keys.length} emails to Trash?'),
          content: const Text('They go to the Gmail/Zoho Trash.'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(d, false),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(d, true),
              child: const Text('Delete'),
            ),
          ],
        ),
      );
      if (ok != true) return;
    }
    setState(_selected.clear);
    final msg = switch (op) {
      'delete' => await c.delete(keys),
      'mark-read' => await c.setUnread(keys, false),
      'mark-unread' => await c.setUnread(keys, true),
      'important' => await c.setImportant(keys, true),
      'posted' => await c.setPosted(keys, true),
      _ => '',
    };
    if (mounted && msg.isNotEmpty) toast(context, msg);
  }

  Future<void> _openReader(int index) async {
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) =>
            ReaderScreen(inbox: c, rows: [...c.rows], initialIndex: index),
      ),
    );
    if (mounted) c.load(quiet: true);
  }

  PreferredSizeWidget _appBar() {
    if (_selected.isNotEmpty) {
      return AppBar(
        leading: IconButton(
          icon: const Icon(Icons.close),
          onPressed: () => setState(_selected.clear),
        ),
        title: Text('${_selected.length}'),
        actions: [
          IconButton(
            tooltip: 'Select all',
            icon: const Icon(Icons.select_all),
            onPressed: () =>
                setState(() => _selected.addAll(c.rows.map((r) => r.key))),
          ),
          IconButton(
            tooltip: 'Mark read',
            icon: const Icon(Icons.mark_email_read_outlined),
            onPressed: () => _bulk('mark-read'),
          ),
          IconButton(
            tooltip: 'Mark unread',
            icon: const Icon(Icons.mark_email_unread_outlined),
            onPressed: () => _bulk('mark-unread'),
          ),
          IconButton(
            tooltip: 'Delete',
            icon: const Icon(Icons.delete_outline, color: AppColors.danger),
            onPressed: () => _bulk('delete'),
          ),
          PopupMenuButton<String>(
            onSelected: _bulk,
            itemBuilder: (_) => [
              for(final e in (c.query.view=='leads'?_leads:const ['cc','unsure','disputes'].contains(c.query.view)?_decisions:const <String,String>{}).entries)
                if(!const ['ajops','allInOne'].contains(e.key)||(SessionScope.read(context).user?.owner??false))PopupMenuItem(value:e.key,child:Text(e.value)),
              const PopupMenuItem(value: 'important', child: Text('★ Important')),
              if (c.query.view == 'cashapp' || c.query.view == 'rentec') PopupMenuItem(value: 'posted', child: Text(c.query.view == 'rentec' ? '✓ Handled' : '✓ Posted')),
              const PopupMenuItem(value: 'save-coupon', child: Text('🏷 Save as coupon')),
              const PopupMenuItem(value: 'save-gift-card', child: Text('🎁 Save as gift card')),
              const PopupMenuDivider(),
              const PopupMenuItem(value: 'rule', child: Text('☰ Create rule…')),
            ],
          ),
        ],
      );
    }
    if (_searching) {
      return AppBar(
        leading: IconButton(
          icon: const Icon(Icons.arrow_back),
          onPressed: () {
            setState(() => _searching = false);
            if (c.query.q.isNotEmpty) {
              _search.clear();
              _open(c.query.copyWith(q: ''));
            }
          },
        ),
        title: TextField(
          controller: _search,
          autofocus: true,
          textInputAction: TextInputAction.search,
          decoration: const InputDecoration(
            hintText: 'Search all accounts',
            border: InputBorder.none,
          ),
          onSubmitted: (v) => _open(
            c.query.copyWith(
              q: v.trim(),
              view: v.trim().isEmpty ? c.query.view : 'all',
            ),
          ),
        ),
      );
    }
    return AppBar(
      leading: const MenuButton(),
      title: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(_title, maxLines: 1, overflow: TextOverflow.ellipsis),
          Text(
            _subtitle,
            style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
      actions: [
        // R = Rules (Settings → Rules: suggestions, AadOS rules with Edit · Dry run, Gmail filters, activity).
        TextButton(
          onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => WebSectionScreen(session: SessionScope.read(context), title: 'Rules', path: '/settings/rules'))),
          style: TextButton.styleFrom(minimumSize: const Size(40, 40), textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
          child: const Text('R'),
        ),
        IconButton(
          tooltip: 'Search',
          icon: const Icon(Icons.search),
          onPressed: () => setState(() => _searching = true),
        ),
        const MoreButton(),
      ],
    );
  }

  String get _subtitle {
    if (c.syncing) return 'Checking for mail…';
    final checked = c.data?.accounts
        .map((a) => a.lastChecked)
        .whereType<DateTime>()
        .fold<DateTime?>(null, (p, d) => p == null || d.isAfter(p) ? d : p);
    final unread = c.count('unread');
    return '$unread unread${checked != null ? ' · checked ${shortTime(checked)}' : ''}';
  }

  /// Top strip: Unread, the property tiles (Leads, Scanned Docs, Rentec, P2P) and All mail, with counts.
  // Age chips, unread only and non-overlapping: Today; Last week = yesterday–7 days back; Last month = 8–30; Month before = 31–60.
  static const _viewNames = {'unread': 'Unread', 'unread-today': 'Today', 'unread-week': 'Last week', 'unread-month': 'Last month', 'unread-older': 'Month before', 'recent': 'Recent', 'leads': 'Leads', 'scans': 'Scanned Docs', 'rentec': 'Rentec', 'cashapp': 'P2P', 'cc':'Credit cards','unsure':'Not sure','disputes': 'Dispute', 'all': 'All mail'};
  // Same rule as the web: these tabs show only when they have something (or are the one open).
  static const _hideWhenEmpty = {'leads', 'scans', 'rentec', 'cashapp', 'disputes'};
  // Age chips also hide when empty or when they hold every unread message (Unread already shows them).
  static const _ageViews = {'unread-today', 'unread-week', 'unread-month', 'unread-older'};
  bool _showView(String v) {
    if (c.query.view == v) return true;
    final n = c.count(v);
    if (_hideWhenEmpty.contains(v)) return n > 0;
    if (_ageViews.contains(v)) return n > 0 && n != c.count('unread');
    return true;
  }
  static const _viewIcons = {'unread': Icons.mark_email_unread_outlined, 'unread-today': Icons.today_outlined, 'unread-week': Icons.view_week_outlined, 'unread-month': Icons.calendar_month_outlined, 'unread-older': Icons.history, 'recent': Icons.schedule, 'leads': Icons.home_work_outlined, 'scans': Icons.print_outlined, 'rentec': Icons.account_balance_outlined, 'cashapp': Icons.payments_outlined, 'cc':Icons.credit_card,'unsure':Icons.help_outline,'disputes': Icons.report_problem_outlined, 'all': Icons.all_inbox_outlined};
  bool get _viewStrip => c.query.pipeline.isEmpty && c.query.q.isEmpty && c.query.thread.isEmpty && !_searching;

  Widget _views() => SizedBox(
        height: 46,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
          children: [
            for (final e in _viewNames.entries.where((e) => _showView(e.key)))
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(
                  avatar: Icon(_viewIcons[e.key], size: 16),
                  label: Text(e.key == 'all' || e.key == 'recent' ? e.value : '${e.value} ${c.count(e.key)}'),
                  selected: c.query.view == e.key,
                  onSelected: (_) => _open(InboxQuery(view: e.key, account: c.query.account, folder: e.key.startsWith('unread') || e.key == 'all' ? c.query.folder : '')),
                ),
              ),
          ],
        ),
      );

  /// Shopping views are tiles only (saved Coupons, Gift Cards, then each parsed kind); a tile opens its emails.
  bool get _shop => c.query.pipeline.isNotEmpty && c.data?.views.where((v) => v.id == c.query.pipeline).firstOrNull?.parser == 'shop';
  List<ShopTile> get _tiles => c.data?.shopTiles ?? const [];
  bool get _shopGrid => _shop && c.query.tileKey.isEmpty && c.query.q.isEmpty && c.query.filters.isEmpty && c.query.sender.isEmpty && c.query.category.isEmpty;

  void _openTile(String key) => _open(c.query.withTile(c.query.tileKey == key ? '' : key));

  Widget _tileGrid() => RefreshIndicator(
        onRefresh: () => c.sync(force: true),
        child: GridView.count(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(12),
          crossAxisCount: 2,
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: 1.9,
          children: [for (final t in _tiles) _ShopTileCard(tile: t, onTap: () => _openTile(t.key))],
        ),
      );

  Widget _tileStrip() => SizedBox(
        height: 46,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
          children: [
            for (final t in _tiles)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(
                  avatar: Icon(_ShopTileCard.iconOf(t.key), size: 16),
                  label: Text('${t.label} ${t.count}'),
                  selected: c.query.tileKey == t.key,
                  onSelected: (_) => _openTile(t.key),
                ),
              ),
          ],
        ),
      );

  Future<void> _editFilters() async {
    final q = c.query;
    final result = await mailFilters(context, {
      ...q.filters, 'sender': q.sender, 'category': q.category, 'pipeline': q.pipeline,
    }, categories: c.data?.categories ?? const [], views: {
      for (final v in c.data?.views ?? const <SavedView>[]) v.id: v.name,
    });
    if (!mounted || result == null) return;
    final pipeline = result.remove('pipeline') ?? '';
    final conflicting = result['read'] == 'read' && q.view.startsWith('unread') ||
        result['read'] == 'unread' && q.view == 'read';
    final next = q.copyWith(
      view: conflicting || pipeline != q.pipeline ? 'all' : q.view,
      sender: result.remove('sender') ?? '', category: result.remove('category') ?? '',
      pipeline: pipeline, filters: result,
    );
    _open(pipeline == q.pipeline ? next : next.withTile(''));
  }

  Widget _filters() {
    final q = c.query;
    final chips = <Widget>[
      ActionChip(avatar: const Icon(Icons.tune, size: 16), label: const Text('Filters'), onPressed: _editFilters),
      for (final f in q.filters.entries)
        InputChip(label: Text('${f.key} · ${f.value}'), onDeleted: () => _open(q.copyWith(filters: {...q.filters}..remove(f.key)))),
      if (q.category.isNotEmpty)
        InputChip(
          label: Text(q.category),
          onDeleted: () => _open(q.copyWith(category: '')),
        ),
      if (q.sender.isNotEmpty)
        InputChip(
          label: Text(q.sender),
          onDeleted: () => _open(q.copyWith(sender: '')),
        ),
      if (q.thread.isNotEmpty)
        InputChip(
          avatar: const Icon(Icons.forum_outlined, size: 16),
          label: const Text('Conversation'),
          onDeleted: () => _open(q.copyWith(thread: '')),
        ),
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
      child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Row(spacing: 6, children: chips)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: c,
      builder: (context, _) {
        final d = c.data;
        final errors =
            d?.accounts.where((a) => a.lastError.isNotEmpty).toList() ??
            const [];
        return PopScope(
          canPop: _selected.isEmpty && !_searching && !(_shop && c.query.tileKey.isNotEmpty),
          onPopInvokedWithResult: (didPop, _) {
            if (didPop) return;
            // Back from a Shopping tile's emails returns to the tiles.
            if (_selected.isEmpty && !_searching && c.query.tileKey.isNotEmpty) {
              _open(c.query.withTile(''));
              return;
            }
            setState(() {
                _selected.clear();
                _searching = false;
              });
          },
          child: Scaffold(
            appBar: _appBar(),
            drawer: _FolderDrawer(
              inbox: c,
              onOpen: (q) {
                Navigator.pop(context);
                _open(q);
              },
            ),
            body: Column(
              children: [
                if (c.syncing || c.loading)
                  const LinearProgressIndicator(minHeight: 2)
                else
                  const SizedBox(height: 2),
                if (_viewStrip) _views(),
                if (_shop && !_shopGrid) _tileStrip(),
                _filters(),
                for (final a in errors) _Banner('${a.email}: ${a.lastError}'),
                if (c.error.isNotEmpty) _Banner(c.error),
                Expanded(
                  child: _shopGrid ? _tileGrid() : RefreshIndicator(
                    onRefresh: () => c.sync(force: true),
                    child: c.rows.isEmpty
                        ? ListView(
                            children: [
                              SizedBox(
                                height: 320,
                                child: Center(
                                  child: c.loading
                                      ? const CircularProgressIndicator()
                                      : Text(
                                          d == null
                                              ? ''
                                              : (d.accounts.isEmpty
                                                    ? 'No accounts connected.\nConnect Gmail or Zoho in AadOS Settings → Emails.'
                                                    : (c.query.view.startsWith('unread')
                                                          ? 'All caught up.'
                                                          : 'No messages match.')),
                                          textAlign: TextAlign.center,
                                        ),
                                ),
                              ),
                            ],
                          )
                        : ListView.separated(
                            controller: _scroll,
                            physics: const AlwaysScrollableScrollPhysics(),
                            itemCount: c.rows.length + (c.hasMore ? 1 : 0),
                            separatorBuilder: (_, _) =>
                                const Divider(height: 1, indent: 64),
                            itemBuilder: (context, i) {
                              if (i >= c.rows.length)
                                return const Padding(
                                  padding: EdgeInsets.all(20),
                                  child: Center(
                                    child: CircularProgressIndicator(),
                                  ),
                                );
                              final r = c.rows[i];
                              final selecting = _selected.isNotEmpty;
                              final tile = EmailTile(
                                row: r,
                                insight: d?.insights[r.key],
                                showAccount:
                                    c.query.account.isEmpty &&
                                    (d?.accounts.length ?? 0) > 1,
                                selected: _selected.contains(r.key),
                                selecting: selecting,
                                onTap: () => selecting
                                    ? setState(
                                        () => _selected.contains(r.key)
                                            ? _selected.remove(r.key)
                                            : _selected.add(r.key),
                                      )
                                    : _openReader(i),
                                onLongPress: () =>
                                    setState(() => _selected.add(r.key)),
                              );
                              if (selecting) return tile;
                              return Dismissible(
                                key: ValueKey(r.key),
                                background: swipeBackground(
                                  context,
                                  delete: false,
                                  unread: r.unread,
                                ),
                                secondaryBackground: swipeBackground(
                                  context,
                                  delete: true,
                                  unread: r.unread,
                                ),
                                confirmDismiss: (dir) async {
                                  if (dir == DismissDirection.startToEnd) {
                                    final msg = await c.setUnread([
                                      r.key,
                                    ], !r.unread);
                                    if (context.mounted && msg.isNotEmpty)
                                      toast(context, msg);
                                    return false;
                                  }
                                  return true;
                                },
                                onDismissed: (_) async {
                                  final msg = await c.delete([r.key]);
                                  if (context.mounted && msg.isNotEmpty)
                                    toast(context, msg);
                                },
                                child: tile,
                              );
                            },
                          ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class _ShopTileCard extends StatelessWidget {
  const _ShopTileCard({required this.tile, required this.onTap});
  final ShopTile tile;
  final VoidCallback onTap;

  static IconData iconOf(String key) => switch (key) {
        'saved:coupon' => Icons.local_offer_outlined,
        'saved:gift-card' => Icons.card_giftcard_outlined,
        'kind:order' => Icons.receipt_long_outlined,
        'kind:shipping' => Icons.local_shipping_outlined,
        'kind:return' => Icons.assignment_return_outlined,
        'kind:coupon' => Icons.sell_outlined,
        _ => Icons.mail_outline,
      };

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final saved = tile.key.startsWith('saved:');
    return Material(
      color: saved ? const Color(0xFFFFF8E5) : t.colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: saved ? const Color(0xFFE4D6A5) : t.dividerColor)),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Row(children: [
            Icon(iconOf(tile.key), color: saved ? const Color(0xFF80621A) : t.colorScheme.primary),
            const SizedBox(width: 9),
            Expanded(
              child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(tile.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: FontWeight.w800, color: saved ? const Color(0xFF55451E) : null)),
                if (tile.detail.isNotEmpty) Text(tile.detail, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: saved ? const Color(0xFF806D3D) : t.colorScheme.onSurfaceVariant)),
              ]),
            ),
            Text('${tile.count}', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: saved ? const Color(0xFF55451E) : t.colorScheme.primary)),
          ]),
        ),
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  const _Banner(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
    decoration: BoxDecoration(
      color: AppColors.danger.withValues(alpha: 0.1),
      borderRadius: BorderRadius.circular(8),
    ),
    child: Text(
      text,
      style: const TextStyle(color: AppColors.danger, fontSize: 12.5),
    ),
  );
}

/// Accounts with their folders (unread counts) and saved views — the web sidebar's Emails menu.
class _FolderDrawer extends StatelessWidget {
  const _FolderDrawer({required this.inbox, required this.onOpen});
  final InboxController inbox;
  final void Function(InboxQuery) onOpen;

  @override
  Widget build(BuildContext context) {
    final d = inbox.data, q = inbox.query, t = Theme.of(context);
    Widget count(int n) => n > 0
        ? Text(
            '$n',
            style: TextStyle(
              color: t.colorScheme.primary,
              fontWeight: FontWeight.w700,
            ),
          )
        : const SizedBox.shrink();
    return Drawer(
      child: SafeArea(
        child: ListView(
          padding: const EdgeInsets.symmetric(vertical: 8),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 12),
              child: Text(
                'Mail',
                style: t.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            // Views belong to Dashboard: one collapsible entry (open while a view is on screen), no counts.
            if ((d?.views ?? const []).isNotEmpty)
              ExpansionTile(
                leading: const Icon(Icons.dashboard_outlined),
                title: const Text('Dashboard'),
                initiallyExpanded: q.pipeline.isNotEmpty,
                shape: const Border(),
                children: [
                  for (final v in d!.views)
                    ListTile(
                      contentPadding: const EdgeInsets.only(left: 56, right: 16),
                      leading: Icon(viewIcon(v.parser), size: 20),
                      title: Text(v.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                      selected: q.pipeline == v.id,
                      onTap: () => onOpen(InboxQuery(view: 'all', pipeline: v.id)),
                    ),
                ],
              ),
            const Divider(),
            ListTile(
              leading: const Icon(Icons.all_inbox_outlined),
              title: const Text('All inboxes'),
              trailing: count(inbox.count('unread')),
              selected: q.account.isEmpty && q.pipeline.isEmpty,
              onTap: () => onOpen(const InboxQuery()),
            ),
            for (final a in (d?.accounts ?? const <MailAccount>[]).where(
              (a) => a.unread > 0,
            )) ...[
              const Divider(),
              ListTile(
                leading: CircleAvatar(
                  radius: 13,
                  backgroundColor: AppColors.provider(
                    a.provider,
                  ).withValues(alpha: 0.15),
                  child: Text(
                    AppColors.providerLetter(a.provider),
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w800,
                      color: AppColors.provider(a.provider),
                    ),
                  ),
                ),
                title: Text(
                  a.email,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                subtitle: a.lastError.isNotEmpty
                    ? Text(
                        a.lastError,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(color: AppColors.danger),
                      )
                    : null,
                trailing: count(a.unread),
                selected: q.account == a.id && q.folder.isEmpty,
                onTap: () => onOpen(InboxQuery(account: a.id)),
              ),
              for (final f in a.folders.where((f) => f.unread > 0))
                ListTile(
                  contentPadding: const EdgeInsets.only(left: 56, right: 16),
                  leading: const Icon(Icons.folder_outlined, size: 20),
                  title: Text(
                    f.name.replaceFirst(
                      RegExp(r'^inbox/', caseSensitive: false),
                      '',
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: count(f.unread),
                  selected: q.account == a.id && q.folder == f.id,
                  onTap: () => onOpen(InboxQuery(account: a.id, folder: f.id)),
                ),
            ],
            if ((d?.categoryCounts ?? const {}).isNotEmpty) ...[
              const Divider(),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 4),
                child: Text(
                  'CATEGORIES',
                  style: t.textTheme.labelSmall?.copyWith(
                    letterSpacing: 1,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final cat in d!.categories.where(
                      (x) => (d.categoryCounts[x] ?? 0) > 0,
                    ))
                      ActionChip(
                        label: Text('$cat ${d.categoryCounts[cat]}'),
                        onPressed: () =>
                            onOpen(q.copyWith(view: 'all', category: cat)),
                      ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
