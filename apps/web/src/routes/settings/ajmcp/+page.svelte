<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  let busy = $state('');
  // Same pattern as the other Settings pages: submit in place (no full reload) and show the result here.
  const run = (name: string) => () => { busy = name; return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => { await update({ reset: name === 'save' }); busy = ''; }; };
</script>
<svelte:head><title>AJMCP · Settings · AadOS</title></svelte:head>

<section class="panel">
  <h2>AJMCP</h2>
  {#if form && 'error' in form && form.error}<p class="bad">{form.error}</p>{/if}
  {#if form && 'message' in form && form.message}<p class="good">{form.message}</p>{/if}
  <dl><dt>Server</dt><dd>{#if data.url}<a href={`${data.url}/admin`} target="_blank" rel="noopener noreferrer">{data.url}</a>{:else}Not set{/if} <small>(<a href="/settings/ai">Settings → AI</a>{data.urlFromEnv ? ', set by environment' : ''})</small></dd></dl>
  <form method="POST" action="?/save" class="cfg" use:enhance={run('save')}>
    <label>Integration token<input name="token" type="password" autocomplete="off" placeholder={data.hasToken ? 'Saved; leave blank to keep' : 'ajmcpi_…'} disabled={data.tokenFromEnv}>
      <small>{data.tokenFromEnv ? 'Set by environment (AADOS_AJMCP_ADMIN_TOKEN).' : 'AJMCP admin › Connections › Integration tokens.'}</small></label>
    {#if data.hasToken && !data.tokenFromEnv}<label class="inline"><input type="checkbox" name="clearToken"> Remove saved token</label>{/if}
    <div class="row"><button disabled={data.tokenFromEnv || !!busy}>{busy === 'save' ? 'Saving…' : 'Save'}</button></div>
  </form>
  <div class="row"><form method="POST" action="?/test" use:enhance={run('test')}><button disabled={!data.url || !data.hasToken || !!busy}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button></form><a href="/ajmcp">Open AJMCP →</a></div>
  <details><summary>What the token can do</summary><p>Reads everything in the AJMCP admin and runs: GitHub push / pull / push chats / tag, AI master switch, assistant on/off, spam restore / mark, cancel follow-up, reset session, clear activity. It cannot see or change provider keys, logins, website tokens, assistant settings or the admin password. Revoke it in AJMCP at any time.</p></details>
</section>

<style>
  .panel{display:grid;gap:12px;max-width:640px;background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:16px}
  h2{margin:0;font-size:17px}dl{display:grid;grid-template-columns:90px 1fr;gap:4px 10px;margin:0;font-size:14px}dt{color:#8a95a8}dd{margin:0}
  .cfg{display:grid;gap:10px}label{display:grid;gap:4px;font-weight:600;font-size:14px}label.inline{display:flex;gap:6px;align-items:center;font-weight:400}
  input[type=password]{padding:8px 10px;border:1px solid #d8dde8;border-radius:8px;font:inherit}small{color:#8a95a8;font-weight:400}
  .row{display:flex;gap:10px;align-items:center}form{margin:0}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:8px 13px;cursor:pointer;color:#3157de;font-weight:700}button:disabled{opacity:.5;cursor:default}
  .bad{color:#b53c50;margin:0}.good{color:#22663a;margin:0}details p{font-size:13px;color:#53607a}
</style>
