import { keyAllowed } from '$lib/server/scope';
import { json } from '@sveltejs/kit';
import { createRule, details, prepare, prepareResidential, quotedHtml, related, residentialBulk, removeRule, rules, send, thread, threadBody } from '$lib/server/mail-tools';
import { rateLimited } from '$lib/server/ai/service';
import type { Mode } from '$lib/server/compose';

const MODES: Mode[] = ['reply', 'replyAll', 'forward'];
// Owner-only (session enforced in hooks). Sending happens only on an explicit "send" request from the compose form.
export const POST = async ({ request, locals }) => {
  const b = await request.json().catch(() => null);
  if (!b || typeof b !== 'object') return json({ error: 'Invalid request.' }, { status: 400 });
  const key = String(b.key || '').slice(0, 300), op = String(b.op || '');
  if (key && !keyAllowed(locals.user, key)) return json({ error: 'Email not found.' }, { status: 404 });
  try {
    switch (op) {
      case 'details': { const d = await details(key); const { headers: _h, text: _t, ...rest } = d; return json(rest); }
      case 'prepare': return json(await prepare(key, MODES.includes(b.mode) ? b.mode : 'reply'));
      case 'quoted': return json({ html: await quotedHtml(key, MODES.includes(b.mode) ? b.mode : 'reply') });
      case 'prepareResidential': return json(await prepareResidential(key));
      case 'residentialBulk': {
        // Bulk residential reply (Leads tab). `send: true` only after the owner confirmed the previewed list.
        const keys = Array.isArray(b.keys) ? [...new Set(b.keys.map((k: unknown) => String(k).slice(0, 300)))].slice(0, 50) as string[] : [];
        if (!keys.length) return json({ error: 'Select at least one email.' }, { status: 400 });
        if (keys.some((k) => !keyAllowed(locals.user, k))) return json({ error: 'Email not found.' }, { status: 404 });
        if (b.send === true && rateLimited('send-bulk', 3)) return json({ error: 'Too many bulk sends in a minute.' }, { status: 429 });
        return json(await residentialBulk(keys, b.send === true));
      }
      case 'send': {
        if (rateLimited('send', 20)) return json({ error: 'Too many messages in a minute.' }, { status: 429 });
        const mode: Mode = MODES.includes(b.mode) ? b.mode : 'reply';
        // Picked files arrive base64 in the JSON (BODY_SIZE_LIMIT is 27M): at most 10 files, 18 MB in all.
        const files = (Array.isArray(b.files) ? b.files : []).slice(0, 10).map((f: { name?: unknown; mime?: unknown; data?: unknown }) => ({
          filename: String(f?.name || 'attachment').replace(/[\\/\r\n]/g, '_').slice(0, 200), mime: String(f?.mime || 'application/octet-stream').slice(0, 100), data: new Uint8Array(Buffer.from(String(f?.data || ''), 'base64'))
        })).filter((f: { data: Uint8Array }) => f.data.length);
        if (files.reduce((n: number, f: { data: Uint8Array }) => n + f.data.length, 0) > 18 * 1024 * 1024) return json({ error: 'Attachments are over 18 MB in all.' }, { status: 400 });
        return json(await send(key, { mode, to: String(b.to || '').slice(0, 2000), cc: String(b.cc || '').slice(0, 2000), bcc: String(b.bcc || '').slice(0, 2000), subject: String(b.subject || '').slice(0, 500), text: String(b.text || '').slice(0, 100_000), attachments: b.attachments === true, residential: b.residential === true, quote: b.quote === true, signature: String(b.signature || '').slice(0, 320), files }));
      }
      case 'thread': return json(await thread(key));
      case 'threadBody': return json(await threadBody(key, String(b.folderId || '').slice(0, 20), String(b.messageId || '').slice(0, 20)));
      case 'related': return json(await related(key, b.scope === 'domain' ? 'domain' : 'sender', b.sameSubject === true));
      case 'rules': return json(await rules(String(b.accountId || '')));
      case 'createRule': return json({ filter: await createRule(String(b.accountId || ''), { field: b.field === 'subject' ? 'subject' : 'from', text: String(b.text || ''), labelId: String(b.labelId || ''), markRead: b.markRead === true, archive: b.archive === true }) });
      case 'deleteRule': await removeRule(String(b.accountId || ''), String(b.id || '')); return json({ ok: true });
      default: return json({ error: 'Unknown operation.' }, { status: 400 });
    }
  } catch (e) { return json({ error: e instanceof Error ? e.message : 'Request failed.' }, { status: 400 }); }
};
