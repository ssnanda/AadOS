import { layoutOf, MAILBOX_PROFILES, PAYMENT_TAGS, profileOf, tagKey } from '$lib/shared-groups';
import { checkCommunities } from '$lib/community-accounts';
import { boxes } from '$lib/server/shared-store';
import { resetContactCache } from '$lib/server/contacts';
import { security } from '$lib/server/auth';
import { fail, redirect, type Actions } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { ACCOUNT_DISCONNECTED, hasAccount, pipelineFolders, publicState, readState, updateState, updateStateDetached, type PipelineParser } from '$lib/server/aados-store';
import { beginOAuth as beginZoho, discoverAccountAndFolders } from '$lib/server/zoho';
import { beginGmailOAuth, discoverGmailFolders } from '$lib/server/gmail';
import { beginOutlookOAuth, discoverOutlookFolders, outlookCredentials, outlookServerManaged, testOutlookCredentials } from '$lib/server/outlook';
import { clearCalendarData, syncCalendars } from '$lib/server/calendar-sync';
import { syncLive } from '$lib/server/pipeline-sync';
import { calendarTimer } from '$lib/server/pipeline-scheduler';
import { communitiesChanged, sharedDb, sharedTimer, syncShared } from '$lib/server/shared-sync';
import { syncJob } from '$lib/server/sync-job';
import { runRules } from '$lib/server/mail-rules';

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

/** Tags of the mailboxes whose bills are labelled by account number, to pick from. */
async function communityTags(accountIds: string[]) {
  try {
    const list = (await boxes(await sharedDb(), accountIds)).filter((b) => profileOf(b.name).communityBills).flatMap((b) => b.tags.map((t) => t.name));
    return [...new Set(list)].filter((n) => !PAYMENT_TAGS.includes(tagKey(n))).sort((a, b) => a.localeCompare(b));
  } catch { return []; }
}

export const load: PageServerLoad = async ({ url }) => { const state = await readState(); const outlook = outlookCredentials(state), personal = outlookCredentials(state, 'personal'); return { ...publicState(state), outlookConfigured: Boolean(outlook.clientId && outlook.clientSecret), outlookServerManaged: outlookServerManaged(), outlookPersonalConfigured: Boolean(personal.clientId && personal.clientSecret), outlookPersonalClientId: personal.clientId, outlookClientId: outlook.clientId, outlookPersonalSecretHint: personal.clientSecret.slice(0, 3), outlookPersonalSecretId: state.outlook.personalSecretId || '', outlookSecretId: state.outlook.secretId || '', outlookSecretHint: outlookServerManaged() ? '' : outlook.clientSecret.slice(0, 3), memberNames: Object.fromEntries(security().members().map((m) => [m.id, m.name])), calendars: state.calendars.map((c) => ({ id: c.id, name: c.name, accountId: c.accountId, color: c.color, enabled: !state.calendarDisabled.includes(c.id) })), zohoRedirect: `${url.origin}/oauth/zoho/callback`, gmailRedirect: `${url.origin}/oauth/gmail/callback`, outlookRedirect: `${url.origin}/oauth/outlook/callback`, error: url.searchParams.get('error') || '', sharedLayout: layoutOf(state.sharedLayout), communityAccounts: state.communityAccounts ?? [], communityTags: await communityTags(state.accounts.filter((a) => a.provider === 'zoho').map((a) => a.id)), timers: { calendar: calendarTimer(), shared: sharedTimer() } }; };
export const actions: Actions = {
  // Shared mailboxes: which belong to SM NAC / SM Wozig, their order, read below (SharedLayoutEditor autosaves here).
  sharedLayout: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('layout') || '')); } catch { return fail(400, { error: 'Bad shared mailbox layout.' }); }
    const layout = layoutOf(raw);
    await updateState((state) => { state.sharedLayout = layout; });
    return { saved: 'sharedLayout' };
  },
  // Community tag per bill account number (CommunityAccountsEditor).
  communityAccounts: async ({ request }) => {
    let raw: unknown;
    try { raw = JSON.parse(String((await request.formData()).get('list') || '')); } catch { return fail(400, { error: 'Bad account list.' }); }
    const { list, error } = checkCommunities(raw, MAILBOX_PROFILES.filter((p) => p.communityBills).flatMap((p) => p.statuses.flatMap((x) => [x.key, x.name.toLowerCase()])));
    if (error) return fail(400, { error });
    await updateState((state) => { state.communityAccounts = list; });
    void communitiesChanged().catch((e) => console.warn('[aados] community labels:', e instanceof Error ? e.message : e));
    return { communities: list };
  },
  // A shared mailbox Zoho lists neither as send-as nor as a group: discovery probes this address too.
  sharedAdd: async ({ request }) => {
    const address = String((await request.formData()).get('address') || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return fail(400, { error: 'Enter the mailbox address, e.g. shop@example.com.' });
    await updateState((state) => { state.sharedExtra = [...new Set([...(state.sharedExtra ?? []), address])]; });
    return { saved: 'sharedAdd' };
  },
  create: async ({ request }) => {
    const form = await request.formData();
    // Each choice is `accountId|folderId`, so one view can mix folders from several accounts.
    const picks = form.getAll('folder').map(String).filter(Boolean).map((value) => { const at = value.indexOf('|'); return { accountId: value.slice(0, at), folderId: value.slice(at + 1) }; });
    const parser = String(form.get('parser') || '') as PipelineParser;
    const name = String(form.get('name') || '').trim();
    const focus = String(form.get('focus') || '').trim().slice(0, 400);
    if (!['shop', 'health', 'generic', 'digest'].includes(parser)) return fail(400, { error: 'Choose a view type.' });
    try { await updateState((state) => {
      const selected = picks.map((pick) => {
        const account = state.accounts.find((item) => item.id === pick.accountId);
        const folder = account?.folders.find((item) => item.id === pick.folderId);
        return account && folder ? { id: folder.id, name: folder.path || folder.name, accountId: account.id, source: account.provider } : undefined;
      }).filter((item) => item !== undefined);
      if (!selected.length || selected.length !== picks.length) throw new Error('Choose at least one regular folder or label.');
      const first = selected[0];
      const accountIds = new Set(selected.map((folder) => folder.accountId));
      const id = slug(`${accountIds.size > 1 ? 'multi' : first.accountId}-${name || parser}`);
      if (state.pipelines.some((item) => item.id === id)) throw new Error('That view name is already configured.');
      const defaultName = parser === 'shop' ? 'Shopping' : parser === 'health' ? 'Health' : first.name;
      state.pipelines.push({ id, name: name || defaultName, source: first.source, accountId: first.accountId, folderId: first.id, folderName: selected.map((folder) => folder.name).join(', '), folders: selected, parser, ...(parser === 'digest' && focus ? { focus } : {}), enabled: true, cursor: 0, lastSync: '', lastError: '' });
    }); return { created: true }; }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not create workflow.' }); }
  },
  toggle: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    try { await updateState((state) => { const workflow = state.pipelines.find((item) => item.id === id); if (!workflow) throw new Error('Email workflow not found.'); workflow.enabled = !workflow.enabled; }); }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not update workflow.' }); }
    return { toggled: id };
  },
  // Remove a view from AadOS: its stored copies, remembered deletions and review results. Mailboxes are not touched.
  remove: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    let removed = 0;
    try { await updateState((state) => {
      const workflow = state.pipelines.find((item) => item.id === id && !item.system);
      if (!workflow) throw new Error('Email view not found.');
      state.pipelines = state.pipelines.filter((item) => item.id !== id);
      const before = state.items.length;
      state.items = state.items.filter((item) => item.pipelineId !== id);
      removed = before - state.items.length;
      state.dismissed = state.dismissed.filter((d) => !d.startsWith(`${id}:`));
      if (state.digests) delete state.digests[id];
    }); }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not remove view.' }); }
    return { removedView: id, removed };
  },
  // Weekly review views: edit what the AI keeps (cached reviews re-run when this changes).
  focus: async ({ request }) => {
    const form = await request.formData(), id = String(form.get('id') || ''), focus = String(form.get('focus') || '').trim().slice(0, 400);
    try { await updateState((state) => { const w = state.pipelines.find((item) => item.id === id && item.parser === 'digest'); if (!w) throw new Error('Weekly review view not found.'); if (focus) w.focus = focus; else delete w.focus; }); }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not save.' }); }
    return { focused: id };
  },
  saveZoho: async ({ request }) => { const f=await request.formData(), id=String(f.get('clientId')||'').trim(), secret=String(f.get('clientSecret')||'').trim(); if(!id)return fail(400,{error:'Zoho Client ID is required.'}); await updateState((s)=>{s.zoho.clientId=id;if(secret)s.zoho.clientSecret=secret;s.zoho.dataCenter=String(f.get('dataCenter')||'com');}); return {saved:'zoho'}; },
  connectZoho: async ({ url }) => { let target=''; await updateState((s)=>{if(!s.zoho.clientId||!s.zoho.clientSecret)throw new Error('Save Zoho credentials first.');target=beginZoho(s,`${url.origin}/oauth/zoho/callback`,{calendar:s.accounts.some((a)=>a.provider==='zoho'&&a.calendar)});}); throw redirect(303,target); },
  saveGmail: async ({ request }) => {
    const form = await request.formData();
    const clientId = String(form.get('clientId') || '').trim();
    const clientSecret = String(form.get('clientSecret') || '').trim();
    if (!clientId) return fail(400, { error: 'Gmail Client ID is required.' });
    await updateState((state) => {
      state.gmail.clientId = clientId;
      if (clientSecret) state.gmail.clientSecret = clientSecret;
    });
    return { saved: 'gmail' };
  },
  connectGmail: async ({ url }) => {
    let target = '';
    try {
      await updateState((state) => {
        if (!state.gmail.clientId || !state.gmail.clientSecret) throw new Error('Save Gmail credentials first.');
        target = beginGmailOAuth(state, `${url.origin}/oauth/gmail/callback`);
      });
    } catch (cause) {
      return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start Gmail connection.' });
    }
    throw redirect(303, target);
  },
  saveOutlook: async ({ request }) => {
    const form = await request.formData(), clientId = String(form.get('clientId') || '').trim(), clientSecret = String(form.get('clientSecret') || '').trim(), secretId = String(form.get('secretId') || '').trim();
    const personal = form.get('kind') === 'personal';
    if (!clientId) return fail(400, { error: `${personal ? 'Outlook.com' : 'Microsoft 365'} Application (client) ID is required.` });
    // Azure shows several look-alike values; the Application (client) ID is always a GUID and the secret Value never is.
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!guid.test(clientId)) return fail(400, { error: 'Application (client) ID must look like 1c62848d-…-…-…-… (Overview → Application (client) ID). That looks like the secret Value.' });
    if (secretId && !guid.test(secretId)) return fail(400, { error: 'Secret ID looks like 90e69813-…-…-…-… (the column after Value). Leave it blank if unsure.' });
    if (clientSecret && guid.test(clientSecret)) return fail(400, { error: 'Client secrets → Value should not be an ID. Copy the Value column, not Secret ID.' });
    await updateState((state) => {
      if (personal) { state.outlook.personalClientId = clientId; if (clientSecret) state.outlook.personalClientSecret = clientSecret; state.outlook.personalSecretId = secretId; }
      else { state.outlook.clientId = clientId; if (clientSecret) state.outlook.clientSecret = clientSecret; state.outlook.secretId = secretId; }
    });
    return { saved: 'outlook' };
  },
  // Tests what is typed in the form, falling back to the saved values; saves nothing.
  testOutlook: async ({ request, url }) => {
    const f = await request.formData(), kind = f.get('kind') === 'personal' ? 'personal' : 'work';
    const saved = outlookCredentials(await readState(), kind);
    const clientId = String(f.get('clientId') || '').trim() || saved.clientId, clientSecret = String(f.get('clientSecret') || '').trim() || saved.clientSecret;
    const result = await testOutlookCredentials(kind, clientId, clientSecret, `${url.origin}/oauth/outlook/callback`);
    // ＋ Add signs in with the saved values, so say when the test passed on values that are only typed.
    const unsaved = clientId !== saved.clientId || clientSecret !== saved.clientSecret;
    if (result.ok && unsaved) return { outlookTest: { kind, ok: false, text: `These typed values work, but they are not saved: ＋ Add still uses the saved ID ${saved.clientId ? saved.clientId.slice(0, 8) + '…' : '(none)'}. Click Save.` } };
    return { outlookTest: { kind, ...result } };
  },
  connectOutlook: async ({ request, url }) => {
    const kind = (await request.formData()).get('kind') === 'personal' ? 'personal' : 'work';
    let target = '';
    try { await updateState((state) => { target = beginOutlookOAuth(state, `${url.origin}/oauth/outlook/callback`, { kind }); }); }
    catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start Outlook connection.' }); }
    throw redirect(303, target);
  },
  refreshAccount: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    try { await updateState(async (s)=>{ const account=s.accounts.find((item)=>item.id===id); if(!account)throw new Error('Account not found.'); if(account.provider==='zoho')await discoverAccountAndFolders(s,account); else if(account.provider==='gmail') await discoverGmailFolders(s,account); else await discoverOutlookFolders(s,account); }); return {refreshed:id}; }
    catch(c){return fail(400,{error:c instanceof Error?c.message:'Refresh failed.'});}
  },
  // Sync now: this account's inbox, unread mail in its other folders, and its calendars. A Zoho account also starts a
  // shared-mailbox check, which carries on in the background. Provider errors are recorded on the account.
  syncNow: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    const account = (await readState()).accounts.find((item) => item.id === id);
    if (!account) return fail(400, { error: 'Account not found.' });
    if (syncJob().running) return fail(409, { error: 'A full sync is running. Try again when it finishes.' });
    let added = 0, failed = 0;
    try {
      await updateStateDetached(async (s) => {
        if (!account.paused) ({ added, failed } = await syncLive(s, { account: id, force: true }, new Set([id])));
        failed += (await syncCalendars(s, id)).failed;
      });
    } catch (cause) { return fail(502, { error: cause instanceof Error ? cause.message : 'Sync failed.' }); }
    if (added) runRules();
    if (account.provider === 'zoho' && !account.paused) void syncShared().catch((e) => console.warn('[aados] shared mailbox sync:', e instanceof Error ? e.message : e));
    return { synced: id, added, failed };
  },
  // Re-consent with the read-only calendar scope for an existing account (Google: incremental auth, same login).
  // Google Contacts: one-time approval for personal contact display and owner-confirmed cleanup.
  enableContacts: async ({ request, url }) => {
    const id = String((await request.formData()).get('id') || '');
    let target = '';
    try {
      await updateState((s) => {
        const a = s.accounts.find((item) => item.id === id && item.provider === 'gmail');
        if (!a) throw new Error('Gmail account not found.');
        if (!s.gmail.clientId || !s.gmail.clientSecret) throw new Error('Save Gmail credentials first.');
        target = beginGmailOAuth(s, `${url.origin}/oauth/gmail/callback`, { calendar: Boolean(a.calendar), contacts: true, loginHint: a.email });
      });
    } catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start contacts authorization.' }); }
    resetContactCache();
    throw redirect(303, target);
  },
  enableCalendar: async ({ request, url }) => {
    const id = String((await request.formData()).get('id') || '');
    let target = '';
    try {
      await updateState((s) => {
        const a = s.accounts.find((item) => item.id === id);
        if (!a) throw new Error('Account not found.');
        if (a.provider === 'gmail') { if (!s.gmail.clientId || !s.gmail.clientSecret) throw new Error('Save Gmail credentials first.'); target = beginGmailOAuth(s, `${url.origin}/oauth/gmail/callback`, { calendar: true, contacts: Boolean(a.contacts), loginHint: a.email }); }
        else { if (!s.zoho.clientId || !s.zoho.clientSecret) throw new Error('Save Zoho credentials first.'); target = beginZoho(s, `${url.origin}/oauth/zoho/callback`, { calendar: true }); }
      });
    } catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start calendar authorization.' }); }
    throw redirect(303, target);
  },
  // Re-consent with change access (Gmail gmail.modify; Zoho messages UPDATE+DELETE): delete to Trash and mark read/unread.
  allowChanges: async ({ request, url }) => {
    const id = String((await request.formData()).get('id') || '');
    let target = '';
    try {
      await updateState((s) => {
        const a = s.accounts.find((item) => item.id === id);
        if (!a) throw new Error('Account not found.');
        target = a.provider === 'gmail' ? beginGmailOAuth(s, `${url.origin}/oauth/gmail/callback`, { calendar: Boolean(a.calendar), contacts: Boolean(a.contacts), loginHint: a.email }) : a.provider === 'outlook' ? beginOutlookOAuth(s, `${url.origin}/oauth/outlook/callback`, { kind: a.msKind === 'personal' ? 'personal' : 'work', loginHint: a.email }) : beginZoho(s, `${url.origin}/oauth/zoho/callback`, { calendar: Boolean(a.calendar) });
      });
    } catch (cause) { return fail(400, { error: cause instanceof Error ? cause.message : 'Could not start authorization.' }); }
    throw redirect(303, target);
  },
  // Per-calendar on/off: a disabled calendar stays listed but is not synced or shown.
  // Checkbox (auto-saved): `on` sets the state explicitly, so a repeated submit never flips it back.
  toggleCalendar: async ({ request }) => {
    const f = await request.formData();
    const id = String(f.get('id') || ''), on = f.get('on') === 'true';
    await updateState((s) => {
      if (!s.calendars.some((c) => c.id === id)) return;
      if (on) s.calendarDisabled = s.calendarDisabled.filter((x) => x !== id);
      else if (!s.calendarDisabled.includes(id)) { s.calendarDisabled.push(id); s.events = s.events.filter((e) => e.calendarId !== id); delete s.calendarSync[id]; }
    });
    return { calendarToggled: id };
  },
  clearCalendar: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    await updateState((s) => { clearCalendarData(s, id); });
    return { calendarCleared: id };
  },
  // Per-account checkboxes (auto-saved): Email = mail syncs and shows in AadOS (`paused` = off); Calendar = its calendars
  // sync and show (`calendarOff`, keeping the grant). Turning Calendar on without a grant goes through enableCalendar.
  setSync: async ({ request }) => {
    const f = await request.formData();
    const id = String(f.get('id') || ''), kind = String(f.get('kind') || ''), on = f.get('on') === 'true';
    await updateState((s) => {
      const a = s.accounts.find((item) => item.id === id); if (!a) return;
      if (kind === 'mail') a.paused = !on;
      if (kind === 'calendar') a.calendarOff = !on;
      if (kind === 'contacts') a.contactsOff = !on;
    });
    if (kind === 'contacts') resetContactCache();
    return { toggled: id };
  },
  // Privacy: remove this account's synced copies from AadOS. The mailbox is untouched; a sync brings mail back.
  purgeAccountData: async ({ request, locals }) => {
    if (!locals.user?.owner) return fail(403, { error: 'Owner access required.' });
    const fields = await request.formData();
    if (fields.get('confirmation') !== 'PURGE') return fail(400, { error: 'Type PURGE to confirm.' });
    const id = String(fields.get('id') || '');
    if (!id) return fail(400, { error: 'Select an account.' });
    let removed = 0;
    await updateState((s) => {
      const owner = (item: { pipelineId: string; accountId?: string }) => item.accountId || s.pipelines.find((p) => p.id === item.pipelineId)?.accountId;
      const before = s.items.length;
      s.items = s.items.filter((item) => owner(item) !== id);
      removed = before - s.items.length;
    });
    return { purged: id, removed };
  },
  // Views on the account stay (paused, error shown) so synced items are never lost.
  disconnectAccount: async ({ request }) => {
    const id = String((await request.formData()).get('id') || '');
    await updateState((s)=>{ s.accounts=s.accounts.filter((item)=>item.id!==id); for(const p of s.pipelines.filter((item)=>pipelineFolders(item).some((f)=>f.accountId===id))){p.lastError=ACCOUNT_DISCONNECTED;if(!hasAccount(s,p))p.enabled=false;} });
    return {disconnected:id};
  }
};
