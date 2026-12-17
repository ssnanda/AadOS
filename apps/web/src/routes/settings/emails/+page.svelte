<script lang="ts">
  import { onMount } from 'svelte';
  import { invalidateAll } from '$app/navigation';
  import { enhance } from '$app/forms';
  import SharedLayoutEditor from '$lib/components/SharedLayoutEditor.svelte';
  import CommunityAccountsEditor from '$lib/components/CommunityAccountsEditor.svelte';
  import type { SubmitFunction } from '@sveltejs/kit';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  let error = $derived(form && 'error' in form ? form.error : data.error);
  const outlookTest = $derived(form && 'outlookTest' in form ? form.outlookTest : undefined);
  let zohoAccounts = $derived(data.accounts.filter((a) => a.provider === 'zoho').sort((a, b) => a.email.localeCompare(b.email)));
  let gmailAccounts = $derived(data.accounts.filter((a) => a.provider === 'gmail').sort((a, b) => a.email.localeCompare(b.email)));
  let outlookAccounts = $derived(data.accounts.filter((a) => a.provider === 'outlook' && a.msKind === 'personal').sort((a, b) => a.email.localeCompare(b.email)));
  let m365Accounts = $derived(data.accounts.filter((a) => a.provider === 'outlook' && a.msKind !== 'personal').sort((a, b) => a.email.localeCompare(b.email)));
  let selectedProvider = $state<'zoho' | 'gmail' | 'outlook' | 'm365'>(data.accounts.some((a) => a.provider === 'zoho') ? 'zoho' : data.accounts.some((a) => a.provider === 'gmail') ? 'gmail' : 'outlook');
  let selectedAccount = $state('');
  let homepageUrl = $derived(data.zohoRedirect.replace('/oauth/zoho/callback', ''));
  async function copy(value: string) { await navigator.clipboard.writeText(value); }
  // Sync checkboxes save the moment they change (no Save button); the page keeps its scroll position.
  const autosave: SubmitFunction = () => async ({ update }) => { await update({ reset: false }); };
  const save = (e: Event & { currentTarget: HTMLInputElement }) => { const f = e.currentTarget.form; if (!f) return; (f.elements.namedItem('on') as HTMLInputElement).value = String(e.currentTarget.checked); f.requestSubmit(); };
  let syncing = $state('');
  const syncNow: SubmitFunction = ({ formData }) => { syncing = String(formData.get('id')); return async ({ update }) => { try { await update({ reset: false }); } finally { syncing = ''; } }; };
  // Next runs come from the server's timers. Own mail has no timer: it syncs while Emails is open.
  let now = $state(0);
  onMount(() => { now = Date.now(); const t = setInterval(() => (now = Date.now()), 15_000); return () => clearInterval(t); });
  const nextRun = (t: { from: number; every: number }) => (now && t.from ? new Date(t.from + Math.max(1, Math.ceil((now - t.from) / t.every)) * t.every).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
  const nextText = (a: (typeof data.accounts)[number]) => {
    const shared = a.provider === 'zoho' && !a.paused ? nextRun(data.timers.shared) : '', calendar = a.calendar && !a.calendarOff ? nextRun(data.timers.calendar) : '';
    return ['Next:', [a.paused ? '' : 'email when Emails is open', shared && `shared mailboxes ${shared}`, calendar && `calendar ${calendar}`].filter(Boolean).join(' · ')].join(' ');
  };
  const accountStatus = (a: (typeof data.accounts)[number]) => {
    if (a.lastError) return { label: /expired|revoked|sign.?in|oauth|token|auth/i.test(a.lastError) ? 'Reconnect' : 'Error', tone: 'error', title: a.lastError };
    const active = [!a.paused ? 'Email' : '', a.calendar && !a.calendarOff ? 'Calendar' : '', a.provider === 'gmail' && a.contacts && !a.contactsOff ? 'Contacts' : ''].filter(Boolean);
    if (!active.length) return { label: 'Paused', tone: 'paused', title: 'All syncing is paused' };
    return { label: 'Connected', tone: 'ok', title: active.join(', ') };
  };
  let purgeDialog: HTMLDialogElement;
  let purgeAccount = $state<{ id: string; email: string } | null>(null);
  let confirmation = $state('');
  let purging = $state(false);
  let purgeError = $state('');
  let purgeResult = $state('');
  function askPurge(account: typeof data.accounts[number] | null) {
    purgeAccount = account ? { id: account.id, email: account.email || account.id } : null;
    confirmation = purgeError = purgeResult = '';
    purgeDialog.showModal();
  }
  async function submitPurge(event: SubmitEvent) {
    if (purging || confirmation !== 'PURGE') { event.preventDefault(); return; }
    if (purgeAccount) return; // Submit the existing account-specific form action.
    event.preventDefault();
    purging = true;
    purgeError = '';
    try {
      const response = await fetch('/sync/purge', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirmation })
      });
      const result = await response.json();
      if (!response.ok) { purgeError = result.error || 'Purge failed.'; return; }
      purgeResult = `Removed ${result.purged} local email copies.`;
      purgeDialog.close();
      void invalidateAll();
    } catch { purgeError = 'Could not confirm the result. Refresh before retrying.'; }
    finally { purging = false; confirmation = ''; }
  }
</script>
{#snippet accountList(list: typeof data.accounts)}{#if list.length}<ul class="accounts">{#each list as a (a.id)}{@const full = a.canModify && a.canSend && ((a.provider !== 'gmail' && a.provider !== 'outlook') || a.canFilter)}
<li id={`acct-${a.id}`}>
  <div class="ahead"><strong title={a.email}>{a.email || a.id}</strong>{#if a.ownerId}<span class="pill" title="Linked by a family member — their mail and calendar are private to them">{data.memberNames[a.ownerId] || 'Family'}'s</span>{/if}<span class="pill" class:ok={full} title={full ? 'Delete to Trash, mark read/unread, send, Gmail filters' : 'AadOS can only read this mailbox'}>{full ? 'Full access' : 'Read-only'}</span>{#if a.calendarWrite && !a.calendarOff}<span class="pill ok" title="AadOS can add and edit events">Calendar editing</span>{/if}
    <small>{a.messages.toLocaleString()} emails · {a.folders.length} {a.provider==='gmail'?'labels':'folders'} · {a.lastSync ? `synced ${new Date(a.lastSync).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'not synced yet'}</small>
    {#if !a.paused || (a.calendar && !a.calendarOff)}<form class="now" method="POST" action="?/syncNow" use:enhance={syncNow}><input type="hidden" name="id" value={a.id}><button class="link" disabled={Boolean(syncing)}>{syncing === a.id ? 'Syncing…' : '↻ Sync now'}</button></form>{/if}</div>
  {#if !a.paused || (a.calendar && !a.calendarOff)}<small class="next">{#if form && 'synced' in form && form.synced === a.id}<b>{[form.added ? `${form.added} new` : '', form.failed ? 'Sync had errors' : form.added ? '' : 'Up to date'].filter(Boolean).join(' · ')}</b> · {/if}{nextText(a)}</small>{/if}
  {#if a.lastError}<small class="err">{a.lastError}</small>{/if}{#if a.calendarError}<small class="err">Calendar: {a.calendarError}</small>{/if}
  <div class="sync">
    <form method="POST" action="?/setSync" use:enhance={autosave}><input type="hidden" name="id" value={a.id}><input type="hidden" name="kind" value="mail"><input type="hidden" name="on" value={String(!a.paused)}><label class="chk"><input type="checkbox" checked={!a.paused} onchange={save}> ✉ Email</label></form>
    {#if a.calendar}<form method="POST" action="?/setSync" use:enhance={autosave}><input type="hidden" name="id" value={a.id}><input type="hidden" name="kind" value="calendar"><input type="hidden" name="on" value={String(!a.calendarOff)}><label class="chk"><input type="checkbox" checked={!a.calendarOff} onchange={save}> ▦ Calendar</label></form>
      {#if !a.calendarWrite}<form method="POST" action="?/enableCalendar"><input type="hidden" name="id" value={a.id}><button class="link" title="One-time approval so AadOS can add and edit events">Allow editing</button></form>{/if}
    {:else if a.provider !== 'outlook'}<form method="POST" action="?/enableCalendar"><input type="hidden" name="id" value={a.id}><label class="chk" title="Opens {a.provider === 'gmail' ? 'Google' : 'Zoho'} to grant calendar access"><input type="checkbox" onchange={(e) => e.currentTarget.form?.requestSubmit()}> ▦ Calendar</label></form>{/if}
    {#if a.provider === 'gmail'}{#if a.contacts}<form method="POST" action="?/setSync" use:enhance={autosave}><input type="hidden" name="id" value={a.id}><input type="hidden" name="kind" value="contacts"><input type="hidden" name="on" value={String(!a.contactsOff)}><label class="chk" title="Personal Google Contacts for names, messages, duplicate cleanup and phone formatting"><input type="checkbox" checked={!a.contactsOff} onchange={save}> 👤 Contacts</label></form>
      {#if !a.contactsWrite}<form method="POST" action="?/enableContacts"><input type="hidden" name="id" value={a.id}><button class="link" title="One-time Google approval so AadOS can create and update contacts">Allow contact editing</button></form>{/if}
      {:else}<form method="POST" action="?/enableContacts"><input type="hidden" name="id" value={a.id}><label class="chk" title="Opens Google to allow personal contact access and owner-approved cleanup"><input type="checkbox" onchange={(e) => e.currentTarget.form?.requestSubmit()}> 👤 Contacts</label></form>{/if}{/if}
    {#if a.calendar && !a.calendarOff && data.calendars.some((c) => c.accountId === a.id)}<span class="div"></span>{#each data.calendars.filter((c) => c.accountId === a.id) as c (c.id)}<form method="POST" action="?/toggleCalendar" use:enhance={autosave}><input type="hidden" name="id" value={c.id}><input type="hidden" name="on" value={String(c.enabled)}><label class="chk cal"><input type="checkbox" checked={c.enabled} onchange={save}><i style="background:{c.color || '#3157de'}"></i>{c.name}</label></form>{/each}{/if}
  </div>
  <div class="acts">
    {#if !full}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="primary" title="One-time approval at {a.provider === 'gmail' ? 'Google' : 'Zoho'}: delete to Trash, mark read/unread, send what you write{a.provider === 'gmail' ? ', Gmail filters' : ''}">Allow changes</button></form>{/if}
    {#if a.lastError}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="primary">Reconnect</button></form>{/if}
    <form method="POST" action="?/refreshAccount"><input type="hidden" name="id" value={a.id}><button class="link" title="Reload folders/labels">↻ Reload folders</button></form>
    <span class="sp"></span>
    {#if a.calendar}<form method="POST" action="?/clearCalendar" onsubmit={(e) => { if (!confirm('Remove this account\'s synced calendar data from AadOS?')) e.preventDefault(); }}><input type="hidden" name="id" value={a.id}><button class="quiet danger">Clear calendar</button></form>{/if}
    <button type="button" class="quiet danger" onclick={() => askPurge(a)}>Clear data</button>
    <form method="POST" action="?/disconnectAccount"><input type="hidden" name="id" value={a.id}><button class="quiet danger">Disconnect</button></form>
  </div>
</li>{/each}</ul>{/if}{/snippet}
<svelte:head><title>Mail &amp; People · Settings · AadOS</title></svelte:head>
<main>{#if error}<div class="alert">{error}</div>{/if}
<div class="connections-head"><h2 class="vh" id="connections">Connected accounts <small>{data.accounts.length}</small></h2><div class="add-menu"><button class="add-trigger" type="button" aria-haspopup="true">＋ Add</button><div class="add-options">
  <form method="POST" action="?/connectZoho"><button><span class="zoho">Z</span>Zoho Mail</button></form>
  <form method="POST" action="?/connectGmail"><button><span class="gmail">G</span>Gmail</button></form>
  {#if data.outlookPersonalConfigured}<form method="POST" action="?/connectOutlook"><input type="hidden" name="kind" value="personal"><button><span class="outlook">O</span>Outlook.com</button></form>
  {:else}<button class="unavailable" type="button" onclick={() => { selectedProvider = 'outlook'; selectedAccount = ''; }} title="Outlook.com app is not set up"><span class="outlook">O</span>Outlook.com <small>Setup needed</small></button>{/if}
  {#if data.outlookConfigured}<form method="POST" action="?/connectOutlook"><input type="hidden" name="kind" value="work"><button><span class="outlook">M</span>Microsoft 365</button></form>
  {:else}<button class="unavailable" type="button" onclick={() => { selectedProvider = 'm365'; selectedAccount = ''; }} title="Microsoft 365 app is not set up"><span class="outlook">M</span>Microsoft 365 <small>Setup needed</small></button>{/if}
</div></div></div>
<div class="connections-layout"><nav class="account-tree" aria-label="Connected email accounts">
  <button class:active={selectedProvider === 'zoho' && !selectedAccount} onclick={() => { selectedProvider = 'zoho'; selectedAccount = ''; }}><span class="branch">▾</span><span class="zoho icon">Z</span><strong>Zoho Mail</strong><small>{zohoAccounts.length}</small></button>
  <ul>{#each zohoAccounts as a (a.id)}{@const status = accountStatus(a)}<li><button class="acct-select" class:active={selectedAccount === a.id} onclick={() => { selectedProvider = 'zoho'; selectedAccount = a.id; }} title={a.email}><span>└ {a.email}</span>{#if !a.lastError}<i title={status.title} class:paused={status.tone === 'paused'}>{status.label}</i>{/if}</button>{#if a.lastError}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="tree-reconnect" title={a.lastError}>Reconnect</button></form>{/if}</li>{/each}</ul>
  <button class:active={selectedProvider === 'gmail' && !selectedAccount} onclick={() => { selectedProvider = 'gmail'; selectedAccount = ''; }}><span class="branch">▾</span><span class="gmail icon">G</span><strong>Gmail</strong><small>{gmailAccounts.length}</small></button>
  <ul>{#each gmailAccounts as a (a.id)}{@const status = accountStatus(a)}<li><button class="acct-select" class:active={selectedAccount === a.id} onclick={() => { selectedProvider = 'gmail'; selectedAccount = a.id; }} title={a.email}><span>└ {a.email}</span>{#if !a.lastError}<i title={status.title} class:paused={status.tone === 'paused'}>{status.label}</i>{/if}</button>{#if a.lastError}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="tree-reconnect" title={a.lastError}>Reconnect</button></form>{/if}</li>{/each}</ul>
  <button class:active={selectedProvider === 'outlook' && !selectedAccount} onclick={() => { selectedProvider = 'outlook'; selectedAccount = ''; }}><span class="branch">▾</span><span class="outlook icon">O</span><strong>Outlook.com</strong><small>{outlookAccounts.length}</small></button>
  <ul>{#each outlookAccounts as a (a.id)}{@const status = accountStatus(a)}<li><button class="acct-select" class:active={selectedAccount === a.id} onclick={() => { selectedProvider = 'outlook'; selectedAccount = a.id; }} title={a.email}><span>└ {a.email}</span>{#if !a.lastError}<i title={status.title} class:paused={status.tone === 'paused'}>{status.label}</i>{/if}</button>{#if a.lastError}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="tree-reconnect" title={a.lastError}>Reconnect</button></form>{/if}</li>{/each}</ul>
  <button class:active={selectedProvider === 'm365' && !selectedAccount} onclick={() => { selectedProvider = 'm365'; selectedAccount = ''; }}><span class="branch">▾</span><span class="outlook icon">M</span><strong>Microsoft 365</strong><small>{m365Accounts.length}</small></button>
  <ul>{#each m365Accounts as a (a.id)}{@const status = accountStatus(a)}<li><button class="acct-select" class:active={selectedAccount === a.id} onclick={() => { selectedProvider = 'm365'; selectedAccount = a.id; }} title={a.email}><span>└ {a.email}</span>{#if !a.lastError}<i title={status.title} class:paused={status.tone === 'paused'}>{status.label}</i>{/if}</button>{#if a.lastError}<form method="POST" action="?/allowChanges"><input type="hidden" name="id" value={a.id}><button class="tree-reconnect" title={a.lastError}>Reconnect</button></form>{/if}</li>{/each}</ul>
</nav><div class="provider-panel">
{#if selectedProvider === 'zoho'}
<section class="conn" id="zoho"><div class="outer"><div class="provider"><span class="zoho">Z</span><div><h2>Zoho Mail</h2><p>{zohoAccounts.length?`${zohoAccounts.length} connected`:'Not connected'}</p></div><i class="dot" class:ok={zohoAccounts.length>0} title={zohoAccounts.length?'Connected':'Not connected'}></i></div>{@render accountList(selectedAccount ? zohoAccounts.filter((a) => a.id === selectedAccount) : zohoAccounts)}
{#if zohoAccounts.length}<SharedLayoutEditor layout={data.sharedLayout} /><CommunityAccountsEditor list={data.communityAccounts} tags={data.communityTags} />{/if}
<details class="setup" open={!data.configured}><summary>Zoho API Console app credentials &amp; setup</summary><ol>
  <li><a href="https://api-console.zoho.com/" target="_blank" rel="noreferrer">Open Zoho API Console ↗</a> and sign in with the personal Zoho account you will connect.</li>
  <li>Select <strong>Add Client</strong>, then <strong>Server-based Applications</strong>.</li>
  <li>Enter these values:<div class="values"><span>Client name</span><code>AadOS</code><button type="button" onclick={() => copy('AadOS')}>Copy</button><span>Homepage URL</span><code>{homepageUrl}</code><button type="button" onclick={() => copy(homepageUrl)}>Copy</button><span>Authorized redirect URI</span><code>{data.zohoRedirect}</code><button type="button" onclick={() => copy(data.zohoRedirect)}>Copy</button></div></li>
  <li>Create the client, then copy its Client ID and Client Secret below.</li>
  <li>Choose the data center matching the account domain: <code>zoho.com</code> → <code>com</code>, <code>zoho.eu</code> → <code>eu</code>, and so on.</li>
  <li>Save, then connect Zoho. AadOS requests read-only access to accounts, regular folders, and messages. No Organization ID is needed.</li>
</ol>
<form method="POST" action="?/saveZoho" class="grid"><label>Client ID<input name="clientId" required></label><label>Client secret<input name="clientSecret" type="password" placeholder={data.configured?'Saved — leave blank to keep':''}></label><label>Data center<select name="dataCenter" value={data.dataCenter}><option>com</option><option>eu</option><option>in</option><option>com.au</option><option>jp</option><option>ca</option><option>sa</option></select></label><label>Redirect URI<input value={data.zohoRedirect} readonly></label><button>Save Zoho</button></form></details>{#if zohoAccounts.length}<p class="hint">For a different Zoho login, sign out of Zoho first or use a private window.</p>{/if}</div></section>
{:else if selectedProvider === 'gmail'}
<section class="conn" id="gmail"><div class="outer"><div class="provider"><span class="gmail">G</span><div><h2>Gmail</h2><p>{gmailAccounts.length?`${gmailAccounts.length} connected`:'Not connected'}</p></div><i class="dot" class:ok={gmailAccounts.length>0} title={gmailAccounts.length?'Connected':'Not connected'}></i></div>{@render accountList(selectedAccount ? gmailAccounts.filter((a) => a.id === selectedAccount) : gmailAccounts)}
<details class="setup" open={!data.gmailConfigured}><summary>Google Cloud OAuth app credentials &amp; setup</summary><ol>
  <li><a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com" target="_blank" rel="noreferrer">Open Gmail API in Google Cloud ↗</a>, select or create a project, and enable the API. Enable the <a href="https://console.cloud.google.com/apis/library/people.googleapis.com" target="_blank" rel="noreferrer">People API ↗</a> in the same project.</li>
  <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform ↗</a>. Configure the app as <strong>External</strong>, use <strong>AadOS</strong> as the app name, and add your email as the support and developer contact.</li>
  <li>Under Audience, add the Gmail address you will connect as a test user while the app is in testing.</li>
  <li>Under Data Access, add <code>https://www.googleapis.com/auth/gmail.readonly</code> and <code>https://www.googleapis.com/auth/contacts</code>. The Contacts scope is required to create and update Google Contacts.</li>
  <li>Open <strong>Google Auth Platform → Clients</strong>, select <strong>Create client</strong>, then choose <strong>Web application</strong>. Do not use a Desktop client; Desktop clients do not have a redirect-URI field.</li>
  <li>Set the name, then find <strong>Authorized redirect URIs</strong>, select <strong>+ Add URI</strong>, and paste the redirect URI below. <strong>Authorized JavaScript origins can stay empty.</strong><div class="values"><span>Client name</span><code>AadOS</code><button type="button" onclick={() => copy('AadOS')}>Copy</button><span>Authorized redirect URI</span><code>{data.gmailRedirect}</code><button type="button" onclick={() => copy(data.gmailRedirect)}>Copy</button></div></li>
  <li>Create the client, copy its Client ID and Client Secret below, save, then connect Gmail. AadOS reads regular user labels and messages only.</li>
</ol>
<form method="POST" action="?/saveGmail" class="grid"><label>Client ID<input name="clientId" required></label><label>Client secret<input name="clientSecret" type="password" placeholder={data.gmailConfigured?'Saved — leave blank to keep':''}></label><label class="wide">Redirect URI<input value={data.gmailRedirect} readonly></label><button>Save Gmail</button></form></details></div></section>

{:else if selectedProvider === 'outlook'}
<section class="conn" id="outlook"><div class="outer"><div class="provider"><span class="outlook">O</span><div><h2>Outlook.com</h2><p>{outlookAccounts.length?`${outlookAccounts.length} connected`:'Not connected'}</p></div><i class="dot" class:ok={outlookAccounts.length>0} title={outlookAccounts.length?'Connected':'Not connected'}></i></div>{@render accountList(selectedAccount ? outlookAccounts.filter((a) => a.id === selectedAccount) : outlookAccounts)}
<p class="hint">Personal Microsoft accounts: Outlook.com, Hotmail, Live, MSN.</p>
<details class="setup" open={!data.outlookPersonalConfigured || outlookTest?.kind === 'personal'}><summary>Outlook.com app credentials &amp; setup</summary><ol>
  <li><strong>Try Azure for free</strong> at <a href="https://azure.microsoft.com/free" target="_blank" rel="noreferrer">azure.microsoft.com/free ↗</a>, signed in with the same Outlook.com/Live account (one time; the card is only an identity check).</li>
  <li>In the <a href="https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Azure portal ↗</a>: avatar → <strong>Switch directory</strong> → <strong>Default Directory</strong>. Then <strong>App registrations → + New registration</strong>.</li>
  <li><strong>Name</strong>: <code>AadOS</code>. <strong>Supported account types</strong>: <strong>Personal accounts only</strong>. <strong>Redirect URI</strong>: <strong>Select a platform → Web</strong>, paste the URI below. <strong>Register</strong>.<div class="values"><span>Name</span><code>AadOS</code><button type="button" onclick={() => copy('AadOS')}>Copy</button><span>Redirect URI (Web)</span><code>{data.outlookRedirect}</code><button type="button" onclick={() => copy(data.outlookRedirect)}>Copy</button></div></li>
  <li><strong>Manage → API permissions → + Add a permission → Microsoft Graph → Delegated permissions</strong>: tick <code>Mail.ReadWrite</code> and <code>Mail.Send</code> → <strong>Add permissions</strong>. <code>User.Read</code> is already there.</li>
  <li><strong>Manage → Certificates &amp; secrets → + New client secret → Add</strong>. Copy the <strong>Value</strong> column (shown once), <em>not</em> <strong>Secret ID</strong>.</li>
  <li><strong>Overview</strong>: copy <strong>Application (client) ID</strong>, <em>not</em> Directory (tenant) ID or Object ID.</li>
  <li>Paste both below, <strong>Save Outlook.com</strong>, then <strong>＋ Add → Outlook.com</strong>.</li>
</ol>
<form method="POST" action="?/saveOutlook" class="grid" use:enhance={() => async ({ update }) => update({ reset: false })}><input type="hidden" name="kind" value="personal"><label>Overview › Application (client) ID<input name="clientId" required value={data.outlookPersonalClientId} placeholder="Overview → Application (client) ID"></label><label>Certificates &amp; secrets › Client secrets › Value{#if data.outlookPersonalConfigured && data.outlookPersonalSecretHint} <small class="saved">saved: <code>{data.outlookPersonalSecretHint}*****</code></small>{/if}<input name="clientSecret" type="password" autocomplete="new-password" placeholder={data.outlookPersonalConfigured?`Saved: ${data.outlookPersonalSecretHint}***** — leave blank to keep`:'Value column, not Secret ID'}></label><label>Certificates &amp; secrets › Client secrets › Secret ID <small>(optional, to tell secrets apart)</small><input name="secretId" value={data.outlookPersonalSecretId} placeholder="90e69813-…"></label><label class="wide">Redirect URI<input value={data.outlookRedirect} readonly></label><button>Save Outlook.com</button><button formaction="?/testOutlook" formnovalidate class="test">Test</button>{#if outlookTest?.kind === 'personal'}<p class="wide testres" class:ok={outlookTest.ok}>{outlookTest.ok ? '✓' : '✕'} {outlookTest.text}</p>{/if}</form></details></div></section>
{:else}
<section class="conn" id="m365"><div class="outer"><div class="provider"><span class="outlook">M</span><div><h2>Microsoft 365</h2><p>{m365Accounts.length?`${m365Accounts.length} connected`:'Not connected'}</p></div><i class="dot" class:ok={m365Accounts.length>0} title={m365Accounts.length?'Connected':'Not connected'}></i></div>{@render accountList(selectedAccount ? m365Accounts.filter((a) => a.id === selectedAccount) : m365Accounts)}
{#if data.outlookServerManaged}<p class="hint">Using the server's Microsoft 365 app.</p>
{:else}
<details class="setup" open={!data.outlookConfigured || outlookTest?.kind === 'work'}><summary>Microsoft 365 app credentials &amp; setup</summary><ol>
  <li>Sign in to <a href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade" target="_blank" rel="noreferrer">Entra App registrations ↗</a> with a work account → <strong>+ New registration</strong>.</li>
  <li><strong>Name</strong>: <code>AadOS</code>. <strong>Supported account types</strong>: <strong>Accounts in any organizational directory</strong>. <strong>Redirect URI</strong>: <strong>Select a platform → Web</strong>, paste the URI below. <strong>Register</strong>.<div class="values"><span>Name</span><code>AadOS</code><button type="button" onclick={() => copy('AadOS')}>Copy</button><span>Redirect URI (Web)</span><code>{data.outlookRedirect}</code><button type="button" onclick={() => copy(data.outlookRedirect)}>Copy</button></div></li>
  <li><strong>Manage → API permissions → + Add a permission → Microsoft Graph → Delegated permissions</strong>: <code>Mail.ReadWrite</code>, <code>Mail.Send</code>. Your organization may require admin consent.</li>
  <li><strong>Manage → Certificates &amp; secrets → + New client secret</strong>: copy <strong>Value</strong> (not Secret ID). <strong>Overview</strong>: copy <strong>Application (client) ID</strong>.</li>
  <li>Paste both below, <strong>Save Microsoft 365</strong>, then <strong>＋ Add → Microsoft 365</strong>.</li>
</ol>
<form method="POST" action="?/saveOutlook" class="grid" use:enhance={() => async ({ update }) => update({ reset: false })}><input type="hidden" name="kind" value="work"><label>Overview › Application (client) ID<input name="clientId" required value={data.outlookClientId} placeholder="Overview → Application (client) ID"></label><label>Certificates &amp; secrets › Client secrets › Value{#if data.outlookConfigured && data.outlookSecretHint} <small class="saved">saved: <code>{data.outlookSecretHint}*****</code></small>{/if}<input name="clientSecret" type="password" autocomplete="new-password" placeholder={data.outlookConfigured?`Saved: ${data.outlookSecretHint}***** — leave blank to keep`:'Value column, not Secret ID'}></label><label>Certificates &amp; secrets › Client secrets › Secret ID <small>(optional, to tell secrets apart)</small><input name="secretId" value={data.outlookSecretId} placeholder="90e69813-…"></label><label class="wide">Redirect URI<input value={data.outlookRedirect} readonly></label><button>Save Microsoft 365</button><button formaction="?/testOutlook" formnovalidate class="test">Test</button>{#if outlookTest?.kind === 'work'}<p class="wide testres" class:ok={outlookTest.ok}>{outlookTest.ok ? '✓' : '✕'} {outlookTest.text}</p>{/if}</form></details>
{/if}</div></section>
{/if}
</div></div>

<section class="purge-area">
  <button type="button" class="quiet danger" onclick={() => askPurge(null)}>Purge emails</button>
  <small>All accounts · AadOS copies only</small>
  <span role="status">{purgeResult || (form && 'purged' in form ? `Removed ${form.removed} local email copies.` : '')}</span>
</section>
<dialog bind:this={purgeDialog} aria-labelledby="purge-title" oncancel={(e) => { if (purging) e.preventDefault(); }}>
  <form method="POST" action="?/purgeAccountData" onsubmit={submitPurge}>
    <h2 id="purge-title">Purge emails from AadOS?</h2>
    <strong>{purgeAccount?.email ?? 'All accounts'}</strong>
    <p>This clears local email copies. Your provider’s mailbox and the separate shared mailbox cache stay unchanged. Everything you set on emails in AadOS is kept and returns when they sync again.</p>
    {#if purgeAccount}
      <input type="hidden" name="id" value={purgeAccount.id}>
    {/if}
    <label>Type <b>PURGE</b> to confirm
      <input name="confirmation" bind:value={confirmation} autocomplete="off" spellcheck="false" required pattern="PURGE" disabled={purging}>
    </label>
    {#if purgeError}<p role="alert">{purgeError}</p>{/if}
    <footer>
      <button type="button" class="quiet" disabled={purging} onclick={() => purgeDialog.close()}>Cancel</button>
      <button class="confirm-purge" disabled={purging || confirmation !== 'PURGE'}>{purging ? 'Purging…' : 'Purge emails'}</button>
    </footer>
  </form>
</dialog>
</main>
<style>
  .purge-area,dialog footer{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin-top:16px}
  .purge-area{border-top:1px solid #e1e5ef;padding-top:12px}
  dialog{width:min(420px,90vw);box-sizing:border-box;border:0;border-radius:14px;padding:22px;color:#25314c}
  dialog::backdrop{background:#121c3866}
  dialog h2{margin:0 0 10px;font-size:18px}
  dialog p{font-size:14px;line-height:1.45}
  dialog input{display:block;box-sizing:border-box;width:100%;padding:9px;margin-top:6px;border:1px solid #abb7cd;border-radius:6px}
  dialog footer{justify-content:flex-end}
  .confirm-purge{background:#b32439;color:white;border:0;border-radius:7px;padding:9px 14px;cursor:pointer}
  .confirm-purge:disabled{opacity:.45;cursor:not-allowed}
  .sync{display:flex;flex-wrap:wrap;gap:6px 16px;align-items:center;margin:4px 0 2px}.sync form{margin:0}.sync .chk{display:inline-flex;gap:6px;align-items:center;font-size:13px;font-weight:600;color:#29344c;cursor:pointer}.sync .cal{font-weight:500;font-size:12px;color:#43516c}.sync .cal i{width:9px;height:9px;border-radius:50%}.sync .div{width:1px;height:16px;background:#e3e8f1}
  .link{border:0;background:none;padding:0;color:#3157de;font-size:12px;font-weight:600;cursor:pointer}
  .outer>summary{list-style:none;cursor:pointer}.outer>summary::-webkit-details-marker{display:none}.outer>summary .provider{margin:0}.outer[open]>summary .provider{margin-bottom:17px}
  .dot{margin-left:auto;width:12px;height:12px;border-radius:50%;background:#e0485b;box-shadow:0 0 0 4px #fde8eb}.dot.ok{background:#2fb96b;box-shadow:0 0 0 4px #def5e8}
  .outer>summary:after{content:'▾';color:#8a95a8;margin-left:12px}.outer[open]>summary:after{content:'▴'}
  .conn{padding:16px 20px}
  .connections-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:14px}.vh{margin:0;scroll-margin-top:12px;font-size:16px}.vh small{display:inline-grid;place-items:center;min-width:20px;height:20px;margin-left:5px;border-radius:99px;background:#e9edff;color:#3157de;font-size:11px}
  .add-menu{position:relative}.add-trigger{background:#3157de;color:#fff;font-weight:700;cursor:pointer}.add-options{position:absolute;z-index:20;right:0;top:calc(100% + 6px);display:none;min-width:190px;padding:6px;background:#fff;border:1px solid #dfe4ee;border-radius:10px;box-shadow:0 12px 30px #26375d24}.add-menu:hover .add-options,.add-menu:focus-within .add-options{display:grid}
  /* Invisible bridge over the 6px gap so moving the pointer from ＋ Add down to the list keeps it open. */
  .add-options::before{content:'';position:absolute;left:0;right:0;top:-8px;height:8px}.add-options form{margin:0}.add-options button{display:flex;width:100%;align-items:center;gap:9px;border:0;padding:9px;background:transparent;text-align:left;cursor:pointer}.add-options button:hover,.add-options button:focus{background:#f3f5fa}.add-options span{width:24px;height:24px;display:grid;place-items:center;border-radius:6px;font-weight:800}
  .add-options .unavailable{color:#8a95a8}.add-options .unavailable small{margin-left:auto;font-size:9px}
  .connections-layout{display:grid;grid-template-columns:minmax(220px,280px) minmax(0,1fr);gap:16px;align-items:start}.provider-panel{min-width:0}.provider-panel .conn{margin:0}
  .account-tree{position:sticky;top:12px;overflow:hidden;background:#fff;border:1px solid #e3e8f1;border-radius:14px;padding:8px}.account-tree>button{display:grid;grid-template-columns:14px 28px minmax(0,1fr) auto;align-items:center;gap:7px;width:100%;border:0;padding:8px;text-align:left;cursor:pointer}.account-tree>button.active{background:#eef1ff;color:#3157de}.account-tree .branch{color:#8a95a8}.account-tree .icon{width:28px;height:28px;display:grid;place-items:center;border-radius:7px;font-weight:800}.account-tree>button small{font-size:10px}.account-tree ul{list-style:none;margin:0;padding:2px 4px 8px 43px}.account-tree li{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px}.account-tree li form{margin:0}.account-tree .acct-select{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:6px;overflow:hidden;width:100%;border:0;padding:5px 7px;background:transparent;color:#66728a;text-align:left;cursor:pointer}.account-tree .acct-select>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.account-tree .acct-select>i{font-style:normal;font-size:9px;font-weight:800;color:#168252;background:#e3f6ec;border-radius:99px;padding:2px 6px}.account-tree .acct-select>i.paused{color:#936b20;background:#fff2d9}.account-tree .acct-select:hover,.account-tree .acct-select.active{color:#3157de;background:#f5f6fb}.account-tree .tree-reconnect{border:0;padding:3px 6px;background:#fde8eb;color:#b43c4c;font-size:9px;font-weight:800;cursor:pointer}.account-tree .tree-reconnect:hover{background:#f8cfd5}
  .accounts{list-style:none;margin:0 0 14px;padding:0;display:grid;gap:6px}.accounts li{border:1px solid #e7ebf2;border-radius:9px;padding:9px 12px;display:grid;gap:6px}
  .ahead{display:flex;gap:7px;align-items:center;flex-wrap:wrap;min-width:0}.ahead strong{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}.ahead small{color:#8a95a8;font-size:11px;margin-left:auto}
  .ahead .now{margin:0}.ahead .now button:disabled{opacity:.5;cursor:default}.accounts .next{text-align:right}
  .pill{font-size:10px;font-weight:800;border-radius:99px;padding:2px 8px;background:#fff4df;color:#a1752a}.pill.ok{background:#e3f6f3;color:#0f7f74}
  .acts{display:flex;gap:4px;flex-wrap:wrap;align-items:center}.acts form{margin:0}.acts button{padding:4px 9px;font-size:11px;border-radius:7px}.acts .sp{flex:1}.quiet{border-color:transparent!important;background:transparent!important}
  .accounts small,.hint{color:#8a95a8;font-size:11px}.accounts .err{color:#a5414d}.hint{margin:8px 0 0}.danger{color:#a5414d}
  .alert.compact{margin:8px 0;padding:9px 11px;font-size:12px}
  
  .setup{border:1px solid #e3e8f1;border-radius:10px;margin:0 0 18px}
  .setup summary{cursor:pointer;padding:12px 14px;font-weight:700;color:#43516c}
  .setup form.grid{padding:0 14px 14px}
  .setup ol{margin:0;padding:0 34px 14px 40px;font-size:12px;line-height:1.55}
  .setup li{margin:9px 0}
  .setup a{color:#3157de;font-weight:700}
  .values{display:grid;grid-template-columns:145px minmax(0,1fr) auto;gap:7px;align-items:center;margin-top:9px}
  .values code{overflow:auto;background:#f4f6fa;border-radius:6px;padding:8px}
  .values button{padding:7px 10px;color:#3157de}
  @media(max-width:650px){.values{grid-template-columns:1fr}.values button{justify-self:start}}
main{max-width:1180px;margin:auto;padding:32px;color:#29344c}.workflows{color:#3157de;text-decoration:none}.provider p{color:#8a95a8}.alert{padding:11px;background:#fff0f1;color:#a5414d;border-radius:8px}section{background:#fff;border:1px solid #e3e8f1;border-radius:14px;padding:20px;margin:16px 0}.provider{display:flex;gap:12px;align-items:center;margin-bottom:17px}.provider span{width:38px;height:38px;display:grid;place-items:center;border-radius:10px;font-weight:800}.zoho{background:#eef1ff;color:#3157de}.gmail{background:#fff0ee;color:#d94d43}.outlook{background:#e8f3ff;color:#0878d1}.provider h2,.provider p{margin:2px 0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}label{display:grid;gap:6px;font-size:11px;font-weight:700}.wide{grid-column:span 2}input,select{border:1px solid #dbe1eb;border-radius:8px;padding:10px}.actions{display:flex;gap:8px;margin-top:13px}.actions form{margin:0}button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:9px 13px}.primary{background:#3157de;color:#fff}.workflows{display:block;margin-top:20px}@media(max-width:760px){.connections-layout{grid-template-columns:1fr}.account-tree{position:static}.grid{grid-template-columns:1fr}.wide{grid-column:auto}}  .testres{margin:0;font-size:13px;color:#a5414d}.testres.ok{color:#21833f}
  .saved{font-weight:600;color:#6b778d}.saved code{font-size:12px;background:#f1f4f9;border-radius:4px;padding:0 4px}
</style>
