import 'package:flutter/material.dart';

Future<Map<String, String>?> mailFilters(
  BuildContext context,
  Map<String, String> current, {
  bool shared = false,
  List<String> categories = const [],
  Map<String, String> views = const {},
}) {
  final values = {...current};
  return showDialog<Map<String, String>>(
    context: context,
    builder: (context) => StatefulBuilder(builder: (context, update) {
      Widget choice(String key, String label, Map<String, String> options) {
        final selected = values[key] ?? '';
        return DropdownButtonFormField<String>(
          initialValue: selected,
          isExpanded: true,
          decoration: InputDecoration(labelText: label),
          items: [
            for (final item in {'': 'Any', if (selected.isNotEmpty) selected: selected, ...options}.entries)
              DropdownMenuItem(value: item.key, child: Text(item.value, overflow: TextOverflow.ellipsis)),
          ],
          onChanged: (v) => values[key] = v ?? '',
        );
      }

      void apply() {
        values.removeWhere((key, value) => value.isEmpty);
        Navigator.pop(context, values);
      }

      return AlertDialog(
        title: const Text('Mail filters'),
        content: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
          for (final field in {'sender': 'Sender', if (!shared) ...{'subject': 'Subject', 'body': 'Body', 'mailbox': 'Mailbox / To'}}.entries)
            TextFormField(
              initialValue: values[field.key],
              decoration: InputDecoration(labelText: field.value),
              onChanged: (v) => values[field.key] = v.trim(),
            ),
          if (shared)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: const Text('Attachments only'),
              value: values['attachments'] == 'true',
              onChanged: (v) => update(() => values['attachments'] = v == true ? 'true' : ''),
            )
          else ...[
            choice('read', 'Status', {'read': 'Read', 'unread': 'Unread'}),
            choice('category', 'Category', {for (final c in categories) c: c}),
            choice('pipeline', 'View', views),
          ],
          for (final key in ['from', 'to'])
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text('${key == 'from' ? 'From' : 'To'}   ${values[key] ?? ''}'),
              trailing: IconButton(icon: const Icon(Icons.clear), onPressed: () => update(() => values.remove(key))),
              onTap: () async {
                final day = await showDatePicker(
                  context: context, firstDate: DateTime(1900), lastDate: DateTime(2200),
                  initialDate: DateTime.tryParse(values[key] ?? '') ?? DateTime.now(),
                );
                if (day != null && context.mounted) update(() => values[key] = day.toIso8601String().substring(0, 10));
              },
            ),
        ])),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, <String, String>{}), child: const Text('Clear')),
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          FilledButton(onPressed: (values['from'] ?? '').compareTo(values['to'] ?? '9999') > 0 ? null : apply, child: const Text('Apply')),
        ],
      );
    }),
  );
}
