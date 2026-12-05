import { error, json, redirect } from '@sveltejs/kit';
import { downloadUrl, previewUrl } from '$lib/server/microsoft365';

// ?a=<account>&id=<item>: download (302 to OneDrive's short-lived URL), or `&preview=1` → { url } for an embeddable viewer.
export const GET = async ({ url, locals }) => {
  if (!locals.user?.owner) throw error(403, 'Owner only.');
  const a = url.searchParams.get('a') || '', id = url.searchParams.get('id') || '';
  if (!a || !id) throw error(400, 'Missing account or item.');
  try {
    if (url.searchParams.get('preview')) return json({ url: await previewUrl(a, id) });
    throw redirect(302, await downloadUrl(a, id));
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'status' in cause && 'location' in cause) throw cause;
    throw error(502, cause instanceof Error ? cause.message : 'OneDrive error.');
  }
};
