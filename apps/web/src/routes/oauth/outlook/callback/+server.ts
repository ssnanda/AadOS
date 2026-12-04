import { updateState } from '$lib/server/aados-store';
import { finishOutlookOAuth } from '$lib/server/outlook';
import { oauthLanding } from '$lib/server/oauth-landing';
import { mobileOutcome } from '$lib/server/oauth-mobile';
import { security } from '$lib/server/auth';

export const GET = async ({ url, locals }) => {
  const back = locals.user && !locals.user.owner ? '/me/accounts' : '/settings/emails';
  const code = url.searchParams.get('code') || '', returnedState = url.searchParams.get('state') || '', error = url.searchParams.get('error_description') || url.searchParams.get('error') || '';
  if (error || !code || !returnedState) return mobileOutcome(returnedState, false, error || 'Outlook did not return an authorization code') || oauthLanding(`${back}?error=${encodeURIComponent(error || 'Outlook did not return an authorization code')}`);
  let result: { owner: string; accountId: string } | undefined;
  try { await updateState(async (state) => { result = await finishOutlookOAuth(state, code, returnedState, `${url.origin}/oauth/outlook/callback`); }); }
  catch (cause) { const message = cause instanceof Error ? cause.message : 'Outlook connection failed'; return mobileOutcome(returnedState, false, message) || oauthLanding(`${back}?error=${encodeURIComponent(message)}`); }
  if (result?.owner) { const member = security().member(result.owner); if (member && member.mailboxes !== 'all' && !member.mailboxes.includes(result.accountId)) { member.mailboxes = [...member.mailboxes, result.accountId]; security().saveMember(member); } }
  const app = mobileOutcome(returnedState, true, 'Outlook account connected.');
  if (app) return app;
  return oauthLanding(result?.owner ? '/me/accounts?connected=1' : '/settings/emails?outlook-connected=1');
};
