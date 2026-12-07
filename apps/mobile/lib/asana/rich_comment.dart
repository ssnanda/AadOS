import 'package:flutter/material.dart';

/// An Asana comment from its rich text (`html`, already whitelisted by the server's safeRichText), so tables show as
/// tables (e.g. work-hours sheets) instead of one cell per line. Falls back to the plain [text].
class RichComment extends StatelessWidget {
  const RichComment({super.key, required this.html, required this.text});
  final String html, text;

  static String _plain(String s) => s
      .replaceAll(RegExp(r'<(br|hr)\s*/?>', caseSensitive: false), '\n')
      .replaceAll(RegExp(r'</(p|div|li|h[1-3]|blockquote|pre|ol|ul)>', caseSensitive: false), '\n')
      .replaceAll(RegExp(r'<li>', caseSensitive: false), '• ')
      .replaceAll(RegExp(r'<[^>]+>'), '')
      .replaceAll('&nbsp;', ' ')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&amp;', '&');

  static List<List<String>> _rows(String table) => [
        for (final tr in RegExp(r'<tr>([\s\S]*?)</tr>', caseSensitive: false).allMatches(table))
          [for (final td in RegExp(r'<t[dh]>([\s\S]*?)</t[dh]>', caseSensitive: false).allMatches(tr[1]!)) _plain(td[1]!).trim()],
      ].where((r) => r.isNotEmpty).toList();

  @override
  Widget build(BuildContext context) {
    if (html.trim().isEmpty) return SelectableText(text);
    final cs = Theme.of(context).colorScheme;
    final parts = <Widget>[];
    var at = 0;
    void addText(String s) {
      final t = _plain(s).replaceAll(RegExp(r'[ \t]+\n'), '\n').replaceAll(RegExp(r'\n{3,}'), '\n\n').trim();
      if (t.isNotEmpty) parts.add(SelectableText(t));
    }

    for (final m in RegExp(r'<table>([\s\S]*?)</table>', caseSensitive: false).allMatches(html)) {
      addText(html.substring(at, m.start));
      at = m.end;
      final rows = _rows(m[1]!);
      if (rows.isEmpty) continue;
      final cols = rows.map((r) => r.length).reduce((a, b) => a > b ? a : b);
      parts.add(Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Table(
            defaultColumnWidth: const IntrinsicColumnWidth(),
            border: TableBorder.all(color: cs.outlineVariant),
            children: [
              for (var i = 0; i < rows.length; i++)
                TableRow(
                  decoration: i == 0 ? BoxDecoration(color: cs.surfaceContainerHighest) : null,
                  children: [
                    for (var c = 0; c < cols; c++)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                        child: Text(c < rows[i].length ? rows[i][c] : '', style: TextStyle(fontSize: 13, fontWeight: i == 0 ? FontWeight.w700 : null)),
                      ),
                  ],
                ),
            ],
          ),
        ),
      ));
    }
    addText(html.substring(at));
    if (parts.isEmpty) return SelectableText(text);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: parts);
  }
}
