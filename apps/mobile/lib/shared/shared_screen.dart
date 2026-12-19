import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;
import 'dart:io';

import 'package:flutter/material.dart';
import '../core/actions.dart';

import '../core/api.dart';
import '../core/scope.dart' show SessionScope;
import 'receipt.dart';
import '../core/format.dart';
import '../core/ui.dart';
import '../email/apple_calendar.dart';
import '../email/attachments.dart';
import '../email/body_view.dart';
import '../email/models.dart' show MessageBody;
import '../core/theme.dart' show AppColors;
import '../email/mail_filters.dart';
import '../email/widgets.dart' show MailBarButton, SenderAvatar, Tag;
import '../more/more_screen.dart' show MenuButton, MoreButton;

/// Zoho shared mailboxes (hoa@, leads@ …) through /emails/shared/api. Lists come from the server's stored copy (`feed`,
/// kept current by shared-sync.ts); read / trash / tag / assign / body / send go to Zoho and update the stored copy.
class SharedApi {
  SharedApi(this.api);
  final Api api;
  Future<Map<String, dynamic>> op(String op, Map<String, dynamic> body, {Duration timeout = const Duration(seconds: 45)}) async =>
      mapOf(await api.post('/emails/shared/api', {'op': op, ...body}, timeout: timeout));
}

/// The two sides of the business, each a bottom-bar tab. Same lists as the web's lib/shared-groups.ts: mailboxes match by
/// Zoho name (case and spaces ignored); a mailbox in neither shows under "Other" in both pickers.
class SharedGroup {
  const SharedGroup(this.id, this.name, this.nav, this.boxes);
  final String id, name, nav;
  final List<String> boxes;
}

const sharedGroups = [
  SharedGroup('nanda', 'Nanda & Company', 'SM NAC', ['hoa', 'insurance', 'invoice', 'sec8', 'VO', 'NC Registered Agent', 'leads']),
  SharedGroup('wozig', 'Wozig', 'SM W', ['w-fountain', 'z-insurance', 'z-invoice', 'z-sales', 'closing', 'do not reply', 'Mallard Forest', 'team', 'z-grenelefe', 'z-mason', 'z-mcc', 'legal']),
];

String _norm(String v) => v.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

/// Invoice mailboxes: every email gets exactly one invoice-status tag.
bool _isPaymentBox(String boxName) => const {'invoice', 'z-invoice'}.contains(_norm(boxName));

/// Red statuses need attention (they count with unread mail in the mailbox picker); every other one is green (web
/// Settings → Statuses). The server sends the owner's; these are the starting ones.
const _red = '#d83a3a', _green = '#2a9d5c';
const _invoiceStatuses = <String, ({String label, String hex})>{
  'unpaid': (label: 'UNPAID', hex: _red),
  'paid': (label: 'PAID', hex: _green),
  'autopay': (label: 'AUTOPAY', hex: _green),
  'contract': (label: 'CONTRACT', hex: _green),
  'quote': (label: 'QUOTE', hex: _green),
  'not an invoice': (label: 'NOT-AN-INVOICE', hex: _green),
};
/// z-invoice@ also has invoices waiting for a community's board, after UNPAID (Z_INVOICE_STATUSES on the web).
final _zInvoiceStatuses = <String, ({String label, String hex})>{
  'unpaid': _invoiceStatuses['unpaid']!,
  'pending board': (label: 'PENDING-BOARD', hex: _red),
  ..._invoiceStatuses,
};
/// A status of either invoice mailbox.
bool _isInvoiceStatus(String? key) => _zInvoiceStatuses.containsKey(key);

bool _isInsurance(String box) => const {'insurance', 'z-insurance', 'z-insurnace'}.contains(_norm(box));
const _insuranceStatuses = <String, ({String label, String hex})>{
  'posted': (label: 'POSTED', hex: _green),
  'unpaid': (label: 'UNPAID', hex: _red),
  'paid': (label: 'PAID', hex: _green),
  'audit': (label: 'AUDIT', hex: _green),
  'claim': (label: 'CLAIM', hex: _green),
};

/// The owner's statuses per mailbox (web Settings → Statuses), sent with every `boxes` reply. Until one arrives, the lists here.
/// Equal lists are one object, so emails from mailboxes with the same statuses can be changed together.
var _served = <String, Map<String, ({String label, String hex})>>{};
/// The red statuses per mailbox (`red` in the same reply).
var _servedRed = <String, Set<String>>{};
Set<String> _redKeys(String box) =>
    _servedRed[_norm(box)] ?? {for (final e in _startStatuses(box).entries) if (e.value.hex == _red) e.key};

/// Each mailbox's views in order (web Settings → Email views), sent with every `boxes` reply. Until one arrives, the
/// starting ones (MAILBOX_PROFILES on the web).
var _servedViews = <String, List<String>>{};
const _ageViews = ['unread', 'today', 'week', 'month', 'older', 'all'];
List<String> _viewsFor(String? box) => box == null
    ? _ageViews
    : _servedViews[_norm(box)] ??
        (_isShop(box) ? const ['unread', 'all'] : _isPaymentBox(box) ? const ['unread', 'nolabel', 'today', 'week', 'month', 'older', 'all'] : _ageViews);
void _takeViews(Object? views, Object? showEmpty) {
  if (views is Map) _servedViews = {for (final e in views.entries) _norm('${e.key}'): [for (final v in (e.value as List? ?? const [])) '$v']};
  if (showEmpty is Map) _servedShowEmpty = {for (final e in showEmpty.entries) _norm('${e.key}'): {for (final v in (e.value as List? ?? const [])) '$v'}};
}
/// Views that stay in the row at 0 ("Hide at 0" unticked on the web); every other one but All hides when empty.
var _servedShowEmpty = <String, Set<String>>{};
bool _hidesAtZero(String? box, String view) => view != 'all' && !(box != null && (_servedShowEmpty[_norm(box)]?.contains(view) ?? false));

void _takeStatuses(Object? statuses) {
  if (statuses is! Map) return;
  _servedRed = {
    for (final e in statuses.entries) _norm('${e.key}'): {for (final t in maps(e.value)) if (t['red'] == true) str(t['key'])},
  };
  final same = <String, Map<String, ({String label, String hex})>>{for (final v in _served.values) _listId(v): v};
  _served = {
    for (final e in statuses.entries)
      _norm('${e.key}'): () {
        final list = {for (final t in maps(e.value)) str(t['key']): (label: str(t['name']), hex: str(t['color']))};
        return same.putIfAbsent(_listId(list), () => list);
      }(),
  };
}

String _listId(Map<String, ({String label, String hex})> list) => jsonEncode([for (final e in list.entries) [e.key, e.value.label, e.value.hex]]);

Map<String, ({String label, String hex})> _statusesFor(String box) =>
    _served[_norm(box)] ?? _startStatuses(box);
Map<String, ({String label, String hex})> _startStatuses(String box) =>
    _isShop(box) ? _shopStatuses : _norm(box) == 'z-invoice' ? _zInvoiceStatuses : _isPaymentBox(box) ? _invoiceStatuses : _isInsurance(box) ? _insuranceStatuses : const {};

/// Shop: VERIFIED, OLD and JUNK are Zoho tags; UNVERIFIED is an email with neither, never a tag (SHOP_STATUSES on the web).
bool _isShop(String boxName) => _norm(boxName) == 'shop';
const _shopDefault = 'unverified';
const _unsetKey = '\u0000shop-default';
String _tileKey(String key) => key == _shopDefault ? _unsetKey : key;
const _shopStatuses = <String, ({String label, String hex})>{
  'verified': (label: 'VERIFIED', hex: _green),
  _shopDefault: (label: 'UNVERIFIED', hex: _green),
  'old': (label: 'OLD', hex: _green),
  'junk': (label: 'JUNK', hex: _green),
};
/// Shop's statuses that are real Zoho tags.
Iterable<String> get _shopTags => _statusesFor('shop').keys.where((k) => k != _shopDefault);

/// Shop's views after Unread and All: one vendor's email, or marketing subjects.
const _shopViews = [('lowes', "Lowe's"), ('homedepot', 'HD'), ('flooranddecor', 'F&D'), ('junk', 'Junk')];

/// A tag's name for comparing. A status is the same one written with spaces, hyphens or underscores (tagKey on the web).
String _tagKey(String name) {
  final k = name.trim().toLowerCase(), spaced = k.replaceAll(RegExp(r'[\s_-]+'), ' ');
  return _isInvoiceStatus(spaced) ? spaced : k;
}

/// Every status in menu order: the mailbox's own tag, or one that is created when first used.
List<SharedTag> _allStatuses(List<SharedTag> tags, Map<String, ({String label, String hex})> of) => [
      for (final e in of.entries)
        tags.where((t) => t.key == e.key).firstOrNull ?? SharedTag({'name': e.value.label, 'color': e.value.hex}),
    ];

/// Property (invoice@) / community (z-invoice@) guessed from an email's text. The vocabulary is the mailbox's own
/// non-status Zoho tags, so a new property or community tag in Zoho is picked up with no app change. A tag name matches
/// when, as whole words with punctuation dropped and street suffixes shortened (Street → st …), the text contains:
/// the full name; or for an address ("123 Main St") its number and first street word ("123 Main"); or the name minus
/// generic words ("Mason HOA" → "mason"). Longest match first; only a guess, shown unlike an applied tag.
const _streetWords = {
  'street': 'st', 'road': 'rd', 'drive': 'dr', 'avenue': 'ave', 'av': 'ave', 'lane': 'ln', 'court': 'ct', 'circle': 'cir',
  'boulevard': 'blvd', 'place': 'pl', 'parkway': 'pkwy', 'terrace': 'ter', 'trail': 'trl', 'highway': 'hwy',
};
const _genericPlaceWords = {
  'the', 'of', 'at', 'and', 'hoa', 'poa', 'coa', 'association', 'assoc', 'assn', 'community', 'communities', 'homeowners',
  'homeowner', 'owners', 'property', 'properties', 'condominium', 'condominiums', 'condo', 'condos', 'inc', 'llc', 'unit',
};

List<String> _placeWords(String v) =>
    [for (final w in v.toLowerCase().replaceAll(RegExp(r'[^a-z0-9]+'), ' ').split(' ')) if (w.isNotEmpty) _streetWords[w] ?? w];

/// Whole-word phrases that identify a tag, longest first ("" entries dropped).
final _placePhrases = <String, List<String>>{};
List<String> _phrasesOf(SharedTag t) => _placePhrases[t.key] ??= () {
      final words = _placeWords(t.name);
      final core = words.where((w) => !_genericPlaceWords.contains(w)).join(' ');
      return {
        words.join(' '),
        if (words.length >= 2 && RegExp(r'^\d+$').hasMatch(words[0])) '${words[0]} ${words[1]}',
        if (core.length >= 3) core,
      }.where((p) => p.isNotEmpty).toList();
    }();

List<SharedTag> _guessPlaces(SharedMsg m, SharedBoxMeta meta) {
  final statuses = _statusesFor(m.box), places = meta.tags.where((t) => !_isInvoiceStatus(t.key) && !statuses.containsKey(t.key)).toList();
  if (places.isEmpty || m.tags.any((id) => places.any((t) => t.id == id))) return const [];
  final customer=_norm(m.box)=='z-invoice'?str(mapOf(mapOf(m.j['purchase'])['bill'])['customer']):'';
  final text = ' ${_placeWords('$customer ${m.subject} ${m.summary} ${displayName(m.from)}').join(' ')} ';
  final hits = <String, ({SharedTag tag, int len})>{};
  for (final t in places) {
    if(t.name.toLowerCase()=='fg'&&RegExp(r'\bfountain\s*grove\b',caseSensitive:false).hasMatch(customer)){
      hits[t.key]=(tag:t,len:100);
    }
    for (final p in _phrasesOf(t)) {
      if (!text.contains(' $p ')) continue;
      if ((hits[t.key]?.len ?? 0) < p.length) hits[t.key] = (tag: t, len: p.length);
      break;
    }
  }
  final out = hits.values.toList()..sort((a, b) => b.len.compareTo(a.len));
  return [for (final h in out.take(2)) h.tag];
}

/// The owner's saved layout (web Settings → Mail & People → Shared mailboxes), sent with every `boxes` reply: mailbox
/// names per side in order, and whether mailboxes with no unread mail sort below. Until one arrives, [sharedGroups].
Map<String, List<String>> _layout = {for (final g in sharedGroups) g.id: g.boxes};
bool _readBelow = true;

/// Group id of a mailbox by its name, or '' when it belongs to neither.
String sharedGroupOf(String boxName) {
  final n = _norm(boxName);
  for (final e in _layout.entries) {
    if (e.value.any((b) => _norm(b) == n)) return e.key;
  }
  return '';
}

/// Every shared mailbox once (the first account that sees it), from the `boxes` op, in the saved layout's order.
List<SharedBox> sharedBoxesOf(Map<String, dynamic> r) {
  _takeStatuses(r['statuses']);
  _takeViews(r['views'], r['showEmpty']);
  final layout = r['layout'];
  if (layout is Map && layout['groups'] is Map) {
    _layout = {for (final e in (layout['groups'] as Map).entries) '${e.key}': [for (final n in (e.value as List? ?? const [])) '$n']};
    _readBelow = layout['readBelow'] != false;
  }
  final seen = <String>{}, out = <SharedBox>[];
  for (final a in maps(r['accounts'])) {
    for (final j in maps(a['boxes'])) {
      final b = SharedBox(str(a['accountId']), str(a['email']), j);
      if (seen.add(b.address.toLowerCase())) out.add(b);
    }
  }
  final rank = <String, int>{for (final names in _layout.values) for (var i = 0; i < names.length; i++) _norm(names[i]): i};
  int pos(SharedBox b) => rank[_norm(b.name)] ?? 1 << 30;
  out.sort((a, b) {
    if (_readBelow && (a.needsYou > 0) != (b.needsYou > 0)) return a.needsYou > 0 ? -1 : 1;
    final p = pos(a).compareTo(pos(b));
    return p != 0 ? p : a.name.toLowerCase().compareTo(b.name.toLowerCase());
  });
  return out;
}

extension _OrElse on String {
  String ifEmpty(String other) => isEmpty ? other : this;
}

const _hues = [Color(0xFF6A4FE0), Color(0xFF2F7CF6), Color(0xFF2A9D5C), Color(0xFFE8862A), Color(0xFFD4628C), Color(0xFF239AA5), Color(0xFFB5532F), Color(0xFF5B52E0)];
Color _hue(String id) => _hues[id.codeUnits.fold(0, (n, c) => n + c) % _hues.length];
const _day = 86400000;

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
        unread = numOf(j['unread']).toInt(),
        red = numOf(j['red']).toInt();
  final String accountId, account, address, name;
  final int total;
  int unread;
  /// Read emails with a red status: the picker shows unread + these.
  int red;
  int get needsYou => unread + red;
  String get group => sharedGroupOf(name);
}

class SharedMsg {
  SharedMsg(this.j);
  Receipt get receipt=>Receipt(j);
  Map<String, String>? parsed;
  final Map<String, dynamic> j;
  String get id => str(j['id']);
  String get accountId => str(j['accountId']);
  String get address => str(j['address']);
  String get box => str(j['box']).ifEmpty(address);
  String get boxKey => '$accountId|$address';
  /// Unique across mailboxes (Zoho message IDs are per mailbox).
  String get key => '$boxKey|$id';
  Map<String, dynamic> get ref => {'accountId': accountId, 'address': address, 'id': id};
  String get subject => str(j['subject']);
  String get from => str(j['from']);
  String get to => str(j['to']);
  String get summary => str(j['summary']);
  int get atMs => numOf(j['at']).toInt();
  DateTime? get at => atMs > 0 ? DateTime.fromMillisecondsSinceEpoch(atMs) : null;
  bool get unread => j['unread'] == true;
  set unread(bool v) => j['unread'] = v;
  bool get attachments => j['attachments'] == true;
  int get threadCount => numOf(j['threadCount']).toInt();
  List<String> get tags => [for (final t in (j['tags'] as List? ?? const [])) '$t'];
  set tags(List<String> v) => j['tags'] = v;
  List<String> get assignees => [for (final t in (j['assignees'] as List? ?? const [])) '$t'];
  set assignees(List<String> v) => j['assignees'] = v;
}

/// A Zoho shared-mailbox tag (name and colour from Zoho). IDs differ per mailbox; the same name is one tag on screen.
class SharedTag {
  SharedTag(Map<String, dynamic> j)
      : id = str(j['id']),
        name = str(j['name']),
        hex = str(j['color']),
        color = _hex(str(j['color']));
  final String id, name, hex;
  final Color color;
  String get key => _tagKey(name);
  static Color _hex(String h) {
    final v = int.tryParse(h.replaceFirst('#', ''), radix: 16);
    return v == null || h.length != 7 ? Colors.blueGrey : Color(0xFF000000 | v);
  }
}

/// One mailbox's tags, group members and known people (user ID → name), from the feed.
class SharedBoxMeta {
  SharedBoxMeta(Map<String, dynamic> j)
      : tags = maps(j['tags']).map(SharedTag.new).toList(),
        members = maps(j['members']),
        people = mapOf(j['people']).map((k, v) => MapEntry(k, str(v)));
  SharedBoxMeta.empty()
      : tags = [],
        members = [],
        people = {};
  List<SharedTag> tags;
  final List<Map<String, dynamic>> members;
  final Map<String, String> people;
  SharedTag? tag(String id) => tags.where((t) => t.id == id).firstOrNull;
  SharedTag displayedTag(String id) => tag(id) ?? SharedTag({'id': id, 'name': 'Zoho #$id', 'color': '#69758a'});
  SharedTag? named(String key) => tags.where((t) => t.key == key).firstOrNull;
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

/// One side of the business (SM NAC / SM W): every mailbox of the side in one list, or one mailbox picked from the
/// title. Unread tabs by age like the web (Today / Last week / Last month / Month before), All mail paged.
/// Swipe right = read/unread, swipe left = Trash, tap to read, long-press to select.
class SharedListScreen extends StatefulWidget {
  const SharedListScreen({super.key, required this.api, required this.group, this.onChanged});
  final Api api;
  final SharedGroup group;
  /// Unread changed here (the bottom-bar badges reload).
  final VoidCallback? onChanged;
  @override
  State<SharedListScreen> createState() => SharedListScreenState();
}

class SharedListScreenState extends State<SharedListScreen> {
  late final SharedApi _api = SharedApi(widget.api);

  // Scope: null = every mailbox of this side.
  SharedBox? _box;
  List<SharedBox> _boxes = [];
  final Map<String, SharedBoxMeta> _meta = {};
  SharedBoxMeta metaOf(SharedMsg m) => _meta[m.boxKey] ??= SharedBoxMeta.empty();
  String _accountOf(String accountId) => _boxes.where((b) => b.accountId == accountId).firstOrNull?.account ?? '';
  List<SharedBox> get _mine => _boxes.where((b) => b.group == widget.group.id).toList();
  List<SharedBox> get _other => _boxes.where((b) => b.group.isEmpty).toList();
  Map<String, dynamic> get _scope => _box == null ? {'group': widget.group.id} : {'accountId': _box!.accountId, 'address': _box!.address};

  // Tabs: unread ones filter `_unread` (every unread email in scope) on the phone; 'all' pages through the stored copy.
  // Shown in the mailbox's order (web Settings → Email views).
  static const _tabs = [('nolabel', 'No Status'), ('unread', 'Unread'), ('today', 'Today'), ('week', 'Last week'), ('month', 'Last month'), ('older', 'Month before'), ('all', 'All')];
  List<String> get _views => _viewsFor(_box?.name);
  /// The first view, in the mailbox's order, that may have mail: Unread with unread mail, No Status unless known to be
  /// empty, All. An age view is never opened by itself.
  String _openView() {
    final unread = math.max(_unread.where((m) => m.unread).length, _box == null ? _mine.fold<int>(0, (s, b) => s + b.unread) : _boxRow?.unread ?? 0);
    for (final t in _views) {
      if (t == 'all' || (t == 'nolabel' && _unlabeled != 0) || (t == 'unread' && unread > 0)) return t;
    }
    return 'all';
  }
  String _tab = 'unread';
  /// All and No Status page through the stored copy (read and unread).
  bool get _all => _tab == 'all' || _tab == 'nolabel';
  /// Shop mailbox: Unread and All, then [_shopViews] (each a filter over All; '' = none).
  bool get _shopBox => _box != null && _isShop(_box!.name);
  String _view = '';
  Map<String, String> _filters = {};

  Future<void> _editFilters() async {
    final result = await mailFilters(context, _filters, shared: true);
    if (!mounted || result == null) return;
    setState(() {
      _filters = result;
      if (result.containsKey('sender') && _view != 'junk') _view = '';
      _picked.clear();
      _next = null;
    });
    _load();
  }
  /// The reader walks [_msgs], so the list must not switch under it.
  bool _reading = false;
  SharedBox? get _boxRow => _boxes.where((b) => b.accountId == _box?.accountId && b.address == _box?.address).firstOrNull;
  void _bump(SharedMsg m, int by) {
    // A red-status email read stays in the picker's number: unread moves, red moves the other way.
    final red = _redKeys(m.box).any((k) => _hasTag(m, k));
    for (final b in _boxes) {
      if (b.accountId == m.accountId && b.address == m.address) {
        b.unread = math.max(0, b.unread + by);
        if (red) b.red = math.max(0, b.red - by);
      }
    }
  }

  /// Unread and No Status hide at 0: once the last one is handled, the next view with mail opens.
  void _leaveEmptyUnread() {
    if (!mounted || _reading || _loading || _q.isNotEmpty || _picked.isNotEmpty) return;
    if (!_hidesAtZero(_box?.name, _tab)) return;
    final empty = _tab == 'unread' ? !_unread.any((m) => m.unread) : _tab == 'nolabel' && _unlabeled == 0;
    if (!empty) return;
    final next = _shopBox ? 'all' : _openView();
    if (next == _tab) return;
    _setTab(next);
    if (next == 'all' && !_shopBox && _firstRed.isNotEmpty && _fTag.isEmpty) _pickTile(tag: _firstRed);
  }
  /// The mailbox's first red status ('' = none).
  String get _firstRed => _box == null ? '' : _boxStatuses.keys.firstWhere(_redKeys(_box!.name).contains, orElse: () => '');
  bool get _insuranceBox => _box != null && _isInsurance(_box!.name);
  bool get _paymentBox => _box != null && _isPaymentBox(_box!.name);
  Map<String, ({String label, String hex})> get _boxStatuses => _box == null ? const {} : _statusesFor(_box!.name);
  /// Invoice mailbox: emails with no invoice-status tag (server count over the whole history).
  int? _unlabeled;
  Timer? _unlabeledTimer;
  int _dayStart = DateTime.now().copyWith(hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0).millisecondsSinceEpoch;
  bool _inAge(SharedMsg m, String t) {
    final d = _dayStart, at = m.atMs;
    return switch (t) {
      'today' => at >= d,
      'week' => at >= d - 7 * _day && at < d,
      'month' => at >= d - 30 * _day && at < d - 7 * _day,
      'older' => at >= d - 60 * _day && at < d - 30 * _day,
      _ => true,
    };
  }

  // One object per email (by key), shared by both lists, so a change shows everywhere.
  final Map<String, SharedMsg> _pool = {};
  SharedMsg _take(Map<String, dynamic> j) {
    final m = SharedMsg(j), p = _pool[m.key];
    if (p == null) return _pool[m.key] = m;
    p.j.addAll(j);
    return p;
  }

  List<SharedMsg> _unread = [];
  final List<SharedMsg> _allMsgs = [];
  Map<String, dynamic>? _next, _tally;
  /// What the list shows; rebuilt on load / tab / filter, otherwise edited in place (the reader walks it).
  final List<SharedMsg> _msgs = [];
  final _changedTags = <String>{};
  // Hold the reader's swipe order steady until it closes.
  void _afterTags() {
    if (!mounted || _reading) return;
    setState(() {
      if (_all && _changedTags.isNotEmpty && (_fTag.isNotEmpty || _tab == 'nolabel')) {
        _allMsgs.removeWhere((m) => _changedTags.contains(m.key) && ((_tab == 'nolabel' && _statusesFor(m.box).keys.any((key) => _hasTag(m, key))) ||
            (_fTag.isNotEmpty && !(_fTag == _unsetKey ? hasStatus(m, _shopDefault) : _hasTag(m, _fTag)))));
        _picked.removeWhere((id) => !_allMsgs.any((m) => m.key == id));
      }
      _changedTags.clear();
      _refilter();
    });
  }

  List<String> _shopFilters=['','','',''];
  String _sort='Newest';
  bool _group=false;
  Future<void> _filterShop()async{
    final v=await editFields(context,'Filter loaded receipts',{'Property or tag':_shopFilters[0],'Vendor':_shopFilters[1],'Min amount':_shopFilters[2],'Max amount':_shopFilters[3]},action:'Apply');
    if(v==null||!mounted)return;
    if(v.skip(2).any((s)=>s.isNotEmpty&&double.tryParse(s)==null)){notice(context,'Enter numeric amounts');return;}
    setState((){_shopFilters=v;_picked.clear();_refilter();});
  }
  void _refilter() {
    _msgs
    ..clear()
    ..addAll(_all ? _allMsgs : _unread.where((m) => m.unread && _inAge(m, _tab) && _match(m)));
    if(!_shopBox)return;
    final receipts={for(final m in _msgs)m:m.receipt};
    final f=_shopFilters.map((s)=>s.toLowerCase()).toList();
    final min=double.tryParse(f[2]),max=double.tryParse(f[3]);
    _msgs.removeWhere((m){
      final r=receipts[m]!,amount=r.amount;
      final tags=m.tags.map((id)=>metaOf(m).displayedTag(id).name).join(' ');
      return !'${r.property} $tags'.toLowerCase().contains(f[0])||!r.vendor.toLowerCase().contains(f[1])||
        (min!=null&&(amount==null||amount<min))||(max!=null&&(amount==null||amount>max));
    });
    _msgs.sort((a,b){
      final x=receipts[a]!,y=receipts[b]!;
      final cmp=switch(_sort){
        'Oldest'=>a.atMs.compareTo(b.atMs),
        'Vendor'=>x.vendor.compareTo(y.vendor),
        'Property'=>x.property.compareTo(y.property),
        'Highest'=>(y.amount??-1).compareTo(x.amount??-1),
        'Lowest'=>(x.amount??double.infinity).compareTo(y.amount??double.infinity),
        _=>0};
      return cmp!=0?cmp:b.atMs.compareTo(a.atMs);
    });
    if(_group){
      final groups=<String,List<SharedMsg>>{};
      for(final m in _msgs){(groups[receipts[m]!.key]??=[]).add(m);}
      _msgs..clear()..addAll(groups.values.expand((g)=>g));
    }
  }

  // Tile filters: tag = lower-cased name; who = member id, '?' = assigned to someone else, 'none'.
  String _fTag = '', _fWho = '';
  bool get _filtered => _fTag.isNotEmpty || _fWho.isNotEmpty;
  Set<String> get _memberIds => {for (final x in _members) x.id};
  bool _match(SharedMsg m) {
    if (_fTag.isNotEmpty && !(_fTag == _unsetKey ? hasStatus(m, _shopDefault) : _hasTag(m, _fTag))) return false;
    if (_fWho.isEmpty) return true;
    if (_fWho == 'none') return m.assignees.isEmpty;
    if (_fWho == '?') return m.assignees.isNotEmpty && !m.assignees.any(_memberIds.contains);
    return m.assignees.contains(_fWho);
  }

  /// Members of the mailboxes in view (empty until the Zoho account is reconnected with the groups permission).
  List<({String id, String name, String email})> get _members {
    final seen = <String>{};
    return [
      for (final meta in _meta.values)
        for (final x in meta.members)
          if (seen.add(str(x['id']).ifEmpty(str(x['email'])))) (id: str(x['id']).ifEmpty(str(x['email'])), name: str(x['name']), email: str(x['email'])),
    ];
  }

  Map<String, String> get _people => {for (final meta in _meta.values) ...meta.people};
  String nameOf(String id) => _people[id] ?? _members.where((x) => x.id == id || x.email == id).firstOrNull?.name.ifEmpty('Assigned') ?? 'Assigned';
  String assigneeOf(SharedMsg m) => m.assignees.map(nameOf).join(', ');

  int _waiting = 0;
  bool _history = true, _loading = false, _loadingMore = false, _searchOpen = false;
  List<String> _errors = [];
  String _error = '', _q = '';
  int _seq = 0;
  Timer? _poll, _notify;
  final _scroll = ScrollController();
  final _search = TextEditingController();

  @override
  void initState() {
    super.initState();
    reload();
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 400) _load(more: true);
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _notify?.cancel();
    _unlabeledTimer?.cancel();
    _scroll.dispose();
    _search.dispose();
    super.dispose();
  }

  /// Opening the tab: show the stored copy now, then ask the server to check Zoho and show what came in.
  Future<void> reload() async {
    _loadBoxes();
    await _load();
    unawaited(_sync());
  }

  Future<void> _sync() async {
    try {
      await _api.op('sync', {}, timeout: const Duration(seconds: 30));
    } on ApiException {
      return;
    }
    if (!mounted) return;
    await _load();
    _loadBoxes();
  }

  Future<void> _loadBoxes() async {
    try {
      final r = await _api.op('boxes', {'fresh': false}, timeout: const Duration(seconds: 60));
      if (mounted) setState(() => _boxes = sharedBoxesOf(r));
    } on ApiException {/* picker keeps the last list */}
  }

  void _changed() {
    _notify?.cancel();
    _notify = Timer(const Duration(seconds: 2), () => widget.onChanged?.call());
  }

  Future<void> _load({bool more = false}) async {
    if (more && (!_all || _next == null || _loadingMore || _loading)) return;
    final seq = ++_seq, all = _all;
    setState(() => more ? _loadingMore = true : _loading = true);
    try {
      final r = await _api.op('feed', {
        ..._scope,
        'unreadOnly': !all,
        if(_shopBox)'pageSize':100,
        if (_tab == 'nolabel') 'unlabeled': true,
        if (_q.length > 1) 'q': _q,
        'filter': {
          ..._filters,
          'attachments': _filters['attachments'] == 'true',
          if (_view == 'junk') 'junk': true else if (_view.isNotEmpty) 'sender': _view,
        },
        if (all && _fTag.isNotEmpty) 'tag': _fTag == _unsetKey ? _shopDefault : _fTag,
        if (_fTag != _unsetKey) 'tagOnly': true,
        if (all && _fWho.isNotEmpty) 'who': _fWho,
        if (more) 'cursor': _next,
      }, timeout: const Duration(seconds: 60));
      if (!mounted || seq != _seq) return;
      setState(() {
        for (final b in maps(r['boxes'])) {
          _meta['${str(b['accountId'])}|${str(b['address'])}'] = SharedBoxMeta(b);
        }
        final list = maps(r['messages']).map(_take).toList();
        if (all) {
          if (!more) _allMsgs.clear();
          _allMsgs.addAll(list);
          _next = r['next'] is Map ? mapOf(r['next']) : null;
          if (r['tally'] is Map) _tally = mapOf(r['tally']);
        } else {
          _unread = list;
          if (_q.isEmpty) _boxRow?.unread = list.length; // the count can be older than this list
        }
        _unlabeled = r['unlabeled'] == null ? null : numOf(r['unlabeled']).toInt();
        _waiting = numOf(r['waiting']).toInt();
        _history = r['history'] != false;
        _errors = [for (final e in (r['errors'] as List? ?? const [])) '$e'];
        if (numOf(r['dayStart']) > 0) _dayStart = numOf(r['dayStart']).toInt();
        _error = '';
        _refilter();
      });
      // First run: the server is still copying mail; look again shortly.
      _poll?.cancel();
      if (_waiting != 0) _poll = Timer(const Duration(seconds: 5), () { if (mounted) _load(); });
      if (!more) prefetch(_msgs.take(6));
    } on ApiException catch (e) {
      if (mounted && seq == _seq) setState(() => _error = e.message);
    } finally {
      if (mounted && seq == _seq) {
        setState(() => _loading = _loadingMore = false);
        if (_error.isEmpty) _leaveEmptyUnread();
      }
    }
  }

  void _pick(SharedBox? b) {
    setState(() {
      _box = b;
      _shopFilters=['','','',''];
      _view = '';
      _filters = {};
      _unlabeled = null;
      _unread = [];
      // Shop opens on Unread, else All; every other mailbox on its first view with mail (_openView).
      _tab = _shopBox ? (_boxRow?.unread == 0 ? 'all' : 'unread') : _openView();
      // Shop opens on UNVERIFIED; another mailbox opening on All has its first red status (UNPAID) selected.
      _fTag = _shopBox ? _unsetKey : _tab == 'all' ? _firstRed : '';
      _fWho = '';
      _allMsgs.clear();
      _next = null;
      _tally = null;
      _picked.clear();
      _refilter();
    });
    _load();
  }

  void _setTab(String t) {
    if (t == _tab && _view.isEmpty && !(_paymentBox && _boxStatuses.containsKey(_fTag))) return;
    final reload = t == 'all' || t == 'nolabel' || _all;
    setState(() {
      if (_paymentBox && _boxStatuses.containsKey(_fTag)) _fTag = '';
      _tab = t;
      if (_view == 'junk') _fTag = _unsetKey;
      _view = '';
      _refilter();
    });
    if (reload) _load();
  }

  void _setView(String v) {
    if (v == _view) return;
    setState(() {
      _tab = 'all';
      // A vendor keeps the status; Junk looks at every status.
      _fTag = v == 'junk' ? '' : _view == 'junk' ? _unsetKey : _fTag;
      _filters.remove('sender');
      _view = v;
      _fWho = '';
      _allMsgs.clear();
      _next = null;
      _refilter();
    });
    _load();
  }

  void _pickTile({String? tag, String? who}) {
    setState(() {
      if (_tab == 'nolabel' && _boxStatuses.containsKey(tag)) _tab = 'all';
      if (tag != null) _fTag = _fTag == tag ? '' : tag;
      if (tag != null && _view == 'junk') _view = ''; // a status looks through all Shop mail
      if (who != null) _fWho = _fWho == who ? '' : who;
      _refilter();
    });
    if (_all) _load();
  }

  // Selection: tap an email's avatar (or long-press it) to tick it; then Tag / Assign / Read them all.
  final Set<String> _picked = {};
  List<SharedMsg> get _pickedMsgs => _msgs.where((m) => _picked.contains(m.key)).toList();
  void _togglePick(SharedMsg m) => setState(() => _picked.contains(m.key) ? _picked.remove(m.key) : _picked.add(m.key));

  /// Runs [fn] on each email, four at a time; returns a summary of failures (null = all fine).
  Future<String?> _each(List<SharedMsg> list, Future<String?> Function(SharedMsg) fn) async {
    var failed = 0;
    String? last;
    for (var i = 0; i < list.length; i += 4) {
      final errs = await Future.wait(list.skip(i).take(4).map(fn));
      for (final e in errs.whereType<String>()) {
        failed++;
        last = e;
      }
    }
    return failed == 0 ? null : list.length == 1 ? last : '$failed of ${list.length} failed: $last';
  }

  bool _hasTag(SharedMsg m, String key) => m.tags.any((id) => metaOf(m).tag(id)?.key == key);

  /// The email has this tag; Shop's UNVERIFIED means neither VERIFIED nor JUNK.
  bool hasStatus(SharedMsg m, String key) => key == _shopDefault && _isShop(m.box) ? !_shopTags.any((k) => _hasTag(m, k)) : _hasTag(m, key);

  /// Back to UNVERIFIED: takes VERIFIED and JUNK off.
  final _changes=<(SharedMsg,SharedTag,bool)>[];
  bool _tagBusy=false;
  VoidCallback? _updateReader;
  Future<String?> _record(Future<String?> Function() work)async{
    if(_tagBusy)return 'Tag update in progress';
    _tagBusy=true;
    _changes.clear();
    try{return await work();}finally{_tagBusy=false;}
  }
  Future<void> undoTags()async{
    if(_changes.isEmpty||_tagBusy)return;
    _tagBusy=true;
    try{
      final labels=_changes.map((e)=>e.$2.name).toSet().join(', ');
      if(await editFields(context,'Undo tags?',{},detail:'$labels · ${_changes.map((e)=>e.$1.key).toSet().length} messages',action:'Undo')==null||!mounted)return;
      while(_changes.isNotEmpty&&mounted){
        final (m,t,add)=_changes.last;
        if(m.tags.contains(t.id)==add){
          final error=await _setTag(m,t,!add,record:false);
          if(error!=null){if(mounted)notice(context,error);return;}
        }
        _changes.removeLast();
      }
      _updateReader?.call();
      if(mounted&&!_reading)await reload();
    }finally{_tagBusy=false;}
  }

  Future<String?> clearShopStatus(SharedMsg m) =>_record(()async{
    for (final k in _shopTags.where((k) => _hasTag(m, k)).toList()) {
      final error = await _setTag(m, metaOf(m).named(k)!, false);
      if (error != null) return error;
    }
    return null;
  });

  /// Tag names across these emails' mailboxes, one entry per name.
  List<SharedTag> _tagsFor(Iterable<String> boxKeys) {
    final seen = <String>{};
    return [
      for (final k in boxKeys)
        for (final t in _meta[k]?.tags ?? const <SharedTag>[])
          if (seen.add(t.key)) t,
    ]..sort((a, b) => a.key.compareTo(b.key));
  }

  /// Adds the tag [name] to all of [list] (or removes it when all have it). Invoice statuses are mutually exclusive
  /// and cannot be unticked without choosing a replacement status.
  Future<String?> tagMany(List<SharedMsg> list, String name, {String? hex})=>_record(()=>_tagBatch(list,name,hex));
  Future<String?> _tagBatch(List<SharedMsg> list,String name,String? hex)async{
    final key = _tagKey(name);
    // Mixed selections have no shared status rules. Ordinary tags remain independent.
    final specs = _statusesFor(list.isEmpty ? '' : list.first.box);
    final status = key != _shopDefault && specs.containsKey(key) && list.every((m) => identical(_statusesFor(m.box), specs));
    final add = status || !list.every((m) => _hasTag(m, key));
    final todo = list.where((m) => _hasTag(m, key) != add).toList();
    if (add) {
      const palette = ['#d83a3a', '#e8862a', '#2a9d5c', '#2f7cf6', '#6a4fe0', '#d4628c'];
      final color = hex ?? _tagsFor(_meta.keys).where((t) => t.key == key).firstOrNull?.hex ?? palette[_meta.length % palette.length];
      for (final m in {for (final m in todo) m.boxKey: m}.values) {
        if (metaOf(m).named(key) != null) continue;
        try {
          final r = await _api.op('newTag', {'accountId': m.accountId, 'address': m.address, 'name': name.trim(), 'color': color});
          if (mounted) setState(() => metaOf(m).tags = [...metaOf(m).tags, SharedTag(mapOf(r['tag']))]);
        } on ApiException catch (e) {
          return '${m.box}: ${e.message}';
        }
      }
    }
    final error = await _each(todo, (m) => _setTag(m, metaOf(m).named(key)!, add));
    if (error != null || !status) return error;
    for (final other in specs.keys.where((x) => x != key && x != _shopDefault)) {
      final remove = list.where((m) => _hasTag(m, other)).toList();
      final removeError = await _each(remove, (m) => _setTag(m, metaOf(m).named(other)!, false));
      if (removeError != null) return removeError;
    }
    return null;
  }

  /// The No Status count and Shop's status counts after tags changed (once per burst of changes).
  void _refreshUnlabeled() {
    if (_unlabeled == null && !(_boxStatuses.isNotEmpty && _all)) return;
    _unlabeledTimer?.cancel();
    _unlabeledTimer = Timer(const Duration(milliseconds: 600), () async {
      try {
        final r = await _api.op('feed', {..._scope, 'tallyOnly': true});
        if (!mounted) return;
        setState(() {
          if (r['unlabeled'] != null) _unlabeled = numOf(r['unlabeled']).toInt();
          if (_boxStatuses.isNotEmpty && _all && r['tally'] is Map) _tally = mapOf(r['tally']);
        });
        _leaveEmptyUnread(); // every email got a status: No Status hides
      } on ApiException {/* keep the last count */}
    });
  }

  /// Guess chip tapped: tag the email with the guessed property/community (shown at once, rolled back on failure).
  Future<void> _applyGuess(SharedMsg m, SharedTag t) async {
    final messenger = ScaffoldMessenger.of(context);
    final error = await _record(()=>_setTag(m,t,true));
    if (error != null) _toastHere(messenger, error);
  }

  Future<String?> _setTag(SharedMsg m, SharedTag t, bool add,{bool record=true}) async {
    final before = m.tags;
    setState(() => m.tags = add ? [...m.tags, t.id] : m.tags.where((x) => x != t.id).toList());
    try {
      await _api.op('tag', {...m.ref, 'tagIds': [t.id], 'add': add});
      if(record)_changes.add((m,t,add));
      _changedTags.add(m.key);
      _refreshUnlabeled();
      return null;
    } on ApiException catch (e) {
      if (mounted) setState(() => m.tags = before);
      return e.message;
    }
  }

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
        final made = _tagsFor({for (final m in list) m.boxKey});
        // Emails with the same statuses: those first, made in Zoho when first used. UNVERIFIED is no tag.
        final of = list.isEmpty ? const <String, ({String label, String hex})>{} : _statusesFor(list.first.box);
        final common = of.isNotEmpty && list.every((m) => identical(_statusesFor(m.box), of));
        final all = common ? [..._allStatuses(made, of).where((t) => t.key != _shopDefault), ...made.where((t) => !of.containsKey(t.key) || t.key == _shopDefault)] : made;
        final q = find.text.toLowerCase().replaceAll(' ', '');
        final shown = all.where((t) => t.key.replaceAll(' ', '').contains(q)).toList();
        return Padding(
          padding: EdgeInsets.fromLTRB(8, 0, 8, MediaQuery.of(c).viewInsets.bottom + 12),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Text(list.length == 1 ? 'Tags' : 'Tags · ${list.length} emails', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w800))),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
              child: TextField(controller: find, autofocus: all.length > 8, onChanged: (_) => set(() {}), decoration: const InputDecoration(hintText: 'Find a tag', isDense: true, prefixIcon: Icon(Icons.search, size: 18), border: OutlineInputBorder())),
            ),
            if (all.isEmpty) const Padding(padding: EdgeInsets.all(12), child: Text('No tags in this mailbox yet.')),
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: MediaQuery.of(c).size.height * 0.45),
              child: ListView(shrinkWrap: true, children: [
                for (final t in shown)
                  Builder(builder: (_) {
                    final n = list.where((m) => _hasTag(m, t.key)).length;
                    return CheckboxListTile(
                      dense: true,
                      tristate: true,
                      value: n == 0 ? false : n == list.length ? true : null,
                      title: Align(alignment: Alignment.centerLeft, child: TagPill(t)),
                      onChanged: (_) async {
                        final err = tagMany(list, t.name, hex: t.hex);
                        set(() {});
                        _toastHere(messenger, await err);
                        set(() {});
                        _afterTags();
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
                    _toastHere(messenger, await tagMany(list, n));
                    set(() {});
                    _afterTags();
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

  /// [assigneeId] from `people`, or an email (a member's email maps to its member id on the server); neither = unassign.
  Future<String?> assign(SharedMsg m, {String? assigneeId, String? assigneeEmail, String? memberId}) async {
    final before = m.assignees;
    setState(() => m.assignees = assigneeId != null ? [assigneeId] : memberId != null ? [memberId] : assigneeEmail != null ? ['?'] : []);
    try {
      await _api.op('assign', {...m.ref, 'assigneeId': ?assigneeId, 'assigneeEmail': ?assigneeEmail});
      return null;
    } on ApiException catch (e) {
      if (mounted) setState(() => m.assignees = before);
      return e.message;
    }
  }

  /// Assign one or many emails: Unassigned, the mailboxes' members (else Me and anyone seen assigned), or an email.
  Future<void> assignSheet(BuildContext context, List<SharedMsg> list) async {
    final email = TextEditingController();
    final me = list.isEmpty ? '' : _accountOf(list.first.accountId);
    final cs = Theme.of(context).colorScheme;
    final messenger = ScaffoldMessenger.of(context);
    final members = _members, people = _people.entries.toList()..sort((a, b) => a.value.toLowerCase().compareTo(b.value.toLowerCase()));
    Future<void> pick(BuildContext c, {String? id, String? mail, String? memberId}) async {
      Navigator.pop(c);
      _toastHere(messenger, await _each(list, (m) => assign(m, assigneeId: id, assigneeEmail: mail, memberId: memberId)));
      if (mounted) setState(_refilter);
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
                    leading: CircleAvatar(radius: 14, backgroundColor: _hue(x.id), child: Text(initials(x.name), style: const TextStyle(fontSize: 11, color: Colors.white, fontWeight: FontWeight.w800))),
                    title: Text(x.name.ifEmpty(x.email)),
                    subtitle: Text(x.email, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                    selected: all(x.id),
                    onTap: () => pick(c, mail: x.email.isEmpty ? null : x.email, id: x.email.isEmpty ? x.id : null, memberId: x.id),
                  )
              else ...[
                if (me.contains('@')) ListTile(dense: true, leading: const Icon(Icons.person_outline), title: Text('Me ($me)'), onTap: () => pick(c, mail: me)),
                for (final e in people) ListTile(dense: true, leading: const Icon(Icons.groups_outlined), title: Text(e.value), selected: all(e.key), onTap: () => pick(c, id: e.key)),
              ],
            ]),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
            child: Row(children: [
              Expanded(child: TextField(controller: email, keyboardType: TextInputType.emailAddress, decoration: const InputDecoration(hintText: 'Assign to email', isDense: true, border: OutlineInputBorder()))),
              const SizedBox(width: 8),
              FilledButton(
                  onPressed: () {
                    final v = email.text.trim();
                    if (v.isNotEmpty) pick(c, mail: v);
                  },
                  child: const Text('Assign')),
            ]),
          ),
        ]),
      ),
    );
    email.dispose();
  }

  /// Re-reads one message's tags and assignee from Zoho when it is opened.
  Future<void> loadMeta(SharedMsg m) async {
    try {
      final r = await _api.op('meta', m.ref);
      if (!mounted) return;
      setState(() {
        if (r['tags'] is List && (r['tags'] as List).isNotEmpty) m.tags = [for (final t in r['tags'] as List) '$t'];
        if (r['assignees'] is List && (r['assignees'] as List).isNotEmpty) m.assignees = [for (final t in r['assignees'] as List) '$t'];
        metaOf(m).people.addAll(mapOf(r['people']).map((k, v) => MapEntry(k, str(v))));
      });
    } on ApiException {/* keep what the list said */}
  }

  // Bodies fetched ahead so opening a message is instant. Fetching never marks it read. Newest 100 kept.
  final Map<String, Future<Map<String, dynamic>>> _bodies = {};
  Future<Map<String, dynamic>> bodyFor(SharedMsg m) {
    final hit = _bodies[m.key];
    if (hit != null) return hit;
    final f = _api.op('body', m.ref);
    _bodies[m.key] = f;
    f.catchError((_) {
      _bodies.remove(m.key);
      return <String, dynamic>{};
    });
    while (_bodies.length > 100) {
      _bodies.remove(_bodies.keys.first);
    }
    return f;
  }

  /// Two at a time, in order; failures are skipped (they load normally when opened).
  Future<void> prefetch(Iterable<SharedMsg> list) async {
    final todo = list.where((m) => !_bodies.containsKey(m.key)).toList();
    for (var i = 0; i < todo.length; i += 2) {
      await Future.wait(todo.skip(i).take(2).map((m) => bodyFor(m).then((_) => null, onError: (_) => null)));
    }
  }

  /// Read state in Zoho. Unread tabs drop an email once read (the reader keeps it until you leave).
  Future<bool> setRead(SharedMsg m, bool read, {bool keep = false}) async {
    final was = m.unread;
    setState(() {
      m.unread = !read;
      if (was == read) _bump(m, read ? -1 : 1);
      if (!read && !_unread.contains(m)) _unread = [..._unread, m]..sort((a, b) => b.atMs.compareTo(a.atMs));
      if (!_all && read && !keep) _msgs.remove(m);
    });
    try {
      await _api.op('read', {...m.ref, 'read': read});
      _changed();
      _leaveEmptyUnread();
      return true;
    } on ApiException catch (e) {
      if (!mounted) return false;
      setState(() {
        m.unread = was;
        if (was == read) _bump(m, read ? 1 : -1);
        if (!keep && !_msgs.contains(m)) _refilter();
      });
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
      return false;
    }
  }

  Future<bool> setReadMany(List<SharedMsg> list, bool read) async {
    final err = await _each(list.where((m) => m.unread == read).toList(), (m) async => await setRead(m, read) ? null : 'failed');
    if (mounted) setState(() => _picked.clear());
    _leaveEmptyUnread();
    return err == null;
  }

  Future<bool> trash(SharedMsg m) async {
    final i = _msgs.indexOf(m);
    setState(() {
      _msgs.remove(m);
      _unread.remove(m);
      _allMsgs.remove(m);
      if (m.unread) _bump(m, -1);
    });
    final ok = await guarded(context, () => _api.op('trash', m.ref));
    if (ok == null && mounted) {
      setState(() {
        _msgs.insert(i.clamp(0, _msgs.length), m);
        if (m.unread) _bump(m, 1);
        if (m.unread) _unread = [..._unread, m]..sort((a, b) => b.atMs.compareTo(a.atMs));
      });
      return false;
    }
    _changed();
    _leaveEmptyUnread();
    return true;
  }

  Future<void> _open(int index) async {
    _reading = true;
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => _SharedReader(list: this, start: index)));
    _reading = false;
    // Unread tabs: what was read in the reader leaves the list now that you are back (like the web).
    _afterTags();
    _leaveEmptyUnread();
  }

  /// Title tap: All of this side, each of its mailboxes, then mailboxes in neither side.
  /// Mailbox picker, like the web list: "All", then mailboxes with unread mail, a READ divider and the read ones (when
  /// the saved layout puts read below), alternating shades. Rows share the sheet's height, 40–52 px each, and scroll
  /// past that.
  Future<void> _picker() async {
    final cs = Theme.of(context).colorScheme;
    Widget row(BuildContext c, SharedBox? b, double h, {bool alt = false}) {
      final n = b?.needsYou ?? _mine.fold<int>(0, (s, x) => s + x.needsYou), on = _box?.address == b?.address;
      final hot = b == null ? _mine.any((x) => x.red > 0) : b.red > 0;
      return Material(
        color: on ? cs.primaryContainer.withValues(alpha: 0.7) : alt ? cs.surfaceContainerHighest.withValues(alpha: 0.45) : Colors.transparent,
        child: InkWell(
          onTap: () {
            Navigator.pop(c);
            _pick(b);
          },
          child: SizedBox(
            height: h,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 18),
              child: Row(children: [
                Icon(b == null ? Icons.all_inbox_outlined : Icons.inbox_outlined, size: 20, color: on ? cs.primary : n > 0 ? cs.onSurface : cs.onSurfaceVariant),
                const SizedBox(width: 14),
                Expanded(
                  child: Text(
                    b?.name ?? 'All ${widget.group.name}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: n > 0 || b == null ? 15 : 14.5,
                      fontWeight: b == null ? FontWeight.w800 : n > 0 ? FontWeight.w700 : FontWeight.w500,
                      color: on ? cs.primary : n > 0 || b == null ? cs.onSurface : cs.onSurfaceVariant,
                    ),
                  ),
                ),
                if (n > 0) Badge(label: Text('$n'), backgroundColor: hot ? const Color(0xFFD83A3A) : cs.primary),
              ]),
            ),
          ),
        ),
      );
    }

    Widget divider(String label) => Padding(
          padding: const EdgeInsets.fromLTRB(18, 10, 18, 4),
          child: Row(children: [
            Text(label, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w800, letterSpacing: 0.8, color: cs.onSurfaceVariant)),
            const SizedBox(width: 8),
            Expanded(child: Divider(height: 1, color: cs.outlineVariant)),
          ]),
        );

    final unread = _readBelow ? _mine.where((b) => b.needsYou > 0).toList() : _mine;
    final read = _readBelow ? _mine.where((b) => b.needsYou == 0).toList() : <SharedBox>[];
    final count = 1 + _mine.length + _other.length;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (c) {
        final maxH = MediaQuery.of(c).size.height * 0.75;
        // Room left after dividers / labels; each row gets its share, kept between 40 and 52.
        final h = ((maxH - 90) / count).clamp(40.0, 52.0);
        return ConstrainedBox(
          constraints: BoxConstraints(maxHeight: maxH),
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 12), children: [
            row(c, null, h),
            for (var i = 0; i < unread.length; i++) row(c, unread[i], h, alt: i.isOdd),
            if (read.isNotEmpty && unread.isNotEmpty) divider('READ'),
            for (var i = 0; i < read.length; i++) row(c, read[i], h, alt: i.isOdd),
            if (_mine.isEmpty) const ListTile(dense: true, title: Text('No mailboxes for this side yet.')),
            if (_other.isNotEmpty) ...[divider('OTHER'), for (var i = 0; i < _other.length; i++) row(c, _other[i], h, alt: i.isOdd)],
          ]),
        );
      },
    );
  }

  Widget _assigneeChip(SharedMsg m, ColorScheme cs) => Row(mainAxisSize: MainAxisSize.min, children: [
        Container(
          width: 16,
          height: 16,
          alignment: Alignment.center,
          decoration: BoxDecoration(color: _hue(m.assignees.first), borderRadius: BorderRadius.circular(4)),
          child: Text(initials(assigneeOf(m)), style: const TextStyle(fontSize: 8, color: Colors.white, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 4),
        Text(assigneeOf(m), style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: cs.onSurfaceVariant)),
      ]);

  List<Widget> details(SharedMsg m) {
    final purchase = mapOf(m.j['purchase']);
    if (_isInsurance(m.box)) return [
      for (final key in ['Coverage', 'Property'])
        if (m.parsed?[key] != null) Tag(m.parsed![key]!),
    ];
    if (!_isShop(m.box) && !_isPaymentBox(m.box)) return [];
    return [
      if (_isShop(m.box) && hasStatus(m, _shopDefault) && !_hasTag(m, _shopDefault))
        const Tag('UNVERIFIED', color: Color(0xffe8862a)),
      for (final field in const {'total': 'Total', 'po': 'PO', 'propertyAddress': 'Property'}.entries)
        if (str(purchase[field.key]).isNotEmpty) Tag('${field.value} ${purchase[field.key]}'),
    ];
  }

  /// One email, laid out like Mail's EmailTile: unread dot, sender avatar, bold/blue time when unread, subject, muted
  /// preview, then mailbox (in a combined list) / tags / assignee / thread count underneath.
  Widget _row(SharedMsg m, int i, ColorScheme cs) {
    final t = Theme.of(context), muted = cs.onSurfaceVariant, picked = _picked.contains(m.key), selecting = _picked.isNotEmpty;
    final chips = <Widget>[
      if (_box == null) Tag(m.box, icon: Icons.inbox_outlined),
      ...details(m),
      for (final tag in m.tags.map(metaOf(m).displayedTag)) TagPill(tag),
      // Invoice mailboxes with no property/community tag yet: the guessed one, square with a pin so it reads as a guess.
      // Tap applies it as the real tag (the guess then disappears, since the email has a place tag).
      if (_isPaymentBox(m.box))
        for (final tag in _guessPlaces(m, metaOf(m)))
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => _applyGuess(m, tag),
            child: Tag(tag.name, color: tag.color, icon: Icons.place_outlined),
          ),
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
                  Expanded(child: Text(_isPaymentBox(m.box) ? m.from : displayName(m.from), maxLines: 1, overflow: TextOverflow.ellipsis, style: t.textTheme.titleSmall?.copyWith(fontWeight: m.unread ? FontWeight.w800 : FontWeight.w500, fontSize: 15.5))),
                  if (m.attachments) Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.attach_file, size: 14, color: muted)),
                  const SizedBox(width: 8),
                  Text(shortTime(m.at), style: t.textTheme.labelSmall?.copyWith(color: m.unread ? cs.primary : muted, fontWeight: m.unread ? FontWeight.w700 : FontWeight.w400)),
                ]),
                const SizedBox(height: 2),
                if (_isPaymentBox(m.box))
                  Text('To · ${m.to.isEmpty ? m.address : m.to}', maxLines: 1, overflow: TextOverflow.ellipsis, style: t.textTheme.bodySmall?.copyWith(color: muted)),
                if(_isShop(m.box))Text(m.receipt.label,maxLines:2,overflow:TextOverflow.ellipsis,style:t.textTheme.labelSmall),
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

  /// Invoice status first, property/community tags second, then members, others and Unassigned. Unread tabs count the tab's unread
  /// emails; All counts everything stored (server tally).
  Widget _tiles(ColorScheme cs) {
    final box = _box;
    final tags = _tagsFor(box == null ? _meta.keys : ['${box.accountId}|${box.address}']);
    final statuses = _allStatuses(_shopBox ? const [] : tags, _boxStatuses);
    // Red statuses come first and All follows the last of them; otherwise All sits before PAID in insurance, and leads the
    // row in a mailbox that only has the owner's statuses (allBefore on the web).
    final keys = _boxStatuses.keys.toList(), reds = box == null ? const <String>{} : _redKeys(box.name);
    final lastRed = keys.lastIndexWhere(reds.contains);
    final afterRed = lastRed >= 0 && lastRed + 1 < keys.length ? keys[lastRed + 1] : null;
    final allBefore = _shopBox ? null : afterRed ?? (_paymentBox ? null : _insuranceBox && _boxStatuses.containsKey('paid') ? 'paid' : keys.firstOrNull);
    final secondary = tags;
    final tagN = <String, int>{}, whoN = <String, int>{};
    var none = 0, rest = 0;
    final ids = _memberIds;
    if (_all) {
      final tally = _tally ?? const {};
      final byId = {for (final meta in _meta.values) for (final t in meta.tags) t.id: t.key};
      mapOf(tally['tag']).forEach((id, n) => byId[id] == null ? null : tagN[byId[id]!] = (tagN[byId[id]!] ?? 0) + numOf(n).toInt());
      mapOf(tally['who']).forEach((id, n) => whoN[id] = numOf(n).toInt());
      none = numOf(tally['none']).toInt();
      rest = numOf(tally['rest']).toInt();
      if (_shopBox) tagN[_unsetKey] = numOf(tally['unset']).toInt();
    } else {
      for (final m in _unread) {
        if (!m.unread || !_inAge(m, _tab)) continue;
        if (m.assignees.isEmpty) none++;
        if (m.assignees.isNotEmpty && !m.assignees.any(ids.contains)) rest++;
        for (final a in m.assignees) {
          whoN[a] = (whoN[a] ?? 0) + 1;
        }
        for (final k in {for (final id in m.tags) metaOf(m).tag(id)?.key}.whereType<String>()) {
          tagN[k] = (tagN[k] ?? 0) + 1;
        }
        if (_shopBox && hasStatus(m, _shopDefault)) tagN[_unsetKey] = (tagN[_unsetKey] ?? 0) + 1;
      }
    }
    final ready = !_all || _tally != null;
    Widget row(List<Widget> children) => SingleChildScrollView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.fromLTRB(12, 0, 6, 6), child: Row(children: children));
    Widget heading(String text) => Padding(padding: const EdgeInsets.fromLTRB(12, 1, 12, 4), child: Text(text, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: Colors.blueGrey)));
    const secondaryLabel = 'Zoho tags';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (statuses.isNotEmpty) ...[
        heading(_shopBox ? 'SHOP STATUS' : _insuranceBox ? 'INSURANCE STATUS' : _paymentBox ? 'INVOICE STATUS' : 'STATUS'),
        row([
          if (_shopBox) _Tile(label: 'All statuses', count: '', color: cs.primary, on: _fTag.isEmpty && _view != 'junk', onTap: () => _pickTile(tag: '')),
          for (final t in statuses) ...[
            if (t.key == allBefore)
              _Tile(label: 'All', count: '', color: cs.primary, on: _fTag.isEmpty, onTap: () => _pickTile(tag: '')),
            _Tile(label: t.name.toUpperCase(), count: ready ? '${tagN[_tileKey(t.key)] ?? 0}' : '…', color: t.color, on: _fTag == _tileKey(t.key), onTap: () => _pickTile(tag: _tileKey(t.key))),
          ],
        ]),
      ],
      if (secondary.isNotEmpty) ...[heading(secondaryLabel.toUpperCase()), row([for (final t in secondary) _Tile(label: t.name.toUpperCase(), count: ready ? '${tagN[t.key] ?? 0}' : '…', color: t.color, on: _fTag == t.key, onTap: () => _pickTile(tag: t.key))])],
      if (ready)
        row([
          for (final w in _members)
            _Tile(
              label: w.name.ifEmpty(w.email),
              count: '${whoN[w.id] ?? 0}',
              color: _hue(w.id),
              on: _fWho == w.id,
              lead: CircleAvatar(radius: 9, backgroundColor: _hue(w.id), child: Text(initials(w.name), style: const TextStyle(fontSize: 8, color: Colors.white, fontWeight: FontWeight.w800))),
              onTap: () => _pickTile(who: w.id),
            ),
          if (rest > 0 || _fWho == '?') _Tile(label: _members.isEmpty ? 'Assigned' : 'Others', count: '$rest', color: Colors.indigo, on: _fWho == '?', onTap: () => _pickTile(who: '?')),
          _Tile(label: 'Unassigned', count: '$none', color: Colors.blueGrey, on: _fWho == 'none', onTap: () => _pickTile(who: 'none')),
        ]),
      if (_filtered)
        Align(
          alignment: Alignment.centerRight,
          child: TextButton(
              onPressed: () {
                setState(() {
                  _fTag = '';
                  _fWho = '';
                  _refilter();
                });
                if (_all) _load();
              },
              child: const Text('Clear filter')),
        ),
    ]);
  }

  /// Unread · Today · Last week · Last month · Month before · All (Shop: Unread, hidden at 0 · All · vendors · Junk). Age tabs show only when they would differ from Unread.
  Widget _tabBar() {
    final n = {for (final (t, _) in _tabs) t: _unread.where((m) => m.unread && _inAge(m, t)).length};
    // On All the unread list may not be loaded: the mailbox count stands in for it.
    n['unread'] = math.max(n['unread']!, _box == null ? _mine.fold<int>(0, (s, b) => s + b.unread) : _boxRow?.unread ?? 0);
    final labels = {for (final (t, label) in _tabs) t: label};
    return SizedBox(
      height: 46,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 4),
        children: [
          for (final t in _views.where(labels.containsKey))
            if (t == _tab || !_hidesAtZero(_box?.name, t) || (t == 'unread' ? n['unread']! > 0 : t == 'nolabel' ? _boxStatuses.isNotEmpty && _unlabeled != 0 : !_shopBox && n[t]! > 0 && n[t] != n['unread']))
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(
                  avatar: t == 'unread' ? const Icon(Icons.mark_email_unread_outlined, size: 16) : t == 'all' ? const Icon(Icons.all_inbox_outlined, size: 16) : null,
                  label: Text(t == 'all' ? labels[t]! : t == 'nolabel' ? '${labels[t]} ${_unlabeled ?? '…'}' : '${labels[t]} ${n[t]}'),
                  selected: _tab == t && _view.isEmpty,
                  onSelected: (_) => _setTab(t),
                ),
              ),
          if (_shopBox)
            for (final (v, label) in _shopViews)
              Padding(
                padding: const EdgeInsets.only(right: 6),
                child: ChoiceChip(label: Text(label), selected: _view == v, onSelected: (_) => _setView(v)),
              ),
        ],
      ),
    );
  }

  String? get _status {
    if (_waiting < 0) return 'Copying shared mail for the first time…';
    if (_waiting > 0) return 'Copying $_waiting mailbox${_waiting == 1 ? '' : 'es'} for the first time…';
    if (_all && !_history) return 'Older emails are still loading.';
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final status = _status;
    return Scaffold(
      appBar: _picked.isNotEmpty
          ? AppBar(
              leading: IconButton(tooltip: 'Clear selection', icon: const Icon(Icons.close), onPressed: () => setState(_picked.clear)),
              title: Text('${_picked.length}'),
              actions: [
                IconButton(tooltip: 'Select all shown', icon: const Icon(Icons.select_all), onPressed: () => setState(() => _picked.addAll(_msgs.map((m) => m.key)))),
                IconButton(tooltip: 'Mark read', icon: const Icon(Icons.drafts_outlined), onPressed: () => setReadMany(_pickedMsgs, true)),
                IconButton(tooltip: 'Tag', icon: const Icon(Icons.sell_outlined), onPressed: () => tagSheet(context, _pickedMsgs)),
                IconButton(tooltip: 'Assign', icon: const Icon(Icons.person_add_alt_outlined), onPressed: () => assignSheet(context, _pickedMsgs)),
              ],
            )
          : _searchOpen
              ? AppBar(
                  leading: IconButton(
                    icon: const Icon(Icons.arrow_back),
                    onPressed: () {
                      final had = _q.isNotEmpty;
                      setState(() => _searchOpen = false);
                      _search.clear();
                      _q = '';
                      if (had) _load();
                    },
                  ),
                  title: TextField(
                    controller: _search,
                    autofocus: true,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (v) {
                      _q = v.trim();
                      _load();
                    },
                    onChanged: (_) => setState(() {}),
                    decoration: InputDecoration(
                      hintText: 'Search ${_box?.name ?? widget.group.nav}',
                      border: InputBorder.none,
                      suffixIcon: _search.text.isEmpty
                          ? null
                          : IconButton(
                              icon: const Icon(Icons.close, size: 18),
                              onPressed: () {
                                _search.clear();
                                _q = '';
                                _load();
                              }),
                    ),
                  ),
                )
              : AppBar(
                  leading: const MenuButton(),
                  title: InkWell(
                    onTap: _picker,
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Flexible(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(_box?.name ?? widget.group.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                          Text(_box?.address ?? '${_mine.length} mailboxes', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                        ]),
                      ),
                      const Icon(Icons.arrow_drop_down),
                    ]),
                  ),
                  actions: [
                    IconButton(tooltip: 'Filters', icon: Badge(isLabelVisible: _filters.isNotEmpty, child: const Icon(Icons.tune)), onPressed: _editFilters),
                    IconButton(tooltip: 'Search', icon: const Icon(Icons.search), onPressed: () => setState(() => _searchOpen = true)),
                    const MoreButton(),
                  ],
                ),
      body: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _tabBar(),
        if(_shopBox) SingleChildScrollView(scrollDirection:Axis.horizontal,child:Row(children:[
          TextButton(onPressed:_filterShop,child:Text(_shopFilters.any((s)=>s.isNotEmpty)?'Filtered · Edit':'Receipt filters')),
          if(_shopFilters.any((s)=>s.isNotEmpty))IconButton(icon:const Icon(Icons.clear),onPressed:()=>setState((){_shopFilters=['','','',''];_refilter();})),
          FilterChip(label:const Text('Group by order'),selected:_group,onSelected:(v)=>setState((){_group=v;_refilter();})),
          DropdownButton<String>(value:_sort,items:[for(final s in ['Newest','Oldest','Highest','Lowest','Vendor','Property'])DropdownMenuItem(value:s,child:Text(s))],onChanged:(s)=>setState((){_sort=s!;_refilter();})),
          if(_all&&_next!=null)TextButton(onPressed:()=>_load(more:true),child:const Text('Load more')),
        ])),
        if (_meta.isNotEmpty) _tiles(cs),
        if (status != null) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 4), child: Text(status, style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant))),
        for (final e in _errors) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 4), child: Text(e, style: TextStyle(fontSize: 12, color: cs.error), maxLines: 2, overflow: TextOverflow.ellipsis)),
        if (_loading) const LinearProgressIndicator(minHeight: 2),
        if (_error.isNotEmpty) MaterialBanner(content: Text(_error), actions: [TextButton(onPressed: _load, child: const Text('Retry'))]),
        Expanded(
          child: RefreshIndicator(
            onRefresh: () async {
              _loadBoxes();
              await _sync();
            },
            child: _msgs.isEmpty && !_loading
                ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(_q.isNotEmpty ? 'No matches.' : _filtered ? 'Nothing matches this filter.' : _all ? 'No mail.' : 'No unread mail.')))])
                : ListView.separated(
                    controller: _scroll,
                    itemCount: _msgs.length + (_loadingMore ? 1 : 0),
                    separatorBuilder: (_, _) => const Divider(height: 1, indent: 64),
                    itemBuilder: (context, i) {
                      if (i >= _msgs.length) return const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()));
                      final m = _msgs[i];
                      return Dismissible(
                        key: ValueKey(m.key),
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
                        child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
                          if(_shopBox&&_group&&(i==0||_msgs[i-1].receipt.key!=m.receipt.key))
                            Padding(padding:const EdgeInsets.all(8),child:Text(m.receipt.order.isEmpty?'Single message':'Order #${m.receipt.order}',style:Theme.of(context).textTheme.titleSmall)),
                          _row(m,i,cs),
                        ]),
                      );
                    },
                  ),
          ),
        ),
      ]),
    );
  }
}

/// Reader with the Emails reader's layout: Delete / Unread move to the next message (⋯ has the "& close" versions and
/// Find); swipe to move; Reply from the email's own mailbox.
class _SharedReader extends StatefulWidget {
  const _SharedReader({required this.list, required this.start});
  final SharedListScreenState list;
  final int start;
  @override
  State<_SharedReader> createState() => _SharedReaderState();
}

class _SharedReaderState extends State<_SharedReader> {
  late int _i = widget.start;
  SharedMsg? _m;
  MessageBody? _body;
  Map<String, String> _fields = {};
  bool _preparing = false;
  int _generation = 0;

  bool _showStatus(SharedMsg m, String key) {
    if (!_isInsurance(m.box) || _hasTag(m, key)) return true;
    return switch (_fields['Coverage']) {
      'Renters Insurance' => key != 'paid' && key != 'unpaid',
      'Property Insurance' => key != 'posted',
      _ => true,
    };
  }

  String get _messageText {
    final body = _body;
    if (body == null) return '';
    return body.text.isNotEmpty ? body.text : body.html.replaceAll(RegExp(r'<[^>]*>'), ' ').replaceAll('&nbsp;', ' ').replaceAll(RegExp(r'\s+'), ' ').trim();
  }

  Future<void> _parse(SharedMsg m, int generation) async {
    if (!_isInsurance(m.box) && !_isPaymentBox(m.box) && _norm(m.box) != 'leads') return;
    try {
      // This endpoint returns pairs, unlike the object responses handled by SharedApi.op.
      final result = await _raw.post('/emails/shared/api', {
        'op': 'mailboxDetails', ...m.ref, 'text': _messageText.ifEmpty(m.summary),
      }, timeout: const Duration(seconds: 90));
      if (!mounted || generation != _generation || result is! List) return;
      setState(() => _fields = m.parsed = {
        for (final pair in result)
          if (pair is List && pair.length == 2) str(pair[0]): str(pair[1]),
      });
    } on ApiException catch (e) {
      if (mounted && generation == _generation) setState(() => _note = [_note, e.message].where((x) => x.isNotEmpty).join(' · '));
    }
  }

  String _note = '';
  bool _finding = false;
  String _term = '';
  final _find = TextEditingController();

  @override
  void dispose() {
    widget.list._updateReader=null;
    _find.dispose();
    super.dispose();
  }

  List<SharedMsg> get _msgs => widget.list._msgs;
  Api get _raw => widget.list.widget.api;

  bool _hasTag(SharedMsg m, String key) => m.tags.any((id) => widget.list.metaOf(m).tag(id)?.key == key);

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
    widget.list._updateReader=(){if(mounted)setState((){});};
    final m = _msgs[i];
    final generation = ++_generation;
    setState(() {
      _fields = m.parsed ?? {};
      _i = i;
      _m = m;
      _body = null;
      _note = '';
      _finding = false;
      _term = '';
      _find.clear();
    });
    widget.list.loadMeta(m).then((_) {
      if (mounted) setState(() {});
    });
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
    if (!mounted || generation != _generation) return;
    if (m.parsed == null) unawaited(_parse(m, generation));
    // Opening marks it read (in Zoho too), like the web; it stays in this list while the reader is open.
    if (m.unread && mounted) await widget.list.setRead(m, true, keep: true);
    if(mounted&&generation==_generation)setState(()=>_ready=generation);
  }

  Map<String, String> _attQuery(SharedMsg m) => {'accountId': m.accountId, 'address': m.address, 'id': m.id};

  Future<void> _tagSheet(SharedMsg m) async {
    await widget.list.tagSheet(context, [m]);
    if (mounted) setState(() {});
  }

  Future<void> _assignSheet(SharedMsg m) async {
    await widget.list.assignSheet(context, [m]);
    if (mounted) setState(() {});
  }

  int _ready=-1;
  bool _working=false;
  Future<void> _shopAction(SharedMsg m,String action)async{
    if(_working)return;
    setState(()=>_working=true);
    final list=widget.list;
    final r=m.receipt;
    final group=action=='order'||action=='tag'?_msgs.where((x)=>x.receipt.key==r.key).toList():<SharedMsg>[];
    try{
      if(action=='asana'){
        if(await createTask(context,_raw,m.subject,'From: ${m.from} · ${m.box}\n\n${_messageText.ifEmpty(m.summary)}')&&list.mounted)await list.setRead(m,false,keep:true);
      }else if(action=='tag'){
        await list.tagSheet(context,group);
      }else if(action=='correct'){
        final v=await editFields(context,'Correct order total',{'Amount':r.total.replaceAll(RegExp(r'[^0-9.]'),'')},detail:r.label);
        if(v==null||!mounted)return;
        final result=await list._api.op('correctTotal',{...m.ref,'key':r.key,'amount':v.first},timeout:const Duration(minutes:2));
        for(final x in list._pool.values.where((x)=>x.receipt.key==r.key)){x.j['manualTotal']=result['total'];}
      }else if(action=='parse'){
        final result=await list._api.op('parseReceipt',m.ref,timeout:const Duration(seconds:90));
        m.j['purchase']=result['purchase'];
      }else{
        final batch=action=='next'?[m]:group;
        if(action!='next'&&await editFields(context,'Verify order #${r.order}?',{},detail:'Replace status on ${batch.length} filtered messages.',action:'Verify')==null)return;
        if(!mounted)return;
        final status=_statusesFor(m.box)['verified'];
        if(status==null){notice(context,'Verified status is unavailable');return;}
        final err=await list.tagMany(batch,status.label,hex:status.hex);
        if(!mounted)return;
        if(err!=null){notice(context,err);return;}
        if(action=='next'&&_m==m)_advance(removed:false);
      }
    }on ApiException catch(e){if(mounted)notice(context,e.message);}
    finally{if(mounted)setState(()=>_working=false);}
  }

  Future<void> _setStatus(SharedMsg m, String key) async {
    final shop = _isShop(m.box), status = _statusesFor(m.box)[key];
    if (status == null || (shop && widget.list.hasStatus(m, key))) return;
    final error = shop && key == _shopDefault ? await widget.list.clearShopStatus(m) : await widget.list.tagMany([m], status.label, hex: status.hex);
    if (!mounted) return;
    setState(() {});
    if (error != null) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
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

  Future<void> _delete({bool close = false}) async {
    final m = _m;
    if (m == null) return;
    if (!await widget.list.trash(m) || !mounted) return;
    close ? Navigator.of(context).pop() : _advance(removed: true);
  }

  Future<void> _unread({bool close = false}) async {
    final m = _m;
    if (m == null) return;
    if (!await widget.list.setRead(m, false, keep: true) || !mounted) return;
    close ? Navigator.of(context).pop() : _advance(removed: false);
  }

  void _menu(String v) {
    switch (v) {
      case 'delete-close':
        _delete(close: true);
      case 'unread-close':
        _unread(close: true);
      case 'find':
        setState(() => _finding = true);
    }
  }

  Future<void> _moreFromSender() async {
    final m = _m;
    if (m == null) return;
    final picked = await showModalBottomSheet<SharedMsg>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      useSafeArea: true,
      builder: (_) => _SharedRelatedSheet(list: widget.list, item: m),
    );
    if (!mounted || picked == null) return;
    var index = _msgs.indexWhere((x) => x.key == picked.key);
    if (index < 0) {
      index = _i + 1;
      if (index > _msgs.length) index = _msgs.length;
      _msgs.insert(index, picked);
    }
    _show(index);
  }

  Future<void> _reply({bool residential = false}) async {
    final m = _m;
    if (m == null) return;
    var to = emailAddress(m.from) ?? m.from;
    final subject = RegExp(r'^\s*re:', caseSensitive: false).hasMatch(m.subject) ? m.subject : 'Re: ${m.subject}';
    final quoted = _messageText.trim();
    var text = '\n\n— On ${longTime(m.at)}, ${m.from} wrote:\n${quoted.length > 4000 ? quoted.substring(0, 4000) : quoted}';
    if (residential) {
      if (_preparing || _body == null) return;
      final generation = _generation;
      setState(() => _preparing = true);
      final draft = await guarded(context, () => widget.list._api.op('residential', {
        ...m.ref, 'sender': emailAddress(m.from) ?? '', 'text': quoted,
      }));
      if (!mounted) return;
      setState(() => _preparing = false);
      if (draft == null || generation != _generation || ModalRoute.of(context)?.isCurrent != true) return;
      to = str(draft['to']);
      text = str(draft['template']);
    }
    final sent = await Navigator.of(context).push<String>(MaterialPageRoute(
      fullscreenDialog: true,
      builder: (_) => _SharedCompose(
        api: widget.list._api,
        msg: m,
        account: widget.list._accountOf(m.accountId),
        to: to,
        subject: subject,
        quote: text,
      ),
    ));
    if (sent != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Reply sent from $sent.')));
  }

  @override
  Widget build(BuildContext context) {
    final m = _m;
    final cs = Theme.of(context).colorScheme;
    if (m == null) return const Scaffold();
    final meta = widget.list.metaOf(m);
    final event = Platform.isIOS && _body != null
        ? CalendarEventDraft.eventFromMessage(subject: m.subject, sender: m.from, body: _body!)
        : null;
    return Scaffold(
      appBar: AppBar(
        title: _finding
            ? TextField(
                controller: _find,
                autofocus: true,
                textInputAction: TextInputAction.search,
                decoration: const InputDecoration(hintText: 'Find in email', border: InputBorder.none),
                onSubmitted: (v) => setState(() => _term = v),
                onChanged: (v) {
                  if (v.trim().length >= 2 || v.isEmpty) setState(() => _term = v);
                },
              )
            : Text('${_i + 1} of ${_msgs.length}', style: const TextStyle(fontSize: 15)),
        actions: [
          if (_finding)
            IconButton(
              icon: const Icon(Icons.close),
              onPressed: () => setState(() {
                _finding = false;
                _term = '';
                _find.clear();
              }),
            )
          else ...[
            IconButton(tooltip: 'Tags', icon: const Icon(Icons.sell_outlined), onPressed: () => _tagSheet(m)),
            IconButton(tooltip: 'Assign', icon: const Icon(Icons.person_add_alt_outlined), onPressed: () => _assignSheet(m)),
            PopupMenuButton<String>(
              onSelected: _menu,
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'delete-close', child: ListTile(leading: Icon(Icons.delete_outline), title: Text('Delete & close'))),
                PopupMenuItem(value: 'unread-close', child: ListTile(leading: Icon(Icons.mark_email_unread_outlined), title: Text('Unread & close'))),
                PopupMenuDivider(),
                PopupMenuItem(value: 'find', child: ListTile(leading: Icon(Icons.search), title: Text('Find in email'))),
              ],
            ),
          ],
        ],
      ),
      body: GestureDetector(
        onHorizontalDragEnd: (d) {
          final v = d.primaryVelocity ?? 0;
          if (v < -300 && _i < _msgs.length - 1) _show(_i + 1);
          if (v > 300 && _i > 0) _show(_i - 1);
        },
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * 0.32),
            child: SingleChildScrollView(key: ValueKey(m.key), child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SingleChildScrollView(scrollDirection:Axis.horizontal,child:Row(children:[
                if(_isShop(m.box))TextButton(onPressed:_working?null:()=>_shopAction(m,'next'),child:const Text('Verify & next')),
                if(_isShop(m.box)&&m.receipt.order.isNotEmpty)...[
                  TextButton(onPressed:_working?null:()=>_shopAction(m,'order'),child:const Text('Verify order')),
                  TextButton(onPressed:_working?null:()=>_shopAction(m,'tag'),child:const Text('Tag order')),
                ],
                if(SessionScope.read(context).user?.can('asana')??false)TextButton(onPressed:_working||_ready!=_generation?null:()=>_shopAction(m,'asana'),child:const Text('Asana · Keep unread')),
                if(_isShop(m.box)||m.j['supportedReceipt']==true)...[
                  if(_isShop(m.box)&&(SessionScope.read(context).user?.owner??false))TextButton(onPressed:_working?null:()=>_shopAction(m,'correct'),child:const Text('Correct total')),
                  TextButton(onPressed:_working?null:()=>_shopAction(m,'parse'),child:const Text('Parse again')),
                ],
              ])),
              if(_working)const LinearProgressIndicator(),
              if(_isShop(m.box)||m.j['supportedReceipt']==true)Text(m.receipt.label),
              Text(m.subject, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(m.from, style: const TextStyle(fontWeight: FontWeight.w600)),
              Text('To ${m.to.isEmpty ? m.address : m.to} · ${longTime(m.at)}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Wrap(spacing: 4, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Tag(m.box, icon: Icons.inbox_outlined),
                  if (!_isInsurance(m.box)) ...widget.list.details(m),
                  for (final t in m.tags.map(meta.displayedTag)) TagPill(t),
                  if (m.assignees.isNotEmpty) Text('👤 ${widget.list.assigneeOf(m)}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: cs.onSurfaceVariant)),
                ]),
              ),
              if (_fields.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 5),
                  child: Wrap(spacing: 10, runSpacing: 4, children: [
                    for (final field in _fields.entries)
                      Text('${field.key} · ${field.value}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
                  ]),
                ),
              if (_note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(_note, style: TextStyle(fontSize: 12, color: cs.error))),
            ]),
          ))),
          const Divider(height: 1),
          if (_statusesFor(m.box).isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final e in _statusesFor(m.box).entries.where((e) => _showStatus(m, e.key)))
                    ChoiceChip(
                      label: Text(e.value.label),
                      selected: _isShop(m.box) ? widget.list.hasStatus(m, e.key) : _hasTag(m, e.key),
                      onSelected: (_) => _setStatus(m, e.key),
                    ),
                ],
              ),
            ),
          if (event != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  icon: const Icon(Icons.event_available_outlined),
                  label: const Text('Add event to Apple Calendar'),
                  onPressed: () => AppleCalendar.create(context, event),
                ),
              ),
            ),
          Expanded(child: _body == null ? const Center(child: CircularProgressIndicator()) : EmailBodyView(key: ValueKey(m.key), body: _body!, find: _term)),
          // Attachments (PDFs and images preview in the app), streamed through AadOS like regular email attachments.
          AttachmentStrip.custom(
            emailKey: m.key,
            load: () async {
              final r = mapOf(await _raw.get('/emails/shared/attachment', query: _attQuery(m), timeout: const Duration(seconds: 60)));
              return maps(r['attachments']);
            },
            uri: (a) => _raw.uri('/emails/shared/attachment', {..._attQuery(m), 'att': str(a['id']), 'name': str(a['name'])}),
            headers: {if (_raw.token != null) 'authorization': 'Bearer ${_raw.token}'},
          ),
        ]),
      ),
      // Same bar as the Emails reader: Delete · Unread · Reply · Sender.
      bottomNavigationBar: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceAround,
            children: [
              MailBarButton(icon: Icons.delete_outline, label: 'Delete', color: AppColors.danger, onTap: _delete),
              MailBarButton(icon: Icons.mark_email_unread_outlined, label: 'Unread', onTap: _unread),
              MailBarButton(icon: Icons.reply, label: 'Reply', onTap: () => _reply()),
              if (_body != null && const {'leads', 'invoice'}.contains(_norm(m.box)) &&
                  widget.list._accountOf(m.accountId).toLowerCase().endsWith('@intlord.com'))
                MailBarButton(icon: Icons.home_outlined, label: _preparing ? 'Loading…' : 'Residential', onTap: () => _reply(residential: true)),
              MailBarButton(icon: Icons.person_search_outlined, label: 'Sender', onTap: _moreFromSender),
            ],
          ),
        ),
      ),
    );
  }
}

class _SharedRelatedSheet extends StatefulWidget {
  const _SharedRelatedSheet({required this.list, required this.item});
  final SharedListScreenState list;
  final SharedMsg item;

  @override
  State<_SharedRelatedSheet> createState() => _SharedRelatedSheetState();
}

class _SharedRelatedSheetState extends State<_SharedRelatedSheet> {
  bool _domain = false, _loading = true, _busy = false;
  String _error = '';
  List<SharedMsg> _all = [];

  String _sender(String value) => (emailAddress(value) ?? value).trim().toLowerCase();
  String _senderDomain(String value) => _sender(value).split('@').last;
  List<SharedMsg> get _shown => _all.where((m) => _domain ? _senderDomain(m.from) == _senderDomain(widget.item.from) : _sender(m.from) == _sender(widget.item.from)).toList();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final found = <SharedMsg>[], seen = <String>{};
      num? start = 0;
      for (var page = 0; page < 5 && start != null; page++) {
        final r = await widget.list._api.op('list', {'accountId': widget.item.accountId, 'address': widget.item.address, 'unreadOnly': false, 'start': start, 'limit': 200});
        for (final raw in maps(r['messages'])) {
          final m = widget.list._take({...raw, 'accountId': widget.item.accountId, 'address': widget.item.address, 'box': widget.item.box});
          if (seen.add(m.key)) found.add(m);
        }
        start = r['next'] is num ? r['next'] as num : null;
      }
      if (mounted) setState(() => _all = found);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _read(SharedMsg m) async {
    setState(() => _busy = true);
    await widget.list.setRead(m, m.unread, keep: true);
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _delete(SharedMsg m) async {
    setState(() => _busy = true);
    try {
      await widget.list._api.op('trash', m.ref);
      widget.list.setState(() {
        widget.list._msgs.remove(m);
        widget.list._unread.remove(m);
        widget.list._allMsgs.remove(m);
        if (m.unread) widget.list._bump(m, -1);
      });
      widget.list._changed();
      if (mounted) setState(() => _all.removeWhere((x) => x.key == m.key));
    } on ApiException catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final rows = _shown, who = _domain ? '@${_senderDomain(widget.item.from)}' : _sender(widget.item.from);
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: 0.72,
      minChildSize: 0.4,
      maxChildSize: 0.95,
      builder: (context, scroll) => Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 8, 8),
          child: Row(children: [
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text('More from ${_domain ? 'domain' : 'sender'}', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)), Text('$who · ${rows.length} email${rows.length == 1 ? '' : 's'}', style: Theme.of(context).textTheme.bodySmall)])),
            SegmentedButton<bool>(
              segments: const [ButtonSegment(value: false, label: Text('Sender')), ButtonSegment(value: true, label: Text('Domain'))],
              selected: {_domain},
              showSelectedIcon: false,
              onSelectionChanged: (v) => setState(() => _domain = v.first),
            ),
          ]),
        ),
        const Divider(height: 1),
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : _error.isNotEmpty
                  ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(_error, textAlign: TextAlign.center)))
                  : rows.isEmpty
                      ? const Center(child: Text('No other messages.'))
                      : ListView.separated(
                          controller: scroll,
                          itemCount: rows.length,
                          separatorBuilder: (_, _) => const Divider(height: 1, indent: 16),
                          itemBuilder: (_, i) {
                            final m = rows[i];
                            return ListTile(
                              enabled: !_busy,
                              leading: IconButton(tooltip: m.unread ? 'Mark read' : 'Mark unread', icon: Icon(m.unread ? Icons.mark_email_read_outlined : Icons.mark_email_unread_outlined), onPressed: _busy ? null : () => _read(m)),
                              title: Text(m.subject.isEmpty ? '(no subject)' : m.subject, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontWeight: m.unread ? FontWeight.w800 : FontWeight.w500)),
                              subtitle: Text('${shortTime(m.at)} · ${m.summary}', maxLines: 2, overflow: TextOverflow.ellipsis),
                              trailing: IconButton(tooltip: 'Delete', icon: const Icon(Icons.delete_outline, color: Colors.red), onPressed: _busy ? null : () => _delete(m)),
                              onTap: () => Navigator.pop(context, m),
                            );
                          },
                        ),
        ),
      ]),
    );
  }
}

class _SharedCompose extends StatefulWidget {
  const _SharedCompose({required this.api, required this.msg, required this.account, required this.to, required this.subject, required this.quote});
  final SharedApi api;
  final SharedMsg msg;
  final String account, to, subject, quote;
  @override
  State<_SharedCompose> createState() => _SharedComposeState();
}

class _SharedComposeState extends State<_SharedCompose> {
  late final _to = TextEditingController(text: widget.to);
  late final _subject = TextEditingController(text: widget.subject);
  late final _text = TextEditingController(text: widget.quote);
  bool _busy = false;
  /// From: the email's own shared mailbox (default) or the member's own Zoho address.
  late String _from = widget.msg.address;
  List<String> get _fromChoices {
    final box = widget.msg.address, me = widget.account;
    return [box, if (me.isNotEmpty && me.toLowerCase() != box.toLowerCase()) me];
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
    final m = widget.msg;
    final r = await guarded(context, () => widget.api.op('send', {'accountId': m.accountId, 'address': m.address, 'from': _from, 'to': _to.text, 'subject': _subject.text, 'text': _text.text}, timeout: const Duration(seconds: 90)));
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
              for (final a in _fromChoices) DropdownMenuItem(value: a, child: Text(a == widget.msg.address ? '${widget.msg.box} <$a>' : '$a (you)', overflow: TextOverflow.ellipsis)),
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
