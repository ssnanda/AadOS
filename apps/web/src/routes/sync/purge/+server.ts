import { json, type RequestHandler } from '@sveltejs/kit';
import { readState, updateState } from '$lib/server/aados-store';
import { syncJob } from '$lib/server/sync-job';

// Wipes every stored email in all views. What the owner did to them is kept: marks in `mailMarks` (mail-marks.ts) and
// emails removed in AadOS in `dismissed`, so they stay removed. Nothing is re-fetched here:
// open folders re-sync on their own (newest mail only). Accounts, views and settings are kept.
// Gmail history checkpoints are cleared so the next live sync starts from a fresh scan.
export const POST: RequestHandler = async ({ request, locals }) => {
  if (!locals.user?.owner) return json({ error: 'Owner access required.' }, { status: 403 });
  const body = await request.json().catch(() => null);
  if (body?.confirmation !== 'PURGE') return json({ error: 'Type PURGE to confirm.' }, { status: 400 });
  if (syncJob().running) return json({ error: 'A sync is running. Stop it first.' }, { status: 409 });
  const purged = (await readState()).items.length;
  await updateState((state) => {
    state.items = [];
    for (const pipeline of state.pipelines) { pipeline.lastSync = ''; pipeline.lastError = ''; }
    for (const account of state.accounts) delete account.historyIds;
  });
  return json({ purged });
};
