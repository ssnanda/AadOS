import { createHash, randomBytes } from 'node:crypto';
import { env } from '$env/dynamic/private';
import { addFlow, consumeFlow } from './oauth-state';
import { accountId, knownMessageIds, pipelineFolders, pruneFolderWindow, type AadOSState, type MailAccount, type PageResult, type Pipeline, type PipelineItem } from './aados-store';
import { clean, parseMessage } from './pipeline-parser';
import { fetchRetry, needsReconnect } from './retry';

// `common` accepts both personal Microsoft accounts (Outlook.com/Hotmail/Live) and
// organizational Microsoft 365 accounts. A company's Conditional Access policy may
// still require administrator approval or reject non-managed clients such as AadOS.
// Personal accounts use a separate app on the `consumers` endpoint; work accounts keep `common`.
const AUTHORITY = { personal: 'https://login.microsoftonline.com/consumers/oauth2/v2.0', work: 'https://login.microsoftonline.com/common/oauth2/v2.0' } as const;
export type MicrosoftKind = keyof typeof AUTHORITY;
const kindOf = (account: MailAccount): MicrosoftKind => account.msKind === 'personal' ? 'personal' : 'work';
const GRAPH = 'https://graph.microsoft.com/v1.0';
// User.Read: refreshed tokens carry only the scopes asked for, and /me (account email) needs it; without it the first
// folder refresh after a token renewal got 403.
// MailboxSettings.ReadWrite: Outlook inbox rules (Settings → Rules), the counterpart of Gmail filters; sets canFilter.
const SCOPES = ['offline_access', 'openid', 'profile', 'email', 'User.Read', 'Mail.ReadWrite', 'Mail.Send', 'MailboxSettings.ReadWrite'];
const grantsRules = (scope: unknown) => /mailboxsettings\.readwrite/i.test(String(scope || ''));
// A refresh may only ask for scopes the user already granted (else AADSTS70000 and mail sync stops), so the rules scope is
// requested only once the account has it (canFilter); granting it is the Allow changes sign-in, which asks for all of SCOPES.
const BASE_SCOPES = SCOPES.filter((s) => s !== 'MailboxSettings.ReadWrite');
const refreshScopes = (account: MailAccount) => (account.canFilter ? SCOPES : BASE_SCOPES).join(' ');
const immutable = { Prefer: 'IdType="ImmutableId"' };

export function outlookCredentials(state: AadOSState, kind: MicrosoftKind = 'work') {
  if (kind === 'personal') return { clientId: (state.outlook.personalClientId || '').trim(), clientSecret: (state.outlook.personalClientSecret || '').trim() };
  const clientId = (env.AADOS_MICROSOFT_CLIENT_ID || state.outlook.clientId || '').trim();
  const clientSecret = (env.AADOS_MICROSOFT_CLIENT_SECRET || state.outlook.clientSecret || '').trim();
  return { clientId, clientSecret };
}

/** True when the server env supplies the work (Microsoft 365) app; it overrides the work app saved in Settings. */
export const outlookServerManaged = () => Boolean(env.AADOS_MICROSOFT_CLIENT_ID?.trim() && env.AADOS_MICROSOFT_CLIENT_SECRET?.trim());

async function json(response: Response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error_description || body.error?.message || `Microsoft Graph HTTP ${response.status}${response.url ? ` (${new URL(response.url).pathname})` : ''}`);
  return body;
}

/** Checks an app's Application (client) ID and secret Value without signing anyone in: redeems a dummy code at the
 * token endpoint. Microsoft checks the app and secret before the code, so "invalid_grant" means both are right. */
export async function testOutlookCredentials(kind: MicrosoftKind, clientId: string, clientSecret: string, redirectUri: string): Promise<{ ok: boolean; text: string }> {
  if (!clientId || !clientSecret) return { ok: false, text: 'Enter or save both the Application (client) ID and the Client secret Value first.' };
  // The personal-account token endpoint can answer invalid_grant even for an unknown app, so check the shapes first:
  // the Application (client) ID is a GUID; a secret Value (e.g. "iw68Q~…") never is, while a Secret ID is.
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!guid.test(clientId) && guid.test(clientSecret)) return { ok: false, text: `Swapped: the ID field holds a secret Value (${clientId.slice(0, 4)}…) and the secret field holds a Secret ID (${clientSecret.slice(0, 8)}…). Put the Application (client) ID from Overview in the first field and the secret Value in the second.` };
  if (!guid.test(clientId)) return { ok: false, text: `Application (client) ID ${clientId.slice(0, 4)}… is not an ID; it looks like a secret Value. Copy Overview → Application (client) ID.` };
  if (guid.test(clientSecret)) return { ok: false, text: `Client secret ${clientSecret.slice(0, 8)}… is the Secret ID. Copy the Value column instead (create a new secret if it is no longer shown).` };
  try {
    const r = await fetch(`${AUTHORITY[kind]}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code: 'aados-credential-test', redirect_uri: redirectUri, grant_type: 'authorization_code', scope: SCOPES.join(' ') }), signal: AbortSignal.timeout(15_000) });
    const body = await r.json().catch(() => ({})) as { error?: string; error_description?: string; error_codes?: number[] };
    const err = String(body.error || ''), desc = String(body.error_description || '').split(/\r?\n/)[0], codes = body.error_codes || [];
    const who = kind === 'personal' ? 'personal accounts' : 'work accounts';
    if (err === 'invalid_grant') return { ok: true, text: `Both values have the right shape and Microsoft did not reject them for ${who}. Microsoft confirms the app itself only at sign-in: use ＋ Add.` };
    if (codes.includes(7000215) || codes.includes(7000222) || /secret/i.test(desc)) return { ok: false, text: `Application (client) ID found, but the Client secret Value is wrong or expired (${desc || err}).` };
    if (err === 'unauthorized_client' || codes.includes(700016)) return { ok: false, text: `Microsoft does not know this Application (client) ID for ${who}. Check Overview → Application (client) ID and Authentication → Supported account types (${desc || err}).` };
    if (/redirect/i.test(desc)) return { ok: false, text: `ID and secret look fine, but the Redirect URI is not registered: add ${redirectUri} under Authentication → Web.` };
    return { ok: false, text: `Microsoft replied: ${err || r.status} ${desc}`.trim() };
  } catch (cause) { return { ok: false, text: `Could not reach Microsoft: ${cause instanceof Error ? cause.message : cause}` }; }
}

export function beginOutlookOAuth(state: AadOSState, redirectUri: string, opts: { kind?: MicrosoftKind; loginHint?: string; owner?: string } = {}) {
  const kind = opts.kind || 'work';
  const { clientId, clientSecret } = outlookCredentials(state, kind);
  if (!clientId || !clientSecret) throw new Error(kind === 'personal' ? 'Outlook.com connection is not configured.' : 'Microsoft 365 connection is not configured.');
  const token = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  addFlow(kind === 'personal' ? (state.outlook.personalPending ||= {}) : (state.outlook.pending ||= {}), token, verifier, Date.now(), opts.owner);
  return `${AUTHORITY[kind]}/authorize?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: SCOPES.join(' '), state: token, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account', ...(opts.loginHint ? { login_hint: opts.loginHint } : {}) })}`;
}

export async function finishOutlookOAuth(state: AadOSState, code: string, returnedState: string, redirectUri: string) {
  let kind: MicrosoftKind = 'personal';
  let flow = consumeFlow((state.outlook.personalPending ||= {}), returnedState);
  if (!flow) { kind = 'work'; flow = consumeFlow((state.outlook.pending ||= {}), returnedState); }
  if (!flow) throw new Error('Outlook OAuth state is invalid or expired');
  const { clientId, clientSecret } = outlookCredentials(state, kind);
  if (!clientId || !clientSecret) throw new Error('Microsoft account connection is not configured.');
  const tokens = await json(await fetch(`${AUTHORITY[kind]}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: flow.verifier || '' }), signal: AbortSignal.timeout(15_000) }));
  const account: MailAccount = { id: '', provider: 'outlook', email: '', remoteId: '', accessToken: String(tokens.access_token || ''), refreshToken: String(tokens.refresh_token || ''), expiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000, folders: [], canModify: true, canSend: true, canFilter: grantsRules(tokens.scope), msKind: kind };
  await discoverOutlookFolders(state, account);
  account.id = accountId('outlook', account.email);
  const existing = state.accounts.find((a) => a.id === account.id);
  if (existing && (existing.ownerId || '') !== (flow.owner || '')) throw new Error(`${account.email} is already connected in AadOS by someone else.`);
  if (flow.owner) account.ownerId = flow.owner;
  if (existing) Object.assign(existing, account, { refreshToken: account.refreshToken || existing.refreshToken });
  else if (!account.refreshToken) throw new Error('Microsoft did not return a refresh token. Remove AadOS from your Microsoft account permissions and try again.');
  else state.accounts.push(account);
  return { owner: flow.owner || '', accountId: account.id };
}

export async function outlookAccessToken(state: AadOSState, account: MailAccount) {
  if (account.accessToken && account.expiresAt > Date.now() + 60_000) return account.accessToken;
  if (!account.refreshToken) throw new Error(`Outlook account ${account.email} is not connected`);
  try {
    const kind = kindOf(account);
    const { clientId, clientSecret } = outlookCredentials(state, kind);
    if (!clientId || !clientSecret) throw new Error('Microsoft account connection is not configured.');
    const refresh = (scope: string) => fetch(`${AUTHORITY[kind]}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: account.refreshToken, grant_type: 'refresh_token', scope }), signal: AbortSignal.timeout(15_000) }).then(json);
    // The rules permission was removed in the Microsoft account (or never really granted): fall back to mail-only access.
    const tokens = await refresh(refreshScopes(account)).catch((cause) => { if (account.canFilter && /AADSTS70000/.test(String(cause?.message))) { account.canFilter = false; return refresh(BASE_SCOPES.join(' ')); } throw cause; });
    account.accessToken = String(tokens.access_token || ''); account.expiresAt = Date.now() + Number(tokens.expires_in || 3600) * 1000;
    if (tokens.refresh_token) account.refreshToken = String(tokens.refresh_token);
    if (tokens.scope) account.canFilter = grantsRules(tokens.scope);
    return account.accessToken;
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Token refresh failed';
    throw new Error(needsReconnect(message) ? `Outlook sign-in for ${account.email} expired or was revoked. Reconnect it in Settings → Emails.` : message);
  }
}

// Microsoft Graph allows 4 concurrent requests per mailbox per app ("Application is over its MailboxConcurrency limit",
// HTTP 429). Sync, the body index and user actions (delete, mark read) share one queue per account so together they
// stay under it; a 429 that still happens (another client of the same app) is retried, honouring Retry-After.
const GRAPH_SLOTS = 3;
const slots = new Map<string, { busy: number; waiting: (() => void)[] }>();
async function inSlot<T>(key: string, run: () => Promise<T>): Promise<T> {
  let s = slots.get(key);
  if (!s) slots.set(key, (s = { busy: 0, waiting: [] }));
  const q = s;
  if (q.busy >= GRAPH_SLOTS) await new Promise<void>((resolve) => q.waiting.push(resolve)); // the releaser hands its slot over
  else q.busy++;
  try { return await run(); }
  finally { const next = q.waiting.shift(); if (next) next(); else q.busy--; }
}

async function graph(state: AadOSState, account: MailAccount, path: string, init: RequestInit = {}) {
  const token = await outlookAccessToken(state, account);
  return inSlot(account.id, () => fetchRetry(path.startsWith('http') ? path : `${GRAPH}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...immutable, ...(init.headers || {}) } }, { timeoutMs: 20_000 }));
}

export async function discoverOutlookFolders(state: AadOSState, account: MailAccount) {
  // Both requests settle before either body is read: building the pair as json(await …) left the first json() promise
  // unhandled while the second request was in flight, and its rejection (a Graph 403) crashed the server.
  const [meRes, foldersRes] = await Promise.all([graph(state, account, '/me?$select=mail,userPrincipalName'), graph(state, account, '/me/mailFolders?$top=100&$select=id,displayName,unreadItemCount')]);
  const [me, folders] = await Promise.all([json(meRes).catch((cause) => { if (account.email) return {}; throw cause; }), json(foldersRes)]);
  account.email = String(me.mail || me.userPrincipalName || account.email || '');
  account.folders = (folders.value || []).filter((f: any) => !['Deleted Items', 'Junk Email', 'Drafts'].includes(String(f.displayName))).map((f: any) => ({ id: String(f.id), name: String(f.displayName), path: String(f.displayName), type: 'folder', unread: Number(f.unreadItemCount || 0) }));
}

function itemOf(pipeline: Pipeline, row: any): PipelineItem {
  const subject = clean(row.subject), sender = clean(row.from?.emailAddress?.name ? `${row.from.emailAddress.name} <${row.from.emailAddress.address}>` : row.from?.emailAddress?.address), summary = clean(row.bodyPreview);
  const parsed = parseMessage(pipeline.parser, { subject, sender, summary });
  return { id: `${pipeline.id}:${row.id}`, pipelineId: pipeline.id, messageId: String(row.id), subject, sender, to: (row.toRecipients || []).map((x: any) => x.emailAddress?.address).filter(Boolean).join(', ') || undefined, receivedAt: String(row.receivedDateTime || new Date().toISOString()), summary, kind: parsed.kind, stage: 'new', unread: !row.isRead, threadId: String(row.conversationId || ''), facts: parsed.facts };
}

export async function syncOutlookPage(state: AadOSState, account: MailAccount, pipeline: Pipeline, folderId: string, cursor = '0', maxAdd = Infinity): Promise<PageResult> {
  const url = cursor && cursor !== '0' ? cursor : `/me/mailFolders/${encodeURIComponent(folderId)}/messages?$top=100&$orderby=receivedDateTime desc&$select=id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead`;
  const body = await json(await graph(state, account, url));
  const rows = Array.isArray(body.value) ? body.value : [], known = knownMessageIds(state, pipeline.id);
  for (const row of rows) for (const item of state.items) if (item.messageId === String(row.id) && (item.accountId || pipeline.accountId) === account.id) item.unread = !row.isRead;
  const fresh = rows.filter((r: any) => r.id && !known.has(String(r.id))).slice(0, maxAdd);
  for (const row of fresh) { const item = itemOf(pipeline, row); item.accountId = account.id; item.folderId = folderId; state.items.push(item); }
  return { scanned: rows.length, added: fresh.length, unknown: fresh.length, next: String(body['@odata.nextLink'] || ''), ids: rows.map((r: any) => String(r.id)) };
}

export async function syncOutlookPipeline(state: AadOSState, pipeline: Pipeline, only?: (id: string) => boolean) {
  let scanned = 0, added = 0;
  for (const folder of pipelineFolders(pipeline).filter((f) => f.source === 'outlook' && (!only || only(f.accountId)))) {
    const account = state.accounts.find((a) => a.id === folder.accountId && a.provider === 'outlook'); if (!account) continue;
    let cursor = '0';
    do { const r = await syncOutlookPage(state, account, pipeline, folder.id, cursor, 100 - added); scanned += r.scanned; added += r.added; cursor = r.next; } while (cursor && added < 100);
  }
  return { scanned, added };
}

export async function liveOutlookFolder(state: AadOSState, account: MailAccount, pipeline: Pipeline, folderId: string) {
  // syncOutlookPage already copies each listed message's read state. removeFromFolder() deletes the ids it is given
  // (Gmail passes its removed list), so the listed ids must never go there: that deleted every message just synced.
  // Like Zoho: keep the newest page, and drop only stored messages inside that window that left the folder.
  const r = await syncOutlookPage(state, account, pipeline, folderId, '0', 100);
  const removed = pruneFolderWindow(state, pipeline, folderId, account.id, r.ids || [], !r.next);
  return { added: r.added, removed };
}

export async function liveOutlookUnread(state: AadOSState, account: MailAccount, pipeline: Pipeline) {
  // Re-read Graph's per-folder unreadItemCount first: the sidebar shows max(stored unread, provider unread), and the
  // provider count was otherwise only set at connect time, so mail read elsewhere left stale badges forever.
  // Folders that had unread before are scanned too, so their stored copies pick up the read state.
  const before = new Map(account.folders.map((f) => [f.id, f.unread || 0]));
  await discoverOutlookFolders(state, account);
  let added = 0;
  for (const folder of account.folders.filter((f) => (f.unread || 0) > 0 || (before.get(f.id) || 0) > 0)) added += (await liveOutlookFolder(state, account, pipeline, folder.id)).added;
  account.unreadCheckedAt = new Date().toISOString(); return { added };
}

export async function searchOutlook(state: AadOSState, account: MailAccount, pipeline: Pipeline, term: string) {
  const q = term.replace(/["\\]/g, ' ').trim();
  const body = await json(await graph(state, account, `/me/messages?$search=${encodeURIComponent(`"${q}"`)}&$top=50&$select=id,conversationId,subject,from,toRecipients,receivedDateTime,bodyPreview,isRead,parentFolderId`, { headers: { ConsistencyLevel: 'eventual' } }));
  const known = knownMessageIds(state, pipeline.id), fresh = (body.value || []).filter((r: any) => !known.has(String(r.id)));
  for (const row of fresh) { const item = itemOf(pipeline, row); item.accountId = account.id; item.folderId = String(row.parentFolderId || ''); state.items.push(item); }
  return { added: fresh.length };
}

export async function fetchOutlookBody(state: AadOSState, account: MailAccount, messageId: string) {
  const m = await json(await graph(state, account, `/me/messages/${encodeURIComponent(messageId)}?$select=body`));
  const html = String(m.body?.contentType).toLowerCase() === 'html' ? String(m.body?.content || '') : '';
  return { html, text: html ? html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : String(m.body?.content || '') };
}

export type OutlookAttachment = { id: string; name: string; mime: string; size: number };
export async function listOutlookAttachments(state: AadOSState, account: MailAccount, messageId: string): Promise<OutlookAttachment[]> {
  const body = await json(await graph(state, account, `/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`));
  return (body.value || []).filter((a: any) => !a.isInline).map((a: any) => ({ id: String(a.id), name: String(a.name || 'attachment'), mime: String(a.contentType || 'application/octet-stream'), size: Number(a.size || 0) }));
}

export async function fetchOutlookAttachment(state: AadOSState, account: MailAccount, messageId: string, attachmentId: string) {
  const body = await json(await graph(state, account, `/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`));
  if (!body.contentBytes) throw new Error('This Outlook attachment type cannot be downloaded.');
  return Buffer.from(String(body.contentBytes), 'base64');
}

export async function outlookHeaders(state: AadOSState, account: MailAccount, messageId: string) {
  const m = await json(await graph(state, account, `/me/messages/${encodeURIComponent(messageId)}?$select=internetMessageHeaders,subject,from,toRecipients,ccRecipients,replyTo,receivedDateTime,conversationId`));
  const headers: Record<string, string> = Object.fromEntries((m.internetMessageHeaders || []).map((h: any) => [String(h.name).toLowerCase(), String(h.value)]));
  headers.from ||= m.from?.emailAddress?.address || ''; headers.to ||= (m.toRecipients || []).map((x: any) => x.emailAddress?.address).join(', '); headers.cc ||= (m.ccRecipients || []).map((x: any) => x.emailAddress?.address).join(', '); headers.subject ||= m.subject || ''; headers.date ||= m.receivedDateTime || '';
  return { headers, threadId: String(m.conversationId || '') };
}

export async function trashOutlookMessage(state: AadOSState, account: MailAccount, messageId: string) { await json(await graph(state, account, `/me/messages/${encodeURIComponent(messageId)}/move`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destinationId: 'deleteditems' }) })); }
export async function setOutlookUnread(state: AadOSState, account: MailAccount, ids: string[], unread: boolean) { for (const id of ids) await json(await graph(state, account, `/me/messages/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isRead: !unread }) })); }
export async function sendOutlook(state: AadOSState, account: MailAccount, message: { to: string[]; cc: string[]; bcc: string[]; subject: string; html?: string; text: string; attachments?: { filename: string; mime: string; data: Uint8Array }[] }) {
  const recipients = (xs: string[]) => xs.map((address) => ({ emailAddress: { address } }));
  const attachments = (message.attachments || []).map((a) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.filename, contentType: a.mime, contentBytes: Buffer.from(a.data).toString('base64') }));
  const res = await graph(state, account, '/me/sendMail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: { subject: message.subject, body: { contentType: message.html ? 'HTML' : 'Text', content: message.html || message.text }, toRecipients: recipients(message.to), ccRecipients: recipients(message.cc), bccRecipients: recipients(message.bcc), ...(attachments.length ? { attachments } : {}) }, saveToSentItems: true }) });
  if (!res.ok) await json(res);
}

// ---- Outlook inbox rules (Graph messageRules), shown and created like Gmail filters ----
/** Same shape as a Gmail filter, so the Rules page and "Create rule…" treat both alike. Outlook has folders, not labels:
 * addLabelIds = move to that folder; removeLabelIds UNREAD = mark read, INBOX = move to Archive. */
export type OutlookRule = { id: string; criteria?: { from?: string; to?: string; subject?: string; query?: string }; action?: { addLabelIds?: string[]; removeLabelIds?: string[]; forward?: string } };
const RULES = '/me/mailFolders/inbox/messageRules';
const archiveOf = (account: MailAccount) => account.folders.find((f) => /^archive$/i.test(f.name))?.id || '';
const joinAll = (v: unknown) => (Array.isArray(v) && v.length ? v.map(String).join(' OR ') : undefined);

export async function listOutlookRules(state: AadOSState, account: MailAccount): Promise<OutlookRule[]> {
  const body = await json(await graph(state, account, RULES));
  const archive = archiveOf(account);
  return (body.value || []).map((r: any) => {
    const c = r.conditions || {}, a = r.actions || {}, move = String(a.moveToFolder || '');
    const remove = [...(a.markAsRead ? ['UNREAD'] : []), ...(move && move === archive ? ['INBOX'] : [])];
    return { id: String(r.id), criteria: { from: joinAll(c.senderContains || c.fromAddresses?.map((x: any) => x.emailAddress?.address)), to: joinAll(c.recipientContains || c.sentToAddresses?.map((x: any) => x.emailAddress?.address)), subject: joinAll(c.subjectContains), query: joinAll(c.bodyOrSubjectContains || c.bodyContains) },
      action: { ...(move && move !== archive ? { addLabelIds: [move] } : {}), ...(remove.length ? { removeLabelIds: remove } : {}), ...(a.forwardTo?.length ? { forward: String(a.forwardTo[0]?.emailAddress?.address || '') } : {}) } };
  });
}

export async function createOutlookRule(state: AadOSState, account: MailAccount, f: Omit<OutlookRule, 'id'>): Promise<OutlookRule> {
  const c = f.criteria || {}, remove = f.action?.removeLabelIds || [], folder = f.action?.addLabelIds?.[0] || '';
  const conditions: Record<string, string[]> = {};
  if (c.from) conditions.senderContains = [c.from];
  if (c.to) conditions.recipientContains = [c.to];
  if (c.subject) conditions.subjectContains = [c.subject];
  if (c.query) conditions.bodyOrSubjectContains = [c.query.replace(/"/g, '')];
  if (!Object.keys(conditions).length) throw new Error('Enter what to match.');
  let moveToFolder = folder;
  if (remove.includes('INBOX')) { moveToFolder = archiveOf(account); if (!moveToFolder) throw new Error(`${account.email} has no Archive folder to skip the inbox into. Reload folders, or pick a folder.`); }
  if (folder && !account.folders.some((x) => x.id === folder)) throw new Error('Unknown folder.');
  const actions = { ...(remove.includes('UNREAD') ? { markAsRead: true } : {}), ...(moveToFolder ? { moveToFolder } : {}), stopProcessingRules: false };
  const name = `AadOS: ${[c.from, c.to, c.subject, c.query].filter(Boolean).join(' · ')}`.slice(0, 250);
  const existing = await json(await graph(state, account, RULES));
  const sequence = Math.max(0, ...(existing.value || []).map((r: any) => Number(r.sequence || 0))) + 1;
  const r = await json(await graph(state, account, RULES, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ displayName: name, sequence, isEnabled: true, conditions, actions }) }));
  return { id: String(r.id), criteria: c, action: f.action };
}

export async function deleteOutlookRule(state: AadOSState, account: MailAccount, id: string): Promise<void> {
  const res = await graph(state, account, `${RULES}/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) await json(res);
}
