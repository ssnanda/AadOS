import 'package:flutter/material.dart';

import '../core/format.dart';
import 'jobs_api.dart';

/// Top of the Dashboard (owner): what runs now, what failed and which timer fires next. Opens Background Jobs.
class JobsCard extends StatelessWidget {
  const JobsCard({super.key, required this.jobs, required this.onTap});
  final List<Job> jobs;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context);
    final running = jobs.where((j) => j.running).toList(), queued = jobs.where((j) => j.state == 'Queued').length;
    final errors = jobs.where((j) => j.error.isNotEmpty).length;
    final next = upcomingJobs(jobs).firstOrNull;
    final line = running.isNotEmpty
        ? 'Running: ${running.first.name}${running.length > 1 ? ' +${running.length - 1}' : ''}${queued > 0 ? ' · $queued queued' : ''}'
        : next != null ? 'Next ${shortTime(next.next)} · ${next.name}' : '${jobs.length} jobs';
    return Card(
      margin: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      clipBehavior: Clip.antiAlias,
      child: ListTile(
        leading: running.isNotEmpty
            ? const SizedBox.square(dimension: 22, child: CircularProgressIndicator(strokeWidth: 2.5))
            : Icon(errors > 0 ? Icons.sync_problem : Icons.sync, color: errors > 0 ? t.colorScheme.error : t.colorScheme.primary),
        title: const Text('Background Jobs', style: TextStyle(fontWeight: FontWeight.w700)),
        subtitle: Text(line, maxLines: 1, overflow: TextOverflow.ellipsis),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [
          if (errors > 0) Badge(label: Text('$errors error${errors == 1 ? '' : 's'}'), backgroundColor: t.colorScheme.error),
          const Icon(Icons.chevron_right),
        ]),
        onTap: onTap,
      ),
    );
  }
}
