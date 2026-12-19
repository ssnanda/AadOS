import 'package:flutter/material.dart';
import '../core/actions.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/ui.dart';
import 'asana_api.dart';
import 'rich_comment.dart';
import 'rich_text_editor.dart';
import '../more/more_screen.dart' show MenuButton, MoreButton;

const _filters = [('due', 'Due'), ('incoming', 'Incoming'), ('todo', 'To do'), ('doing', 'Doing'), ('upcoming', 'Upcoming'), ('nodate', 'No date'), ('all', 'All')];

/// Asana tab: My Tasks, live. Tick = complete, swipe right = complete, swipe left = next stage
/// (Acknowledge → Start → Done). Tap for details, comments, subtasks, due date and the timer.
class AsanaScreen extends StatefulWidget {
  const AsanaScreen({super.key, required this.api, this.onCount, this.onDue});
  final AsanaApi api;

  /// Due/overdue count for the tab badge.
  final ValueChanged<int>? onCount;
  /// The due/overdue tasks themselves, oldest due first (the Dashboard's Today card).
  final ValueChanged<List<AsanaTask>>? onDue;
  @override
  State<AsanaScreen> createState() => AsanaScreenState();
}

class AsanaScreenState extends State<AsanaScreen> with AutomaticKeepAliveClientMixin {
  AsanaData? _data;
  String _error = '', _filter = 'due', _q = '';
  bool _loading = false, _searching = false;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// Fresh tasks from Asana. The shell calls this when the tab is shown and when the app comes back to the front;
  /// before, the tab loaded once at start and kept that list until pull-to-refresh.
  Future<void> reload() => _load(quiet: _data != null);

  Future<void> _load({bool quiet = false}) async {
    if (!quiet) setState(() => _loading = true);
    try {
      final d = await widget.api.load();
      if (!mounted) return;
      setState(() {
        _data = d;
        _error = d.error;
      });
      final due = _due(d)..sort((a, b) => a.dueDay!.compareTo(b.dueDay!));
      widget.onCount?.call(due.length);
      widget.onDue?.call(due);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  List<AsanaTask> _due(AsanaData d) => d.tasks.where((t) => !t.completed && t.dueDay != null && t.dueDay!.compareTo(d.today) <= 0).toList();

  List<AsanaTask> _visible(AsanaData d) {
    final q = _q.toLowerCase();
    Iterable<AsanaTask> l = d.tasks.where((t) => !t.completed);
    if (q.isNotEmpty) {
      l = l.where((t) => t.name.toLowerCase().contains(q) || t.notes.toLowerCase().contains(q) || t.projects.any((p) => p.toLowerCase().contains(q)));
    } else {
      l = switch (_filter) {
        'due' => _due(d),
        'upcoming' => l.where((t) => t.dueDay != null && t.dueDay!.compareTo(d.today) > 0),
        'nodate' => l.where((t) => t.dueDay == null),
        'all' => l,
        _ => l.where((t) => t.stage == _filter),
      };
    }
    final list = l.toList()
      ..sort((a, b) {
        final x = a.dueDay ?? '9999', y = b.dueDay ?? '9999';
        if (x != y) return x.compareTo(y);
        final tx = a.dueTime, ty = b.dueTime;
        if (tx != null && ty != null) return tx.compareTo(ty);
        return a.name.toLowerCase().compareTo(b.name.toLowerCase());
      });
    return list;
  }

  int _countFor(AsanaData d, String f) {
    final l = d.tasks.where((t) => !t.completed);
    return switch (f) {
      'due' => _due(d).length,
      'upcoming' => l.where((t) => t.dueDay != null && t.dueDay!.compareTo(d.today) > 0).length,
      'nodate' => l.where((t) => t.dueDay == null).length,
      'all' => l.length,
      _ => l.where((t) => t.stage == f).length,
    };
  }

  /// Optimistic: the row changes at once; on failure it comes back with the error.
  Future<void> _act(AsanaTask t, String op, Map<String, dynamic> body, {bool remove = false, String done = ''}) async {
    final d = _data;
    if (d == null) return;
    final i = d.tasks.indexOf(t);
    if (remove) setState(() => d.tasks.remove(t));
    final ok = await guarded(context, () => widget.api.op(op, {'gid': t.gid, ...body}));
    if (!mounted) return;
    if (ok == null) {
      if (remove && i >= 0) setState(() => d.tasks.insert(i.clamp(0, d.tasks.length), t));
      return;
    }
    if (done.isNotEmpty) {
      ScaffoldMessenger.of(context)
        ..hideCurrentSnackBar()
        ..showSnackBar(SnackBar(content: Text(done)));
    }
    _load(quiet: true);
  }

  Future<void> history({bool shake = false}) async {
    final response = await guarded(context, () => widget.api.op('history'));
    if (!mounted || response == null) return;
    final rows = (response['changes'] as List).cast<Map<String, dynamic>>();
    if (rows.isEmpty || (shake && rows.first['recent'] != true)) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('No recent task changes to undo.')));
      return;
    }
    final change = shake ? rows.first : await showModalBottomSheet<Map<String, dynamic>>(
      context: context, useSafeArea: true, builder: (sheet) => ListView(shrinkWrap: true, children: [
        const ListTile(title: Text('Task changes · last 24 hours')),
        for (final row in rows) ListTile(title: Text(row['label']), subtitle: Text(DateFormat.MMMd().add_jm().format(DateTime.fromMillisecondsSinceEpoch(row['at']))),
          trailing: const Icon(Icons.undo), onTap: () => Navigator.pop(sheet, row)),
      ]));
    if (!mounted || change == null) return;
    final ok = await showDialog<bool>(context: context, builder: (d) => AlertDialog(
      title: const Text('Undo task change?'), content: Text(change['label']), actions: [
        TextButton(onPressed: () => Navigator.pop(d), child: const Text('Cancel')),
        FilledButton(onPressed: () => Navigator.pop(d, true), child: const Text('Undo')),
      ]));
    if (ok != true || !mounted) return;
    await guarded(context, () => widget.api.op('undo', {'id': change['id']}));
    if (mounted) await reload();
  }

  Future<void> _reschedule(AsanaTask task, String today) async {
    final now = DateTime.parse(today);
    final nextMonth = DateTime(now.year, now.month + 1, now.day.clamp(1, DateTime(now.year, now.month + 2, 0).day).toInt());
    final counts = <String, int>{};
    for (final other in _data?.tasks ?? const <AsanaTask>[]) {
      final key = other.dueDay;
      if (other.completed || other.gid == task.gid || key == null) continue;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    final day = await showModalBottomSheet<String>(
      context: context, useSafeArea: true, isScrollControlled: true,
      constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .85),
      builder: (sheet) {
      final colors = Theme.of(sheet).colorScheme;
      Widget choice(String label, DateTime date) {
        final key = DateFormat('yyyy-MM-dd', 'en_US').format(date);
        final count = counts[key] ?? 0;
        final selected = task.dueDay == key;
        final ink = selected ? colors.onPrimaryContainer : colors.onSurface;
        return Semantics(
          button: true, selected: selected,
          child: Material(
            color: selected ? colors.primaryContainer : colors.surfaceContainer,
            child: InkWell(
              onTap: () => Navigator.pop(sheet, key),
              child: Container(
                constraints: const BoxConstraints(minHeight: 48),
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                decoration: BoxDecoration(border: Border(bottom: BorderSide(color: colors.outlineVariant))),
                child: Row(children: [
                  Expanded(child: Wrap(spacing: 10, crossAxisAlignment: WrapCrossAlignment.center, children: [
                    Text(label, style: TextStyle(color: ink, fontSize: 18, fontWeight: FontWeight.w700)),
                    Text(DateFormat.MMMd().format(date), style: TextStyle(color: ink, fontSize: 16)),
                    if (selected) Icon(Icons.check, color: ink, size: 20),
                  ])),
                  const SizedBox(width: 6),
                  DecoratedBox(
                    decoration: BoxDecoration(color: count == 0 ? colors.surfaceContainerHighest : colors.secondaryContainer,
                      borderRadius: BorderRadius.circular(8)),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                      child: Text('$count', semanticsLabel: '$count other tasks',
                        style: TextStyle(fontSize: 17, fontWeight: FontWeight.bold,
                          color: count == 0 ? colors.onSurface : colors.onSecondaryContainer)),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        );
      }
      return SafeArea(top: false, child: ListView(shrinkWrap: true, padding: EdgeInsets.zero, children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 10),
          child: Wrap(alignment: WrapAlignment.spaceBetween, spacing: 12, children: [
            Text('Due date', style: TextStyle(fontSize: 19, fontWeight: FontWeight.bold, color: colors.onSurface)),
            Text('Other tasks', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: colors.onSurface)),
          ])),
        choice('Today', now),
        for (int i = 1; i <= 7; i++)
          choice(i == 1 ? 'Tomorrow' : i == 7 ? 'Next week' : DateFormat.EEEE().format(DateTime(now.year, now.month, now.day+i)), DateTime(now.year, now.month, now.day+i)),
        choice('Next month', nextMonth),
        ListTile(leading: const Icon(Icons.calendar_month_outlined), title: const Text('Choose date…', style: TextStyle(fontSize: 17)), onTap: () async {
          final date = await showDatePicker(context: sheet, initialDate: now, firstDate: DateTime(1900), lastDate: DateTime(2200));
          if (date != null && sheet.mounted) Navigator.pop(sheet, DateFormat('yyyy-MM-dd').format(date));
        }),
        ListTile(leading: const Icon(Icons.event_busy), title: const Text('Clear date', style: TextStyle(fontSize: 17)), onTap: () => Navigator.pop(sheet, '')),
      ]));
    });
    if (mounted && day != null) await _act(task, 'due', {'day': day, 'preserveTime': true});
  }

  void _complete(AsanaTask t) => _act(t, 'complete', {'completed': true}, remove: true, done: 'Completed “${t.name}”');

  void _advance(AsanaTask t) {
    final n = stageNext[t.stage ?? 'incoming'];
    if (n == null) return;
    if (n.$2 == 'done') return _complete(t);
    setState(() => t.j['sectionName'] = n.$2 == 'todo' ? 'To do' : 'Doing');
    _act(t, 'stage', {'stage': n.$2}, done: '${n.$1}: ${t.name}');
  }

  Future<void> _openTask(AsanaTask t) async {
    final changed = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => AsanaTaskScreen(api: widget.api, task: t, data: _data!)));
    if (changed == true) _load(quiet: true);
  }

  Future<void> _newTask() async {
    final d = _data;
    if (d == null) return;
    final created = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true, builder: (_) => _NewTask(api: widget.api, data: d)));
    if (created == true) _load(quiet: true);
  }

  Future<void> _ai(String kind, String title) async {
    final ctl = ValueNotifier<String?>(null);
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) => ValueListenableBuilder<String?>(
        valueListenable: ctl,
        builder: (c, text, _) => SizedBox(
          height: MediaQuery.of(c).size.height * 0.7,
          child: ListView(padding: const EdgeInsets.fromLTRB(20, 0, 20, 24), children: [
            Text('✦ $title', style: Theme.of(c).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
            const SizedBox(height: 12),
            text == null ? const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator())) : SelectableText(text),
          ]),
        ),
      ),
    );
    try {
      final r = await widget.api.op('ai', {'kind': kind}, const Duration(seconds: 120));
      ctl.value = str(r['text']);
    } on ApiException catch (e) {
      ctl.value = e.message;
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final d = _data;
    final cs = Theme.of(context).colorScheme;
    return Scaffold(
      appBar: AppBar(
        leading: const MenuButton(),
        title: _searching
            ? TextField(autofocus: true, decoration: const InputDecoration(hintText: 'Search tasks', border: InputBorder.none), onChanged: (v) => setState(() => _q = v))
            : const Text('Asana'),
        actions: [
          IconButton(tooltip: 'Task history', icon: const Icon(Icons.history), onPressed: () => history()),
          IconButton(
            icon: Icon(_searching ? Icons.close : Icons.search),
            onPressed: () => setState(() {
              _searching = !_searching;
              _q = '';
            }),
          ),
          if (d?.aiAvailable ?? false)
            PopupMenuButton<String>(
              icon: const Icon(Icons.auto_awesome_outlined),
              onSelected: (k) => _ai(k, k == 'plan' ? 'Plan my day' : 'Summary'),
              itemBuilder: (_) => const [PopupMenuItem(value: 'plan', child: Text('✦ Plan my day')), PopupMenuItem(value: 'summary', child: Text('✦ Summarize my tasks'))],
            ),
          const MoreButton(),
        ],
      ),
      floatingActionButton: d?.connected == true ? FloatingActionButton(onPressed: _newTask, child: const Icon(Icons.add)) : null,
      body: d == null
          ? (_error.isNotEmpty ? ErrorPane(_error, onRetry: _load) : const Center(child: CircularProgressIndicator()))
          : !d.connected
              ? const ErrorPane('Asana is not connected. The owner connects it in Settings → Asana on the web.', icon: Icons.link_off)
              : Column(children: [
                  if (!_searching)
                    SizedBox(
                      height: 44,
                      child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6), children: [
                        for (final (id, label) in _filters)
                          Padding(
                            padding: const EdgeInsets.only(right: 6),
                            child: ChoiceChip(
                              visualDensity: VisualDensity.compact,
                              label: Text('$label ${_countFor(d, id)}'),
                              selected: _filter == id,
                              onSelected: (_) => setState(() => _filter = id),
                            ),
                          ),
                      ]),
                    ),
                  if (_loading) const LinearProgressIndicator(minHeight: 2),
                  if (_error.isNotEmpty) MaterialBanner(content: Text(_error), actions: [TextButton(onPressed: _load, child: const Text('Retry'))]),
                  Expanded(
                    child: RefreshIndicator(
                      onRefresh: () => _load(quiet: true),
                      child: Builder(builder: (context) {
                        final list = _visible(d);
                        if (list.isEmpty) return ListView(physics: const AlwaysScrollableScrollPhysics(), children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(_filter == 'due' && _q.isEmpty ? 'Nothing due. 🎉' : 'No tasks.')))]);
                        return ListView.separated(
                          physics: const AlwaysScrollableScrollPhysics(),
                          padding: const EdgeInsets.only(bottom: 88),
                          itemCount: list.length,
                          separatorBuilder: (_, _) => Divider(height: 1, indent: 52, color: cs.outlineVariant.withValues(alpha: 0.5)),
                          itemBuilder: (context, i) {
                            final t = list[i];
                            final next = stageNext[t.stage ?? 'incoming'];
                            return Dismissible(
                              key: ValueKey(t.gid),
                              background: Container(color: const Color(0xFF1E8E4E), alignment: Alignment.centerLeft, padding: const EdgeInsets.only(left: 20), child: const Icon(Icons.check, color: Colors.white)),
                              secondaryBackground: Container(color: cs.primary, alignment: Alignment.centerRight, padding: const EdgeInsets.only(right: 20), child: Text(next?.$1 ?? '', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700))),
                              confirmDismiss: (dir) async {
                                if (dir == DismissDirection.startToEnd) {
                                  _complete(t);
                                  return false; // the list itself removes the row
                                }
                                _advance(t);
                                return false;
                              },
                              child: TaskTile(onDate: () => _reschedule(t, d.today), task: t, today: d.today, timing: d.timers.containsKey(t.gid), onTap: () => _openTask(t), onComplete: () => _complete(t)),
                            );
                          },
                        );
                      }),
                    ),
                  ),
                ]),
    );
  }
}

String dueLabel(AsanaTask t, String today) {
  final d = t.dueDay;
  if (d == null) return '';
  final day = DateTime.parse(d), now = DateTime.parse(today);
  final diff = day.difference(now).inDays;
  final time = t.dueTime == null ? '' : ' ${DateFormat.jm().format(t.dueTime!)}';
  if (diff == 0) return 'Today$time';
  if (diff == 1) return 'Tomorrow$time';
  if (diff == -1) return 'Yesterday$time';
  if (diff < 0) return '${DateFormat.MMMd().format(day)} · ${-diff}d late';
  if (diff < 7) return '${DateFormat.E().format(day)}$time';
  return DateFormat.MMMd().format(day);
}

class TaskTile extends StatelessWidget {
  const TaskTile({super.key, required this.onDate, required this.task, required this.today, required this.onTap, required this.onComplete, this.timing = false});
  final AsanaTask task;
  final String today;
  final VoidCallback onDate, onTap, onComplete;
  final bool timing;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final t = task;
    final late = t.dueDay != null && t.dueDay!.compareTo(today) < 0;
    final color = late ? cs.error : t.dueDay == today || dueLabel(t, today).startsWith('Tomorrow') ? (Theme.of(context).brightness == Brightness.dark ? Colors.green.shade300 : Colors.green.shade800) : cs.onSurfaceVariant;
    final due = dueLabel(t, today);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 12, 4),
        child: Row(children: [
          IconButton(icon: Icon(Icons.check_circle_outline, color: cs.onSurfaceVariant), tooltip: 'Complete', onPressed: onComplete),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(t.name, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600), maxLines: 2, overflow: TextOverflow.ellipsis),
              const SizedBox(height: 2),
              Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                if (t.projects.isNotEmpty) Text(t.projects.first, style: TextStyle(fontSize: 12, color: cs.primary)),
                if (t.recurring) Icon(Icons.repeat, size: 13, color: cs.onSurfaceVariant),
                if (t.numSubtasks > 0) Text('☰ ${t.numSubtasks}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                if (timing) const Icon(Icons.timer, size: 14, color: Color(0xFFE0A21B)),
              ]),
            ]),
          ),
          SizedBox(width: 96, child: TextButton(
            style: TextButton.styleFrom(foregroundColor: color, backgroundColor: color.withValues(alpha: 0.13),
              minimumSize: const Size(88, 44), padding: const EdgeInsets.symmetric(horizontal: 4),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6))),
            onPressed: onDate, child: Text(due.isEmpty ? 'Set date' : due, textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
          )),
        ]),
      ),
    );
  }
}

/// One task: name, notes, due date, stage, timer, subtasks, comments.
class AsanaTaskScreen extends StatefulWidget {
  const AsanaTaskScreen({super.key, required this.api, required this.task, required this.data});
  final AsanaApi api;
  final AsanaTask task;
  final AsanaData data;
  @override
  State<AsanaTaskScreen> createState() => _AsanaTaskScreenState();
}

class _AsanaTaskScreenState extends State<AsanaTaskScreen> {
  late final TextEditingController _name = TextEditingController(text: widget.task.name);
  final _comment = TextEditingController();
  Map<String, dynamic>? _detail;
  bool _changed = false, _busy = false;
  late bool _timing = widget.data.timers.containsKey(widget.task.gid);

  AsanaTask get t => widget.task;

  @override
  void initState() {
    super.initState();
    _loadDetail();
  }

  @override
  void dispose() {
    _name.dispose();
    _comment.dispose();
    super.dispose();
  }

  late String _timerNote=str(mapOf(widget.data.timers[t.gid])['note']);
  Future<void> _moveUnder()async{
    final q=await editFields(context,'Find parent task',{'Task name':''},action:'Search');
    if(q==null||q.first.isEmpty||!mounted)return;
    final r=await guarded(context,()=>widget.api.op('search',{'q':q.first}));
    if(r==null||!mounted)return;
    final options=maps(r['tasks']).where((x)=>x['gid']!=t.gid);
    if(options.isEmpty){notice(context,'No tasks found');return;}
    final parent=await showModalBottomSheet<String>(context:context,builder:(d)=>SafeArea(child:ListView(shrinkWrap:true,children:[
      const ListTile(title:Text('Move under…')),
      for(final x in options)ListTile(title:Text(str(x['name'])),subtitle:Text(str(x['gid'])),onTap:()=>Navigator.pop(d,str(x['gid']))),
    ])));
    if(parent!=null&&mounted)await _do('setParent',{'parent':parent},done:'Task moved');
  }
  Future<void> _repeat()async{
    final current=mapOf(t.j['recurrence']),data=mapOf(current['data']);
    final type=await showModalBottomSheet<String>(context:context,builder:(d)=>SafeArea(child:ListView(shrinkWrap:true,children:[
      for(final kind in ['never','daily','weekly','monthly','yearly'])ListTile(title:Text(kind),selected:kind==current['type'],onTap:()=>Navigator.pop(d,kind))
    ])));
    if(type==null||!mounted)return;
    final rule=<String,dynamic>{'type':type,'data':null};
    if(type!='never'){
      final date=DateTime.tryParse(t.dueDay??'')??DateTime.now();
      final v=await editFields(context,'Repeat $type',{
        'Every (1–99)':str(data['frequency']??1),
        if(type=='weekly')'Days (Sun 0 to Sat 6)':(data['days_of_week'] as List? ?? [date.weekday%7]).join(','),
        if(type=='monthly'||type=='yearly')'Day of month':str(data['date']??date.day),
        if(type=='yearly')'Month (1–12)':str(data['month']??date.month),
      });
      if(v==null||!mounted)return;
      final frequency=int.tryParse(v.first)??0;
      final days=type=='weekly'?v[1].split(',').map((s)=>int.tryParse(s.trim())??-1).toSet().toList():<int>[];
      final day=type=='monthly'||type=='yearly'?int.tryParse(v[1])??0:1;
      final month=type=='yearly'?int.tryParse(v.last)??0:1;
      if(frequency<1||frequency>99||days.any((d)=>d<0||d>6)||day<1||day>31||month<1||month>12){
        notice(context,'Invalid repeat interval or date');return;
      }
      rule['data']={'frequency':frequency,if(type=='weekly')'days_of_week':days,if(type=='monthly'||type=='yearly')'date':day,if(type=='yearly')'month':month};
    }
    await _do('recurrence',{'recurrence':rule},done:'Repeat updated');
  }

  Future<void> _loadDetail() async {
    try {
      final r = await widget.api.op('detail', {'gid': t.gid});
      if (mounted) setState(() => _detail = r);
    } on ApiException catch (e) {
      if (mounted) setState(() => _detail = {'error': e.message});
    }
  }

  Future<bool> _do(String op, Map<String, dynamic> body, {String done = ''}) async {
    setState(() => _busy = true);
    final r = await guarded(context, () => widget.api.op(op, {'gid': t.gid, ...body}));
    if (!mounted) return false;
    setState(() => _busy = false);
    if (r == null) return false;
    _changed = true;
    if (done.isNotEmpty) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(done)));
    if (r['task'] is Map) setState(() => t.j.addAll(mapOf(r['task'])));
    return true;
  }

  Future<void> _openSub(String gid) async {
    final r = await guarded(context, () => widget.api.op('task', {'gid': gid}));
    if (r == null || r['task'] is! Map || !mounted) return;
    final changed = await Navigator.of(context).push<bool>(MaterialPageRoute(builder: (_) => AsanaTaskScreen(api: widget.api, task: AsanaTask(mapOf(r['task'])), data: widget.data)));
    // A subtask edited, completed or deleted there: refresh this task's list.
    if (changed == true && mounted) {
      _changed = true;
      _loadDetail();
    }
  }

  Future<void> _saveText() async {
    final name = _name.text.trim();
    if (name == t.name) return;
    if (name.isEmpty) return;
    await _do('update', {'name': name}, done: 'Saved');
  }

  Future<void> _saveDescription(String html, String text) async {
    final r = await widget.api.op('update', {'gid': t.gid, 'htmlNotes': html, 'notes': text});
    if (!mounted || r['task'] is! Map) return;
    _changed = true;
    setState(() => t.j.addAll(mapOf(r['task'])));
  }

  Future<void> _due() async {
    final cur = t.dueDay != null ? DateTime.parse(t.dueDay!) : DateTime.now();
    final d = await showDatePicker(context: context, initialDate: cur, firstDate: DateTime(2000), lastDate: DateTime(2100), helpText: 'Due date');
    if (d == null || !mounted) return;
    TimeOfDay? time;
    if (t.dueTime != null) time = TimeOfDay.fromDateTime(t.dueTime!);
    final day = '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
    final hm = time == null ? '' : '${time.hour.toString().padLeft(2, '0')}:${time.minute.toString().padLeft(2, '0')}';
    final ok = await _do('due', {'day': day, 'time': hm});
    if (ok) setState(() => t.j['dueOn'] = day);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final next = stageNext[t.stage ?? 'incoming'];
    final subs = maps(_detail?['subtasks']), comments = maps(_detail?['comments']);
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        await _saveText();
        if (context.mounted) Navigator.of(context).pop(_changed);
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Task'),
          actions: [
            if (t.permalink.isNotEmpty) IconButton(tooltip: 'Open in Asana', icon: const Icon(Icons.open_in_new), onPressed: () => launchUrl(Uri.parse(t.permalink), mode: LaunchMode.externalApplication)),
            PopupMenuButton<String>(
              onSelected: (v) async {
                if (v == 'delete') {
                  final sure = await showDialog<bool>(
                    context: context,
                    builder: (c) => AlertDialog(title: const Text('Delete this task in Asana?'), actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete'))]),
                  );
                  if (sure == true && await _do('delete', {}) && context.mounted) Navigator.of(context).pop(true);
                }
                if (v == 'help' && context.mounted) {
                  final r = await guarded(context, () => widget.api.op('ai', {'kind': 'help', 'gid': t.gid}, const Duration(seconds: 120)));
                  if (r != null && context.mounted) showDialog<void>(context: context, builder: (c) => AlertDialog(title: const Text('✦ How to get it done'), content: SingleChildScrollView(child: SelectableText(str(r['text']))), actions: [TextButton(onPressed: () => Navigator.pop(c), child: const Text('Close'))]));
                }
              },
              itemBuilder: (_) => [if (widget.data.aiAvailable) const PopupMenuItem(value: 'help', child: Text('✦ Help me do this')), const PopupMenuItem(value: 'delete', child: Text('Delete task'))],
            ),
          ],
        ),
        body: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 32), children: [
          if (_busy) const LinearProgressIndicator(minHeight: 2),
          TextField(controller: _name, maxLines: null, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700), decoration: const InputDecoration(border: InputBorder.none, hintText: 'Task name'), onEditingComplete: _saveText),
          Wrap(spacing: 8, runSpacing: 8, children: [
            ActionChip(avatar: const Icon(Icons.event, size: 16), label: Text(t.dueDay == null ? 'Set due date' : dueLabel(t, widget.data.today)), onPressed: _due),
            if (t.sectionName.isNotEmpty) Chip(label: Text(t.sectionName), visualDensity: VisualDensity.compact),
            for (final p in t.projects) Chip(label: Text(p), visualDensity: VisualDensity.compact),
          ]),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: FilledButton.icon(
                icon: const Icon(Icons.check),
                label: const Text('Complete'),
                onPressed: () async {
                  if (await _do('complete', {'completed': true}) && context.mounted) Navigator.of(context).pop(true);
                },
              ),
            ),
            const SizedBox(width: 8),
            if (next != null && next.$2 != 'done')
              Expanded(
                child: FilledButton.tonal(
                  onPressed: () async {
                    if (await _do('stage', {'stage': next.$2}, done: next.$1)) setState(() => t.j['sectionName'] = next.$2 == 'todo' ? 'To do' : 'Doing');
                  },
                  child: Text(next.$1),
                ),
              ),
          ]),
          const SizedBox(height: 8),
          Wrap(children:[
            TextButton(onPressed:_busy?null:()async{
              if(await createTask(context,widget.api.api,'','',parent:t.gid)&&mounted){_changed=true;await _loadDetail();}
            },child:const Text('Add subtask')),
            TextButton(onPressed:_busy?null:_moveUnder,child:const Text('Move under…')),
            TextButton(onPressed:_busy?null:_repeat,child:Text('Repeat · ${mapOf(t.j['recurrence'])['type']??'never'}')),
            if(_timing)TextButton(onPressed:_busy?null:()async{
              final v=await editFields(context,'Timer note',{'Notes':_timerNote});
              if(v!=null&&mounted&&await _do('timerNote',{'note':v.first},done:'Note saved'))_timerNote=v.first;
            },child:const Text('Timer note')),
          ]),
          OutlinedButton.icon(
            icon: Icon(_timing ? Icons.stop_circle_outlined : Icons.timer_outlined, color: _timing ? cs.error : null),
            label: Text(_timing ? 'Stop timer (logs time as a comment)' : 'Start timer'),
            onPressed: () async {
              if (_timing) {
                final r = await guarded(context, () => widget.api.op('timerStop', {'gid': t.gid}));
                if (r != null && context.mounted) {
                  _changed = true;
                  setState(() => _timing = false);
                  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Logged ${(numOf(r['seconds']) / 60).round()} min')));
                  _loadDetail();
                }
              } else if (await _do('timerStart', {'name': t.name, 'toDoing': true}, done: 'Timer started')) {
                setState(() {_timing=true;_timerNote='';});
              }
            },
          ),
          const SectionLabel('Description'),
          AsanaRichTextEditor(key: ValueKey(t.gid), html: t.htmlNotes, text: t.notes, onSave: _saveDescription),
          if (_detail == null) const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator())),
          if (_detail?['error'] != null) Padding(padding: const EdgeInsets.all(8), child: Text(str(_detail!['error']), style: TextStyle(color: cs.error))),
          if (subs.isNotEmpty) ...[
            const SectionLabel('Subtasks'),
            // The checkbox completes a subtask; tapping the row opens it as its own task page (it has its own
            // subtasks, notes and comments). Before, the whole row was a checkbox, so a subtask could not be opened.
            for (final s in subs)
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                leading: Checkbox(
                  value: s['completed'] == true,
                  onChanged: (v) async {
                    setState(() => s['completed'] = v == true);
                    final ok = await guarded(context, () => widget.api.op('complete', {'gid': str(s['gid']), 'completed': v == true}));
                    if (ok == null && mounted) setState(() => s['completed'] = v != true);
                  },
                ),
                title: Text(
                  str(s['name']),
                  style: s['completed'] == true ? TextStyle(decoration: TextDecoration.lineThrough, color: cs.onSurfaceVariant) : null,
                ),
                subtitle: [str(s['dueOn']), str(s['assignee']).split(' ').first].where((x) => x.isNotEmpty).isEmpty
                    ? null
                    : Text([str(s['dueOn']), str(s['assignee']).split(' ').first].where((x) => x.isNotEmpty).join(' · ')),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _openSub(str(s['gid'])),
              ),
          ],
          const SectionLabel('Comments'),
          for (final c in comments)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${str(c['author'] ?? c['by'])}${str(c['at'] ?? c['createdAt']).isNotEmpty ? ' · ${_ago(str(c['at'] ?? c['createdAt']))}' : ''}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: cs.onSurfaceVariant)),
                RichComment(html: str(c['html']), text: str(c['text'])),
              ]),
            ),
          Row(children: [
            Expanded(child: TextField(controller: _comment, minLines: 1, maxLines: 4, decoration: const InputDecoration(hintText: 'Add a comment', border: OutlineInputBorder(), isDense: true))),
            IconButton(
              icon: const Icon(Icons.send),
              onPressed: () async {
                final text = _comment.text.trim();
                if (text.isEmpty) return;
                if (await _do('comment', {'text': text})) {
                  _comment.clear();
                  _loadDetail();
                }
              },
            ),
          ]),
        ]),
      ),
    );
  }

  String _ago(String iso) {
    final d = DateTime.tryParse(iso);
    return d == null ? '' : DateFormat('MMM d, h:mm a').format(d.toLocal());
  }
}

class _NewTask extends StatefulWidget {
  const _NewTask({required this.api, required this.data});
  final AsanaApi api;
  final AsanaData data;
  @override
  State<_NewTask> createState() => _NewTaskState();
}

class _NewTaskState extends State<_NewTask> {
  final _name = TextEditingController(), _notes = TextEditingController();
  late String _day = widget.data.today;
  String _project = '';
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final name = _name.text.trim();
    if (name.isEmpty) return;
    setState(() => _busy = true);
    final r = await guarded(context, () => widget.api.op('create', {'name': name, 'notes': _notes.text, 'day': _day, 'project': _project}));
    if (!mounted) return;
    setState(() => _busy = false);
    if (r != null) Navigator.of(context).pop(true);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('New task'), actions: [
          Padding(padding: const EdgeInsets.only(right: 8), child: FilledButton(onPressed: _busy ? null : _save, child: const Text('Create'))),
        ]),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          TextField(controller: _name, autofocus: true, textCapitalization: TextCapitalization.sentences, decoration: const InputDecoration(labelText: 'Task name', border: OutlineInputBorder())),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(
              child: OutlinedButton.icon(
                icon: const Icon(Icons.event, size: 18),
                label: Text(_day.isEmpty ? 'No due date' : DateFormat('EEE, MMM d').format(DateTime.parse(_day))),
                onPressed: () async {
                  final d = await showDatePicker(context: context, initialDate: _day.isEmpty ? DateTime.now() : DateTime.parse(_day), firstDate: DateTime(2000), lastDate: DateTime(2100));
                  if (d != null) setState(() => _day = '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}');
                },
              ),
            ),
            if (_day.isNotEmpty) IconButton(tooltip: 'No due date', icon: const Icon(Icons.close), onPressed: () => setState(() => _day = '')),
          ]),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _project,
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'Project', border: OutlineInputBorder()),
            items: [const DropdownMenuItem(value: '', child: Text('My Tasks only')), for (final p in widget.data.projects) DropdownMenuItem(value: str(p['gid']), child: Text(str(p['name']), overflow: TextOverflow.ellipsis))],
            onChanged: (v) => setState(() => _project = v ?? ''),
          ),
          const SizedBox(height: 12),
          TextField(controller: _notes, minLines: 3, maxLines: 8, decoration: const InputDecoration(labelText: 'Notes', border: OutlineInputBorder(), alignLabelWithHint: true)),
        ]),
      );
}
