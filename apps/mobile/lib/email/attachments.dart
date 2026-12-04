import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

import 'mail_api.dart';

/// Attachments under an email body (like the web viewer): tap to preview PDFs and images, long-press or the
/// menu for Save to Documents. Files are streamed through AadOS; nothing is stored on the phone.
class AttachmentStrip extends StatefulWidget {
  /// A regular email's attachments (Gmail/Zoho), with Save to Documents.
  AttachmentStrip({super.key, required MailApi mail, required String emailKey})
      : emailKey = emailKey,
        load = (() => mail.attachments(emailKey)),
        uri = ((a) => mail.attachmentUri(emailKey, '${a['id']}', '${a['name']}')),
        headers = mail.authHeaders,
        save = ((a) => mail.saveAttachment(emailKey, '${a['id']}', '${a['name']}'));

  /// Any other list (Shared mailboxes): [load] lists, [uri] streams one file; no Save when [save] is null.
  const AttachmentStrip.custom({super.key, required this.emailKey, required this.load, required this.uri, required this.headers, this.save});

  final String emailKey; // reloads when it changes
  final Future<List<Map<String, dynamic>>> Function() load;
  final Uri Function(Map<String, dynamic>) uri;
  final Map<String, String> headers;
  final Future<String> Function(Map<String, dynamic>)? save;
  @override
  State<AttachmentStrip> createState() => _AttachmentStripState();
}

class _AttachmentStripState extends State<AttachmentStrip> {
  late Future<List<Map<String, dynamic>>> _list = widget.load();

  @override
  void didUpdateWidget(AttachmentStrip old) {
    super.didUpdateWidget(old);
    if (old.emailKey != widget.emailKey) _list = widget.load();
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
      final msg = await widget.save!(a);
      messenger.showSnackBar(SnackBar(content: Text(msg)));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text('Could not save: $e')));
    }
  }

  void _preview(Map<String, dynamic> a) => Navigator.of(context).push(MaterialPageRoute(
        builder: (_) => _AttachmentPreview(title: '${a['name']}', uri: widget.uri(a), headers: widget.headers, onSave: widget.save == null ? null : () => _save(a)),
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
                  // An empty id: the server knows the file's name but cannot download it (some Zoho shared mail).
                  final a = list[i], named = '${a['id'] ?? ''}'.isEmpty, can = !named && _previewable(a), size = (a['size'] as num?) ?? 0;
                  return InputChip(
                    avatar: Icon(_ext('${a['name']}') == 'pdf' ? Icons.picture_as_pdf_outlined : can ? Icons.image_outlined : Icons.attach_file, size: 18),
                    label: Text(size > 0 ? '${a['name']} · ${_size(size)}' : '${a['name']}', overflow: TextOverflow.ellipsis),
                    tooltip: named ? 'Download unavailable' : can ? 'Preview' : (widget.save != null ? 'Save to Documents' : 'Preview not available'),
                    onPressed: named ? null : can ? () => _preview(a) : (widget.save != null ? () => _save(a) : null),
                    deleteIcon: widget.save == null ? null : const Icon(Icons.drive_folder_upload_outlined, size: 18),
                    onDeleted: widget.save == null ? null : () => _save(a), // the trailing icon = Save to Documents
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
  const _AttachmentPreview({required this.title, required this.uri, required this.headers, this.onSave});
  final String title;
  final Uri uri;
  final Map<String, String> headers;
  final VoidCallback? onSave;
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
          actions: [if (widget.onSave != null) IconButton(tooltip: 'Save to Documents', icon: const Icon(Icons.drive_folder_upload_outlined), onPressed: widget.onSave)],
        ),
        body: WebViewWidget(controller: _web),
      );
}
