import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'mail_api.dart';

/// Attachments under an email body (like the web viewer): tap to preview PDFs and images, long-press or the
/// menu for Save to Documents. Files are streamed through AadOS; nothing is stored on the phone.
class AttachmentStrip extends StatefulWidget {
  const AttachmentStrip({super.key, required this.mail, required this.emailKey});
  final MailApi mail;
  final String emailKey;
  @override
  State<AttachmentStrip> createState() => _AttachmentStripState();
}

class _AttachmentStripState extends State<AttachmentStrip> {
  late Future<List<Map<String, dynamic>>> _list = widget.mail.attachments(widget.emailKey);

  @override
  void didUpdateWidget(AttachmentStrip old) {
    super.didUpdateWidget(old);
    if (old.emailKey != widget.emailKey) _list = widget.mail.attachments(widget.emailKey);
  }

  static String _ext(String name) => RegExp(r'\.([a-z0-9]{1,5})$', caseSensitive: false).firstMatch(name)?.group(1)?.toLowerCase() ?? '';
  static bool _previewable(Map<String, dynamic> a) {
    final mime = '${a['mime']}'.toLowerCase(), ext = _ext('${a['name']}');
    return mime.contains('pdf') || RegExp(r'^image/(png|jpe?g)').hasMatch(mime) || ['pdf', 'png', 'jpg', 'jpeg'].contains(ext);
  }
  static String _size(num b) => b < 1048576 ? '${(b / 1024).ceil().clamp(1, 1 << 30)} KB' : '${(b / 1048576).toStringAsFixed(1)} MB';

  Future<void> _save(Map<String, dynamic> a) async {
    final messenger = ScaffoldMessenger.of(context);
    messenger.showSnackBar(SnackBar(content: Text('Saving ${a['name']}…'), duration: const Duration(seconds: 1)));
    try {
      final msg = await widget.mail.saveAttachment(widget.emailKey, '${a['id']}', '${a['name']}');
      messenger.showSnackBar(SnackBar(content: Text(msg)));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('Could not save: $e')));
    }
  }

  void _preview(Map<String, dynamic> a) => Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => _AttachmentPreview(title: '${a['name']}', uri: widget.mail.attachmentUri(widget.emailKey, '${a['id']}', '${a['name']}'), headers: widget.mail.authHeaders, onSave: () => _save(a)),
      ));

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return FutureBuilder<List<Map<String, dynamic>>>(
      future: _list,
      builder: (context, s) {
        final list = s.data ?? const [];
        if (list.isEmpty) return const SizedBox.shrink();
        return Container(
          decoration: BoxDecoration(border: Border(top: BorderSide(color: cs.outlineVariant))),
          padding: const EdgeInsets.fromLTRB(12, 6, 12, 8),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('${list.length} attachment${list.length == 1 ? '' : 's'}', style: TextStyle(fontSize: 12, color: cs.onSurfaceVariant)),
            const SizedBox(height: 4),
            SizedBox(
              height: 40,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: list.length,
                separatorBuilder: (_, _) => const SizedBox(width: 6),
                itemBuilder: (_, i) {
                  final a = list[i], can = _previewable(a);
                  return InputChip(
                    avatar: Icon(_ext('${a['name']}') == 'pdf' ? Icons.picture_as_pdf_outlined : can ? Icons.image_outlined : Icons.attach_file, size: 18),
                    label: Text('${a['name']} · ${_size((a['size'] as num?) ?? 0)}', overflow: TextOverflow.ellipsis),
                    tooltip: can ? 'Preview' : 'Save to Documents',
                    onPressed: () => can ? _preview(a) : _save(a),
                    deleteIcon: const Icon(Icons.drive_folder_upload_outlined, size: 18),
                    onDeleted: () => _save(a), // the trailing icon = Save to Documents
                  );
                },
              ),
            ),
          ]),
        );
      },
    );
  }
}

class _AttachmentPreview extends StatefulWidget {
  const _AttachmentPreview({required this.title, required this.uri, required this.headers, required this.onSave});
  final String title;
  final Uri uri;
  final Map<String, String> headers;
  final VoidCallback onSave;
  @override
  State<_AttachmentPreview> createState() => _AttachmentPreviewState();
}

class _AttachmentPreviewState extends State<_AttachmentPreview> {
  late final WebViewController _web = WebViewController()
    ..setJavaScriptMode(JavaScriptMode.disabled)
    ..loadRequest(widget.uri, headers: widget.headers);

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(
          title: Text(widget.title, overflow: TextOverflow.ellipsis),
          actions: [IconButton(tooltip: 'Save to Documents', icon: const Icon(Icons.drive_folder_upload_outlined), onPressed: widget.onSave)],
        ),
        body: WebViewWidget(controller: _web),
      );
}
