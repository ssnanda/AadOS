import { error } from '@sveltejs/kit';
import type { ServerLoad } from '@sveltejs/kit';
export const load: ServerLoad = ({ locals }) => {
  if (!locals.user?.owner) error(403);
  return {};
};
