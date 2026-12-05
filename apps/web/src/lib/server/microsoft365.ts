// Microsoft 365 (personal / Family / Premium) for files: OneDrive through Microsoft Graph. Mail stays in outlook.ts.
// It signs in with the same Azure app as Outlook.com (Settings → Mail & People → Outlook.com credentials) on the
// `consumers` endpoint, asking only for OneDrive and profile scopes. Each connected person is one Ms365Account.
import { createHash, randomBytes } from 'node:crypto';
import { addFlow, consumeFlow } from './oauth-state';
import { readState, updateState, type AadOSState, type Ms365Account } from './aados-store';
import { outlookCredentials } from './outlook';

const AUTHORITY = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPES = ['offline_access', 'openid', 'profile', 'email', 'User.Read', 'Files.ReadWrite'];
/** Graph's simple upload takes up to 4 MB; larger files go through an upload session. */
const SIMPLE_MAX = 4 * 1024 * 1024;
/** Upload-session chunks must be multiples of 320 KiB. */
const CHUNK = 32 * 320 * 1024;
/** Matches the server request-body limit (BODY_SIZE_LIMIT 27M in openshift/app.yaml); bigger files go to onedrive.live.com. */
export const UPLOAD_MAX = 25 * 1024 * 1024;

export const callbackPath = '/oauth/microsoft365/callback';

const store = (state: AadOSState) => (state.integrations.microsoft365 ||= { accounts: [], pending: {} });

export type DriveItem = { id: string; name: string; size: number; folder: boolean; childCount: number; mime: string; modified: string; webUrl: string; path: string };
export type DriveQuota = { total: number; used: number; remaining: number; deleted: number; state: string };

/** Accounts without tokens, for pages. */
export function ms365Accounts(state: AadOSState) {
  return store(state).accounts.map((a) => ({ id: a.id, email: a.email, name: a.name, connectedAt: a.connectedAt, lastError: a.lastError || '' }));
}

export function beginMs365OAuth(state: AadOSState, redirectUri: string, loginHint?: string) {
  const { clientId, clientSecret } = outlookCredentials(state, 'personal');
  if (!clientId || !clientSecret) throw new Error('Save the Outlook.com app credentials first (Settings → Mail & People → Outlook.com); Microsoft 365 uses the same Azure app.');
  const token = randomBytes(24).toString('base64url'), verifier = randomBytes(48).toString('base64url');
  addFlow((store(state).pending ||= {}), token, verifier);
  return `${AUTHORITY}/authorize?${new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: SCOPES.join(' '), state: token, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account', ...(loginHint ? { login_hint: loginHint } : {}) })}`;
}

async function tokenCall(state: AadOSState, params: Record<string, string>) {
  const { clientId, clientSecret } = outlookCredentials(state, 'personal');
  const r = await fetch(`${AUTHORITY}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, scope: SCOPES.join(' '), ...params }), signal: AbortSignal.timeout(15_000) });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.access_token) throw new Error(body.error_description?.split(/\r?\n/)[0] || body.error || `Microsoft sign-in HTTP ${r.status}`);
  return body as { access_token: string; refresh_token?: string; expires_in?: number };
}

/** OAuth callback: exchanges the code, reads who signed in, and stores (or refreshes) that account. */
export async function finishMs365OAuth(state: AadOSState, code: string, returnedState: string, redirectUri: string) {
  const flow = consumeFlow((store(state).pending ||= {}), returnedState);
  if (!flow) throw new Error('The Microsoft 365 sign-in expired or was already used. Try again.');
  const t = await tokenCall(state, { grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: flow.verifier || '' });
  const me = await graphJson(t.access_token, '/me');
  const id = String(me.id || ''), email = String(me.userPrincipalName || me.mail || '').toLowerCase();
  if (!id) throw new Error('Microsoft did not say which account signed in.');
  const accounts = store(state).accounts, existing = accounts.find((a) => a.id === id);
  const next: Ms365Account = { id, email, name: String(me.displayName || email), accessToken: t.access_token, refreshToken: t.refresh_token || existing?.refreshToken || '', expiresAt: Date.now() + Number(t.expires_in || 3600) * 1000, connectedAt: new Date().toISOString(), lastError: '' };
  if (existing) Object.assign(existing, next); else accounts.push(next);
  return next;
}

export async function disconnectMs365(id: string) {
  await updateState((state) => { const s = store(state); s.accounts = s.accounts.filter((a) => a.id !== id); });
}

/** A valid access token for the account, refreshing (and saving) it when it is about to expire. */
async function accessToken(id: string): Promise<string> {
  const current = store(await readState()).accounts.find((a) => a.id === id);
  if (!current) throw new Error('That Microsoft 365 account is not connected.');
  if (current.accessToken && current.expiresAt > Date.now() + 60_000) return current.accessToken;
  let token = '';
  await updateState(async (state) => {
    const a = store(state).accounts.find((x) => x.id === id);
    if (!a) throw new Error('That Microsoft 365 account is not connected.');
    if (a.accessToken && a.expiresAt > Date.now() + 60_000) { token = a.accessToken; return; }
    try {
      const t = await tokenCall(state, { grant_type: 'refresh_token', refresh_token: a.refreshToken });
      a.accessToken = t.access_token; if (t.refresh_token) a.refreshToken = t.refresh_token; a.expiresAt = Date.now() + Number(t.expires_in || 3600) * 1000; a.lastError = '';
      token = a.accessToken;
    } catch (cause) { a.lastError = `Reconnect needed: ${cause instanceof Error ? cause.message : cause}`; }
  });
  if (!token) throw new Error('Microsoft 365 sign-in expired. Use Reconnect.');
  return token;
}

async function graphJson(token: string, path: string, init: RequestInit = {}) {
  const r = await fetch(path.startsWith('https://') ? path : `${GRAPH}${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...(init.headers || {}) }, signal: init.signal || AbortSignal.timeout(30_000) });
  if (r.status === 204) return {};
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error?.message || `OneDrive HTTP ${r.status}`);
  return body;
}
const graph = async (id: string, path: string, init: RequestInit = {}) => graphJson(await accessToken(id), path, init);

/** "Documents/Taxes" → "/me/drive/root:/Documents/Taxes:" (root for ''); each segment URL-encoded. */
export function cleanPath(path: string) { return path.split('/').map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..').join('/'); }
const at = (path: string) => { const p = cleanPath(path); return p ? `/me/drive/root:/${p.split('/').map(encodeURIComponent).join('/')}:` : '/me/drive/root'; };

const safeDecode = (v: string) => { try { return decodeURIComponent(v); } catch { return v; } };
function item(raw: any): DriveItem {
  const parent = String(raw.parentReference?.path || '').replace(/^\/drive\/root:?\/?/, '');
  return { id: String(raw.id), name: String(raw.name || ''), size: Number(raw.size || 0), folder: Boolean(raw.folder), childCount: Number(raw.folder?.childCount || 0), mime: String(raw.file?.mimeType || ''), modified: String(raw.lastModifiedDateTime || ''), webUrl: String(raw.webUrl || ''), path: cleanPath(`${safeDecode(parent)}/${raw.name || ''}`) };
}
const order = (a: DriveItem, b: DriveItem) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

async function pages(id: string, first: string, cap = 2000) {
  const out: any[] = [];
  for (let url: string | undefined = first; url && out.length < cap;) { const body: any = await graph(id, url); out.push(...(body.value || [])); url = body['@odata.nextLink']; }
  return out;
}

export async function driveQuota(id: string): Promise<DriveQuota & { webUrl: string }> {
  const d = await graph(id, '/me/drive');
  return { total: Number(d.quota?.total || 0), used: Number(d.quota?.used || 0), remaining: Number(d.quota?.remaining || 0), deleted: Number(d.quota?.deleted || 0), state: String(d.quota?.state || ''), webUrl: String(d.webUrl || '') };
}

export async function listFolder(id: string, path: string) {
  const [folder, children] = await Promise.all([graph(id, at(path)), pages(id, `${at(path)}/children?$top=200`)]);
  return { folder: { ...item(folder), path: cleanPath(path) }, items: children.map(item).sort(order) };
}

export async function searchDrive(id: string, q: string) {
  const found = await pages(id, `/me/drive/root/search(q='${encodeURIComponent(q.replace(/'/g, "''"))}')?$top=100`, 200);
  return found.map(item).sort(order);
}

/** Short-lived pre-signed URL for the file's bytes (sent as a download). */
export async function downloadUrl(id: string, itemId: string) {
  const raw = await graph(id, `/me/drive/items/${encodeURIComponent(itemId)}`);
  const url = String(raw['@microsoft.graph.downloadUrl'] || '');
  if (!url) throw new Error('OneDrive has no download for this item.');
  return url;
}

/** Embeddable viewer URL (Office files, PDF, images, video); '' when OneDrive cannot preview the file. */
export async function previewUrl(id: string, itemId: string) {
  const r = await graph(id, `/me/drive/items/${encodeURIComponent(itemId)}/preview`, { method: 'POST', body: '{}' }).catch(() => ({}));
  return String((r as { getUrl?: string }).getUrl || '');
}

export async function createFolder(id: string, path: string, name: string) {
  return item(await graph(id, `${at(path)}/children`, { method: 'POST', body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }) }));
}

export async function renameItem(id: string, itemId: string, name: string) {
  return item(await graph(id, `/me/drive/items/${encodeURIComponent(itemId)}`, { method: 'PATCH', body: JSON.stringify({ name }) }));
}

/** OneDrive moves deleted items to its recycle bin (restorable from onedrive.live.com for 30 days). */
export async function recycleItem(id: string, itemId: string) {
  await graph(id, `/me/drive/items/${encodeURIComponent(itemId)}`, { method: 'DELETE' });
}

/** Uploads into folder `path`; a name already there gets a new name ("file 1.pdf") rather than being replaced. */
export async function uploadFile(id: string, path: string, name: string, bytes: Uint8Array<ArrayBuffer>) {
  const token = await accessToken(id), target = `${at(cleanPath(`${cleanPath(path)}/${name}`))}`;
  if (bytes.byteLength <= SIMPLE_MAX) return item(await graphJson(token, `${target}/content?@microsoft.graph.conflictBehavior=rename`, { method: 'PUT', body: bytes, headers: { 'Content-Type': 'application/octet-stream' } }));
  const session = await graphJson(token, `${target}/createUploadSession`, { method: 'POST', body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }) });
  const url = String(session.uploadUrl || '');
  if (!url) throw new Error('OneDrive did not open an upload session.');
  let last: any = {};
  for (let start = 0; start < bytes.byteLength; start += CHUNK) {
    const end = Math.min(start + CHUNK, bytes.byteLength);
    // The session URL is pre-authorized: no bearer token.
    const r = await fetch(url, { method: 'PUT', body: bytes.slice(start, end), headers: { 'Content-Length': String(end - start), 'Content-Range': `bytes ${start}-${end - 1}/${bytes.byteLength}` }, signal: AbortSignal.timeout(120_000) });
    last = await r.json().catch(() => ({}));
    if (!r.ok) { await fetch(url, { method: 'DELETE' }).catch(() => {}); throw new Error(last.error?.message || `OneDrive upload HTTP ${r.status}`); }
  }
  return item(last);
}
