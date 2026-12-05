import { error, fail, redirect, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { readState, updateState } from '$lib/server/aados-store';
import { outlookCredentials } from '$lib/server/outlook';
import { beginMs365OAuth, callbackPath, cleanPath, createFolder, disconnectMs365, driveQuota, listFolder, ms365Accounts, recycleItem, renameItem, searchDrive, UPLOAD_MAX } from '$lib/server/microsoft365';

// Documents → OneDrive: the owner's Microsoft 365 accounts (personal / Family / Premium). Owner only: a family member's
// own OneDrive is theirs to connect from their own sign-in, which this page does not offer yet.
const ownerOnly = (locals: App.Locals) => { if (!locals.user?.owner) throw error(403, 'OneDrive is available to the AadOS owner only.'); };
const name = (v: FormDataEntryValue | null) => String(v || '').replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);

export const load: PageServerLoad = async ({ url, locals }) => {
  ownerOnly(locals);
  const state = await readState(), accounts = ms365Accounts(state);
  const appReady = Boolean(outlookCredentials(state, 'personal').clientId && outlookCredentials(state, 'personal').clientSecret);
  const base = { accounts, appReady, redirect: `${url.origin}${callbackPath}`, uploadMax: UPLOAD_MAX, connected: url.searchParams.get('connected') || '', error: url.searchParams.get('error') || '' };
  const account = accounts.find((a) => a.id === url.searchParams.get('a')) || accounts[0];
  if (!account) return { ...base, account: null, path: '', q: '', quota: null, folder: null, items: [], listError: '' };
  const path = cleanPath(url.searchParams.get('p') || ''), q = (url.searchParams.get('q') || '').trim();
  try {
    const [quota, listing] = await Promise.all([driveQuota(account.id), q ? searchDrive(account.id, q).then((items) => ({ folder: null, items })) : listFolder(account.id, path)]);
    return { ...base, account, path, q, quota, folder: listing.folder, items: listing.items, listError: '' };
  } catch (cause) {
    return { ...base, account, path, q, quota: null, folder: null, items: [], listError: cause instanceof Error ? cause.message : 'Could not reach OneDrive.' };
  }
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
  },
  folder: async ({ request, locals }) => {
    ownerOnly(locals);
    const f = await request.formData(), n = name(f.get('name'));
    if (!n) return fail(400, { error: 'Folder name is required.' });
    try { await createFolder(String(f.get('a')), String(f.get('p') || ''), n); return { message: `Folder “${n}” created.` }; }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not create the folder.' }); }
  },
  rename: async ({ request, locals }) => {
    ownerOnly(locals);
    const f = await request.formData(), n = name(f.get('name'));
    if (!n) return fail(400, { error: 'New name is required.' });
    try { await renameItem(String(f.get('a')), String(f.get('id')), n); return { message: `Renamed to “${n}”.` }; }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not rename.' }); }
  },
  recycle: async ({ request, locals }) => {
    ownerOnly(locals);
    const f = await request.formData();
    try { await recycleItem(String(f.get('a')), String(f.get('id'))); return { message: `“${String(f.get('name') || 'Item')}” moved to the OneDrive recycle bin.` }; }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not delete.' }); }
  }
};
