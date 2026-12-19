import 'dart:convert';
import '../core/ui.dart';

/// Mirrors emails/shared/receipts.ts. The server verifies the scope again before saving.
class Receipt {
  Receipt(Map<String, dynamic> mail) {
    final purchase = mapOf(mail['purchase']);
    final sender = str(mail['from']), subject = str(mail['subject']);
    final domain =
        RegExp(r'@([\w.-]+)').firstMatch(sender)?[1]?.toLowerCase() ?? '';
    final brand = RegExp(
      r'(?:^|\.)(lowes|homedepot|flooranddecor)\.com$',
    ).firstMatch(domain)?[1];
    vendor =
        const {
          'lowes': "Lowe's",
          'homedepot': 'Home Depot',
          'flooranddecor': 'Floor & Decor',
        }[brand] ??
        str(purchase['vendor']);
    if (vendor.isEmpty) vendor = sender.isEmpty ? '—' : sender;
    final text = '$subject ${str(mail['summary'])}'.replaceAllMapped(
      RegExp(r'([a-z\d])(?=(?:Order|ORDER)\b)'),
      (m) => '${m[1]} ',
    );
    final explicit = RegExp(
      r'\border(?:\s+(?:number|no\.?|id))?\s*[!:(#-]*\s*#?([a-z0-9-]{5,})\b',
      caseSensitive: false,
    ).allMatches(text).where((m) => RegExp(r'\d{4}').hasMatch(m[1]!)).firstOrNull;
    final named = RegExp(
      brand == null
          ? r'\b(?:order|pick\s*up)\b'
          : r'\b(?:order|pick\s*up|receipt|track|items?)\b',
      caseSensitive: false,
    ).hasMatch(subject);
    final pickup = named
        ? RegExp(r'#\s*([a-z0-9-]*\d{5,})\b', caseSensitive: false).firstMatch(
            subject.replaceAll(
              RegExp(r'\bP\.?O\.?\s*#\s*\S+', caseSensitive: false),
              ' ',
            ),
          )
        : null;
    order = (explicit?[1] ?? pickup?[1] ?? str(purchase['order']))
        .toUpperCase();
    final scope = [mail['accountId'], mail['address']];
    key = order.isEmpty
        ? jsonEncode([...scope, 'message', mail['id']])
        : '${jsonEncode([...scope, brand ?? (domain.isEmpty ? vendor : domain)])}:$order';
    property = [
      str(purchase['propertyAddress']),
      str(purchase['po']),
    ].where((s) => s.isNotEmpty).join(' ');
    total = str(mail['manualTotal']);
    if (total.isEmpty && RegExp('[1-9]').hasMatch(str(purchase['total'])))
      total = str(purchase['total']);
  }
  late String key, order, vendor, total, property;
  double? get amount =>
      double.tryParse(total.replaceAll(RegExp(r'[$,\s]'), ''));
  String get label => [
    vendor,
    if (order.isNotEmpty) '#$order',
    if (total.isNotEmpty) total,
    if (property.isNotEmpty) property,
  ].join(' · ');
}
