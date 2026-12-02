import 'dart:io';

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/format.dart';
import '../core/ui.dart';
import '../email/apple_calendar.dart';
import '../email/attachments.dart';
import '../email/body_view.dart';
import '../email/models.dart' show MessageBody;
import '../email/widgets.dart' show SenderAvatar, Tag;

/// Zoho shared mailboxes (hoa@, leads@ …), live from Zoho through /emails/shared/api — never stored.
class SharedApi {
  SharedApi(this.api);
  final Api api;
  Future<Map<String, dynamic>> op(String op, Map<String, dynamic> body, {Duration timeout = const Duration(seconds: 45)}) async =>
      mapOf(await api.post('/emails/shared/api', {'op': op, ...body}, timeout: timeout));
}

extension _OrElse on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

const _hues = [Color(0xFF6A4FE0), Color(0xFF2F7CF6), Color(0xFF2A9D5C), Color(0xFFE8862A), Color(0xFFD4628C), Color(0xFF239AA5), Color(0xFFB5532F), Color(0xFF5B52E0)];
Color _hue(String id) => _hues[id.codeUnits.fold(0, (n, c) => n + c) % _hues.length];

/// Dashboard tile: name and count; picked = filled.
class _Tile extends StatelessWidget {
  const _Tile({required this.label, required this.count, required this.color, required this.on, required this.onTap, this.lead});
  final String label;
  final String count;
  final Color color;
  final bool on;
  final VoidCallback onTap;
  final Widget? lead;
  @override
  Widget build(BuildContext context) {
    final zero = count == '0' && !on;
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: Opacity(
        opacity: zero ? 0.55 : 1,
        child: Material(
          color: on ? color : color.withValues(alpha: 0.09),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(11), side: BorderSide(color: on ? color : color.withValues(alpha: 0.35))),
          child: InkWell(
            borderRadius: BorderRadius.circular(11),
            onTap: onTap,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (lead != null) ...[lead!, const SizedBox(width: 6)],
                Text(label, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: on ? Colors.white : null)),
                const SizedBox(width: 6),
                Text(count, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800, color: on ? Colors.white : color)),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

class SharedBox {
  SharedBox(this.accountId, this.account, Map<String, dynamic> j)
      : address = str(j['address']),
        name = str(j['name']),
        total = numOf(j['total']).toInt(),
        unread = numOf(j['unread']).toInt();
  final String accountId, account, address, name;
  final int total;
  int unread;
}

class SharedMsg {
  SharedMsg(this.j);
  final Map<String, dynamic> j;
  String get id => str(j['id']);
  String get subject => str(j['subject']);
  String get from => str(j['from']);
  String get to => str(j['to']);
  String get summary => str(j['summary']);
  DateTime? get at => numOf(j['at']) > 0 ? DateTime.fromMillisecondsSinceEpoch(numOf(j['at']).toInt()) : null;
  bool get unread => j['unread'] == true;
  set unread(bool v) => j['unread'] = v;
  bool get attachments => j['attachments'] == true;
  int get threadCount => numOf(j['threadCount']).toInt();
  List<String> get tags => [for (final t in (j['tags'] as List? ?? const [])) '$t'];
  set tags(List<String> v) => j['tags'] = v;
  List<String> get assignees => [for (final t in (j['assignees'] as List? ?? const [])) '$t'];
  set assignees(List<String> v) => j['assignees'] = v;
}

/// A Zoho shared-mailbox tag (name and colour from Zoho).
class SharedTag {
  SharedTag(Map<String, dynamic> j)
      : id = str(j['id']),
        name = str(j['name']),
        color = _hex(str(j['color']));
  final String id, name;
  final Color color;
  static Color _hex(String h) {
    final v = int.tryParse(h.replaceFirst('#', ''), radix: 16);
    return v == null || h.length != 7 ? Colors.blueGrey : Color(0xFF000000 | v);
  }
}

/// Small coloured tag pill (list rows and reader).
class TagPill extends StatelessWidget {
  const TagPill(this.tag, {super.key});
  final SharedTag tag;
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
        decoration: BoxDecoration(color: tag.color.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(99), border: Border.all(color: tag.color.withValues(alpha: 0.45))),
        child: Text(tag.name, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: tag.color)),
      );
}

/// Boxes per Zoho account with unread counts.
class SharedBoxesScreen extends StatefulWidget {
  const SharedBoxesScreen({super.key, required this.api});
  final Api api;
  @override
  State<SharedBoxesScreen> createState() => _SharedBoxesScreenState();
}

class _SharedBoxesScreenState extends State<SharedBoxesScreen> {
  late final SharedApi _api = SharedApi(widget.api);
  List<Map<String, dynamic>>? _accounts;
  String _error = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({bool fresh = false}) async {
    try {
      final r = await _api.op('boxes', {'fresh': fresh}, timeout: const Duration(seconds: 60));
      if (!mounted) return;
      setState(() {
        _accounts = maps(r['accounts']);
        _error = '';
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final a = _accounts;
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(title: const Text('Shared mailboxes')),
      body: a == null
          ? (_error.isNotEmpty ? ErrorPane(_error, onRetry: _load) : const Center(child: CircularProgressIndicator()))
          : RefreshIndicator(
              onRefresh: () => _load(fresh: true),
              child: ListView(children: [
                if (a.isEmpty) const Padding(padding: EdgeInsets.all(24), child: Text('No Zoho account is connected.')),
                for (final acct in a) ...[
                  SectionLabel(str(acct['email'])),
                  if (str(acct['error']).isNotEmpty) ListTile(leading: Icon(Icons.error_outline, color: cs.error), title: Text(str(acct['error']))),
                  if (maps(acct['boxes']).isEmpty && str(acct['error']).isEmpty) const ListTile(title: Text('No shared mailboxes for this login.')),
                  // Boxes with unread mail first; a box drops to "All read" once its last unread email is read.
                  for (final group in [true, false]) ...[
                    if (maps(acct['boxes']).any((j) => (numOf(j['unread']) > 0) == group))
                      Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 0), child: Text(group ? 'UNREAD' : 'ALL READ', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: .8, color: cs.onSurfaceVariant))),
                  for (final b in maps(acct['boxes']).where((j) => (numOf(j['unread']) > 0) == group).map((j) => SharedBox(str(acct['accountId']), str(acct['email']), j)))
                    ListTile(
                      leading: const Icon(Icons.inbox_outlined),
                      title: Text(b.name, style: TextStyle(fontWeight: b.unread > 0 ? FontWeight.w800 : FontWeight.w500)),
                      subtitle: Text(b.address),
                      trailing: b.unread > 0 ? Badge(label: Text('${b.unread}'), backgroundColor: cs.primary) : Text('${b.total}', style: TextStyle(color: cs.onSurfaceVariant)),
                      onTap: () async {
                        await Navigator.of(context).push(MaterialPageRoute(builder: (_) => SharedListScreen(api: _api, box: b)));
                        _load(fresh: true);
                      },
                    ),
                  ],
                ],
              ]),
            ),
    );
  }
}

/// One shared mailbox: Unread / All, swipe right = read/unread, swipe left = Trash, tap to read.
class SharedListScreen extends StatefulWidget {
  const SharedListScreen({super.key, required this.api, required this.box});
  final SharedApi api;
  final SharedBox box;
  @override
  State<SharedListScreen> createState() => _SharedListScreenState();
}

class _SharedListScreenState extends State<SharedListScreen> {
  final List<SharedMsg> _msgs = [];
  // Tags and assignees of this box. Zoho has no member list: `people` (user ID → name) is everyone Zoho names in the
  // box's assigned/all views. `tagError` = why the tag list failed (shown instead of "no tags").
  List<SharedTag> tags = [];
  String tagError = '';
  Map<String, String> people = {};
  List<MapEntry<String, String>> get peopleSorted => people.entries.toList()..sort((a, b) => a.value.toLowerCase().compareTo(b.value.toLowerCase()));
  SharedTag? tagById(String id) => tags.where((t) => t.id == id).firstOrNull;
  String assigneeOf(SharedMsg m) => m.assignees.map(nameOf).join(', ');
  String nameOf(String id) => people[id] ?? str(members.where((x) => str(x['id']) == id || str(x['email']) == id).firstOrNull?['name']).ifEmpty('Assigned');
  // Members of the box's Zoho group (empty until the Zoho account is reconnected with the groups permission).
  List<Map<String, dynamic>> members = [];

  // Tiles: counts and filtered lists come from Zoho's per-tag / per-assignee / unassigned lists (`facets`), which also
  // give each email its tags and assignee. `_pool` holds one object per email, shared with `_msgs`, so tagging or
  // assigning updates counts and rows together. A picked tile replaces the list with the matching emails.
  final Map<String, SharedMsg> _pool = {};
  bool _facetsReady = false;
  String _facetError = '', _fTag = '', _fWho = ''; // _fWho: member id, '?' = assigned (members unknown), 'none'
  bool get _filtered => _fTag.isNotEmpty || _fWho.isNotEmpty;
  bool _inTab(SharedMsg m) => !_unreadOnly || m.unread;
  bool _match(SharedMsg m) =>
      (_fWho.isEmpty || (_fWho == 'none' ? m.assignees.isEmpty : _fWho == '?' ? m.assignees.isNotEmpty : m.assignees.contains(_fWho))) && (_fTag.isEmpty || m.tags.contains(_fTag));

  Future<void> loadFacets({bool fresh = false}) async {
    try {
      final r = await widget.api.op('facets', {..._where, 'fresh': fresh}, timeout: const Duration(seconds: 120));
      if (!mounted) return;
      final byId = <String, SharedMsg>{for (final m in _msgs) m.id: m};
      SharedMsg take(Map<String, dynamic> j) => byId.putIfAbsent(str(j['id']), () => SharedMsg(j));
      final tagsOf = <String, Set<String>>{}, whoOf = <String, Set<String>>{};
      for (final f in maps(r['tags'])) {
        for (final j in maps(f['messages'])) { (tagsOf[take(j).id] ??= {}).add(str(f['id'])); }
      }
      for (final f in maps(r['members'])) {
        for (final j in maps(f['messages'])) { (whoOf[take(j).id] ??= {}).add(str(f['id'])); }
      }
      if (r['assigned'] is List) {
        for (final j in maps(r['assigned'])) { final m = take(j); whoOf.putIfAbsent(m.id, () => m.assignees.isNotEmpty ? m.assignees.toSet() : {'?'}); }
      }
      for (final j in maps(r['unassigned'])) { take(j); }
      for (final e in byId.entries) { e.value.tags = [...?tagsOf[e.key]]; e.value.assignees = [...?whoOf[e.key]]; }
      setState(() {
        _pool..clear()..addAll(byId);
        if (r['unread'] is List) _unreadCount = (r['unread'] as List).length;
        _facetsReady = true;
        _facetError = '';
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => _facetError = e.message);
    }
  }

  void _pickTile({String? tag, String? who}) {
    setState(() {
      if (tag != null) _fTag = _fTag == tag ? '' : tag;
      if (who != null) _fWho = _fWho == who ? '' : who;
    });
    _applyFilter();
  }

  void _applyFilter() {
    if (!_filtered) { _load(); return; }
    final list = _pool.values.where((m) => _inTab(m) && _match(m)).toList()
      ..sort((a, b) => (b.at?.millisecondsSinceEpoch ?? 0).compareTo(a.at?.millisecondsSinceEpoch ?? 0));
    setState(() {
      _msgs..clear()..addAll(list);
      _next = null;
      _searchInfo = '';
    });
  }

  // Selection: tap an email's avatar (or long-press it) to tick it; then Tag / Assign them all.
  final Set<String> _picked = {};
  List<SharedMsg> get _pickedMsgs => _msgs.where((m) => _picked.contains(m.id)).toList();
  void _togglePick(SharedMsg m) => setState(() => _picked.contains(m.id) ? _picked.remove(m.id) : _picked.add(m.id));

  /// Runs [fn] on each email, four at a time; returns a summary of failures (null = all fine).
  Future<String?> _each(List<SharedMsg> list, Future<String?> Function(SharedMsg) fn) async {
    var failed = 0;
    String? last;
    for (var i = 0; i < list.length; i += 4) {
      final errs = await Future.wait(list.skip(i).take(4).map(fn));
      for (final e in errs.whereType<String>()) { failed++; last = e; }
    }
    return failed == 0 ? null : list.length == 1 ? last : '$failed of ${list.length} failed: $last';
  }

  Future<String?> tagMany(List<SharedMsg> list, SharedTag t) {
    final add = !list.every((m) => m.tags.contains(t.id));
    return _each(list.where((m) => m.tags.contains(t.id) != add).toList(), (m) => toggleTag(m, t));
  }

  Future<String?> assignMany(List<SharedMsg> list, {String? assigneeId, String? assigneeEmail, String? memberId}) =>
      _each(list, (m) => assign(m, assigneeId: assigneeId, assigneeEmail: assigneeEmail, memberId: memberId));

  // Messages go through the messenger captured before the sheet opens (no BuildContext across awaits).
  void _toastHere(ScaffoldMessengerState messenger, String? error) {
    if (error != null) messenger.showSnackBar(SnackBar(content: Text(error)));
  }

  /// Tags for one or many emails: type to find, tick to add (untick to remove), or create one. A tag on only some of
  /// them shows half-ticked; ticking it adds it to all.
  Future<void> tagSheet(BuildContext context, List<SharedMsg> list) async {
    final name = TextEditingController(), find = TextEditingController();
    final messenger = ScaffoldMessenger.of(context);
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => StatefulBuilder(builder: (c, set) {
        final q = find.text.toLowerCase().replaceAll(' ', '');
        final shown = tags.where((t) => t.name.toLowerCase().replaceAll(' ', '').contains(q)).toList();
        return Padding(
          padding: EdgeInsets.fromLTRB(8, 0, 8, MediaQuery.of(c).viewInsets.bottom + 12),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Text(list.length == 1 ? 'Tags' : 'Tags · ${list.length} emails', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
              child: TextField(controller: find, autofocus: tags.length > 8, onChanged: (_) => set(() {}), decoration: const InputDecoration(hintText: 'Find a tag', isDense: true, prefixIcon: Icon(Icons.search, size: 18), border: OutlineInputBorder())),
            ),
            if (tags.isEmpty) Padding(padding: const EdgeInsets.all(12), child: Text(tagError.isNotEmpty ? "Couldn't load tags: $tagError" : 'No tags in this mailbox yet.')),
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.45),
              child: ListView(shrinkWrap: true, children: [
                for (final t in shown)
                  Builder(builder: (_) {
                    final n = list.where((m) => m.tags.contains(t.id)).length;
                    return CheckboxListTile(
                      dense: true,
                      tristate: true,
                      value: n == 0 ? false : n == list.length ? true : null,
                      title: Align(alignment: Alignment.centerLeft, child: TagPill(t)),
                      onChanged: (_) async {
                        final err = tagMany(list, t);
                        set(() {});
                        _toastHere(messenger, await err);
                        set(() {});
                        if (mounted) setState(() {});
                      },
                    );
                  }),
              ]),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
              child: Row(children: [
                Expanded(child: TextField(controller: name, decoration: const InputDecoration(hintText: 'New tag', isDense: true, border: OutlineInputBorder()))),
                const SizedBox(width: 8),
                FilledButton(
                  onPressed: () async {
                    final n = name.text.trim();
                    if (n.isEmpty || list.isEmpty) return;
                    name.clear();
                    final err = await createTag(list.first, n);
                    _toastHere(messenger, err ?? (list.length > 1 ? await tagMany(list, tags.last) : null));
                    set(() {});
                    if (mounted) setState(() {});
                  },
                  child: const Text('Add'),
                ),
              ]),
            ),
          ]),
        );
      }),
    );
    name.dispose();
    find.dispose();
  }

  /// Assign one or many emails: Unassigned, the group's members (else Me and anyone seen assigned here), or an email.
  Future<void> assignSheet(BuildContext context, List<SharedMsg> list) async {
    final email = TextEditingController();
    final me = widget.box.account;
    final cs = Theme.of(context).colorScheme;
    final messenger = ScaffoldMessenger.of(context);
    Future<void> pick(BuildContext c, {String? id, String? mail, String? memberId}) async {
      Navigator.pop(c);
      _toastHere(messenger, await assignMany(list, assigneeId: id, assigneeEmail: mail, memberId: memberId));
      if (mounted) setState(() {});
    }

    bool all(String id) => list.isNotEmpty && list.every((m) => m.assignees.contains(id));
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.fromLTRB(8, 0, 8, MediaQuery.of(c).viewInsets.bottom + 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Text(list.length == 1 ? 'Assign' : 'Assign · ${list.length} emails', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.5),
            child: ListView(shrinkWrap: true, children: [
              ListTile(dense: true, leading: const Icon(Icons.person_off_outlined), title: const Text('Unassigned'), selected: list.every((m) => m.assignees.isEmpty), onTap: () => pick(c)),
              if (members.isNotEmpty)
                for (final x in members)
                  ListTile(
                    dense: true,
                    leading: CircleAvatar(radius: 14, backgroundColor: _hue(str(x['id']).ifEmpty(str(x['email']))), child: Text(initials(str(x['name'])), style: const TextStyle(fontSize: 11, color: Colors.white, fontWeight: FontWeight.w800))),
                    title: Text(str(x['name'])),
                    subtitle: Text(str(x['email']), style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                    selected: all(str(x['id']).ifEmpty(str(x['email']))),
                    onTap: () => pick(c, mail: str(x['email']), memberId: str(x['id']).ifEmpty(str(x['email']))),
                  )
              else ...[
                if (me.contains('@')) ListTile(dense: true, leading: const Icon(Icons.person_outline), title: Text('Me ($me)'), onTap: () => pick(c, mail: me)),
                for (final e in peopleSorted)
                  ListTile(dense: true, leading: const Icon(Icons.groups_outlined), title: Text(e.value), selected: all(e.key), onTap: () => pick(c, id: e.key)),
              ],
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
            child: Row(children: [
              Expanded(child: TextField(controller: email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(hintText: 'Assign to email', isDense: true, border: OutlineInputBorder()))),
              const SizedBox(width: 8),
              FilledButton(onPressed: () { final v = email.text.trim(); if (v.isNotEmpty) pick(c, mail: v); }, child: const Text('Assign')),
            ]),
          ),
        ]),
      ),
    );
    email.dispose();
  }

  Future<void> loadTags() async {
    try {
      final r = await widget.api.op('tags', _where);
      if (!mounted) return;
      setState(() {
        tags = maps(r['tags']).map(SharedTag.new).toList();
        members = maps(r['members']);
        tagError = '';
        people = {...people, ...mapOf(r['people']).map((k, v) => MapEntry(k, str(v)))};
      });
    } on ApiException catch (e) {
      if (mounted) setState(() => tagError = e.message);
    }
  }

  /// Re-reads one message's tags and assignee from Zoho when it is opened (list rows may not carry them).
  Future<void> loadMeta(SharedMsg m) async {
    try {
      final r = await widget.api.op('meta', {..._where, 'id': m.id});
      if (!mounted) return;
      setState(() {
        if (r['tags'] is List) m.tags = [for (final t in r['tags'] as List) '$t'];
        if (r['assignees'] is List) m.assignees = [for (final t in r['assignees'] as List) '$t'];
        people = {...people, ...mapOf(r['people']).map((k, v) => MapEntry(k, str(v)))};
      });
    } on ApiException {/* keep what the list said */}
  }

  Future<String?> toggleTag(SharedMsg m, SharedTag t) async {
    final add = !m.tags.contains(t.id), before = m.tags;
    setState(() => m.tags = add ? [...m.tags, t.id] : m.tags.where((x) => x != t.id).toList());
    try {
      await widget.api.op('tag', {..._where, 'id': m.id, 'tagIds': [t.id], 'add': add});
      return null;
    } on ApiException catch (e) {
      if (mounted) setState(() => m.tags = before);
      return e.message;
    }
  }

  Future<String?> createTag(SharedMsg m, String name) async {
    const palette = ['#d83a3a', '#e8862a', '#2a9d5c', '#2f7cf6', '#6a4fe0', '#d4628c'];
    try {
      final r = await widget.api.op('newTag', {..._where, 'name': name, 'color': palette[tags.length % palette.length]});
      final t = SharedTag(mapOf(r['tag']));
      setState(() => tags = [...tags, t]);
      return await toggleTag(m, t);
    } on ApiException catch (e) {
      return e.message;
    }
  }

  /// [assigneeId] from `people`, or an email; neither = unassign.
  Future<String?> assign(SharedMsg m, {String? assigneeId, String? assigneeEmail, String? memberId}) async {
    final before = m.assignees;
    setState(() => m.assignees = assigneeId != null ? [assigneeId] : memberId != null ? [memberId] : []);
    try {
      await widget.api.op('assign', {..._where, 'id': m.id, 'assigneeId': ?assigneeId, 'assigneeEmail': ?assigneeEmail});
      if (assigneeEmail != null && memberId == null && !_filtered) _load(); // the new assignee's ID and name come with the list
      return null;
    } on ApiException catch (e) {
      if (mounted) setState(() => m.assignees = before);
      return e.message;
    }
  }
  void _bumpUnread(int d) { if (mounted) setState(() => _unreadCount = (_unreadCount + d).clamp(0, 1 << 30)); }
  bool _unreadOnly = true, _loading = false, _searchOpen = false;
  /// Live unread count for the Unread chip: the box list's count, then the box's Unread view (facets), then ±1 per change.
  late int _unreadCount = widget.box.unread;
  int? _next = 0;
  String _error = '';
  final _scroll = ScrollController();
  // Search (server scans the newest messages of this view; Zoho has no shared-mailbox search API).
  final _search = TextEditingController();
  bool _searching = false;
  String _searchInfo = '';

  // Bodies fetched ahead so opening a message is instant. Fetching never marks it read. Newest 100 kept.
  final Map<String, Future<Map<String, dynamic>>> _bodies = {};
  Future<Map<String, dynamic>> bodyFor(SharedMsg m) {
    final hit = _bodies[m.id];
    if (hit != null) return hit;
    final f = widget.api.op('body', {..._where, 'id': m.id});
    _bodies[m.id] = f;
    f.catchError((_) { _bodies.remove(m.id); return <String, dynamic>{}; });
    while (_bodies.length > 100) { _bodies.remove(_bodies.keys.first); }
    return f;
  }

  /// Two at a time, in order; failures are skipped (they load normally when opened).
  Future<void> prefetch(Iterable<SharedMsg> list) async {
    final todo = list.where((m) => !_bodies.containsKey(m.id)).toList();
    for (var i = 0; i < todo.length; i += 2) {
      await Future.wait(todo.skip(i).take(2).map((m) => bodyFor(m).then((_) => null, onError: (_) => null)));
    }
  }

  Future<void> _runSearch() async {
    final q = _search.text.trim();
    if (q.length < 2) { _load(); return; }
    setState(() { _searching = true; _error = ''; _fTag = ''; _fWho = ''; });
    try {
      final r = await widget.api.op('search', {..._where, 'unreadOnly': _unreadOnly, 'q': q}, timeout: const Duration(seconds: 90));
      if (!mounted) return;
      final found = maps(r['messages']).map(SharedMsg.new).toList();
      setState(() {
        _msgs..clear()..addAll(found);
        _next = null;
        final n = found.length, scanned = numOf(r['scanned']).toInt();
        _searchInfo = '$n match${n == 1 ? '' : 'es'} in ${r['complete'] == true ? 'all' : 'the newest'} $scanned';
      });
      prefetch(found.take(6));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _searching = false);
    }
  }

  Map<String, dynamic> get _where => {'accountId': widget.box.accountId, 'address': widget.box.address};

  @override
  void initState() {
    super.initState();
    _load();
    loadTags();
    loadFacets();
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 400) _load(more: true);
    });
  }

  @override
  void dispose() {
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load({bool more = false}) async {
    if (_loading || (more && _next == null)) return;
    setState(() => _loading = true);
    try {
      final r = await widget.api.op('list', {..._where, 'unreadOnly': _unreadOnly, 'start': more ? _next : 0, 'limit': 50});
      if (!mounted) return;
      setState(() {
        if (!more) _msgs.clear();
        final seen = _msgs.map((m) => m.id).toSet();
        // Known emails reuse their pooled object (tags/assignee from the facets); fresh unread state comes from the list.
        _msgs.addAll(maps(r['messages']).where((j) => !seen.contains(str(j['id']))).map((j) {
          final p = _pool[str(j['id'])];
          if (p == null) return SharedMsg(j);
          p.unread = j['unread'] == true;
          return p;
        }));
        _next = r['next'] == null ? null : numOf(r['next']).toInt();
        people = {...people, ...mapOf(r['people']).map((k, v) => MapEntry(k, str(v)))};
        _error = '';
        if (!more) _searchInfo = '';
      });
      if (!more) prefetch(_msgs.take(6));
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<bool> setRead(SharedMsg m, bool read) async {
    final was = m.unread;
    setState(() {
      if (was == read) _unreadCount = (_unreadCount + (read ? -1 : 1)).clamp(0, 1 << 30);
      m.unread = !read;
      if (_unreadOnly && read) _msgs.remove(m);
    });
    final ok = await guarded(context, () => widget.api.op('read', {..._where, 'id': m.id, 'read': read}));
    if (ok == null && mounted) {
      setState(() {
        if (was == read) _unreadCount = (_unreadCount + (read ? 1 : -1)).clamp(0, 1 << 30);
        m.unread = was;
        if (!_msgs.contains(m)) _msgs.add(m);
      });
      return false;
    }
    return true;
  }

  Future<bool> trash(SharedMsg m) async {
    final i = _msgs.indexOf(m);
    setState(() => _msgs.remove(m));
    final ok = await guarded(context, () => widget.api.op('trash', {..._where, 'id': m.id}));
    if (ok == null && mounted) {
      setState(() => _msgs.insert(i.clamp(0, _msgs.length), m));
      return false;
    }
    return true;
  }

  Future<void> _open(int index) async {
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => _SharedReader(list: this, start: index)));
    // Unread view: what was read in the reader leaves the list now that you are back (like the web).
    if (mounted) setState(() { if (_unreadOnly) _msgs.removeWhere((m) => !m.unread); });
  }

  Widget _assigneeChip(SharedMsg m, ColorScheme cs) => Row(mainAxisSize: MainAxisSize.min, children: [
        Container(
          width: 16, height: 16, alignment: Alignment.center,
          decoration: BoxDecoration(color: _hue(m.assignees.first), borderRadius: BorderRadius.circular(4)),
          child: Text(initials(assigneeOf(m)), style: const TextStyle(fontSize: 8, color: Colors.white, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 4),
        Text(assigneeOf(m), style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: cs.onSurfaceVariant)),
      ]);

  /// Tags row (every tag, 0 included), then members with Unassigned last. Counts follow the Unread / All tab.
  /// One email, laid out like Mail's EmailTile: unread dot + highlight, sender avatar, bold/blue time when unread,
  /// subject, muted preview, then tags / assignee / thread count underneath.
  Widget _row(SharedMsg m, int i, ColorScheme cs) {
    final t = Theme.of(context), muted = cs.onSurfaceVariant, picked = _picked.contains(m.id), selecting = _picked.isNotEmpty;
    final chips = <Widget>[
      for (final tag in m.tags.map(tagById).whereType<SharedTag>()) TagPill(tag),
      if (m.assignees.isNotEmpty) _assigneeChip(m, cs),
      if (m.threadCount > 1) Tag('${m.threadCount}', icon: Icons.forum_outlined),
    ];
    return Material(
      color: picked ? cs.primaryContainer.withValues(alpha: 0.55) : (m.unread ? cs.surface : Colors.transparent),
      child: InkWell(
        onTap: () => selecting ? _togglePick(m) : _open(i),
        onLongPress: () => _togglePick(m),
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 14, 10),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            SizedBox(width: 10, child: m.unread ? Padding(padding: const EdgeInsets.only(top: 16), child: CircleAvatar(radius: 4, backgroundColor: cs.primary)) : null),
            const SizedBox(width: 2),
            GestureDetector(
              onTap: () => _togglePick(m),
              child: selecting
                  ? SizedBox(width: 40, height: 40, child: Icon(picked ? Icons.check_circle : Icons.radio_button_unchecked, color: picked ? cs.primary : muted))
                  : SenderAvatar(sender: m.from, provider: 'zoho'),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: Text(displayName(m.from), maxLines: 1, overflow: TextOverflow.ellipsis, style: t.textTheme.titleSmall?.copyWith(fontWeight: m.unread ? FontWeight.w800 : FontWeight.w500, fontSize: 15.5))),
                  if (m.attachments) Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.attach_file, size: 14, color: muted)),
                  const SizedBox(width: 8),
                  Text(shortTime(m.at), style: t.textTheme.labelSmall?.copyWith(color: m.unread ? cs.primary : muted, fontWeight: m.unread ? FontWeight.w700 : FontWeight.w400)),
                ]),
                const SizedBox(height: 2),
                Text(m.subject.isEmpty ? '(no subject)' : m.subject, maxLines: 1, overflow: TextOverflow.ellipsis, style: t.textTheme.bodyMedium?.copyWith(fontWeight: m.unread ? FontWeight.w700 : FontWeight.w500)),
                if (m.summary.isNotEmpty) Text(m.summary.replaceAll(RegExp(r'\s+'), ' ').trim(), maxLines: 2, overflow: TextOverflow.ellipsis, style: t.textTheme.bodySmall?.copyWith(color: muted, height: 1.3)),
                if (chips.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 5), child: Wrap(spacing: 5, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: chips)),
              ]),
            ),
          ]),
        ),
      ),
    );
  }

  Widget _tiles(ColorScheme cs) {
    final tagN = <String, int>{}, whoN = <String, int>{};
    var none = 0, any = 0;
    for (final m in _pool.values) {
      if (!_inTab(m)) continue;
      if (m.assignees.isEmpty) { none++; } else { any++; }
      for (final a in m.assignees) { whoN[a] = (whoN[a] ?? 0) + 1; }
      for (final t in m.tags) { tagN[t] = (tagN[t] ?? 0) + 1; }
    }
    final who = members.isNotEmpty
        ? [for (final x in members) (id: str(x['id']).ifEmpty(str(x['email'])), name: str(x['name']))]
        : _pool.values.any((m) => m.assignees.contains('?')) || any > 0 ? [(id: '?', name: 'Assigned')] : <({String id, String name})>[];
    Widget row(List<Widget> children) => SingleChildScrollView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.fromLTRB(12, 0, 6, 6), child: Row(children: children));
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (tags.isNotEmpty)
        row([for (final t in tags) _Tile(label: t.name.toUpperCase(), count: _facetsReady ? '${tagN[t.id] ?? 0}' : '…', color: t.color, on: _fTag == t.id, onTap: () => _pickTile(tag: t.id))]),
      if (_facetsReady)
        row([
          for (final w in who)
            _Tile(
              label: w.name,
              count: '${w.id == '?' ? any : whoN[w.id] ?? 0}',
              color: _hue(w.id),
              on: _fWho == w.id,
              lead: CircleAvatar(radius: 9, backgroundColor: _hue(w.id), child: Text(initials(w.name), style: const TextStyle(fontSize: 8, color: Colors.white, fontWeight: FontWeight.w800))),
              onTap: () => _pickTile(who: w.id),
            ),
          _Tile(label: 'Unassigned', count: '$none', color: Colors.blueGrey, on: _fWho == 'none', onTap: () => _pickTile(who: 'none')),
        ]),
      if (_facetError.isNotEmpty || _filtered)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 12, 4),
          child: Row(children: [
            if (_facetError.isNotEmpty) Expanded(child: Text('Counts unavailable: $_facetError', style: TextStyle(fontSize: 11, color: cs.error), maxLines: 1, overflow: TextOverflow.ellipsis)) else const Spacer(),
            if (_filtered) TextButton(onPressed: () { setState(() { _fTag = ''; _fWho = ''; }); _load(); }, child: const Text('Clear filter')),
          ]),
        ),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: _picked.isNotEmpty
          ? AppBar(
              leading: IconButton(tooltip: 'Clear selection', icon: const Icon(Icons.close), onPressed: () => setState(_picked.clear)),
              title: Text('${_picked.length} selected'),
              actions: [
                IconButton(tooltip: 'Select all shown', icon: const Icon(Icons.select_all), onPressed: () => setState(() => _picked.addAll(_msgs.map((m) => m.id)))),
                IconButton(tooltip: 'Tag', icon: const Icon(Icons.sell_outlined), onPressed: () => tagSheet(context, _pickedMsgs)),
                IconButton(tooltip: 'Assign', icon: const Icon(Icons.person_add_alt_outlined), onPressed: () => assignSheet(context, _pickedMsgs)),
              ],
            )
          : _searchOpen
              ? AppBar(
                  leading: IconButton(
                    icon: const Icon(Icons.arrow_back),
                    onPressed: () {
                      final had = _search.text.trim().isNotEmpty;
                      setState(() => _searchOpen = false);
                      if (had) { _search.clear(); _load(); }
                    },
                  ),
                  title: TextField(
                    controller: _search,
                    autofocus: true,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (_) => _runSearch(),
                    onChanged: (_) => setState(() {}),
                    decoration: InputDecoration(
                      hintText: 'Search ${widget.box.name}',
                      border: InputBorder.none,
                      suffixIcon: _search.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close, size: 18), onPressed: () { _search.clear(); _load(); }),
                    ),
                  ),
                )
              : AppBar(
                  title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(widget.box.name), Text(widget.box.address, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant))]),
                  actions: [IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: () => setState(() => _searchOpen = true))],
                ),
      body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        // Unread / All as chips, like Mail.
        SizedBox(
          height: 46,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
            children: [
              for (final unread in [true, false])
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: ChoiceChip(
                    avatar: Icon(unread ? Icons.mark_email_unread_outlined : Icons.all_inbox_outlined, size: 16),
                    label: Text(unread ? 'Unread $_unreadCount' : 'All'),
                    selected: _unreadOnly == unread,
                    onSelected: (_) {
                      if (_unreadOnly == unread) return;
                      setState(() => _unreadOnly = unread);
                      _filtered ? _applyFilter() : _search.text.trim().length > 1 ? _runSearch() : _load();
                    },
                  ),
                ),
            ],
          ),
        ),
        if (tags.isNotEmpty || _facetsReady) _tiles(cs),
        if (_searchInfo.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 16, bottom: 4), child: Align(alignment: Alignment.centerLeft, child: Text(_searchInfo, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)))),
        if (_loading || _searching) const LinearProgressIndicator(minHeight: 2),
        if (_error.isNotEmpty) MaterialBanner(content: Text(_error), actions: [TextButton(onPressed: _load, child: const Text('Retry'))]),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () async {
              if (_filtered) { await loadFacets(fresh: true); _applyFilter(); } else { _search.text.trim().length > 1 ? await _runSearch() : await _load(); }
            },
            child: _msgs.isEmpty && !_loading && !_searching
                ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(_searchInfo.isNotEmpty ? 'No matches.' : _unreadOnly ? 'No unread mail.' : 'No mail.')))])
                : ListView.separated(
                    controller: _scroll,
                    itemCount: _msgs.length,
                    separatorBuilder: (_, _) => const Divider(height: 1, indent: 64),
                    itemBuilder: (context, i) {
                      final m = _msgs[i];
                      return Dismissible(
                        key: ValueKey(m.id),
                        background: Container(color: cs.primary, alignment: Alignment.centerLeft, padding: const EdgeInsets.only(left: 20), child: Icon(m.unread ? Icons.drafts_outlined : Icons.mark_email_unread_outlined, color: Colors.white)),
                        secondaryBackground: Container(color: cs.error, alignment: Alignment.centerRight, padding: const EdgeInsets.only(right: 20), child: const Icon(Icons.delete_outline, color: Colors.white)),
                        confirmDismiss: (dir) async {
                          if (dir == DismissDirection.startToEnd) {
                            setRead(m, m.unread);
                          } else {
                            trash(m);
                          }
                          return false;
                        },
                        child: _row(m, i, cs),
                      );
                    },
                  ),
          ),
        ),
      ]),
    );
  }
}

/// Reader with the mail app's flow: Delete / Unread move to the next message; swipe or ↑ ↓ to move; Reply from the box.
class _SharedReader extends StatefulWidget {
  const _SharedReader({required this.list, required this.start});
  final _SharedListScreenState list;
  final int start;
  @override
  State<_SharedReader> createState() => _SharedReaderState();
}

class _SharedReaderState extends State<_SharedReader> {
  late int _i = widget.start;
  SharedMsg? _m;
  MessageBody? _body;
  String _note = '';

  List<SharedMsg> get _msgs => widget.list._msgs;

  @override
  void initState() {
    super.initState();
    _show(_i);
  }

  Future<void> _show(int i) async {
    if (i < 0 || i >= _msgs.length) {
      Navigator.of(context).pop();
      return;
    }
    final m = _msgs[i];
    setState(() {
      _i = i;
      _m = m;
      _body = null;
      _note = '';
    });
    widget.list.loadMeta(m).then((_) { if (mounted) setState(() {}); });
    try {
      // The next few are fetched while this one is read.
      widget.list.prefetch(_msgs.skip(i + 1).take(3));
      final r = await widget.list.bodyFor(m);
      if (!mounted || _m != m) return;
      setState(() {
        _body = MessageBody(str(r['html']), str(r['text']));
        _note = str(r['note']);
      });
    } on ApiException catch (e) {
      if (mounted && _m == m) {
        setState(() {
          _body = MessageBody('', m.summary);
          _note = e.message;
        });
      }
    }
    // Opening marks it read (in Zoho too), like the web; it stays in this list while the reader is open.
    if (m.unread && mounted) {
      m.unread = false;
      widget.list._bumpUnread(-1);
      try {
        await widget.list.widget.api.op('read', {...widget.list._where, 'id': m.id, 'read': true});
      } on ApiException {
        m.unread = true;
        widget.list._bumpUnread(1);
      }
    }
  }

  Map<String, String> _attQuery(SharedMsg m) => {'accountId': str(widget.list._where['accountId']), 'address': str(widget.list._where['address']), 'id': m.id};

  // Same sheets as the list's bulk Tag / Assign, for this one email.
  Future<void> _tagSheet(SharedMsg m) async {
    await widget.list.tagSheet(context, [m]);
    if (mounted) setState(() {});
  }

  Future<void> _assignSheet(SharedMsg m) async {
    await widget.list.assignSheet(context, [m]);
    if (mounted) setState(() {});
  }

  void _advance({required bool removed}) {
    // The current message left the list: the next one now sits at the same index.
    if (removed) {
      if (_i >= _msgs.length) {
        Navigator.of(context).pop();
        return;
      }
      _show(_i);
    } else {
      _show(_i + 1);
    }
  }

  Future<void> _delete() async {
    final m = _m;
    if (m == null) return;
    if (await widget.list.trash(m)) _advance(removed: true);
  }

  Future<void> _unread() async {
    final m = _m;
    if (m == null) return;
    final before = _msgs.length;
    if (await widget.list.setRead(m, false)) _advance(removed: _msgs.length < before);
  }

  Future<void> _reply() async {
    final m = _m;
    if (m == null) return;
    final to = emailAddress(m.from) ?? m.from;
    final subject = RegExp(r'^\s*re:', caseSensitive: false).hasMatch(m.subject) ? m.subject : 'Re: ${m.subject}';
    final quoted = (_body?.text.isNotEmpty ?? false ? _body!.text : (_body?.html ?? '').replaceAll(RegExp(r'<[^>]*>'), ' ').replaceAll(RegExp(r'\s+'), ' ')).trim();
    final sent = await Navigator.of(context).push<String>(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => _SharedCompose(list: widget.list, to: to, subject: subject, quote: '\n\n— On ${longTime(m.at)}, ${m.from} wrote:\n${quoted.length > 4000 ? quoted.substring(0, 4000) : quoted}'),
    ));
    if (sent != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Reply sent from $sent.')));
  }

  @override
  Widget build(BuildContext context) {
    final m = _m;
    final cs = Theme.of(context).colorScheme;
    if (m == null) return const Scaffold();
    return Scaffold(
      appBar: AppBar(
        title: Text('${_i + 1} of ${_msgs.length}'),
        actions: [
          IconButton(tooltip: 'Tags', icon: const Icon(Icons.sell_outlined), onPressed: () => _tagSheet(m)),
          IconButton(tooltip: 'Assign', icon: const Icon(Icons.person_add_alt_outlined), onPressed: () => _assignSheet(m)),
          IconButton(tooltip: 'Previous', icon: const Icon(Icons.keyboard_arrow_up), onPressed: _i > 0 ? () => _show(_i - 1) : null),
          IconButton(tooltip: 'Next', icon: const Icon(Icons.keyboard_arrow_down), onPressed: _i < _msgs.length - 1 ? () => _show(_i + 1) : null),
        ],
      ),
      body: GestureDetector(
        onHorizontalDragEnd: (d) {
          final v = d.primaryVelocity ?? 0;
          if (v < -300 && _i < _msgs.length - 1) _show(_i + 1);
          if (v > 300 && _i > 0) _show(_i - 1);
        },
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(m.subject, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(m.from, style: const TextStyle(fontWeight: FontWeight.w600)),
              Text('To ${m.to.isEmpty ? widget.list.widget.box.address : m.to} · ${longTime(m.at)}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
              if (m.tags.any((t) => widget.list.tagById(t) != null) || m.assignees.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Wrap(spacing: 4, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    for (final t in m.tags.map(widget.list.tagById).whereType<SharedTag>()) TagPill(t),
                    if (m.assignees.isNotEmpty) Text('👤 ${widget.list.assigneeOf(m)}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: cs.onSurfaceVariant)),
                  ]),
                ),
              if (_note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_note, style: TextStyle(fontSize: 12, color: cs.error))),
            ]),
          ),
          const Divider(height: 1),
          if (_body != null && Platform.isIOS)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.event_available_outlined),
                  label: const Text('Add event to Apple Calendar'),
                  onPressed: () => AppleCalendar.create(context, CalendarEventDraft.fromMessage(subject: m.subject, sender: m.from, body: _body!)),
                ),
              ),
            ),
          Expanded(child: _body == null ? const Center(child: CircularProgressIndicator()) : EmailBodyView(key: ValueKey(m.id), body: _body!)),
          // Attachments (PDFs and images preview in the app), streamed through AadOS like regular email attachments.
          AttachmentStrip.custom(
            emailKey: m.id,
            load: () async {
              final api = widget.list.widget.api.api;
              final r = mapOf(await api.get('/emails/shared/attachment', query: _attQuery(m), timeout: const Duration(seconds: 60)));
              return maps(r['attachments']);
            },
            uri: (a) => widget.list.widget.api.api.uri('/emails/shared/attachment', {..._attQuery(m), 'att': str(a['id']), 'name': str(a['name'])}),
            headers: {if (widget.list.widget.api.api.token != null) 'authorization': 'Bearer ${widget.list.widget.api.api.token}'},
          ),
        ]),
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(8, 4, 8, 4),
          child: Row(children: [
            Expanded(child: TextButton.icon(icon: Icon(Icons.delete_outline, color: cs.error), label: Text('Delete', style: TextStyle(color: cs.error)), onPressed: _delete)),
            Expanded(child: TextButton.icon(icon: const Icon(Icons.mark_email_unread_outlined), label: const Text('Unread'), onPressed: _unread)),
            Expanded(child: FilledButton.tonalIcon(icon: const Icon(Icons.reply), label: const Text('Reply'), onPressed: _reply)),
          ]),
        ),
      ),
    );
  }
}

class _SharedCompose extends StatefulWidget {
  const _SharedCompose({required this.list, required this.to, required this.subject, required this.quote});
  final _SharedListScreenState list;
  final String to, subject, quote;
  @override
  State<_SharedCompose> createState() => _SharedComposeState();
}

class _SharedComposeState extends State<_SharedCompose> {
  late final _to = TextEditingController(text: widget.to);
  late final _subject = TextEditingController(text: widget.subject);
  late final _text = TextEditingController(text: widget.quote);
  bool _busy = false;
  /// From: the shared mailbox (default) or the member's own Zoho address.
  late String _from = widget.list.widget.box.address;
  List<String> get _fromChoices {
    final box = widget.list.widget.box;
    return [box.address, if (box.account.isNotEmpty && box.account.toLowerCase() != box.address.toLowerCase()) box.account];
  }

  @override
  void dispose() {
    _to.dispose();
    _subject.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() => _busy = true);
    final r = await guarded(context, () => widget.list.widget.api.op('send', {...widget.list._where, 'from': _from, 'to': _to.text, 'subject': _subject.text, 'text': _text.text}, timeout: const Duration(seconds: 90)));
    if (!mounted) return;
    setState(() => _busy = false);
    if (r != null) Navigator.of(context).pop(_from);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Reply'), actions: [
          Padding(padding: const EdgeInsets.only(right: 8), child: FilledButton.icon(onPressed: _busy ? null : _send, icon: const Icon(Icons.send, size: 18), label: const Text('Send'))),
        ]),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          DropdownButtonFormField<String>(
            initialValue: _from,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'From'),
            items: [
              for (final a in _fromChoices)
                DropdownMenuItem(value: a, child: Text(a == widget.list.widget.box.address ? '${widget.list.widget.box.name} <$a>' : '$a (you)', overflow: TextOverflow.ellipsis)),
            ],
            onChanged: (v) => setState(() => _from = v ?? _from),
          ),
          TextField(controller: _to, decoration: const InputDecoration(labelText: 'To')),
          TextField(controller: _subject, decoration: const InputDecoration(labelText: 'Subject')),
          const SizedBox(height: 8),
          TextField(controller: _text, autofocus: true, minLines: 10, maxLines: null, decoration: const InputDecoration(border: OutlineInputBorder())),
        ]),
      );
}
