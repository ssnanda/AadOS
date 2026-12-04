import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:intl/intl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';

class CalendarEventDraft {
  CalendarEventDraft({
    required this.title,
    required this.start,
    required this.end,
    required this.allDay,
    required this.location,
    required this.notes,
    this.url = '',
  });

  final String title, location, notes;
  /// Online meeting link (Zoom, Teams, Meet, Webex), saved as the event URL.
  final String url;
  final DateTime start, end;
  final bool allDay;

  static CalendarEventDraft fromEmail(EmailRow row, MessageBody body) =>
      fromMessage(subject: row.subject, sender: row.sender, body: body, due: row.due);

  /// Only offer the calendar action when the message itself looks like an event or meeting.
  static CalendarEventDraft? eventFromEmail(EmailRow row, MessageBody body) =>
      eventFromMessage(subject: row.subject, sender: row.sender, body: body, due: row.due);

  static CalendarEventDraft? eventFromMessage({required String subject, required String sender, required MessageBody body, String due = ''}) {
    final plain = _ownText(_plain(body));
    final text = '$subject\n$plain';
    final link = _meetingLink('${body.html} $text');
    final eventWords = RegExp(
      r'\b(meeting|appointment|interview|conference|webinar|orientation|hearing|consultation|reservation|class|lesson|tour|showing|video call|phone call|conference call|calendar invitation|event invitation)\b',
      caseSensitive: false,
    ).hasMatch(text);
    final invitation = RegExp(
      r'\b(join (the |this |our )?(meeting|call|webinar)|you(?:’|\x27| a)re invited|invitation to|meeting id|scheduled (for|on)|starts? at|when\s*:)',
      caseSensitive: false,
    ).hasMatch(text);
    // Community/HOA notices ("Event: Adult Paint & Sip", "Holiday Party - December 13th from 2-6pm"): softer words
    // count only when the email also gives a date.
    final softWords = RegExp(
      r'\b(events?|party|celebration|gathering|festival|potluck|fundraiser|concert|workshop|meetup|open house|social)\b',
      caseSensitive: false,
    ).hasMatch(text);
    final dated = softWords && _findDate(text.replaceAll(RegExp(r'\s+'), ' ')) != null;
    if (link.isEmpty && !eventWords && !invitation && !dated) return null;
    return fromMessage(subject: subject, sender: sender, body: body, due: due);
  }

  /// Builds the editable draft after event evidence has been established by [eventFromMessage].
  static CalendarEventDraft fromMessage({required String subject, required String sender, required MessageBody body, String due = ''}) {
    final plain = _ownText(_plain(body));
    final text = plain.replaceAll(RegExp(r'\s+'), ' ').trim();
    final found = _findDate(text);
    final date = _dateIn(due) ?? found?.$1;

    // The time that belongs to that date: the nearest one around it, not the first one anywhere in the email.
    final time = found == null ? null : _timeIn(text.substring((found.$2 - 60).clamp(0, text.length), (found.$3 + 120).clamp(0, text.length)));
    final now = DateTime.now();
    final start = date == null
        ? DateTime(now.year, now.month, now.day, now.hour + 1)
        : DateTime(date.year, date.month, date.day, time?.$1 ?? 9, time?.$2 ?? 0);
    // "2-6pm" / "2:00 PM - 6:00 PM": the end time sets the length; otherwise one hour.
    final end = date != null && time != null && time.$3 != null
        ? DateTime(date.year, date.month, date.day, time.$3!, time.$4!)
        : null;
    // A labelled "Event: …" line names the event better than the notification's subject.
    final named = RegExp(r'^\s*Event(?: name)?\s*:\s*(.{2,120}?)\s*$', caseSensitive: false, multiLine: true).firstMatch(plain)?.group(1);
    final location =
        RegExp(
          r'\b(?:location|where|address)\s*:\s*([^\n\r|]{3,120})',
          caseSensitive: false,
        ).firstMatch(plain)?.group(1)?.trim() ??
        '';
    final link = _meetingLink('${body.html} $plain');
    return CalendarEventDraft(
      url: link,
      title: named ?? (subject.trim().isEmpty ? 'Event from email' : subject.trim()),
      start: start,
      end: end != null && end.isAfter(start) ? end : start.add(const Duration(hours: 1)),
      allDay: date != null && time == null,
      location: location.isEmpty ? link : location,
      notes:
          '${link.isEmpty ? '' : 'Join: $link\n\n'}From: $sender\n\n${text.length > 1200 ? '${text.substring(0, 1200)}…' : text}',
    );
  }

  /// First online-meeting link in the email (an href or plain text), without tracking wrappers' trailing junk.
  static String _meetingLink(String value) {
    final m = RegExp(
      r'https?://[\w.-]*(?:zoom\.us|zoomgov\.com|teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|webex\.com|gotomeeting\.com|meet\.jit\.si)/[^\s"<>]+',
      caseSensitive: false,
    ).firstMatch(value);
    return m == null ? '' : m[0]!.replaceAll('&amp;', '&').replaceFirst(RegExp(r'[).,;]+$'), '');
  }

  static String _plain(MessageBody body) {
    if (body.text.trim().isNotEmpty) return body.text;
    return body.html
        // Contents of these are not text (Zoho/Outlook put CSS like "div.zm_…_parse_…" in <style>).
        .replaceAll(RegExp(r'<(style|script|head|title)[^>]*>[\s\S]*?</\1>', caseSensitive: false), ' ')
        .replaceAll(RegExp(r'<!--[\s\S]*?-->'), ' ')
        .replaceAll(
          RegExp(r'<(?:br|/p|/div|/li|/tr)[^>]*>', caseSensitive: false),
          '\n',
        )
        .replaceAll(RegExp(r'<[^>]+>'), ' ')
        .replaceAll('&nbsp;', ' ')
        .replaceAll('&amp;', '&')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>');
  }

  /// All of the text (a forward's meeting details live in the forwarded part) minus the lines that only say when
  /// mail was sent: header lines (From/Sent/Date/To/Cc/Subject), "On … wrote:" and the forward/original markers.
  static String _ownText(String text) => text
      .split('\n')
      .where((l) => !RegExp(
            r'^\s*((Sent|Date|From|To|Cc|Subject)\s*:|On .{0,200}?wrote:\s*$|-{2,}\s*(Original Message|Forwarded message)\s*-{2,})',
            caseSensitive: false,
          ).hasMatch(l))
      .join('\n');

  /// First date in the text with where it was found (start, end), for picking the time next to it.
  static (DateTime, int, int)? _findDate(String value) {
    final patterns = [
      RegExp(r'\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b'),
      RegExp(r'\b(\d{1,2})/(\d{1,2})/(20\d{2}|\d{2})\b'),
      RegExp(r'\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b', caseSensitive: false),
    ];
    (DateTime, int, int)? best;
    for (final re in patterns) {
      for (final m in re.allMatches(value)) {
        final d = _dateIn(m[0]!);
        if (d == null) continue;
        if (best == null || m.start < best.$2) best = (d, m.start, m.end);
        break;
      }
    }
    return best;
  }

  static DateTime? _dateIn(String value) {
    final iso = RegExp(
      r'\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b',
    ).firstMatch(value);
    if (iso != null)
      return DateTime(
        int.parse(iso[1]!),
        int.parse(iso[2]!),
        int.parse(iso[3]!),
      );

    final numeric = RegExp(
      r'\b(\d{1,2})/(\d{1,2})/(20\d{2}|\d{2})\b',
    ).firstMatch(value);
    if (numeric != null) {
      var year = int.parse(numeric[3]!);
      if (year < 100) year += 2000;
      return DateTime(year, int.parse(numeric[1]!), int.parse(numeric[2]!));
    }

    final named = RegExp(
      r'\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b',
      caseSensitive: false,
    ).firstMatch(value);
    if (named == null) return null;
    final year = int.tryParse(named[3] ?? '') ?? DateTime.now().year;
    for (final pattern in ['MMMM d y', 'MMM d y']) {
      try {
        return DateFormat(
          pattern,
          'en_US',
        ).parseStrict('${named[1]} ${named[2]} $year');
      } catch (_) {}
    }
    return null;
  }

  /// First time in the text as (hour, minute, endHour?, endMinute?): a range like "2-6pm" or "10:30 AM to 12 PM"
  /// gives both ends (a start without am/pm takes the end's, or am when that would put it after the end).
  static (int, int, int?, int?)? _timeIn(String value) {
    const ampm = r'(a\.?m\.?|p\.?m\.?)';
    final single = RegExp('\\b(\\d{1,2})(?::(\\d{2}))?\\s*$ampm\\b', caseSensitive: false).firstMatch(value);
    final range = RegExp(
      '\\b(\\d{1,2})(?::(\\d{2}))?\\s*$ampm?\\s*(?:-|–|—|to|until)\\s*(\\d{1,2})(?::(\\d{2}))?\\s*$ampm\\b',
      caseSensitive: false,
    ).firstMatch(value);
    int h24(int hour, String meridiem) => (hour == 12 ? 0 : hour) + (meridiem.toLowerCase().startsWith('p') ? 12 : 0);
    if (range != null && (single == null || range.start <= single.start)) {
      final endH = int.parse(range[4]!), endM = int.tryParse(range[5] ?? '') ?? 0;
      final end = h24(endH, range[6]!);
      final startH = int.parse(range[1]!), startM = int.tryParse(range[2] ?? '') ?? 0;
      var start = h24(startH, range[3] ?? range[6]!);
      if (range[3] == null && start * 60 + startM > end * 60 + endM) start = h24(startH, 'am');
      return (start, startM, end, endM);
    }
    if (single == null) return null;
    return (h24(int.parse(single[1]!), single[3]!), int.tryParse(single[2] ?? '') ?? 0, null, null);
  }
}

/// A writable Apple Calendar calendar (iCloud, Google, Exchange… account).
class AppleCalendarInfo {
  const AppleCalendarInfo(this.id, this.title, this.account, this.color, this.isDefault);
  final String id, title, account;
  final Color color;
  final bool isDefault;
  String get label => account.isEmpty ? title : '$title · $account';

  static AppleCalendarInfo from(Map raw) {
    final hex = int.tryParse('${raw['color'] ?? ''}'.replaceFirst('#', ''), radix: 16) ?? 0x3157DE;
    return AppleCalendarInfo('${raw['id']}', '${raw['title']}', '${raw['account'] ?? ''}', Color(0xFF000000 | hex), raw['isDefault'] == true);
  }
}

class AppleCalendar {
  static const _channel = MethodChannel('com.aadnanda.aados/apple_calendar');
  static const _lastKey = 'appleCalendar.last.v1';

  static Future<void> create(
    BuildContext context,
    CalendarEventDraft initial,
  ) async {
    final messenger = ScaffoldMessenger.of(context);
    // Ask which calendar: list the writable ones first (this is also where iOS asks for access).
    List<AppleCalendarInfo> calendars;
    try {
      final raw = await _channel.invokeMethod<List<dynamic>>('calendars') ?? [];
      calendars = raw.whereType<Map>().map(AppleCalendarInfo.from).toList()
        ..sort((a, b) => a.account == b.account ? a.title.compareTo(b.title) : a.account.compareTo(b.account));
    } on PlatformException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message ?? 'Could not read Apple Calendar.')));
      return;
    }
    if (calendars.isEmpty) {
      messenger.showSnackBar(const SnackBar(content: Text('Apple Calendar has no calendar this app can add to.')));
      return;
    }
    final prefs = await SharedPreferences.getInstance();
    final last = prefs.getString(_lastKey);
    final preselect = calendars.where((c) => c.id == last).firstOrNull ?? calendars.where((c) => c.isDefault).firstOrNull ?? calendars.first;
    if (!context.mounted) return;
    final draft = await showDialog<_EditableEvent>(
      context: context,
      builder: (_) => _EventDialog(initial, calendars, preselect),
    );
    if (draft == null) return;
    try {
      final saved = await _channel.invokeMethod<Map<dynamic, dynamic>>('createEvent', {
        'title': draft.title,
        'start': draft.start.millisecondsSinceEpoch,
        'end': draft.end.millisecondsSinceEpoch,
        'allDay': draft.allDay,
        'location': draft.location,
        'notes': draft.notes,
        'url': draft.url,
        'calendarId': draft.calendar.id,
      });
      await prefs.setString(_lastKey, draft.calendar.id);
      final where = saved == null ? draft.calendar.label : (saved['account'] ?? '').toString().isEmpty ? '${saved['calendar']}' : '${saved['calendar']} · ${saved['account']}';
      final when = draft.allDay ? DateFormat('EEE, MMM d, y').format(draft.start) : DateFormat('EEE, MMM d, y · h:mm a').format(draft.start);
      messenger.showSnackBar(SnackBar(
        duration: const Duration(seconds: 8),
        content: Text('Added to “$where”\n$when'),
        action: SnackBarAction(label: 'Open', onPressed: () => _channel.invokeMethod('open', draft.start.millisecondsSinceEpoch)),
      ));
    } on PlatformException catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(e.message ?? 'Could not add the event to Apple Calendar.')));
    }
  }
}

class _EditableEvent {
  const _EditableEvent(this.title, this.start, this.end, this.allDay, this.location, this.notes, this.calendar, this.url);
  final String title, location, notes, url;
  final DateTime start, end;
  final bool allDay;
  final AppleCalendarInfo calendar;
}

class _EventDialog extends StatefulWidget {
  const _EventDialog(this.initial, this.calendars, this.preselect);
  final CalendarEventDraft initial;
  final List<AppleCalendarInfo> calendars;
  final AppleCalendarInfo preselect;

  @override
  State<_EventDialog> createState() => _EventDialogState();
}

/// Every field is prefilled from the email and can be changed: calendar, title, location, meeting link,
/// start/end date and time (each its own button), all day, notes.
class _EventDialogState extends State<_EventDialog> {
  late final _title = TextEditingController(text: widget.initial.title);
  late final _location = TextEditingController(text: widget.initial.location);
  late final _link = TextEditingController(text: widget.initial.url);
  late final _notes = TextEditingController(text: widget.initial.notes);
  late DateTime _start = widget.initial.start, _end = widget.initial.end;
  late bool _allDay = widget.initial.allDay;
  late AppleCalendarInfo _calendar = widget.preselect;

  @override
  void dispose() {
    _title.dispose();
    _location.dispose();
    _link.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<DateTime?> _date(DateTime from, {DateTime? first}) => showDatePicker(
        context: context,
        initialDate: from,
        firstDate: first ?? DateTime.now().subtract(const Duration(days: 365)),
        lastDate: DateTime.now().add(const Duration(days: 3650)),
      );
  Future<TimeOfDay?> _time(DateTime from) => showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(from));

  /// A new start keeps the event's length (the end moves with it).
  void _setStart(DateTime next) => setState(() {
        final length = _end.difference(_start);
        _start = next;
        _end = next.add(length.isNegative || length == Duration.zero ? const Duration(hours: 1) : length);
      });
  void _setEnd(DateTime next) {
    if (!next.isAfter(_start)) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('End must be after start.')));
      return;
    }
    setState(() => _end = next);
  }

  Widget _when(String label, DateTime value, {required VoidCallback onDate, VoidCallback? onTime}) => Padding(
        padding: const EdgeInsets.only(top: 10),
        child: Row(children: [
          SizedBox(width: 52, child: Text(label, style: Theme.of(context).textTheme.bodySmall)),
          Expanded(
            child: OutlinedButton.icon(
              style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8)),
              icon: const Icon(Icons.calendar_today_outlined, size: 16),
              label: Text(DateFormat('EEE, MMM d, y').format(value), overflow: TextOverflow.ellipsis),
              onPressed: onDate,
            ),
          ),
          if (onTime != null) ...[
            const SizedBox(width: 6),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8)),
              icon: const Icon(Icons.schedule, size: 16),
              label: Text(DateFormat.jm().format(value)),
              onPressed: onTime,
            ),
          ],
        ]),
      );

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Add to Apple Calendar'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            DropdownButtonFormField<String>(
              initialValue: _calendar.id,
              isExpanded: true,
              decoration: const InputDecoration(labelText: 'Calendar'),
              items: [
                for (final c in widget.calendars)
                  DropdownMenuItem(
                    value: c.id,
                    child: Row(children: [
                      Icon(Icons.circle, size: 12, color: c.color),
                      const SizedBox(width: 8),
                      Expanded(child: Text(c.label, overflow: TextOverflow.ellipsis)),
                    ]),
                  ),
              ],
              onChanged: (id) => setState(() => _calendar = widget.calendars.firstWhere((c) => c.id == id)),
            ),
            TextField(controller: _title, decoration: const InputDecoration(labelText: 'Title'), onChanged: (_) => setState(() {})),
            TextField(controller: _location, decoration: const InputDecoration(labelText: 'Location', prefixIcon: Icon(Icons.place_outlined, size: 18))),
            TextField(
              controller: _link,
              keyboardType: TextInputType.url,
              decoration: const InputDecoration(labelText: 'Meeting link', hintText: 'Zoom / Teams / Meet', prefixIcon: Icon(Icons.videocam_outlined, size: 18)),
            ),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              title: const Text('All day'),
              value: _allDay,
              onChanged: (v) => setState(() {
                _allDay = v;
                if (!v && !_end.isAfter(_start)) _end = _start.add(const Duration(hours: 1));
              }),
            ),
            _when('Starts', _start,
                onDate: () async {
                  final d = await _date(_start);
                  if (d != null) _setStart(DateTime(d.year, d.month, d.day, _start.hour, _start.minute));
                },
                onTime: _allDay
                    ? null
                    : () async {
                        final t = await _time(_start);
                        if (t != null) _setStart(DateTime(_start.year, _start.month, _start.day, t.hour, t.minute));
                      }),
            if (!_allDay)
              _when('Ends', _end,
                  onDate: () async {
                    final d = await _date(_end, first: DateTime(_start.year, _start.month, _start.day));
                    if (d != null) _setEnd(DateTime(d.year, d.month, d.day, _end.hour, _end.minute));
                  },
                  onTime: () async {
                    final t = await _time(_end);
                    if (t != null) _setEnd(DateTime(_end.year, _end.month, _end.day, t.hour, t.minute));
                  }),
            const SizedBox(height: 8),
            TextField(controller: _notes, minLines: 2, maxLines: 5, decoration: const InputDecoration(labelText: 'Notes')),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
        FilledButton(
          onPressed: _title.text.trim().isEmpty
              ? null
              : () {
                  final day = DateTime(_start.year, _start.month, _start.day);
                  Navigator.pop(
                    context,
                    _EditableEvent(_title.text.trim(), _allDay ? day : _start, _allDay ? DateTime(day.year, day.month, day.day + 1) : _end, _allDay,
                        _location.text.trim(), _notes.text.trim(), _calendar, _link.text.trim()),
                  );
                },
          child: const Text('Add'),
        ),
      ],
    );
  }
}
