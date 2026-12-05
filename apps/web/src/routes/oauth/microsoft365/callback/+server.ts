import { updateState } from '$lib/server/aados-store';
import { callbackPath, finishMs365OAuth } from '$lib/server/microsoft365';
import { oauthLanding } from '$lib/server/oauth-landing';

// Microsoft 365 (OneDrive) sign-in returns here (add `${origin}/oauth/microsoft365/callback` as a Web redirect URI in the
// Azure app). Public like the other OAuth callbacks: the Strict session cookie is not sent on Microsoft's redirect; the
// one-time state token, created by the owner-only Connect action, is what authorizes it. oauthLanding then moves the
// browser to the page with the cookie.
export const GET = async ({ url }) => {
  const back = (msg: string, ok = false) => oauthLanding(`/settings/microsoft365?${ok ? 'connected' : 'error'}=${encodeURIComponent(msg)}`);
  const code = url.searchParams.get('code') || '', state = url.searchParams.get('state') || '';
  const error = url.searchParams.get('error_description') || url.searchParams.get('error') || '';
  if (error || !code || !state) return back(error || 'Microsoft did not return an authorization code.');
  let email = '';
  try { await updateState(async (s) => { email = (await finishMs365OAuth(s, code, state, `${url.origin}${callbackPath}`)).email; }); }
  catch (cause) { return back(cause instanceof Error ? cause.message : 'Microsoft 365 connection failed.'); }
  return back(email || 'Connected', true);
};
