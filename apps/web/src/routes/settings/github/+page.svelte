<script lang="ts">
  // Settings → GitHub: Parsing Logic, Statuses, Email views and the Dashboard kept as rules.json in a private repository (lib/server/rules-sync.ts).
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';

  let { data, form }: { data: PageData; form: ActionData } = $props();
  // svelte-ignore state_referenced_locally
  let repo = $state(data.repo), mode = $state(data.mode), token = $state(''), busy = $state('');
  const connected = $derived(Boolean(data.repo && data.hasToken)), choose = $derived(Boolean(form && 'choose' in form && form.choose));
  const error = $derived(form && 'error' in form ? form.error : ''), message = $derived(form && 'message' in form ? form.message : '');
  const when = (v: string) => (v ? new Date(v).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—');
  const ASK: Record<string, string> = { restore: 'Put this version back? The current one stays in the list.', disconnect: 'Disconnect? The lists here and the file in GitHub stay.' };
</script>
<svelte:head><title>GitHub · Settings · AadOS</title></svelte:head>

{#snippet versions(list: { sha: string; at: string; note: string }[])}
  {#each list as v, i (v.sha)}
    <div class="row"><time datetime={v.at}>{when(v.at)}</time><a href="https://github.com/{data.repo}/commit/{v.sha}" target="_blank" rel="noopener noreferrer">{v.note}</a>
      {#if !i}<small>Current</small>{:else if data.mode === 'both'}<button name="commit" value={v.sha} formaction="?/restore" disabled={Boolean(busy)}>Restore</button>{/if}</div>
  {:else}<p>No versions yet.</p>{/each}
{/snippet}

<main>
  <header><h1>GitHub</h1>
    {#if connected}<small>Parsing Logic · Statuses · Email views · Dashboard · changed {when(data.changedAt)}{data.checkedAt ? ` · checked ${when(data.checkedAt)}` : ''}</small>{:else}<small>Not connected</small>{/if}
  </header>
  {#if error}<p class="bad" role="alert">{error}</p>{:else if message}<p class="good" role="status">{message}</p>{:else if connected && data.error}<p class="bad">{data.error}</p>{/if}

  <form method="POST" action="?/save" use:enhance={({ action, cancel }) => {
    const what = action.search.replace('?/', '');
    if (ASK[what] && !confirm(ASK[what])) return cancel();
    busy = what;
    return async ({ result, update }) => {
      await update({ reset: false });
      if (result.type === 'success' && !result.data?.choose) { token = ''; repo = data.repo; mode = data.mode; }
      busy = '';
    };
  }}>
    <section>
      <div class="fields">
        <label>Private repository<input name="repo" bind:value={repo} placeholder="owner/aados-rules" autocomplete="off" required></label>
        <label>Token<input name="token" type="password" bind:value={token} placeholder={data.hasToken ? 'Saved · blank keeps it' : 'github_pat_…'} autocomplete="off"></label>
        <label>Direction<select name="mode" bind:value={mode}><option value="both">Send and receive</option><option value="receive">Receive only</option></select></label>
      </div>
      {#if choose}
        <fieldset><legend>GitHub already has different lists. Keep:</legend>
          <label><input type="radio" name="start" value="github" required> GitHub's lists (replaces the ones here)</label>
          <label><input type="radio" name="start" value="here" required> The lists here{mode === 'both' ? ' (replaces the ones in GitHub)' : ''}</label>
        </fieldset>
      {/if}
      <div class="actions">
        <button class="primary" disabled={Boolean(busy)}>{busy === 'save' ? 'Connecting…' : connected ? 'Save' : 'Connect'}</button>
        {#if connected}
          <button formaction="?/sync" formnovalidate disabled={Boolean(busy)}>{busy === 'sync' ? 'Syncing…' : 'Sync now'}</button>
          <button class="del" formaction="?/disconnect" formnovalidate disabled={Boolean(busy)}>Disconnect</button>
        {/if}
      </div>
    </section>
  </form>

  {#if connected}
    <form method="POST" action="?/restore" use:enhance={({ cancel }) => {
      if (!confirm(ASK.restore)) return cancel();
      busy = 'restore';
      return async ({ update }) => { await update({ reset: false }); busy = ''; };
    }}>
      <section><h2>Versions</h2>
        {#await data.history}<p>Loading…</p>{:then h}{#if h.error}<p>{h.error}</p>{:else}{@render versions(h.list)}{/if}{/await}
      </section>
    </form>
  {/if}

  <details open={!connected}><summary>Setup</summary>
    <ol>
      <li><a href="https://github.com/new" target="_blank" rel="noopener noreferrer">New repository</a>: any name, <b>Private</b>.</li>
      <li><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer">New fine-grained token</a>: Only select repositories → that one; Permissions → Contents → Read and write.</li>
      <li>Paste both here. Live AadOS first; a test copy can be Receive only.</li>
    </ol>
  </details>
</main>

<style>
  main{color:#29344c;max-width:900px}form{margin:0}
  header{display:flex;align-items:baseline;gap:12px;flex-wrap:wrap;margin-bottom:12px}h1{margin:0;font-size:20px}h2{margin:0 0 8px;font-size:15px}
  small,section p{color:#6f7b90;font-size:12px}section p{margin:0}
  section{background:#fff;border:1px solid #e3e8f1;border-radius:14px;padding:14px 18px;margin-bottom:12px}
  .fields{display:grid;grid-template-columns:1.3fr 1.3fr 1fr;gap:10px}
  .fields label{display:grid;gap:4px;font-size:12px;font-weight:700;color:#53607a}
  .fields input,select{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:7px 9px;font:inherit;font-size:13px;font-weight:400;background:#fff}
  fieldset{display:grid;gap:6px;border:1px solid #f0d9a8;background:#fffaf0;border-radius:9px;margin:12px 0 0;padding:8px 12px 10px;font-size:13px}legend{font-weight:700;padding:0 4px}
  .actions{display:flex;gap:8px;margin-top:12px}.del{margin-left:auto;color:#b53c50}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .primary{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  .row{display:grid;grid-template-columns:170px minmax(0,1fr) auto;gap:10px;align-items:center;min-height:34px;border-top:1px solid #f0f2f7;font-size:13px}.row time{color:#6f7b90}.row a{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row button{padding:3px 10px}
  a{color:#3157de;text-decoration:none}
  .bad,.good{padding:8px 12px;border-radius:9px;font-size:13px;margin:0 0 10px}.bad{background:#fff0f1;color:#a5414d}.good{background:#e3f6f3;color:#0f7f74}
  details{font-size:13px;color:#53607a}summary{cursor:pointer;font-weight:700}ol{margin:6px 0 0;padding-left:20px;display:grid;gap:4px}
  @media(max-width:720px){.fields{grid-template-columns:1fr}.row{grid-template-columns:1fr auto;padding:6px 0}.row time{grid-column:1/-1}}
</style>
