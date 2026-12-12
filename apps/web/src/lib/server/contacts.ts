import { track, failed } from './job-monitor.ts';
// Contact names for phone numbers and email addresses, from Google Contacts on Gmail accounts where the owner ticked
// Contacts. Read live and cached in memory for an hour; nothing is stored. Used by Messages (and anywhere a name helps).
import { readState, updateStateDetached } from './aados-store';
import { gmailAccessToken, googleContactGroups, googleContacts, type GoogleContactRecord } from './gmail';
import type { AadOSState, MailAccount } from './aados-store';
import { duplicateGroups, type DuplicateGroup } from './contact-search';
import { addressKey } from '$lib/messages-model';

declare global { var __aadosGContacts: { at: number; key: string; names: Map<string, string> } | undefined; }

export async function googleContactNames(): Promise<Map<string, string>> {
  const state = await readState();
  const accounts = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  const key = accounts.map((a) => a.id).join(',');
  const cached = globalThis.__aadosGContacts;
  if (cached && cached.key === key && Date.now() - cached.at < 3_600_000) return cached.names;
  const names = new Map<string, string>();
  let failed = false;
  if (accounts.length) {
    await updateStateDetached(async (s) => {
      for (const a of s.accounts.filter((x) => accounts.some((y) => y.id === x.id))) {
        try { for (const c of await googleContacts(s, a)) for (const addr of [...c.phones, ...c.emails]) { const k = addressKey(addr); if (k && !names.has(k)) names.set(k, c.name); } if ((a.lastError || '').startsWith('Contacts:')) a.lastError = ''; }
        catch (e) { failed = true; a.lastError = `Contacts: ${e instanceof Error ? e.message : 'failed'}`; }
      }
    }).catch(() => undefined);
  }
  // A transient People API/network failure must remain retryable; caching an empty result hides saved names for an hour.
  if (!failed) globalThis.__aadosGContacts = { at: Date.now(), key, names };
  return names;
}
/** Forget cached names (after Contacts is turned on/off). */
export const resetContactCache = () => { globalThis.__aadosGContacts = undefined; globalThis.__aadosContactList = undefined; globalThis.__aadosContactLabels = undefined; globalThis.__aadosContactDuplicates = undefined; };

export type ContactRecord = GoogleContactRecord & { accountId: string; accountEmail: string };
export type Person = { name: string; phones: string[]; emails: string[]; sources: string[]; records: ContactRecord[] };
declare global { var __aadosContactList: { at: number; key: string; people: Person[] } | undefined; }
export type ContactLabel = { accountId: string; accountEmail: string; resourceName: string; etag: string; name: string; memberCount: number };
declare global { var __aadosContactLabels: { at: number; key: string; labels: ContactLabel[] } | undefined; }

/** Editable Google Contacts labels for every enabled account. */
export async function contactLabels(): Promise<ContactLabel[]> {
  const state = await readState(), accounts = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  const key = accounts.map((a) => a.id).join(','), cached = globalThis.__aadosContactLabels;
  if (cached && cached.key === key && Date.now() - cached.at < 3_600_000) return cached.labels;
  const labels: ContactLabel[] = [];
  if (accounts.length) await updateStateDetached(async (s) => {
    for (const account of s.accounts.filter((x) => accounts.some((y) => y.id === x.id))) {
      try { for (const label of await googleContactGroups(s, account)) labels.push({ ...label, accountId: account.id, accountEmail: account.email }); }
      catch (e) { account.lastError = `Contacts: ${e instanceof Error ? e.message : 'labels failed'}`; }
    }
  }).catch(() => undefined);
  globalThis.__aadosContactLabels = { at: Date.now(), key, labels };
  return labels;
}

/** Full contact list from Google Contacts (Gmail accounts with Contacts ticked), merged across accounts by name + shared
 *  number/email. Read live, cached an hour; nothing is stored. */
export async function contactList(force = false): Promise<Person[]> {
  const state = await readState();
  const accounts = state.accounts.filter((a) => a.provider === 'gmail' && a.contacts && !a.contactsOff);
  const key = accounts.map((a) => a.id).join(',');
  const cached = globalThis.__aadosContactList;
  if (!force && cached && cached.key === key) {
    // Stale after an hour: keep serving it while one background fetch replaces it (thousands of contacts take a while).
    if (Date.now() - cached.at >= 3_600_000) void fetchContactList(accounts, key).catch(() => undefined);
    return cached.people;
  }
  return fetchContactList(accounts, key);
}

declare global { var __aadosContactListFetch: { key: string; promise: Promise<Person[]> } | undefined; }
/** One Google fetch at a time per account set; concurrent callers share it. */
function fetchContactList(accounts: MailAccount[], key: string): Promise<Person[]> {
  const running = globalThis.__aadosContactListFetch;
  if (running && running.key === key) return running.promise;
  const promise = track('contacts', async job => { const people = await readContactList(accounts, key); job.done = people.length; return people; }).finally(() => { if (globalThis.__aadosContactListFetch?.promise === promise) globalThis.__aadosContactListFetch = undefined; });
  globalThis.__aadosContactListFetch = { key, promise };
  return promise;
}

async function readContactList(accounts: MailAccount[], key: string): Promise<Person[]> {
  const all: Person[] = [];
  if (accounts.length) await updateStateDetached(async (s) => {
    for (const a of s.accounts.filter((x) => accounts.some((y) => y.id === x.id))) {
      try { for (const c of await googleContacts(s, a)) all.push({ name: c.name, phones: c.phones, emails: c.emails, sources: [`Google · ${a.email}`], records: [{ ...c, accountId: a.id, accountEmail: a.email }] }); } catch (e) { failed('contacts', e); }
    }
  }).catch(() => undefined);
  // Merge: same name and at least one shared phone/email (or same name with no contact details) is one person.
  const people: Person[] = [];
  const index = new Map<string, Person>(), byName = new Map<string, Person>();
  for (const c of all) {
    const keys = [...c.phones, ...c.emails].map(addressKey).filter(Boolean);
    const hit = keys.map((k) => index.get(`${c.name.toLowerCase()}|${k}`)).find(Boolean) || (!keys.length ? byName.get(c.name.toLowerCase()) : undefined);
    const target = hit || { name: c.name, phones: [], emails: [], sources: [], records: [] };
    if (!hit) { people.push(target); if (!byName.has(c.name.toLowerCase())) byName.set(c.name.toLowerCase(), target); }
    for (const ph of c.phones) if (!target.phones.some((x) => addressKey(x) === addressKey(ph))) target.phones.push(ph);
    for (const em of c.emails) if (!target.emails.some((x) => x.toLowerCase() === em.toLowerCase())) target.emails.push(em);
    for (const s of c.sources) if (!target.sources.includes(s)) target.sources.push(s);
    target.records.push(...c.records);
    for (const k of keys) index.set(`${c.name.toLowerCase()}|${k}`, target);
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  globalThis.__aadosContactList = { at: Date.now(), key, people };
  return people;
}

declare global { var __aadosContactDuplicates: { at: string; groups: DuplicateGroup[] } | undefined; }
/** Last duplicate check. The scan runs only when the owner asks (`run`); otherwise the previous result is returned. */
export async function contactDuplicates(accounts: { id: string; email: string }[], run: boolean): Promise<{ at: string; groups: DuplicateGroup[] } | null> {
  if (!run) return globalThis.__aadosContactDuplicates ?? null;
  const people = await contactList();
  globalThis.__aadosContactDuplicates = { at: new Date().toISOString(), groups: duplicateGroups(people.flatMap((p) => p.records), accounts) };
  return globalThis.__aadosContactDuplicates;
}

/** Reflect a label membership change in the cached list and label counts without refetching every contact. */
function patchMembership(group: string, add: string[], remove: string[]) {
  const adds = new Set(add), removes = new Set(remove);
  for (const p of globalThis.__aadosContactList?.people ?? []) for (const r of p.records) {
    if (adds.has(r.resourceName) && !r.groupIds.includes(group)) r.groupIds = [...r.groupIds, group];
    if (removes.has(r.resourceName)) r.groupIds = r.groupIds.filter((g) => g !== group);
  }
  globalThis.__aadosContactLabels = undefined;
}

export const usPhoneDisplay = (raw: string) => {
  if (/[a-z]/i.test(raw)) return '';
  const digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+') && !raw.trim().startsWith('+1')) return '';
  const ten = digits.length === 11 && digits[0] === '1' ? digits.slice(1) : digits;
  return ten.length === 10 ? `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}` : '';
};

/** Create one Google Contact for a Messages sender group, or add missing addresses to its single existing contact. */
export async function upsertSenderGroupContact(state: AadOSState, account: MailAccount, group: { name: string; addresses: string[] }) {
  if (!account.contactsWrite) throw new Error(`${account.email} needs to be reconnected in Settings → Mail & People to allow Google Contact creation.`);
  const addresses = [...new Map(group.addresses.map((value) => [addressKey(value), value.trim()])).entries()].filter(([key]) => key);
  if (!addresses.length) throw new Error('This sender group has no usable addresses.');
  const contacts = await googleContacts(state, account);
  const keysOf = (contact: GoogleContactRecord) => new Set([...contact.phones, ...contact.emails].map(addressKey).filter(Boolean));
  const wanted = new Set(addresses.map(([key]) => key));
  const matches = contacts.filter((contact) => [...keysOf(contact)].some((key) => wanted.has(key)));
  const covered = new Set(matches.flatMap((contact) => [...keysOf(contact)]));
  const missing = addresses.filter(([key]) => !covered.has(key));
  if (!missing.length) return { status: 'exists' as const, name: matches[0]?.name || group.name, added: 0 };
  if (matches.length > 1) throw new Error(`These addresses already belong to multiple Google Contacts (${matches.map((c) => c.name).join(', ')}). Merge them first.`);

  const company = group.name.replace(/^notifications?\s+/i, '').trim() || group.name.trim();
  const name = `Notifications ${company}`.trim();
  const names = [{ givenName: 'Notifications', familyName: company }];
  const token = await gmailAccessToken(state, account), headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const phones = [...new Map([...(matches[0]?.phones ?? []), ...addresses.filter(([, value]) => !value.includes('@')).map(([, value]) => value)].map((value) => [addressKey(value), value])).values()].map((value) => ({ value }));
  const emails = [...new Map([...(matches[0]?.emails ?? []), ...addresses.filter(([, value]) => value.includes('@')).map(([, value]) => value)].map((value) => [value.toLowerCase(), value])).values()].map((value) => ({ value }));
  if (matches[0]) {
    await googleJson(await fetch(`https://people.googleapis.com/v1/${matches[0].resourceName}:updateContact?updatePersonFields=names,phoneNumbers,emailAddresses`, { method: 'PATCH', headers, body: JSON.stringify({ etag: matches[0].etag, names, phoneNumbers: phones, emailAddresses: emails }), signal: AbortSignal.timeout(20_000) }));
    resetContactCache(); return { status: 'updated' as const, name, added: missing.length };
  }
  await googleJson(await fetch('https://people.googleapis.com/v1/people:createContact', { method: 'POST', headers, body: JSON.stringify({ names, phoneNumbers: phones, emailAddresses: emails }), signal: AbortSignal.timeout(20_000) }));
  resetContactCache(); return { status: 'created' as const, name, added: addresses.length };
}

async function googleJson(response: Response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(body.error?.message || body.error || `Google HTTP ${response.status}`));
  return body;
}

const writable = async (state: AadOSState, account: MailAccount) => {
  if (!account.contactsWrite) throw new Error(`${account.email} needs to be reconnected in Settings → Mail & People to allow contact cleanup.`);
  return gmailAccessToken(state, account);
};

const contactGroupName = (value: string) => value.trim().replace(/\s+/g, ' ').slice(0, 100);
const validGroup = (value: string) => /^contactGroups\/[A-Za-z0-9_-]+$/.test(value);
const validPerson = (value: string) => /^people\/[A-Za-z0-9_-]+$/.test(value);

/** Create or rename an editable Google Contacts label. */
export async function saveContactLabel(state: AadOSState, account: MailAccount, input: { resourceName?: string; name: string }) {
  const token = await writable(state, account), name = contactGroupName(input.name);
  if (!name) throw new Error('Label name is required.');
  if (input.resourceName && !validGroup(input.resourceName)) throw new Error('Invalid Google Contacts label.');
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const result = input.resourceName
    ? await googleJson(await fetch(`https://people.googleapis.com/v1/${input.resourceName}?updateGroupFields=name&readGroupFields=metadata,groupType,name,memberCount`, { method: 'PUT', headers, body: JSON.stringify({ contactGroup: { resourceName: input.resourceName, name } }), signal: AbortSignal.timeout(20_000) }))
    : await googleJson(await fetch('https://people.googleapis.com/v1/contactGroups?readGroupFields=metadata,groupType,name,memberCount', { method: 'POST', headers, body: JSON.stringify({ contactGroup: { name } }), signal: AbortSignal.timeout(20_000) }));
  globalThis.__aadosContactLabels = undefined; // contacts themselves are unchanged
  return { resourceName: String(result.resourceName || ''), name: String(result.name || name) };
}

/** Add or remove as many as 1,000 selected contacts in one Google People API request. */
export async function modifyContactLabel(state: AadOSState, account: MailAccount, input: { resourceName: string; add?: string[]; remove?: string[] }) {
  if (!validGroup(input.resourceName)) throw new Error('Invalid Google Contacts label.');
  const add = [...new Set(input.add ?? [])].filter(validPerson).slice(0, 1000), remove = [...new Set(input.remove ?? [])].filter(validPerson).slice(0, 1000);
  if (!add.length && !remove.length) throw new Error('Select at least one contact.');
  const token = await writable(state, account), body = await googleJson(await fetch(`https://people.googleapis.com/v1/${input.resourceName}/members:modify`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...(add.length ? { resourceNamesToAdd: add } : {}), ...(remove.length ? { resourceNamesToRemove: remove } : {}) }), signal: AbortSignal.timeout(30_000) }));
  const missing = new Set<string>([...(body.notFoundResourceNames || []), ...(body.canNotRemoveLastContactGroupResourceNames || [])]);
  patchMembership(input.resourceName, add.filter((x) => !missing.has(x)), remove.filter((x) => !missing.has(x)));
  return { added: add.length, removed: remove.length, notFound: body.notFoundResourceNames || [], cannotRemove: body.canNotRemoveLastContactGroupResourceNames || [] };
}

/** Preview or apply US phone formatting. Google writes are batched and labels are preserved. */
export async function normalizeContactPhones(state: AadOSState, account: MailAccount, apply: boolean) {
  const token = await writable(state, account), fixes: { resourceName: string; etag: string; name: string; phoneNumbers: { value: string; type?: string }[]; from: string[]; to: string[] }[] = [];
  let pageToken = '';
  for (let page = 0; page < 20; page++) {
    const q = new URLSearchParams({ personFields: 'names,phoneNumbers', pageSize: '1000', ...(pageToken ? { pageToken } : {}) });
    const body = await googleJson(await fetch(`https://people.googleapis.com/v1/people/me/connections?${q}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) }));
    for (const p of body.connections || []) {
      const phones: { value?: string; type?: string }[] = p.phoneNumbers || [];
      const next = phones.map((x) => ({ value: usPhoneDisplay(String(x.value || '')) || String(x.value || ''), ...(x.type ? { type: x.type } : {}) }));
      if (next.some((x, i) => x.value !== String(phones[i].value || ''))) fixes.push({ resourceName: String(p.resourceName), etag: String(p.etag || ''), name: String(p.names?.[0]?.displayName || ''), phoneNumbers: next, from: phones.map((x) => String(x.value || '')), to: next.map((x) => x.value) });
    }
    pageToken = String(body.nextPageToken || ''); if (!pageToken) break;
  }
  const examples = fixes.slice(0, 5).map((x) => ({ name: x.name, from: x.from.join(', '), to: x.to.join(', ') }));
  if (!apply) return { count: fixes.length, examples, updated: 0 };
  let updated = 0;
  for (let i = 0; i < fixes.length; i += 200) {
    const contacts: Record<string, unknown> = {};
    for (const fix of fixes.slice(i, i + 200)) contacts[fix.resourceName] = { etag: fix.etag, phoneNumbers: fix.phoneNumbers };
    await googleJson(await fetch('https://people.googleapis.com/v1/people:batchUpdateContacts', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ contacts, updateMask: 'phoneNumbers', readMask: 'phoneNumbers' }), signal: AbortSignal.timeout(60_000) }));
    updated += Object.keys(contacts).length;
  }
  resetContactCache(); return { count: fixes.length, examples, updated };
}

/** Keep one Google contact, combine its selected details, and move the others to Google Contacts Trash. */
export async function mergeContacts(state: AadOSState, account: MailAccount, input: { keep: string; remove: string[]; name: string; phones: string[]; emails: string[] }) {
  const valid = (v: string) => /^people\/[A-Za-z0-9_-]+$/.test(v);
  if (!valid(input.keep) || !input.remove.length || input.remove.some((x) => !valid(x) || x === input.keep)) throw new Error('Invalid contacts to merge.');
  const token = await writable(state, account), headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const current = await googleJson(await fetch(`https://people.googleapis.com/v1/${input.keep}?personFields=phoneNumbers`, { headers, signal: AbortSignal.timeout(20_000) }));
  const parts = input.name.trim().split(/\s+/), firstName = parts.shift() || input.name.trim(), lastName = parts.join(' ');
  await googleJson(await fetch(`https://people.googleapis.com/v1/${input.keep}:updateContact?updatePersonFields=names,phoneNumbers,emailAddresses`, { method: 'PATCH', headers, body: JSON.stringify({ etag: current.etag, names: [{ givenName: firstName, ...(lastName ? { familyName: lastName } : {}) }], phoneNumbers: input.phones.map((phone) => ({ value: usPhoneDisplay(phone) || phone })), emailAddresses: input.emails.map((email) => ({ value: email })) }), signal: AbortSignal.timeout(20_000) }));
  for (const resource of input.remove) await googleJson(await fetch(`https://people.googleapis.com/v1/${resource}:deleteContact`, { method: 'DELETE', headers, signal: AbortSignal.timeout(20_000) }));
  patchMerge(input);
  return { removed: input.remove.length };
}

/** Reflect a merge in the cached list (one merge at a time through ~200 duplicate groups must not refetch thousands). */
function patchMerge(input: { keep: string; remove: string[]; name: string; phones: string[]; emails: string[] }) {
  globalThis.__aadosGContacts = undefined;
  const dups = globalThis.__aadosContactDuplicates;
  if (dups) dups.groups = dups.groups.filter((g) => !g.records.some((r) => r.resourceName === input.keep || input.remove.includes(r.resourceName)));
  const cached = globalThis.__aadosContactList; if (!cached) return;
  const gone = new Set(input.remove), people: Person[] = [];
  for (const p of cached.people) {
    const records = p.records.filter((r) => !gone.has(r.resourceName)).map((r) => r.resourceName === input.keep ? { ...r, name: input.name, phones: input.phones, emails: input.emails } : r);
    if (!records.length) continue;
    if (records.length === p.records.length && !records.some((r) => r.resourceName === input.keep)) { people.push(p); continue; }
    people.push({ ...p, name: records.length === 1 ? records[0].name : p.name, records,
      phones: [...new Map(records.flatMap((r) => r.phones).map((x) => [addressKey(x), x])).values()],
      emails: [...new Map(records.flatMap((r) => r.emails).map((x) => [x.toLowerCase(), x])).values()] });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  globalThis.__aadosContactList = { ...cached, people };
}
