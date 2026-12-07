import { error, json } from '@sveltejs/kit';
import { readState, updateStateDetached } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { sharedAttachmentBytes, sharedAttachments } from '$lib/server/zoho-shared';
import { contentDisposition, sniff } from '$lib/server/documents/validate';

// Shared-mailbox attachments, streamed through AadOS like /emails/attachment (Zoho tokens never reach the browser).
//   GET ?accountId=…&address=…&id=…                    -> { attachments: [{ id, name, size, mime }], note }
//   GET ?accountId=…&address=…&id=…&att=…&name=…[&dl=1] -> the file
// Only content sniffed as PDF/PNG/JPEG is served inline; everything else downloads, so attached HTML/SVG never runs here.
export const GET = async ({ url, locals, request }) => {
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
    // Chromium's embedded PDF viewer requests byte ranges even when opening the same URL in a new tab works
    // without them. Honor a single range so in-pane previews do not fail with the broken-file icon.
    const range = inline && kind === 'application/pdf' ? request.headers.get('range')?.match(/^bytes=(\d*)-(\d*)$/) : null;
    const start = range ? (range[1] ? Number(range[1]) : Math.max(0, data.byteLength - Number(range[2] || 0))) : 0;
    const end = range ? Math.min(data.byteLength - 1, range[2] && range[1] ? Number(range[2]) : data.byteLength - 1) : data.byteLength - 1;
    if (range && (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= data.byteLength)) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.byteLength}` } });
    }
    const responseData = range ? data.slice(start, end + 1) : data;
    return new Response(responseData as unknown as BodyInit, {
      status: range ? 206 : 200,
      headers: {
        'content-type': inline && kind ? kind : 'application/octet-stream',
        'content-disposition': contentDisposition(name, inline),
        'content-length': String(responseData.byteLength),
        ...(inline && kind === 'application/pdf' ? { 'accept-ranges': 'bytes', ...(range ? { 'content-range': `bytes ${start}-${end}/${data.byteLength}` } : {}) } : {}),
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        ...(inline && kind === 'application/pdf' ? {} : { 'content-security-policy': "sandbox; default-src 'none'; img-src 'self' data:" })
      }
    });
  } catch (e) { throw error(502, e instanceof Error ? e.message : 'Attachment unavailable.'); }
};
