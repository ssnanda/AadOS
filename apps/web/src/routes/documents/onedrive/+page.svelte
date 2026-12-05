<script lang="ts">
  import { enhance } from '$app/forms';
  import { goto, invalidateAll } from '$app/navigation';
  import AppShell from '$lib/components/AppShell.svelte';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();

  type Item = PageData['items'][number];
  const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(1)} GB`);
  const when = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const icon = (it: Item) => (it.folder ? '📁' : /pdf/.test(it.mime) ? '📕' : /^image\//.test(it.mime) ? '🖼' : /^video\//.test(it.mime) ? '🎞' : /sheet|excel|csv/.test(it.mime) ? '📊' : /word|document/.test(it.mime) ? '📝' : /presentation|powerpoint/.test(it.mime) ? '📽' : '📄');
  const href = (p: string, q = '') => `/documents/onedrive?${new URLSearchParams({ ...(data.account ? { a: data.account.id } : {}), ...(p ? { p } : {}), ...(q ? { q } : {}) })}`;
  const crumbs = $derived(data.path ? data.path.split('/').map((name, i, all) => ({ name, path: all.slice(0, i + 1).join('/') })) : []);
  const fileUrl = (it: Item) => `/documents/onedrive/file?a=${encodeURIComponent(data.account?.id || '')}&id=${encodeURIComponent(it.id)}`;
  const copy = (v: string) => navigator.clipboard?.writeText(v);

  let query = $state(''), renaming = $state(''), busy = $state(false);
  $effect(() => { query = data.q; });

  let preview = $state<{ item: Item; url: string; loading: boolean } | null>(null);
  async function open(it: Item) {
    preview = { item: it, url: '', loading: true };
    const r = await fetch(`${fileUrl(it)}&preview=1`).then((x) => x.json()).catch(() => ({ url: '' }));
    if (preview?.item.id === it.id) preview = { item: it, url: r.url || '', loading: false };
  }

  let uploads = $state<{ name: string; pct: number; error: string }[]>([]);
  function upload(file: File) {
    if (!data.account) return;
    if (file.size > data.uploadMax) { uploads = [...uploads, { name: file.name, pct: 0, error: `Over ${data.uploadMax / 1048576} MB: upload it at onedrive.live.com` }]; return; }
    uploads = [...uploads, { name: file.name, pct: 0, error: '' }];
    const i = uploads.length - 1, xhr = new XMLHttpRequest();
    xhr.open('POST', `/documents/onedrive/upload?${new URLSearchParams({ a: data.account.id, p: data.path, name: file.name })}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) uploads[i].pct = Math.round((e.loaded / e.total) * 95); };
    xhr.onload = async () => { const b = JSON.parse(xhr.responseText || '{}'); if (xhr.status >= 400) uploads[i].error = b.error || `HTTP ${xhr.status}`; else { uploads[i].pct = 100; await invalidateAll(); } };
    xhr.onerror = () => { uploads[i].error = 'Network error'; };
    xhr.send(file);
  }
  const pick = (e: Event) => { const el = e.currentTarget as HTMLInputElement; for (const f of Array.from(el.files || [])) upload(f); el.value = ''; };
  let dragOver = $state(false);
  const drop = (e: DragEvent) => { e.preventDefault(); dragOver = false; for (const f of Array.from(e.dataTransfer?.files || [])) upload(f); };
  const done = () => async ({ update }: { update: (o?: { reset?: boolean }) => Promise<void> }) => { busy = false; renaming = ''; await update(); };
</script>

<svelte:head><title>OneDrive · Documents · AadOS</title></svelte:head>
<AppShell title="OneDrive">
<main ondragover={(e) => { e.preventDefault(); if (data.account) dragOver = true; }} ondragleave={(e) => { if (e.currentTarget === e.target) dragOver = false; }} ondrop={drop} class:drag={dragOver}>
  <header>
    <a class="back" href="/documents">← Documents</a>
    <h1>OneDrive <small>Microsoft 365</small></h1>
    {#each data.accounts as a (a.id)}<a class="acct" class:on={a.id === data.account?.id} href="/documents/onedrive?a={encodeURIComponent(a.id)}" title={a.lastError || a.email}>{a.email}{#if a.lastError}<i>!</i>{/if}</a>{/each}
    {#if data.appReady}<form method="POST" action="?/connect"><button class="connect">＋ Connect</button></form>{/if}
  </header>

  {#if data.connected}<p class="good">Connected {data.connected}.</p>{/if}
  {#if data.error}<p class="bad">{data.error}</p>{/if}
  {#if form && 'error' in form && form.error}<p class="bad">{form.error}</p>{/if}
  {#if form && 'message' in form && form.message}<p class="good">{form.message}</p>{/if}

  {#if !data.accounts.length}
    <section class="setup">
      <h2>Connect Microsoft 365</h2>
      <ol>
        <li>{#if data.appReady}<b class="ok">✓</b> Outlook.com app credentials saved.{:else}Save the Outlook.com app first: <a href="/settings/emails#outlook">Settings → Mail &amp; People → Outlook.com</a>. OneDrive uses the same Azure app.{/if}</li>
        <li>Azure → App registrations → <strong>AadOS</strong> → <strong>Manage → Authentication</strong> → <strong>Web</strong> → <strong>Add URI</strong>, paste, <strong>Save</strong>.<div class="val"><code>{data.redirect}</code><button type="button" onclick={() => copy(data.redirect)}>Copy</button></div></li>
        <li><strong>Manage → API permissions → + Add a permission → Microsoft Graph → Delegated permissions</strong>: tick <code>Files.ReadWrite</code> → <strong>Add permissions</strong>.</li>
        <li><strong>＋ Connect</strong> and sign in with the Microsoft 365 account (any account in your Family / Premium plan).</li>
      </ol>
      {#if data.appReady}<form method="POST" action="?/connect"><button class="connect">＋ Connect</button></form>{/if}
    </section>
  {:else if data.account}
    {#if data.quota}
      {@const pct = data.quota.total ? Math.max(0.5, (data.quota.used / data.quota.total) * 100) : 0}
      <div class="quota"><div class="bar"><span style="width:{pct}%" class:warn={data.quota.state !== 'normal' && data.quota.state !== ''}></span></div>
        <small>{size(data.quota.used)} of {size(data.quota.total)} · {size(data.quota.remaining)} free{#if data.quota.deleted} · {size(data.quota.deleted)} in recycle bin{/if}</small>
        <a href={data.quota.webUrl || 'https://onedrive.live.com'} target="_blank" rel="noreferrer">onedrive.live.com ↗</a>
        <form method="POST" action="?/disconnect" use:enhance={({ cancel }) => { if (!confirm(`Disconnect ${data.account?.email} from AadOS? Nothing in OneDrive is deleted.`)) cancel(); return async ({ update }) => { await update(); await goto('/documents/onedrive', { invalidateAll: true }); }; }}><input type="hidden" name="a" value={data.account.id}><button class="link">Disconnect</button></form>
      </div>
    {/if}

    <div class="bar2">
      <nav class="crumbs">{#if data.q}<a href={href(data.path)}>✕ Search “{data.q}”</a>{:else}<a href={href('')}>OneDrive</a>{#each crumbs as c (c.path)}<span>›</span><a href={href(c.path)}>{c.name}</a>{/each}{/if}</nav>
      <form class="search" onsubmit={(e) => { e.preventDefault(); goto(href(data.path, query.trim())); }}><input type="search" bind:value={query} placeholder="Search OneDrive" aria-label="Search OneDrive"></form>
      {#if !data.q}
        <form class="nf" method="POST" action="?/folder" use:enhance={() => { busy = true; return done(); }}><input type="hidden" name="a" value={data.account.id}><input type="hidden" name="p" value={data.path}><input name="name" placeholder="New folder" aria-label="New folder name" required><button disabled={busy}>＋</button></form>
        <label class="up">⇪ Upload<input type="file" multiple onchange={pick} hidden></label>
      {/if}
    </div>

    {#if uploads.length}<ul class="uploads">{#each uploads as u, i (i)}<li class:err={u.error}><span>{u.name}</span>{#if u.error}<em>{u.error}</em>{:else}<progress max="100" value={u.pct}></progress>{/if}</li>{/each}<button class="link" onclick={() => (uploads = uploads.filter((u) => !u.error && u.pct < 100))}>Clear</button></ul>{/if}
    {#if data.listError}<p class="bad">{data.listError}</p>{/if}

    <table>
      <thead><tr><th>Name</th><th class="r">Size</th><th>Modified</th><th></th></tr></thead>
      <tbody>
        {#each data.items as it, i (it.id)}
          <tr class:alt={i % 2}>
            <td class="nm">
              {#if renaming === it.id}
                <form method="POST" action="?/rename" use:enhance={() => { busy = true; return done(); }}><input type="hidden" name="a" value={data.account.id}><input type="hidden" name="id" value={it.id}><input name="name" value={it.name} required><button disabled={busy}>Save</button><button type="button" class="link" onclick={() => (renaming = '')}>Cancel</button></form>
              {:else if it.folder}<a href={href(it.path)}>{icon(it)} {it.name}</a><small>{it.childCount}</small>
              {:else}<button class="file" onclick={() => open(it)}>{icon(it)} {it.name}</button>{/if}
              {#if data.q && it.path.includes('/')}<small class="in">{it.path.slice(0, it.path.lastIndexOf('/'))}</small>{/if}
            </td>
            <td class="r">{it.folder ? '' : size(it.size)}</td>
            <td>{when(it.modified)}</td>
            <td class="acts">
              {#if !it.folder}<a href={fileUrl(it)} title="Download">⬇</a>{/if}
              <a href={it.webUrl} target="_blank" rel="noreferrer" title="Open in OneDrive">↗</a>
              <button class="link" onclick={() => (renaming = it.id)} title="Rename">✎</button>
              <form method="POST" action="?/recycle" use:enhance={({ cancel }) => { if (!confirm(`Move “${it.name}” to the OneDrive recycle bin?`)) cancel(); busy = true; return done(); }}><input type="hidden" name="a" value={data.account.id}><input type="hidden" name="id" value={it.id}><input type="hidden" name="name" value={it.name}><button class="link x" title="Move to recycle bin" disabled={busy}>🗑</button></form>
            </td>
          </tr>
        {:else}<tr><td colspan="4" class="empty">{data.listError ? '' : data.q ? 'Nothing found.' : 'Empty folder — drop files here.'}</td></tr>{/each}
      </tbody>
    </table>
  {/if}

  {#if preview}
    <div class="pv" role="dialog" aria-label="Preview" tabindex="-1" onkeydown={(e) => e.key === 'Escape' && (preview = null)}>
      <div class="pvbar"><b>{preview.item.name}</b><a href={fileUrl(preview.item)}>⬇ Download</a><a href={preview.item.webUrl} target="_blank" rel="noreferrer">Open in OneDrive ↗</a><button onclick={() => (preview = null)} aria-label="Close preview">✕</button></div>
      {#if preview.loading}<p class="pvmsg">Loading preview…</p>
      {:else if preview.url}<iframe src={preview.url} title={preview.item.name}></iframe>
      {:else}<p class="pvmsg">OneDrive has no preview for this file. Use Download or Open in OneDrive.</p>{/if}
    </div>
  {/if}
</main>
</AppShell>

<style>
  main{padding:18px 24px;color:#29344c;max-width:1100px;min-height:70vh}main.drag{outline:2px dashed #3157de;outline-offset:-6px;background:#f5f7ff}
  header{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:10px}h1{margin:0 8px 0 0;font-size:20px}h1 small{font-size:12px;color:#8a95a8;font-weight:600}
  .back{font-size:12px;color:#6b778d;text-decoration:none;margin-right:6px}
  .acct{font-size:12.5px;padding:4px 10px;border:1px solid #dbe1eb;border-radius:99px;color:#40506d;text-decoration:none}.acct.on{background:#3157de;border-color:#3157de;color:#fff}.acct i{font-style:normal;color:#d23;margin-left:4px;font-weight:800}
  button,.up{font:inherit;font-size:13px;border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 11px;cursor:pointer}.connect{background:#3157de;border-color:#3157de;color:#fff;font-weight:700}
  .link{border:0;background:none;padding:2px 4px;color:#3157de}.x{color:#b53c50}
  .good{color:#21833f;font-size:13px;margin:4px 0}.bad{color:#a5414d;font-size:13px;margin:4px 0}
  .setup{background:#fff;border:1px solid #e3e8f1;border-radius:12px;padding:14px 18px;max-width:760px}.setup h2{margin:0 0 6px;font-size:15px}.setup ol{margin:0 0 10px;padding-left:20px;font-size:13.5px;line-height:1.55}.setup li{margin:5px 0}.ok{color:#21833f}
  .val{display:flex;gap:6px;align-items:center;margin-top:4px}.val code{background:#f3f5f9;border-radius:6px;padding:4px 8px;font-size:12.5px}
  .quota{display:flex;align-items:center;gap:12px;margin-bottom:10px;font-size:12px;color:#6b778d}.quota form{margin-left:auto}
  .bar{width:180px;height:7px;border-radius:9px;background:#e8ecf3;overflow:hidden}.bar span{display:block;height:100%;background:#3157de}.bar span.warn{background:#d97a1f}
  .bar2{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-bottom:8px}
  .crumbs{display:flex;flex-wrap:wrap;gap:5px;align-items:center;font-size:14px;font-weight:600;flex:1;min-width:200px}.crumbs a{color:#29344c;text-decoration:none}.crumbs a:hover{color:#3157de}.crumbs span{color:#b1b9c8}
  input{font:inherit;font-size:13px;border:1px solid #dbe1eb;border-radius:7px;padding:5px 9px}.search input{width:220px}.nf{display:flex;gap:4px}.nf input{width:130px}
  .uploads{list-style:none;margin:0 0 8px;padding:6px 10px;background:#f7f8fb;border-radius:8px;font-size:12.5px}.uploads li{display:flex;gap:10px;align-items:center;padding:2px 0}.uploads li span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.uploads em{color:#a5414d;font-style:normal}
  table{width:100%;border-collapse:collapse;font-size:14px;background:#fff;border:1px solid #e3e8f1;border-radius:10px;overflow:hidden}
  th{text-align:left;font-size:11.5px;color:#7a869b;font-weight:700;padding:7px 10px;border-bottom:1px solid #e9edf4;background:#fafbfd}
  td{padding:6px 10px;border-bottom:1px solid #f0f2f7;vertical-align:middle}tr.alt td{background:#fbfcfe}tr:hover td{background:#f2f5fd}
  .r{text-align:right;white-space:nowrap;color:#6b778d;font-size:12.5px}td:nth-child(3){white-space:nowrap;color:#6b778d;font-size:12.5px}
  .nm a,.file{color:#1f2a44;text-decoration:none;font-weight:600}.file{border:0;background:none;padding:0;text-align:left;cursor:pointer;font-size:14px}.nm a:hover,.file:hover{color:#3157de}
  .nm small{margin-left:6px;color:#a3acbd;font-size:11.5px}.nm .in{display:block;margin:1px 0 0 24px}.nm form{display:flex;gap:4px;align-items:center}.nm form input[name=name]{flex:1}
  .acts{white-space:nowrap;text-align:right}.acts>*{display:inline-block;margin-left:4px}.acts a{text-decoration:none;color:#3157de;padding:2px 4px}.acts form{display:inline}
  .empty{text-align:center;color:#a3acbd;padding:22px}
  .pv{position:fixed;inset:4vh 4vw;z-index:50;background:#fff;border-radius:12px;box-shadow:0 20px 60px #1b274a55;display:flex;flex-direction:column;overflow:hidden}
  .pvbar{display:flex;gap:12px;align-items:center;padding:8px 12px;border-bottom:1px solid #e9edf4;font-size:13px}.pvbar b{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pvbar a{color:#3157de;text-decoration:none}
  .pv iframe{flex:1;border:0;width:100%}.pvmsg{margin:auto;color:#6b778d}
  @media(max-width:700px){main{padding:12px}.search input{width:100%}td:nth-child(3),th:nth-child(3){display:none}}
</style>
