import '../core/api.dart';
import '../core/ui.dart';

/// One background job as `/settings/jobs/api` reports it (owner only; the web's Settings → Background Jobs).
class Job {
  Job.fromJson(Map<String, dynamic> j)
      : id = str(j['id']),
        group = str(j['group']),
        name = str(j['name']),
        cadence = str(j['cadence']),
        unit = str(j['unit']),
        state = str(j['state']),
        trigger = str(j['trigger']),
        skip = str(j['skip']),
        detail = str(j['detail']),
        error = str(j['error']),
        position = numOf(j['position']).toInt(),
        done = numOf(j['done']).toInt(),
        total = numOf(j['total']).toInt(),
        junk = numOf(j['junk']).toInt(),
        started = _time(j['started']),
        ended = _time(j['ended']),
        next = _time(j['next']),
        manual = j['manual'] == true,
        blocked = j['blocked'] == true,
        off = j['off'] == true || str(j['state']) == 'Off',
        log = [for (final x in (j['log'] as List? ?? const [])) str(x)];

  final String id, group, name, cadence, unit, state, trigger, skip, detail, error;
  /// Place in the manual queue (1 = now); 0 = not queued.
  final int position;
  final int done, total, junk;
  final DateTime? started, ended, next;
  final bool manual, blocked, off;
  final List<String> log;

  bool get running => state == 'Running';
  bool get canStart => manual && !blocked;

  static DateTime? _time(Object? ms) => numOf(ms) > 0 ? DateTime.fromMillisecondsSinceEpoch(numOf(ms).toInt()) : null;
}

/// Jobs with a timer of their own, soonest first.
List<Job> upcomingJobs(List<Job> jobs) => jobs.where((j) => j.next != null).toList()..sort((a, b) => a.next!.compareTo(b.next!));

/// What a timer starts (the steps run in this order).
String timerLabel(Job j) => switch (j.id) {
      'shared' => 'Mailboxes → Labels → Shop tags → Receipts → History',
      'calendar' => 'Calendar → Prices → Asana → Reviews',
      _ => j.name,
    };

class JobsApi {
  JobsApi(this.api);
  final Api api;
  static const _path = '/settings/jobs/api';

  /// Every job in running order; [log] adds that job's last 100 events.
  Future<List<Job>> load({String log = ''}) async => [for (final j in maps(await api.get(_path, query: {'log': log}))) Job.fromJson(j)];
  Future<void> run(Iterable<String> ids) => api.post(_path, {'ids': ids.toList()});
  /// Queues every job, starting with the one whose timer fires next.
  Future<void> runAll() => api.post(_path, {'all': true});
  /// Empties the queue; the current job finishes (a full mail sync stops).
  Future<void> stop() => api.post(_path, {'stop': true});
}
