import { error, fail, redirect, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { outlookCredentials } from '$lib/server/outlook';
import { beginMs365OAuth, callbackPath, disconnectMs365, ms365Accounts } from '$lib/server/microsoft365';

// Settings → Microsoft 365: connect and disconnect the owner's Microsoft 365 accounts (personal / Family / Premium).
// Browsing the files is Documents → OneDrive. Owner only: a family member's own OneDrive is theirs to connect from their
// own sign-in, which AadOS does not offer yet.
const ownerOnly = (locals: App.Locals) => { if (!locals.user?.owner) throw error(403, 'Microsoft 365 is available to the AadOS owner only.'); };

export const load: PageServerLoad = async ({ url, locals }) => {
  ownerOnly(locals);
  const state = await readState(), creds = outlookCredentials(state, 'personal');
  return {
    accounts: ms365Accounts(state),
    appReady: Boolean(creds.clientId && creds.clientSecret),
    redirect: `${url.origin}${callbackPath}`,
    connected: url.searchParams.get('connected') || '',
    error: url.searchParams.get('error') || ''
  };
};

export const actions: Actions = {
  connect: async ({ request, url, locals }) => {
    ownerOnly(locals);
    const hint = String((await request.formData()).get('email') || '').trim();
    let target = '';
    try { await updateState((s) => { target = beginMs365OAuth(s, `${url.origin}${callbackPath}`, hint || undefined); }); }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start the Microsoft sign-in.' }); }
    throw redirect(303, target);
  },
  disconnect: async ({ request, locals }) => {
    ownerOnly(locals);
    await disconnectMs365(String((await request.formData()).get('a') || ''));
    return { message: 'Disconnected from AadOS. Nothing in OneDrive changed.' };
  }
};
