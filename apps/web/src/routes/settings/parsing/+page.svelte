<script lang="ts">
  // Settings → Parsing Logic: mailboxes on the left, the selected one's logic on the right (tag ← account numbers on its
  // bills, or community names in its emails, lib/community-accounts.ts). Another kind of logic becomes another line under its mailbox in the tree.
  import { enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import { splitAccounts, type BoxRule } from '$lib/community-accounts';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  type Draft = { box: string; since: number; rows: { tag: string; text: string }[] };
  const draftOf = (rules: BoxRule[]): Draft[] => rules.map((r) => ({ box: r.box, since: r.since ?? 0, rows: r.list.map((c) => ({ tag: c.tag, text: c.accounts.join(', ') })) }));
  const pack = (drafts: Draft[]) => JSON.stringify(drafts.map((d) => ({ box: d.box, ...(d.since ? { since: d.since } : {}), list: d.rows.map((r) => ({ tag: r.tag, accounts: splitAccounts(r.text) })) })));
  const same = (a: string, b: string) => a.toLowerCase().trim() === b.toLowerCase().trim();
  // svelte-ignore state_referenced_locally
  let drafts = $state(draftOf(data.rules)), stored = $state(pack(draftOf(data.rules))), selected = $state(data.rules[0]?.box ?? '');
  let note = $state(''), bad = $state(false), busy = $state(false), adding = $state('');
  const value = $derived(pack(drafts)), changed = $derived(value !== stored);
  const current = $derived(drafts.find((d) => d.box === selected));
  const tags = $derived(data.boxes.find((b) => same(b.name, selected))?.tags ?? []);
  const free = $derived(data.boxes.filter((b) => !drafts.some((d) => same(d.box, b.name))));

  const progress = $derived(Object.entries(data.progress).find(([name]) => same(name, selected))?.[1]);
  const thisYear = new Date().getFullYear(), years = $derived([...new Set([...Array.from({ length: 6 }, (_, i) => thisYear - i), ...(current?.since ? [current.since] : [])])].sort((a, b) => b - a));
  // The count moves while Run now works.
  $effect(() => {
    if (!data.reading) return;
    const timer = setInterval(() => void invalidateAll(), 10_000);
    return () => clearInterval(timer);
  });

  function addBox(name: string) {
    if (!name) return;
    drafts = [...drafts, { box: name, since: 0, rows: [{ tag: '', text: '' }] }];
    selected = name; adding = ''; note = '';
  }
  function removeBox(box: string) {
    if (!confirm(`Remove the parsing logic of ${box}? Tags already in Zoho stay.`)) return;
    drafts = drafts.filter((d) => d.box !== box);
    selected = drafts[0]?.box ?? ''; note = '';
  }
</script>
<svelte:head><title>Parsing Logic · Settings · AadOS</title></svelte:head>

<main>
  <form method="POST" action="?/save" use:enhance={({ action }) => {
    const running = action.search.includes('run');
    busy = true; note = '';
    return async ({ result }) => {
      busy = false; bad = result.type !== 'success';
      if (result.type !== 'success') { note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : running ? 'Not started' : 'Not saved'; return; }
      if (!running) {
        drafts = draftOf((result.data?.rules ?? []) as BoxRule[]); stored = pack(drafts);
        if (!drafts.some((d) => d.box === selected)) selected = drafts[0]?.box ?? '';
      }
      const github = !running && result.data?.github ? ` · ${result.data.github}` : '';
      bad = github.startsWith(' · GitHub: ');
      note = running ? 'Started' : `Saved${github} · run started`;
      void invalidateAll();
    };
  }}>
    <input type="hidden" name="rules" {value}>
    <header><h1>Parsing Logic</h1>
      {#if note}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{:else if changed}<small>Unsaved changes</small>{/if}
      <a href="/settings/github">GitHub</a><a href="/settings/jobs">Background Jobs</a>
      <button formaction="?/run" disabled={busy || changed || !drafts.some((d) => d.rows.length)} title={changed ? 'Save first' : 'Read and tag bills in every mailbox now'}>Run now</button>
      <button class="save" disabled={busy || !changed}>Save</button>
    </header>

    <div class="cols">
      <nav class="tree" aria-label="Mailboxes with parsing logic">
        {#each drafts as d (d.box)}
          <button type="button" class="box" onclick={() => (selected = d.box)}><span>▾</span><strong>{d.box}</strong></button>
          <button type="button" class="rule" class:active={d.box === selected} aria-current={d.box === selected ? 'true' : undefined} onclick={() => (selected = d.box)}>Tag by account or name<small>{d.rows.length}</small></button>
        {/each}
        {#if free.length}
          <select bind:value={adding} onchange={(e) => addBox(e.currentTarget.value)} aria-label="Add mailbox"><option value="">+ Mailbox</option>{#each free as b (b.name)}<option value={b.name}>{b.name}</option>{/each}</select>
        {/if}
      </nav>

      <section>
        {#if current}
          <div class="top"><h2>{current.box} <small>Duke Energy · Charlotte Water</small></h2>
            <span class="when">{#if progress}<small title="Duke Energy and Charlotte Water bills read for their account number">{progress.done} of {progress.total} bills read{data.reading ? '…' : ''}</small>{/if}
              <label>Emails from <select bind:value={current.since}><option value={0}>All years</option>{#each years as y (y)}<option value={y}>{y}{y < thisYear ? ' on' : ''}</option>{/each}</select></label></span>
            <button type="button" class="del" onclick={() => removeBox(current.box)}>Remove mailbox</button></div>
          <datalist id="pl-tags">{#each tags as t (t)}<option value={t}></option>{/each}</datalist>
          <div class="row head"><span>Tag</span><span title="A name in the subject tags the email. A name only in the text is suggested as + tag.">Account numbers and names</span></div>
          {#each current.rows as row, i (i)}
            <div class="row">
              <input class="tag" bind:value={row.tag} list="pl-tags" maxlength="60" placeholder="Tag" aria-label="Tag">
              <textarea rows="1" bind:value={row.text} placeholder="Comma separated" aria-label={`Account numbers and names for ${row.tag || 'this tag'}`}></textarea>
              <small>{splitAccounts(row.text).length}</small>
              <button type="button" class="x" title="Remove" aria-label={`Remove ${row.tag || 'tag'}`} onclick={() => current.rows.splice(i, 1)}>✕</button>
            </div>
          {/each}
          <button type="button" onclick={() => current.rows.push({ tag: '', text: '' })}>+ Tag</button>
        {:else}<p>Add a mailbox to start.</p>{/if}
      </section>
    </div>
  </form>
</main>

<style>
  main{color:#29344c}form{margin:0}
  header{display:flex;align-items:center;gap:10px;margin-bottom:12px}h1{margin:0 auto 0 0;font-size:20px}header a{color:#3157de;font-size:12px;text-decoration:none}
  small{color:#6f7b90;font-size:12px;font-weight:400}.ok{color:#21833f}.err{color:#a5414d}
  .cols{display:grid;grid-template-columns:minmax(190px,240px) minmax(0,1fr);gap:14px;align-items:start}
  .tree,section{background:#fff;border:1px solid #e3e8f1;border-radius:14px}.tree{padding:8px}section{padding:14px 18px}
  .tree button{display:flex;align-items:center;gap:7px;width:100%;border:0;background:none;text-align:left;padding:7px 8px}.tree .box span{color:#8a95a8}
  .tree .rule{justify-content:space-between;padding-left:28px;color:#43516c}.tree .rule:hover{background:#eef1f8}.tree .rule.active{background:#eef1ff;color:#3157de;font-weight:700}
  select{width:100%;margin-top:6px;border:1px solid #dbe1eb;border-radius:7px;padding:6px 8px;font:inherit;font-size:13px;background:#fff}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}h2{margin:0 auto 0 0;font-size:15px}.when{display:flex;align-items:center;gap:12px;flex-wrap:wrap}.when label{display:flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}.when select{width:auto;margin:0}h2 small{margin-left:6px}section p{margin:0;color:#6f7b90;font-size:13px}
  .row{display:grid;grid-template-columns:120px minmax(0,1fr) 24px 34px;gap:6px;align-items:center;margin-bottom:6px}.row small{text-align:right}.head{font-size:11px;font-weight:700;margin-bottom:4px}
  input.tag,textarea{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font:inherit;font-size:13px;background:#fff}input.tag{font-weight:700}
  textarea{resize:vertical;field-sizing:content;min-height:32px;font-variant-numeric:tabular-nums}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .x{padding:4px 8px}.x,.del{color:#b53c50}.save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  @media(max-width:720px){.cols{grid-template-columns:1fr}}
</style>
