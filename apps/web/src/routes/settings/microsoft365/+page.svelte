<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const copy = (v: string) => navigator.clipboard?.writeText(v);
  const when = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
</script>

<svelte:head><title>Microsoft 365 · Settings · AadOS</title></svelte:head>
<main>
  <header>
    <h1>Microsoft 365</h1>
    {#if data.appReady}<form method="POST" action="?/connect"><button class="connect">＋ Connect</button></form>{/if}
  </header>

  {#if data.connected}<p class="good">Connected {data.connected}.</p>{/if}
  {#if data.error}<p class="bad">{data.error}</p>{/if}
  {#if form && 'error' in form && form.error}<p class="bad">{form.error}</p>{/if}
  {#if form && 'message' in form && form.message}<p class="good">{form.message}</p>{/if}

  {#if data.accounts.length}
    <table>
      <thead><tr><th>Account</th><th>Connected</th><th>Status</th><th></th></tr></thead>
      <tbody>
        {#each data.accounts as a (a.id)}
          <tr>
            <td><b>{a.email}</b>{#if a.name}<small>{a.name}</small>{/if}</td>
            <td>{when(a.connectedAt)}</td>
            <td>{#if a.lastError}<span class="bad-t" title={a.lastError}>! {a.lastError}</span>{:else}<span class="ok">✓ OK</span>{/if}</td>
            <td class="acts">
              <a href="/documents/onedrive?a={encodeURIComponent(a.id)}">☁ OneDrive</a>
              <form method="POST" action="?/connect"><input type="hidden" name="email" value={a.email}><button class="link">Reconnect</button></form>
              <form method="POST" action="?/disconnect" use:enhance={({ cancel }) => { if (!confirm(`Disconnect ${a.email} from AadOS? Nothing in OneDrive is deleted.`)) cancel(); return async ({ update }) => { await update(); }; }}><input type="hidden" name="a" value={a.id}><button class="link danger">Disconnect</button></form>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {/if}

  <details class="setup" open={!data.accounts.length}>
    <summary>Azure setup</summary>
    <ol>
      <li>{#if data.appReady}<b class="ok">✓</b> Outlook.com app credentials saved.{:else}Save the Outlook.com app first: <a href="/settings/emails#outlook">Settings → Mail &amp; People → Outlook.com</a>. Microsoft 365 uses the same Azure app.{/if}</li>
      <li>Azure → App registrations → <strong>AadOS</strong> → <strong>Manage → Authentication</strong> → <strong>Web</strong> → <strong>Add URI</strong>, paste, <strong>Save</strong>.<div class="val"><code>{data.redirect}</code><button type="button" onclick={() => copy(data.redirect)}>Copy</button></div></li>
      <li><strong>Manage → API permissions → + Add a permission → Microsoft Graph → Delegated permissions</strong>: tick <code>Files.ReadWrite</code> → <strong>Add permissions</strong>.</li>
      <li><strong>＋ Connect</strong> and sign in with the Microsoft 365 account (any account in your Family / Premium plan).</li>
    </ol>
  </details>
</main>

<style>
  header{display:flex;align-items:center;gap:12px;margin-bottom:10px}
  h1{font-size:20px;margin:0}
  .connect{background:#3157de;color:#fff;border:0;border-radius:8px;padding:7px 14px;font-weight:700;cursor:pointer}
  .good{color:#17794a;font-weight:600;margin:6px 0}.bad{color:#b42318;font-weight:600;margin:6px 0}
  table{width:100%;border-collapse:collapse;font-size:14px;margin-bottom:12px}
  th{text-align:left;font-size:12px;color:#6b7690;font-weight:700;padding:6px 8px;border-bottom:1px solid #e3e8f1}
  td{padding:8px;border-bottom:1px solid #eef1f6;vertical-align:middle}
  td small{display:block;color:#6b7690}
  .ok{color:#17794a;font-weight:700}.bad-t{color:#b42318;font-weight:600}
  .acts{display:flex;gap:12px;align-items:center;justify-content:flex-end}
  .acts a{color:#3157de;font-weight:700;text-decoration:none}
  .link{background:none;border:0;color:#3157de;font-weight:700;cursor:pointer;padding:0;font-size:14px}.link.danger{color:#b42318}
  .setup{border:1px solid #e3e8f1;border-radius:10px;padding:8px 14px;background:#fff}
  .setup summary{font-weight:700;cursor:pointer}
  .setup ol{margin:8px 0 4px;padding-left:20px;line-height:1.6}
  .val{display:flex;gap:8px;align-items:center;margin-top:4px}
  .val code{background:#f4f6fb;padding:3px 7px;border-radius:5px}
  .val button{border:1px solid #d9dfeb;background:#fff;border-radius:6px;padding:2px 9px;cursor:pointer}
</style>
