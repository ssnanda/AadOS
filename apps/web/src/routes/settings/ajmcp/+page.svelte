<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  let busy = $state('');
  // Same pattern as the other Settings pages: submit in place (no full reload) and show the result here.
  const run = (name: string) => () => { busy = name; return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => { await update({ reset: name === 'save' }); busy = ''; }; };
  // The assistants table is one form; each row's buttons say which action and feature.
  const runRow = () => ({ submitter }: { submitter: HTMLElement | null }) => {
    const b = submitter as HTMLButtonElement | null;
    busy = `${b?.formAction.split('?/')[1] || ''}:${b?.value || ''}`;
    return async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => { await update({ reset: false }); busy = ''; };
  };
</script>
<svelte:head><title>AJMCP · Settings · AadOS</title></svelte:head>

{#if form && 'error' in form && form.error}<p class="bad">{form.error}</p>{/if}
{#if form && 'message' in form && form.message}<p class="good">{form.message}</p>{/if}

<section class="panel">
  <h2>AJMCP</h2>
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

<section class="panel wide">
  <h2>Assistants</h2>
  {#if data.assistantsError}<p class="bad">{data.assistantsError}</p>{:else if !data.hasToken}<p class="muted">Save the integration token above to load assistants.</p>{/if}
  <form method="POST" class="grid" use:enhance={runRow()}>
    <div class="login">
      <label>AJMCP admin user<input name="username" autocomplete="username"></label>
      <label>Password<input name="password" type="password" autocomplete="current-password"></label>
      <small>Needed only for Connect; used once, not saved.</small>
    </div>
    <table>
      <thead><tr><th>Feature</th><th>AJMCP assistant</th><th>Status</th><th></th></tr></thead>
      <tbody>
        <tr class="def"><td>Default <small>(features not set below)</small></td><td>{data.defaultAssistant || '—'}</td><td>{data.hasDefault ? 'Settings → AI token' : 'Not set'}</td><td><a href="/settings/ai">Change</a></td></tr>
        {#each data.features as f (f.id)}
          <tr>
            <td>{f.label}</td>
            <td><select name={`assistant_${f.id}`} value={f.assistant} disabled={!data.assistants.length}>
              <option value="">Choose…</option>
              {#each data.assistants as a (a.id)}<option value={a.id}>{a.id}{a.name && a.name !== a.id ? ` · ${a.name}` : ''}{a.disabled ? ' (off)' : ''}</option>{/each}
            </select></td>
            <td>{#if f.connected}<span class="good">Connected …{f.hint}</span>{:else}<span class="muted">Default</span>{/if}</td>
            <td class="acts">
              <button formaction="?/connect" name="feature" value={f.id} disabled={!data.assistants.length || !!busy}>{busy === `connect:${f.id}` ? 'Connecting…' : f.connected ? 'Reconnect' : 'Connect'}</button>
              <button formaction="?/testFeature" name="feature" value={f.id} disabled={!!busy}>{busy === `testFeature:${f.id}` ? 'Testing…' : 'Test'}</button>
              <button formaction="?/disconnect" name="feature" value={f.id} disabled={!f.connected || !!busy}>Disconnect</button>
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  </form>
</section>

<style>
  .panel{display:grid;gap:12px;max-width:640px;background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:16px;margin-bottom:14px}.panel.wide{max-width:980px}
  h2{margin:0;font-size:17px}dl{display:grid;grid-template-columns:90px 1fr;gap:4px 10px;margin:0;font-size:14px}dt{color:#8a95a8}dd{margin:0}
  .cfg,.grid{display:grid;gap:10px}label{display:grid;gap:4px;font-weight:600;font-size:14px}label.inline{display:flex;gap:6px;align-items:center;font-weight:400}
  input[type=password],input[name=username],select{padding:7px 9px;border:1px solid #d8dde8;border-radius:8px;font:inherit}small{color:#8a95a8;font-weight:400}
  .login{display:flex;gap:10px;align-items:end;flex-wrap:wrap}.login label{font-size:13px}
  table{border-collapse:collapse;width:100%;font-size:14px}th{text-align:left;font-size:12px;color:#8a95a8;font-weight:600;text-transform:uppercase;padding:6px 8px;border-bottom:1px solid #e6e9f0}
  td{padding:6px 8px;border-bottom:1px solid #f0f2f6;vertical-align:middle}tr.def td{color:#53607a}
  .acts{display:flex;gap:6px;justify-content:flex-end}.acts button{padding:5px 10px}
  .row{display:flex;gap:10px;align-items:center}form{margin:0}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:8px 13px;cursor:pointer;color:#3157de;font-weight:700}button:disabled{opacity:.5;cursor:default}
  .bad{color:#b53c50;margin:0 0 10px}.good{color:#22663a;margin:0 0 10px}td .good{margin:0}.muted{color:#8a95a8;margin:0}details p{font-size:13px;color:#53607a}
</style>
