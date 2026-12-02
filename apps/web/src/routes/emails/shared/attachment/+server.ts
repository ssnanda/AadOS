import { error, json } from '@sveltejs/kit';
import { readState, updateStateDetached } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { sharedAttachmentBytes, sharedAttachments } from '$lib/server/zoho-shared';
import { contentDisposition, sniff } from '$lib/server/documents/validate';

// Shared-mailbox attachments, streamed through AadOS like /emails/attachment (Zoho tokens never reach the browser).
//   GET ?accountId=…&address=…&id=…                    -> { attachments: [{ id, name, size, mime }], note }
//   GET ?accountId=…&address=…&id=…&att=…&name=…[&dl=1] -> the file
// Only content sniffed as PDF/PNG/JPEG is served inline; everything else downloads, so attached HTML/SVG never runs here.
export const GET = async ({ url, locals }) => {
  const p = (k: string, max = 300) => (url.searchParams.get(k) || '').slice(0, max);
  const accountId = p('accountId'), address = p('address').toLowerCase(), id = p('id'), att = p('att', 2000);
  if (!scopeState(await readState(), locals.user).accounts.some((a) => a.id === accountId && a.provider === 'zoho' && !a.paused)) throw error(404, 'Mailbox not found.');
  try {
    let listed: Awaited<ReturnType<typeof sharedAttachments>> | undefined, bytes: Uint8Array | undefined;
    await updateStateDetached(async (st) => {
      const a = st.accounts.find((x) => x.id === accountId);
      if (!a) throw new Error('Account not found.');
      if (att) bytes = await sharedAttachmentBytes(st, a, address, id, att);
      else listed = await sharedAttachments(st, a, address, id);
    });
    if (!att) return json(listed, { headers: { 'cache-control': 'private, no-store' } });
    const data = bytes!;
    const name = p('name', 200).replace(/[\\/\x00-\x1f]/g, '_') || 'attachment';
    const kind = sniff(data);
    const inline = p('dl') !== '1' && (kind === 'application/pdf' || kind === 'image/png' || kind === 'image/jpeg');
    return new Response(data as unknown as BodyInit, {
      headers: {
        'content-type': inline && kind ? kind : 'application/octet-stream',
        'content-disposition': contentDisposition(name, inline),
        'content-length': String(data.byteLength),
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        ...(inline && kind === 'application/pdf' ? {} : { 'content-security-policy': "sandbox; default-src 'none'; img-src 'self' data:" })
      }
    });
  } catch (e) { throw error(502, e instanceof Error ? e.message : 'Attachment unavailable.'); }
};
