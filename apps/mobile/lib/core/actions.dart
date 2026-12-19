import 'package:flutter/material.dart';
import 'api.dart';

Future<List<String>?> editFields(
  BuildContext context,
  String title,
  Map<String, String> fields, {
  String action = 'Save',
  String detail = '',
}) {
  final values = fields.values.toList();
  return showDialog<List<String>>(
    context: context,
    builder: (d) => AlertDialog(
      title: Text(title),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (detail.isNotEmpty) Text(detail),
            for (final (i, label) in fields.keys.indexed)
              TextFormField(
                initialValue: values[i],
                decoration: InputDecoration(labelText: label),
                maxLines: label == 'Notes' || label == 'Reply' ? 5 : 1,
                onChanged: (s) => values[i] = s.trim(),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(d),
          child: const Text('Cancel'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(d, values),
          child: Text(action),
        ),
      ],
    ),
  );
}

void notice(BuildContext context, String text) {
  if (context.mounted)
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
}

Future<bool> createTask(
  BuildContext context,
  Api api,
  String name,
  String notes, {
  String parent = '',
  String day = '',
}) async {
  final v = await editFields(
    context,
    parent.isEmpty ? 'Asana task' : 'Add subtask',
    {'Title': name, 'Notes': notes, 'Due (YYYY-MM-DD)': day},
    action: 'Create',
  );
  if (v == null || !context.mounted) return false;
  if (v.last.isNotEmpty &&
      DateTime.tryParse(v.last)?.toIso8601String().split('T').first != v.last) {
    notice(context, 'Use YYYY-MM-DD');
    return false;
  }
  try {
    await api.post('/asana/api', {
      'op': 'create',
      'name': v.first,
      'notes': v[1],
      'day': v.last,
      'parent': parent,
    });
    if (context.mounted) notice(context, 'Asana task created');
    return true;
  } on ApiException catch (e) {
    if (context.mounted) notice(context, e.message);
    return false;
  }
}
