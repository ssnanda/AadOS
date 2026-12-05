import { error, json } from '@sveltejs/kit';
import { UPLOAD_MAX, uploadFile } from '$lib/server/microsoft365';

// POST raw bytes with ?a=<account>&p=<folder path>&name=<file name>.
export const POST = async ({ url, request, locals }) => {
  if (!locals.user?.owner) throw error(403, 'Owner only.');
  const a = url.searchParams.get('a') || '', name = (url.searchParams.get('name') || '').replace(/[\\/:*?"<>|]/g, ' ').trim();
  if (!a || !name) return json({ error: 'Missing account or file name.' }, { status: 400 });
  if (Number(request.headers.get('content-length') || 0) > UPLOAD_MAX) return json({ error: `Files over ${UPLOAD_MAX / 1048576} MB: upload them at onedrive.live.com.` }, { status: 413 });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.byteLength) return json({ error: 'Empty file.' }, { status: 400 });
  if (bytes.byteLength > UPLOAD_MAX) return json({ error: `Files over ${UPLOAD_MAX / 1048576} MB: upload them at onedrive.live.com.` }, { status: 413 });
  try { return json({ item: await uploadFile(a, url.searchParams.get('p') || '', name, bytes) }); }
  catch (cause) { return json({ error: cause instanceof Error ? cause.message : 'Upload failed.' }, { status: 502 }); }
};
