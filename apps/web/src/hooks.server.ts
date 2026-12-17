import { error, json, redirect, type Handle } from '@sveltejs/kit';
import { SESSION_COOKIE, allowedPath, bearerToken, sessionUser } from '$lib/server/auth';
import { startPipelineScheduler } from '$lib/server/pipeline-scheduler';
import { setFrequency } from '$lib/server/job-clock';
import { initStorage, readState } from '$lib/server/aados-store';
import { startTriageWorker } from '$lib/server/ai/email-service';
import { startExtractionWorker } from '$lib/server/documents/service';
import { startSharedSync } from '$lib/server/shared-sync';
import { startRulesSync } from '$lib/server/rules-sync';

// One background job's stray rejected promise must not take the whole site down (a Graph 403 did on 2026-12-05):
// log it with its stack instead of letting Node exit. Real crashes (uncaught exceptions) still restart the pod.
const g = globalThis as { __aadosRejectionGuard?: boolean };
if (!g.__aadosRejectionGuard) {
  g.__aadosRejectionGuard = true;
  process.on('unhandledRejection', (reason) => console.error('[aados] unhandled rejection (kept running):', reason instanceof Error ? reason.stack || reason.message : reason));
}

// /messages/hook is BlueBubbles' webhook; it authenticates with its own secret token.
// /emails/leads/browser is the Zillow helper extension; it authenticates with its own secret token (Settings → AJOps).
// /api/mobile/login exchanges a username/password for a token (rate limited like /login).
const PUBLIC_PATHS = new Set(['/health', '/login', '/oauth/zoho/callback', '/oauth/gmail/callback', '/oauth/outlook/callback', '/oauth/microsoft365/callback', '/messages/hook', '/api/mobile/login', '/emails/leads/browser']);
initStorage();
startPipelineScheduler();
startTriageWorker(); // does nothing unless AI + background triage are enabled in Settings → AI
startExtractionWorker();
startSharedSync();
startRulesSync(); // does nothing until Settings → GitHub is connected
void readState().then(s => {
  for (const [id, minutes] of Object.entries(s.jobMinutes ?? {})) setFrequency(id, minutes, true);
}).catch(e => console.warn('[aados] Using default job frequencies', e));

export const handle: Handle = async ({ event, resolve }) => {
  // Browser: session cookie. Mobile app: the same token as a bearer header.
  const authorization = event.request.headers.get('authorization');
  const app = Boolean(authorization) || event.url.pathname.startsWith('/api/');
  const user = sessionUser(event.cookies.get(SESSION_COOKIE) || bearerToken(authorization));
  const authenticated = Boolean(user);
  event.locals.authenticated = authenticated;
  event.locals.user = user;
  const publicPath = PUBLIC_PATHS.has(event.url.pathname) || event.url.pathname.startsWith('/_app/');

  if (!authenticated && !publicPath) {
    // The app needs a status it can act on (sign in again), not the HTML login page.
    // The header tells the app this 401 is AadOS's own session (Asana/BlueBubbles answer 401 for their own tokens).
    if (app) return json({ error: 'Sign in again.' }, { status: 401, headers: { 'x-aados-signin': '1' } });
    throw redirect(303, '/login');
  }
  if (authenticated && event.url.pathname === '/login') {
    throw redirect(303, '/');
  }
  // Family members only reach the sections the owner allowed (pages and their APIs alike).
  if (user && !allowedPath(user, event.url.pathname)) {
    if (!app && event.request.method === 'GET' && event.request.headers.get('accept')?.includes('text/html')) throw redirect(303, '/?denied=1');
    throw error(403, 'You do not have access to this section.');
  }
  if (authenticated && event.url.pathname === '/settings/zoho') {
    throw redirect(303, '/settings/emails');
  }

  const response = await resolve(event);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'no-referrer');
  // The mail viewer embeds attachments through our authenticated, same-origin proxy.
  // Keep every other AadOS page unframeable, while allowing that one response to
  // render in the viewer's PDF/image preview iframe.
  const framedAttachment = event.url.pathname === '/emails/attachment' || event.url.pathname === '/emails/shared/attachment';
  response.headers.set('X-Frame-Options', framedAttachment ? 'SAMEORIGIN' : 'DENY');
  return response;
};
