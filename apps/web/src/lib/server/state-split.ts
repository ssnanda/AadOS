// Split application state into a database document (no secrets) and per-scope credentials, and back.
// Scopes: `account:<id>` (tokens), `app:zoho` / `app:gmail` (OAuth client secrets + pending flows). Pure; unit-tested.
import type { AadOSState } from './aados-store';

export type Credentials = Record<string, Record<string, unknown>>;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export function splitState(state: AadOSState): { doc: Record<string, unknown>; credentials: Credentials } {
  const doc = clone(state) as unknown as Record<string, any>;
  const credentials: Credentials = {};
  for (const account of doc.accounts as Record<string, any>[]) {
    credentials[`account:${account.id}`] = { accessToken: account.accessToken || '', refreshToken: account.refreshToken || '', expiresAt: account.expiresAt || 0 };
    account.accessToken = ''; account.refreshToken = ''; account.expiresAt = 0;
  }
  credentials['app:zoho'] = doc.zoho; credentials['app:gmail'] = doc.gmail; credentials['app:outlook'] = doc.outlook;
  doc.zoho = {}; doc.gmail = {}; doc.outlook = {};
  // AJMCP token and RustFS keys (Settings → AI / Storage) are secrets too.
  if (doc.integrations) { credentials['app:integrations'] = doc.integrations; delete doc.integrations; }
  return { doc, credentials };
}

const isObject = (v: unknown) => typeof v === 'object' && v !== null;
/** A private copy of one stored message. Most fields are text, so this is far cheaper than a JSON round trip. */
function copyItem(item: any) {
  if (!isObject(item)) return item;
  const copy: Record<string, any> = { ...item };
  for (const k in copy) if (isObject(copy[k])) copy[k] = clone(copy[k]);
  return copy;
}

/** A state the caller may change freely: nothing in it is shared with `doc`, which storage keeps for the next read. */
export function assembleState(doc: Record<string, any>, credentials: Credentials): Record<string, any> {
  const { items, ...rest } = doc;
  const state: Record<string, any> = clone(rest);
  if (items !== undefined) state.items = Array.isArray(items) ? items.map(copyItem) : clone(items);
  for (const account of state.accounts || []) {
    const c = credentials[`account:${account.id}`];
    if (c) { account.accessToken = c.accessToken ?? ''; account.refreshToken = c.refreshToken ?? ''; account.expiresAt = c.expiresAt ?? 0; }
  }
  state.zoho = clone(credentials['app:zoho'] || {});
  state.gmail = clone(credentials['app:gmail'] || {});
  state.outlook = clone(credentials['app:outlook'] || {});
  if (credentials['app:integrations']) state.integrations = clone(credentials['app:integrations']);
  return state;
}

/** Key-order independent JSON, for integrity comparison of a state before and after a round trip. */
export function canonical(value: unknown): string {
  const sort = (v: any): any => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, sort(v[k])])) : v;
  return JSON.stringify(sort(value));
}

export const countsOf = (s: { accounts?: unknown[]; items?: unknown[]; tasks?: unknown[]; pipelines?: unknown[]; dismissed?: unknown[] }) =>
  ({ accounts: s.accounts?.length || 0, messages: s.items?.length || 0, tasks: s.tasks?.length || 0, views: s.pipelines?.length || 0, dismissed: s.dismissed?.length || 0 });
