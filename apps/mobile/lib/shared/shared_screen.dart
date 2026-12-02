import 'dart:io';

import 'package:flutter/material.dart';

import '../core/api.dart';
import '../core/format.dart';
import '../core/ui.dart';
import '../email/apple_calendar.dart';
import '../email/attachments.dart';
import '../email/body_view.dart';
import '../email/models.dart' show MessageBody;

/// Zoho shared mailboxes (hoa@, leads@ …), live from Zoho through /emails/shared/api — never stored.
class SharedApi {
  SharedApi(this.api);
  final Api api;
  Future<Map<String, dynamic>> op(String op, Map<String, dynamic> body, {Duration timeout = const Duration(seconds: 45)}) async =>
      mapOf(await api.post('/emails/shared/api', {'op': op, ...body}, timeout: timeout));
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
                  for (final b in maps(acct['boxes']).map((j) => SharedBox(str(acct['accountId']), str(acct['email']), j)))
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
  String assigneeOf(SharedMsg m) => m.assignees.map((id) => people[id] ?? 'Assigned').join(', ');

  Future<void> loadTags() async {
    try {
      final r = await widget.api.op('tags', _where);
      if (!mounted) return;
      setState(() {
        tags = maps(r['tags']).map(SharedTag.new).toList();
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
  Future<String?> assign(SharedMsg m, {String? assigneeId, String? assigneeEmail}) async {
    final before = m.assignees;
    setState(() => m.assignees = assigneeId != null ? [assigneeId] : []);
    try {
      await widget.api.op('assign', {..._where, 'id': m.id, 'assigneeId': ?assigneeId, 'assigneeEmail': ?assigneeEmail});
      if (assigneeEmail != null) _load(); // the new assignee's ID and name come with the list
      return null;
    } on ApiException catch (e) {
      if (mounted) setState(() => m.assignees = before);
      return e.message;
    }
  }
  bool _unreadOnly = true, _loading = false;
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
    setState(() { _searching = true; _error = ''; });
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
        _msgs.addAll(maps(r['messages']).map(SharedMsg.new).where((m) => !seen.contains(m.id)));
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
      m.unread = !read;
      if (_unreadOnly && read) _msgs.remove(m);
    });
    final ok = await guarded(context, () => widget.api.op('read', {..._where, 'id': m.id, 'read': read}));
    if (ok == null && mounted) {
      setState(() {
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

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(widget.box.name), Text(widget.box.address, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant))]),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: SegmentedButton<bool>(
              showSelectedIcon: false,
              style: const ButtonStyle(visualDensity: VisualDensity.compact),
              segments: const [ButtonSegment(value: true, label: Text('Unread')), ButtonSegment(value: false, label: Text('All'))],
              selected: {_unreadOnly},
              onSelectionChanged: (s) {
                setState(() => _unreadOnly = s.first);
                _search.text.trim().length > 1 ? _runSearch() : _load();
              },
            ),
          ),
        ],
      ),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: TextField(
            controller: _search,
            textInputAction: TextInputAction.search,
            onSubmitted: (_) => _runSearch(),
            decoration: InputDecoration(
              isDense: true,
              hintText: 'Search subject, sender, preview…',
              prefixIcon: const Icon(Icons.search, size: 20),
              suffixIcon: _search.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close, size: 18), onPressed: () { _search.clear(); _load(); }),
              border: OutlineInputBorder(borderRadius: BorderRadius.circular(10)),
            ),
            onChanged: (_) => setState(() {}),
          ),
        ),
        if (_searchInfo.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 16, bottom: 4), child: Align(alignment: Alignment.centerLeft, child: Text(_searchInfo, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)))),
        if (_loading || _searching) const LinearProgressIndicator(minHeight: 2),
        if (_error.isNotEmpty) MaterialBanner(content: Text(_error), actions: [TextButton(onPressed: _load, child: const Text('Retry'))]),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () => _search.text.trim().length > 1 ? _runSearch() : _load(),
            child: _msgs.isEmpty && !_loading && !_searching
                ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(_searchInfo.isNotEmpty ? 'No matches.' : _unreadOnly ? 'No unread mail.' : 'No mail.')))])
                : ListView.separated(
                    controller: _scroll,
                    itemCount: _msgs.length,
                    separatorBuilder: (_, _) => Divider(height: 1, color: cs.outlineVariant.withValues(alpha: 0.5)),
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
                        child: ListTile(
                          onTap: () => _open(i),
                          leading: CircleAvatar(radius: 18, backgroundColor: cs.primary.withValues(alpha: 0.12), child: Text(initials(m.from), style: TextStyle(color: cs.primary, fontWeight: FontWeight.w700, fontSize: 13))),
                          title: Row(children: [
                            Expanded(child: Text(displayName(m.from), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: m.unread ? FontWeight.w800 : FontWeight.w500))),
                            if (m.attachments) Icon(Icons.attach_file, size: 14, color: cs.onSurfaceVariant),
                            Text(' ${shortTime(m.at)}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                          ]),
                          subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text(m.subject, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: m.unread ? FontWeight.w700 : FontWeight.w400, color: cs.onSurface)),
                            Text(m.summary, maxLines: 2, overflow: TextOverflow.ellipsis),
                            if (m.tags.any((t) => tagById(t) != null) || m.assignees.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 3),
                                child: Wrap(spacing: 4, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
                                  for (final t in m.tags.map(tagById).whereType<SharedTag>()) TagPill(t),
                                  if (m.assignees.isNotEmpty) Text('👤 ${assigneeOf(m)}', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: cs.onSurfaceVariant)),
                                ]),
                              ),
                          ]),
                        ),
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
      try {
        await widget.list.widget.api.op('read', {...widget.list._where, 'id': m.id, 'read': true});
      } on ApiException {
        m.unread = true;
      }
    }
  }

  Map<String, String> _attQuery(SharedMsg m) => {'accountId': str(widget.list._where['accountId']), 'address': str(widget.list._where['address']), 'id': m.id};

  void _toast(String? error) {
    if (error != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
  }

  /// Tags: tick to add, untick to remove, or create a new one (added to this email).
  Future<void> _tagSheet(SharedMsg m) async {
    final name = TextEditingController();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => StatefulBuilder(
        builder: (c, set) => Padding(
          padding: EdgeInsets.fromLTRB(8, 0, 8, MediaQuery.of(c).viewInsets.bottom + 12),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Padding(padding: EdgeInsets.fromLTRB(12, 0, 12, 6), child: Text('Tags', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
            if (widget.list.tags.isEmpty) Padding(padding: const EdgeInsets.all(12), child: Text(widget.list.tagError.isNotEmpty ? "Couldn't load tags: ${widget.list.tagError}" : 'No tags in this mailbox yet.')),
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.5),
              child: ListView(shrinkWrap: true, children: [
                for (final t in widget.list.tags)
                  CheckboxListTile(
                    dense: true,
                    value: m.tags.contains(t.id),
                    title: Align(alignment: Alignment.centerLeft, child: TagPill(t)),
                    onChanged: (_) async {
                      final err = widget.list.toggleTag(m, t);
                      set(() {});
                      _toast(await err);
                      set(() {});
                      if (mounted) setState(() {});
                    },
                  ),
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
                    if (n.isEmpty) return;
                    name.clear();
                    _toast(await widget.list.createTag(m, n));
                    set(() {});
                    if (mounted) setState(() {});
                  },
                  child: const Text('Add'),
                ),
              ]),
            ),
          ]),
        ),
      ),
    );
    name.dispose();
  }

  /// Assign: Unassigned, Me, anyone seen as an assignee in this mailbox, or an email address.
  Future<void> _assignSheet(SharedMsg m) async {
    final email = TextEditingController();
    final me = widget.list.widget.box.account;
    Future<void> pick(BuildContext c, {String? id, String? mail}) async {
      Navigator.pop(c);
      _toast(await widget.list.assign(m, assigneeId: id, assigneeEmail: mail));
      if (mounted) setState(() {});
    }

    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => Padding(
        padding: EdgeInsets.fromLTRB(8, 0, 8, MediaQuery.of(c).viewInsets.bottom + 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Padding(padding: EdgeInsets.fromLTRB(12, 0, 12, 6), child: Text('Assign', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.5),
            child: ListView(shrinkWrap: true, children: [
              ListTile(dense: true, leading: const Icon(Icons.person_off_outlined), title: const Text('Unassigned'), selected: m.assignees.isEmpty, onTap: () => pick(c)),
              if (me.contains('@')) ListTile(dense: true, leading: const Icon(Icons.person_outline), title: Text('Me ($me)'), onTap: () => pick(c, mail: me)),
              for (final e in widget.list.peopleSorted)
                ListTile(dense: true, leading: const Icon(Icons.groups_outlined), title: Text(e.value), selected: m.assignees.contains(e.key), onTap: () => pick(c, id: e.key)),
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
    final sent = await Navigator.of(context).push<bool>(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => _SharedCompose(list: widget.list, to: to, subject: subject, quote: '\n\n— On ${longTime(m.at)}, ${m.from} wrote:\n${quoted.length > 4000 ? quoted.substring(0, 4000) : quoted}'),
    ));
    if (sent == true && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Reply sent from ${widget.list.widget.box.address}.')));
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

  @override
  void dispose() {
    _to.dispose();
    _subject.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    setState(() => _busy = true);
    final r = await guarded(context, () => widget.list.widget.api.op('send', {...widget.list._where, 'to': _to.text, 'subject': _subject.text, 'text': _text.text}, timeout: const Duration(seconds: 90)));
    if (!mounted) return;
    setState(() => _busy = false);
    if (r != null) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Reply'), actions: [
          Padding(padding: const EdgeInsets.only(right: 8), child: FilledButton.icon(onPressed: _busy ? null : _send, icon: const Icon(Icons.send, size: 18), label: const Text('Send'))),
        ]),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          Text('From ${widget.list.widget.box.address}', style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          TextField(controller: _to, decoration: const InputDecoration(labelText: 'To')),
          TextField(controller: _subject, decoration: const InputDecoration(labelText: 'Subject')),
          const SizedBox(height: 8),
          TextField(controller: _text, autofocus: true, minLines: 10, maxLines: null, decoration: const InputDecoration(border: OutlineInputBorder())),
        ]),
      );
}
