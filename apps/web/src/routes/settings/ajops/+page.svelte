<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
</script>
<svelte:head><title>AJOps · Settings · AadOS</title></svelte:head>
<main>
  <h1>AJOps</h1>
  {#if form && 'error' in form && form.error}<p class="alert">{form.error}</p>{/if}
  {#if form && 'saved' in form}<p class="ok">Connected.</p>{/if}
  {#if form && 'disconnected' in form}<p class="ok">Disconnected.</p>{/if}
  <form class="card" method="POST" action="?/save" use:enhance={() => async ({ update }) => update({ reset: false })}>
    <div class="grid">
      <label>AJCore site URL<input name="url" value={data.url} placeholder="https://master-site.com" required></label>
      <label>AJOps URL<input name="ajopsUrl" value={data.ajopsUrl} placeholder="https://ops.example.com"></label>
      <label>WordPress username<input name="username" value={data.username} autocomplete="off" required></label>
      <label>Application Password<input name="appPassword" type="password" autocomplete="off" placeholder={data.hasPassword ? 'Saved — leave empty to keep' : 'xxxx xxxx xxxx xxxx xxxx xxxx'}></label>
      <label>Site UUID <small>optional</small><input name="siteUuid" value={data.siteUuid} placeholder="Default: master site"></label>
    </div>
    <div class="row"><button class="primary">Save &amp; test</button><span class="sp"></span>{#if data.url}<button class="danger" formaction="?/disconnect" formnovalidate>Disconnect</button>{/if}</div>
  </form>
  <h2>Zillow helper</h2>
  <form class="card" method="POST" action="?/helperToken" use:enhance>
    {#if data.helperToken}<div class="grid"><label>AadOS URL<input readonly value={data.origin} onfocus={(e) => e.currentTarget.select()}></label><label>Helper token<input readonly value={data.helperToken} onfocus={(e) => e.currentTarget.select()}></label></div>{/if}
    <div class="row"><button class={data.helperToken ? '' : 'primary'}>{data.helperToken ? 'New token' : 'Create token'}</button>{#if form && 'helper' in form}<span class="okt">Token saved. Update the extension.</span>{/if}</div>
    <details><summary>Install the extension</summary><ol>
      <li>Chrome → <code>chrome://extensions</code> → Developer mode → Load unpacked → <code>aados/apps/zillow-helper</code>.</li>
      <li>Extension options: paste the AadOS URL and token above, Save (Chrome asks to allow the AadOS site).</li>
      <li>On the Leads tab click “Zillow contact ↗”. The helper reads the phone/email and the row fills in when you come back.</li>
    </ol></details>
  </form>
  <details><summary>Setup</summary><ol>
    <li>On the AJCore master site, use a user with Ops access (admin, <code>ajcore_ops_access</code> or the <code>aj_ops_user</code> role).</li>
    <li>Users → Profile → Application Passwords → add “AadOS”, then copy the password here.</li>
    <li>Site UUID picks which site's lead pipeline new leads follow. Leave it empty for the master site.</li>
    <li>AJOps URL is used only for the “open in AJOps” links.</li>
  </ol></details>
</main>
<style>
  main{color:#29344c;max-width:760px}h1{margin:0 0 4px;font-size:20px}h2{margin:14px 0 0;font-size:15px}.okt{color:#1e7a47;font-size:12px}input[readonly]{background:#f6f8fc;font-family:ui-monospace,monospace;font-size:12px}
  .card{background:#fff;border:1px solid #e3e8f1;border-radius:12px;padding:14px;display:grid;gap:10px;margin:10px 0}.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  label{display:grid;gap:4px;font-size:11px;font-weight:700;color:#53607a}label small{font-weight:400;color:#8a95a8}input{border:1px solid #dbe1eb;border-radius:8px;padding:8px;font:inherit;font-size:13px;font-weight:400}
  .row{display:flex;gap:8px;align-items:center}.sp{flex:1}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:7px 12px;font-weight:700;color:#43516c;cursor:pointer;font-size:12px}.primary{background:#3157de;border-color:#3157de;color:#fff}.danger{color:#b53c50}
  .alert{background:#fff0f1;color:#a5414d;border-radius:8px;padding:10px}.ok{background:#e9f7ef;color:#1e7a47;border-radius:8px;padding:10px}
  details{background:#fff;border:1px solid #e3e8f1;border-radius:12px;padding:10px 14px}summary{cursor:pointer;font-weight:700}ol{margin:8px 0 0;padding-left:18px;display:grid;gap:5px;font-size:13px}
  @media(max-width:700px){.grid{grid-template-columns:1fr}}
</style>
