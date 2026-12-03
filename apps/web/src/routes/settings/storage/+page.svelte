<script lang="ts">
  import { enhance } from '$app/forms';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  const mb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 / 1024).toFixed(1)} MB`);
  const L = $derived(data.locked);
  // Editable copies so Test / List buckets (which re-run load) never wipe what was typed.
  // svelte-ignore state_referenced_locally
  let consoleUrl = $state(data.form.consoleUrl), bucket = $state(data.form.bucket);
  let busy = $state('');
  const base = $derived(consoleUrl.trim().replace(/\/+$/, ''));
  const consoleOk = $derived(/^https?:\/\/\S+$/.test(base));
  const buckets = $derived(form && 'buckets' in form ? (form.buckets as string[]) : []);
</script>
<svelte:head><title>Storage · Settings · AadOS</title></svelte:head>
<main>
  <header>
    <h1>Storage</h1><span class="pill" class:ok={data.status.configured}>{data.status.configured ? 'Ready' : 'Not configured'}</span>
    <span class="stat" class:err={!data.status.configured}>{data.status.configured ? `${data.status.endpoint} · ${data.status.bucket}` : data.status.problem}</span>
    <span class="stat">Last OK {data.lastOk ? new Date(data.lastOk).toLocaleString() : '—'}</span>
    <span class="stat">{data.usage ? `${data.usage.files} files · ${mb(data.usage.bytes)}` : '—'}</span>
  </header>
  {#if form && 'error' in form && form.error}<p class="bad">{form.error}</p>{/if}
  {#if form && 'message' in form && form.message}<p class="good">{form.message}</p>{/if}

  <form method="POST" action="?/save" use:enhance={({ action }) => { busy = action.search.replace('?/', ''); return async ({ update }) => { await update({ reset: false }); busy = ''; }; }}>
    <section>
      <h2>RustFS (S3-compatible)</h2>
      <div class="g2">
        <label>Endpoint <i>S3 API host, not the console</i>{#if L.endpoint}<em>env</em>{/if}
          <input name="endpoint" type="url" value={data.form.endpoint} placeholder="https://files.example.com" disabled={L.endpoint}></label>
        <label>Console URL
          <input name="consoleUrl" type="url" bind:value={consoleUrl} placeholder="https://console.example.com (optional)"></label>
        <label>Access key{#if L.accessKey}<em>env</em>{/if}
          <input name="accessKey" type="password" autocomplete="off" placeholder={data.form.hasAccessKey ? 'Saved · blank keeps it' : 'Access key ID'} disabled={L.accessKey}></label>
        <label>Secret key{#if L.secretKey}<em>env</em>{/if}
          <input name="secretKey" type="password" autocomplete="off" placeholder={data.form.hasSecretKey ? 'Saved · blank keeps it' : 'Secret access key'} disabled={L.secretKey}></label>
      </div>
      <div class="g4">
        <label>Bucket{#if L.bucket}<em>env</em>{/if}
          <input name="bucket" bind:value={bucket} list="bucket-names" placeholder="aados" disabled={L.bucket}></label>
        <label>Region{#if L.region}<em>env</em>{/if}
          <input name="region" value={data.form.region} placeholder="us-east-1 (optional)" disabled={L.region}></label>
        <label>Key prefix{#if L.prefix}<em>env</em>{/if}
          <input name="prefix" value={data.form.prefix} placeholder="aados/ (optional)" disabled={L.prefix}></label>
        <label class="chk"><input type="checkbox" name="forcePathStyle" checked={data.form.forcePathStyle} disabled={L.forcePathStyle}> Path-style</label>
      </div>
      <datalist id="bucket-names">{#each buckets as b (b)}<option value={b}></option>{/each}</datalist>
      {#if buckets.length}<div class="chips">{#each buckets as b (b)}<button type="button" class:on={b === bucket} onclick={() => (bucket = b)} disabled={L.bucket}>{b}</button>{/each}</div>{/if}
      <div class="actions">
        <button class="primary" disabled={Boolean(busy)}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        <button formaction="?/test" disabled={Boolean(busy)}>{busy === 'test' ? 'Testing…' : 'Test connection'}</button>
        <button formaction="?/buckets" disabled={Boolean(busy)}>{busy === 'buckets' ? 'Listing…' : 'List buckets'}</button>
        {#if consoleOk}
          <a href="{base}/rustfs/console/browser/" target="_blank" rel="noopener noreferrer">Bucket browser ↗</a>
          <a href="{base}/rustfs/console/access-keys/" target="_blank" rel="noopener noreferrer">Access keys ↗</a>
        {/if}
        {#if data.form.hasAccessKey && !L.accessKey}<label class="chk end"><input type="checkbox" name="clearKeys"> Remove saved keys</label>{/if}
      </div>
    </section>
  </form>

  <details><summary>Setup notes</summary>
    <ul>
      <li>Private bucket for AadOS only (e.g. <code>aados</code>), and a read-write access key limited to it. Test works before saving.</li>
      <li>Files go to <code>&lt;prefix&gt;documents/&lt;random id&gt;</code>; names stay in the database; downloads go through AadOS after login.</li>
      <li>Keys are stored encrypted and never shown again.</li>
      <li>Fields marked <em>env</em> come from <code>AADOS_S3_*</code> variables (OpenShift Secret or <code>bin/dev-local.sh config</code>) and override these settings.</li>
    </ul>
  </details>
</main>
<style>
  main{padding:24px 28px;color:#29344c;max-width:900px}
  header{display:flex;gap:8px 12px;align-items:center;flex-wrap:wrap;margin-bottom:12px}h1{margin:0;font-size:22px}h2{margin:0 0 10px;font-size:14px}
  .pill{font-size:11px;font-weight:800;border-radius:99px;padding:3px 9px;background:#f0f2f7;color:#5b6a86}.pill.ok{background:#e3f6f3;color:#0f7f74}
  .stat{font-size:12px;color:#6b778d;word-break:break-all}.stat+.stat::before{content:'·';margin-right:12px;color:#c4cbd8}.err{color:#a5414d}
  section{background:#fff;border:1px solid #e3e8f1;border-radius:12px;padding:14px 16px;margin-bottom:10px}
  .g2,.g4{display:grid;gap:10px;margin-bottom:10px}.g2{grid-template-columns:1fr 1fr}.g4{grid-template-columns:1.4fr 1fr 1fr auto;align-items:end}
  @media(max-width:700px){.g2,.g4{grid-template-columns:1fr}}
  label{display:grid;gap:4px;font-size:12px;font-weight:700;color:#53607a;align-content:start}
  label i{font-style:normal;font-weight:400;color:#8a95a8;font-size:11px;display:inline;margin-left:4px}
  label em{font-style:normal;font-size:10px;font-weight:800;color:#7a5a12;background:#fdf3dc;border-radius:4px;padding:0 4px;margin-left:6px;justify-self:start}
  details em{font-style:normal;font-size:11px;font-weight:800;color:#7a5a12}
  input{border:1px solid #dbe1eb;border-radius:8px;padding:7px 8px;font:inherit;font-size:13px;font-weight:400;min-width:0}input:disabled{background:#f4f6fa;color:#8a95a8}
  .chk{display:flex;gap:6px;align-items:center;font-weight:400;padding-bottom:8px;white-space:nowrap}
  .chips{display:flex;gap:5px;flex-wrap:wrap;margin:-4px 0 10px}.chips button{padding:3px 9px;font-size:12px;border-radius:99px}.chips button.on{background:#eef2ff;border-color:#3157de}
  .actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;border-top:1px solid #f0f2f7;padding-top:10px}
  .actions a{font-size:12px;font-weight:700;color:#3157de;text-decoration:none;padding:0 4px}.actions .end{margin-left:auto;padding:0}
  form{margin:0}button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:7px 12px;cursor:pointer;color:#3157de;font-weight:700;font-size:13px}button:disabled{opacity:.5;cursor:default}
  button.primary{background:#3157de;border-color:#3157de;color:#fff}
  .bad,.good{padding:8px 12px;border-radius:9px;font-size:13px;margin:0 0 10px}.bad{background:#fff0f1;color:#a5414d}.good{background:#e3f6f3;color:#0f7f74}
  details{font-size:12px;color:#53607a}summary{cursor:pointer;font-weight:700}details ul{margin:6px 0 0;padding-left:18px;display:grid;gap:3px}code{background:#f4f6fa;border-radius:4px;padding:1px 4px}
</style>
