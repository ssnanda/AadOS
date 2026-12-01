import type { PageServerLoad } from './$types';
import { readState } from '$lib/server/aados-store';
import { ajmcpAdminConfig } from '$lib/server/integrations';
import { ajmcpAdminReady, ajmcpOverview } from '$lib/server/ajmcp-admin';

// AJMCP menu: a read view of the owner's AJMCP server plus a few actions. Owner-only (not a family section).
export const load: PageServerLoad = async () => {
  const state = await readState();
  const url = ajmcpAdminConfig(state).url;
  if (!ajmcpAdminReady(state)) return { connected: false as const, adminUrl: url ? `${url}/admin` : '' };
  return { connected: true as const, adminUrl: `${url}/admin`, overview: await ajmcpOverview(state) };
};
