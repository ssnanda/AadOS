import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:webview_flutter/webview_flutter.dart';

/// Always-editable Asana description with an Asana-style formatting bar. Changes are debounced in JavaScript and
/// serialized here so a slower save can never overwrite a newer edit.
class AsanaRichTextEditor extends StatefulWidget {
  const AsanaRichTextEditor({super.key, required this.html, required this.text, required this.onSave});
  final String html, text;
  final Future<void> Function(String html, String text) onSave;

  @override
  State<AsanaRichTextEditor> createState() => _AsanaRichTextEditorState();
}

class _AsanaRichTextEditorState extends State<AsanaRichTextEditor> {
  late final WebViewController _web;
  Map<String, String>? _pending;
  bool _saving = false;
  double _height = 420;

  static String _esc(String s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  String _doc() {
    final content = widget.html.trim().isNotEmpty ? widget.html : _esc(widget.text).replaceAll('\n', '<br>');
    return '''<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<style>*{box-sizing:border-box}html,body{margin:0;background:#fff;color:#29344c;font:15px/1.45 -apple-system,Roboto,sans-serif}.bar{position:sticky;top:0;z-index:2;display:flex;gap:3px;align-items:center;overflow-x:auto;padding:6px;border-bottom:1px solid #d9dfeb;background:#f8f9fc}.bar button,.bar select{flex:none;border:0;border-radius:5px;background:transparent;padding:7px 9px;font:600 13px -apple-system;color:#43516c}.bar button:active{background:#e6edff}.status{flex:none;padding:0 7px;color:#1e7a47;font-size:12px;font-weight:700}.edit{min-height:330px;padding:12px;outline:0}.edit p,.edit div{margin:5px 0}.edit table{border-collapse:collapse;margin:7px 0}.edit td,.edit th{border:1px solid #cfd6e3;padding:5px 8px;min-width:70px;text-align:left}.edit th{background:#f2f4f9}.edit ul,.edit ol{padding-left:24px}a{color:#3157de}</style></head><body>
<div class="bar"><select onchange="cmd('formatBlock',this.value)"><option value="p">Normal</option><option value="h1">H1</option><option value="h2">H2</option><option value="h3">H3</option></select><button onclick="cmd('bold')"><b>B</b></button><button onclick="cmd('italic')"><i>I</i></button><button onclick="cmd('underline')"><u>U</u></button><button onclick="cmd('strikeThrough')"><s>S</s></button><button onclick="cmd('insertUnorderedList')">☷</button><button onclick="cmd('insertOrderedList')">1.</button><button onclick="link()">🔗</button><button onclick="table()">▦</button><button onclick="cmd('formatBlock','pre')">&lt;/&gt;</button><button onclick="cmd('undo')">↶</button><button onclick="cmd('redo')">↷</button><span id="status" class="status"></span></div>
<div id="edit" class="edit" contenteditable="true">$content</div><script>
const e=document.getElementById('edit'),status=document.getElementById('status');let timer;function cmd(n,v){e.focus();document.execCommand(n,false,v);changed()}function changed(){status.textContent='Saving…';clearTimeout(timer);timer=setTimeout(save,700)}function save(){AadOSSave.postMessage(JSON.stringify({html:e.innerHTML,text:e.innerText}))}function link(){const u=prompt('Link URL','https://');if(u&&/^https?:\\/\\//i.test(u))cmd('createLink',u)}function table(){let h='<table><tbody>';for(let r=0;r<3;r++){h+='<tr>';for(let c=0;c<3;c++)h+=(r?'td':'th')==='th'?'<th>&nbsp;</th>':'<td>&nbsp;</td>';h+='</tr>'}cmd('insertHTML',h+'</tbody></table><p><br></p>')}e.addEventListener('input',changed);e.addEventListener('blur',save);new ResizeObserver(()=>AadOSHeight.postMessage(String(document.documentElement.scrollHeight))).observe(document.body);
</script></body></html>''';
  }

  Future<void> _queue(JavaScriptMessage message) async {
    final raw = jsonDecode(message.message) as Map<String, dynamic>;
    _pending = {'html': raw['html']?.toString() ?? '', 'text': raw['text']?.toString() ?? ''};
    if (_saving) return;
    _saving = true;
    while (_pending != null) {
      final next = _pending!;
      _pending = null;
      try {
        await widget.onSave(next['html']!, next['text']!);
        if (mounted) await _web.runJavaScript("document.getElementById('status').textContent='Saved'");
      } catch (e) {
        if (mounted) await _web.runJavaScript("document.getElementById('status').textContent='Save failed'");
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Description was not saved: $e')));
      }
    }
    _saving = false;
  }

  @override
  void initState() {
    super.initState();
    _web = WebViewController()
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(Colors.white)
      ..addJavaScriptChannel('AadOSSave', onMessageReceived: _queue)
      ..addJavaScriptChannel('AadOSHeight', onMessageReceived: (m) { final h = double.tryParse(m.message); if (h != null && mounted) setState(() => _height = h.clamp(260, 700)); })
      ..loadHtmlString(_doc());
  }

  @override
  Widget build(BuildContext context) => SizedBox(height: _height, child: ClipRRect(borderRadius: BorderRadius.circular(8), child: WebViewWidget(controller: _web)));
}
