import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/api.dart';
import '../core/format.dart';
import '../core/scope.dart';
import '../core/ui.dart';
import 'jobs_api.dart';

const _every = Duration(seconds: 5);

Color _stateColor(BuildContext context, Job j) => switch (j.state) {
      'Running' => Theme.of(context).colorScheme.primary,
      'Error' => Theme.of(context).colorScheme.error,
      'Finished' => const Color(0xFF1E8E4E),
      'Skipped' => const Color(0xFFB26A00),
      'Queued' => const Color(0xFF17608B),
      _ => Theme.of(context).colorScheme.onSurfaceVariant,
    };

class _StatePill extends StatelessWidget {
  const _StatePill(this.job);
  final Job job;
  @override
  Widget build(BuildContext context) {
    final c = _stateColor(context, job);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: c.withValues(alpha: .13), borderRadius: BorderRadius.circular(6)),
      child: Text('${job.state}${job.position > 0 ? ' #${job.position}' : ''}', style: TextStyle(color: c, fontSize: 12, fontWeight: FontWeight.w700)),
    );
  }
}

/// Background Jobs (owner): the web page's timeline, queue, selection, Run all and logs. Refreshes every 5 seconds while shown.
class JobsScreen extends StatefulWidget {
  const JobsScreen({super.key, required this.api});
  final JobsApi api;
  @override
  State<JobsScreen> createState() => _JobsScreenState();
}

class _JobsScreenState extends State<JobsScreen> {
  List<Job>? _jobs;
  String _error = '', _filter = 'All';
  final Set<String> _checked = {};
  bool _sending = false, _visible = true;
  int _sequence = 0;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(_every, (_) {
      if (_visible) _load();
    });
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // As a bottom-bar tab this screen stays alive behind the others: don't poll while hidden.
    final now = Visibility.of(context);
    if (now && !_visible) _load();
    _visible = now;
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final token = ++_sequence;
    try {
      final jobs = await widget.api.load();
      if (mounted && token == _sequence) setState(() { _jobs = jobs; _error = ''; });
    } on ApiException catch (e) {
      if (mounted && token == _sequence) setState(() => _error = e.message);
    }
  }

  Future<bool> _send(Future<void> Function() work) async {
    if (_sending) return false;
    setState(() => _sending = true);
    final ok = await guarded(context, () async { await work(); return true; }) ?? false;
    if (!mounted) return ok;
    setState(() => _sending = false);
    await _load();
    return ok;
  }

  Future<bool> _confirm(String title, String body) async =>
      await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(title),
          content: SingleChildScrollView(child: Text(body)),
          actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Run'))],
        ),
      ) ?? false;

  Future<void> _run(List<Job> batch) async {
    if (batch.isEmpty) return;
    final warnings = [
      if (batch.any((j) => j.group == 'shared')) 'May write Zoho tags.',
      if (batch.any((j) => j.id == 'history')) 'Removes stale local entries.',
      if (batch.any((j) => j.id == 'live' || j.id == 'rules')) 'Automatic rules may move mail to Trash.',
    ];
    final ok = await _confirm(batch.length == 1 ? 'Run ${batch.first.name}?' : 'Run ${batch.length} jobs in order?',
        [if (batch.length > 1) batch.map((j) => '• ${j.name}').join('\n'), ...warnings].join('\n\n'));
    if (!ok || !mounted) return;
    final ids = [for (final j in batch) j.id];
    if (await _send(() => widget.api.run(ids)) && mounted) setState(() => _checked.removeAll(ids));
  }

  Future<void> _runAll(int count, Job? first) async {
    final ok = await _confirm('Run all $count jobs?',
        'One at a time${first == null ? '' : ', starting with “${first.name}”'}.\n\nJobs run even if not due, including AI reviews and the full mail sync. Zoho tags may be written and automatic rules may move mail to Trash.');
    if (ok && mounted) await _send(widget.api.runAll);
  }

  void _openJob(Job j) => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        showDragHandle: true,
        builder: (_) => _JobSheet(api: widget.api, job: j, onRun: (job) {
          Navigator.pop(context);
          _run([job]);
        }),
      );

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context), jobs = _jobs;
    return Scaffold(
      appBar: AppBar(title: const Text('Background Jobs'), actions: [IconButton(tooltip: 'Refresh', icon: const Icon(Icons.refresh), onPressed: _load)]),
      body: jobs == null
          ? (_error.isEmpty ? const Center(child: CircularProgressIndicator()) : ErrorPane(_error, onRetry: _load))
          : RefreshIndicator(onRefresh: _load, child: _list(t, jobs)),
    );
  }

  Widget _list(ThemeData t, List<Job> jobs) {
    bool matches(Job j, String f) => f == 'All' || (f == 'Errors' ? j.error.isNotEmpty : j.state == f);
    int count(String f) => jobs.where((j) => matches(j, f)).length;
    final filters = [for (final f in const ['All', 'Running', 'Queued', 'Errors', 'Finished', 'Scheduled', 'Idle', 'Skipped', 'Paused', 'Off']) if (f == 'All' || f == _filter || count(f) > 0) f];
    final upcoming = upcomingJobs(jobs);
    final queue = jobs.where((j) => j.position > 0).toList()..sort((a, b) => a.position.compareTo(b.position));
    final chosen = jobs.where((j) => _checked.contains(j.id)).toList();
    const parserIds = {'invoice', 'insurance', 'leads'};
    const receiptIds = {'purchases', 'shop', 'unverifiedReceipts'};
    final visible = jobs.where((j) => matches(j, _filter));
    final parsers = visible.where((j) => parserIds.contains(j.id));
    final receipts = visible.where((j) => receiptIds.contains(j.id));
    final remaining = visible.where((j) => !parserIds.contains(j.id) && !receiptIds.contains(j.id));
    final runnable = jobs.where((j) => j.manual && !j.off && j.position == 0).length;
    final busy = _sending || _error.isNotEmpty;
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        if (_error.isNotEmpty) ListTile(leading: Icon(Icons.cloud_off_outlined, color: t.colorScheme.error), title: Text(_error, style: TextStyle(color: t.colorScheme.error))),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Wrap(spacing: 8, runSpacing: 4, children: [
            FilledButton.icon(
              icon: const Icon(Icons.playlist_play),
              label: const Text('Run all'),
              onPressed: busy || runnable == 0 ? null : () => _runAll(runnable, upcoming.where((j) => j.manual).firstOrNull),
            ),
            if (chosen.isNotEmpty) ...[
              FilledButton.tonal(onPressed: busy || chosen.any((j) => !j.canStart) ? null : () => _run(chosen), child: Text('Run selected (${chosen.length})')),
              TextButton(onPressed: () => setState(_checked.clear), child: const Text('Clear')),
            ],
            if (queue.isNotEmpty) OutlinedButton.icon(icon: const Icon(Icons.stop), label: const Text('Stop queue'), onPressed: _sending ? null : () => _send(widget.api.stop)),
          ]),
        ),
        SizedBox(
          height: 44,
          child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 12), children: [
            for (final f in filters)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(label: Text('$f ${count(f)}'), selected: _filter == f, showCheckmark: false, onSelected: (_) => setState(() => _filter = f)),
              ),
          ]),
        ),
        if (queue.isNotEmpty) ...[
          const SectionLabel('Queue'),
          for (final j in queue)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
              child: Text('${j.position}. ${j.name}', style: TextStyle(fontWeight: j.running ? FontWeight.w700 : null, color: j.running ? t.colorScheme.primary : null)),
            ),
        ],
        if (upcoming.isNotEmpty) ...[
          const SectionLabel('Next checks'),
          for (final j in upcoming)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                SizedBox(width: 76, child: Text(shortTime(j.next), style: TextStyle(fontWeight: FontWeight.w700, color: t.colorScheme.primary))),
                Expanded(child: Text(timerLabel(j))),
              ]),
            ),
        ],
        if (parsers.isNotEmpty) const SectionLabel('Shared mailbox parsers · on open'),
        for (final j in parsers) _row(t, j),
        if (receipts.isNotEmpty) const SectionLabel('Receipts & Shop tags'),
        for (final j in receipts) _row(t, j),
        if (remaining.isNotEmpty) const SectionLabel('Other jobs'),
        for (final j in remaining) _row(t, j),
      ],
    );
  }

  Widget _row(ThemeData t, Job j) {
    final progress = j.started != null && j.unit.isNotEmpty ? '${j.done}${j.total > 0 ? '/${j.total}' : ''} ${j.unit}${j.id == 'shop' ? ' · ${j.junk} JUNK' : ''}' : '';
    final when = [if (j.started != null) 'Last ${shortTime(j.started)}', j.next != null ? 'Next ${shortTime(j.next)}' : j.trigger].where((s) => s.isNotEmpty).join(' · ');
    final note = [progress, j.skip.isNotEmpty ? j.skip : j.detail].where((s) => s.isNotEmpty).join(' · ');
    return Column(children: [
      ListTile(
        contentPadding: const EdgeInsets.only(left: 4, right: 12),
        leading: !j.manual ? const Icon(Icons.bolt_outlined) : Checkbox(
          value: _checked.contains(j.id),
          onChanged: j.canStart || _checked.contains(j.id) ? (_) => setState(() => _checked.contains(j.id) ? _checked.remove(j.id) : _checked.add(j.id)) : null,
        ),
        title: Text(j.name, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
        subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (!j.manual && j.cadence.isNotEmpty) Text(j.cadence),
          if (when.isNotEmpty) Text(when),
          if (note.isNotEmpty) Text(note, maxLines: 2, overflow: TextOverflow.ellipsis),
          if (j.error.isNotEmpty) Text(j.error, maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: t.colorScheme.error)),
          if (j.running && j.total > 0) Padding(padding: const EdgeInsets.only(top: 4), child: LinearProgressIndicator(value: (j.done / j.total).clamp(0, 1).toDouble())),
        ]),
        trailing: _StatePill(j),
        onTap: () => _openJob(j),
      ),
      const Divider(height: 1),
    ]);
  }
}

/// One job: its live state, Run now, and the last 100 log events with Copy.
class _JobSheet extends StatefulWidget {
  const _JobSheet({required this.api, required this.job, required this.onRun});
  final JobsApi api;
  final Job job;
  final void Function(Job) onRun;
  @override
  State<_JobSheet> createState() => _JobSheetState();
}

class _JobSheetState extends State<_JobSheet> {
  late Job _job = widget.job;
  bool _loaded = false;
  String _error = '';
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(_every, (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final j = (await widget.api.load(log: widget.job.id)).where((j) => j.id == widget.job.id).firstOrNull;
      if (mounted) setState(() { _job = j ?? _job; _loaded = true; _error = ''; });
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context), lines = _job.log.reversed.toList();
    return SafeArea(
      child: SizedBox(
        height: MediaQuery.sizeOf(context).height * .7,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [Expanded(child: Text(_job.name, style: t.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700))), _StatePill(_job)]),
            Text(_job.cadence, style: t.textTheme.bodySmall),
            const SizedBox(height: 8),
            Row(children: [
              if (_job.manual) FilledButton(onPressed: _job.canStart ? () => widget.onRun(_job) : null, child: const Text('Run now')),
              const Spacer(),
              TextButton.icon(
                icon: const Icon(Icons.copy, size: 18),
                label: const Text('Copy log'),
                onPressed: lines.isEmpty ? null : () async {
                  await Clipboard.setData(ClipboardData(text: [_job.name, ...lines].join('\n')));
                  if (!context.mounted) return;
                  Navigator.pop(context);
                  toast(context, 'Log copied');
                },
              ),
            ]),
            if (_error.isNotEmpty) Text(_error, style: TextStyle(color: t.colorScheme.error)),
            const SizedBox(height: 6),
            Expanded(
              child: Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: const Color(0xFF142033), borderRadius: BorderRadius.circular(8)),
                child: SingleChildScrollView(
                  child: SelectableText(
                    lines.isNotEmpty ? lines.join('\n') : _loaded ? 'No events since restart.' : 'Loading…',
                    style: const TextStyle(color: Color(0xFFEEF5FF), fontSize: 12.5, height: 1.5, fontFamily: 'Menlo'),
                  ),
                ),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}
