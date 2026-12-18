<script lang="ts">
  // Settings → Statuses: mailboxes on the left, the selected one's tags on the right: ticked ones are its status buttons, in
  // order (profilesOf in lib/shared-groups.ts). A status is a Zoho tag: saved names stay as they are, because emails already carry them.
  // Red statuses show red and count with unread mail in the mailbox list; every other one is green.
  import { enhance } from '$app/forms';
  import { splitPhrases, statusColor, tagKey } from '$lib/shared-groups';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  type Row = { name: string; red: boolean; words: string; except: string; fresh: boolean; locked: boolean };
  type Box = PageData['boxes'][number];
  type Draft = { box: string; rows: Row[] };
  const rowsOf = (b: Box, list = b.statuses): Row[] => list.map((t) => ({ name: t.name, red: t.red, words: (t.auto ?? []).join(', '), except: (t.except ?? []).join(', '), fresh: false, locked: b.locked.includes(t.key) }));
  const draftsOf = (boxes: Box[]): Draft[] => boxes.filter((b) => b.statuses.length || b.start.length).map((b) => ({ box: b.name, rows: rowsOf(b) }));
  const pack = (drafts: Draft[]) => JSON.stringify(drafts.map((d) => ({ box: d.box, statuses: d.rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), red: r.red, auto: splitPhrases(r.words), except: splitPhrases(r.except) })) })));
  // svelte-ignore state_referenced_locally
  let drafts = $state(draftsOf(data.boxes)), stored = $state(pack(draftsOf(data.boxes)));
  // svelte-ignore state_referenced_locally
  let selected = $state(draftsOf(data.boxes)[0]?.box ?? ''), note = $state(''), bad = $state(false), busy = $state(false), adding = $state('');
  const value = $derived(pack(drafts)), changed = $derived(value !== stored);
  const current = $derived(drafts.find((d) => d.box === selected)), box = $derived(data.boxes.find((b) => b.name === selected));
  const free = $derived(data.boxes.filter((b) => !drafts.some((d) => d.box === b.name)));
  const moved = $derived(Boolean(box?.start.length && current) && JSON.stringify(current!.rows.map((r) => [r.name, r.red, splitPhrases(r.words), splitPhrases(r.except)])) !== JSON.stringify(box!.start.map((t) => [t.name, t.red, t.auto ?? [], t.except ?? []])));
  let find = $state('');
  const choices = $derived.by(() => {
    const on = new Set(current?.rows.map((r) => tagKey(r.name))), words = find.trim().toLowerCase();
    return (box?.choices ?? []).filter((c) => !on.has(c.key) && c.name.toLowerCase().includes(words));
  });
  const blank = (): Row => ({ name: '', red: false, words: '', except: '', fresh: true, locked: false });

  function addBox(name: string) {
    if (!name) return;
    drafts = [...drafts, { box: name, rows: [] }];
    selected = name; adding = ''; note = ''; find = '';
  }
  function move(rows: Row[], i: number, by: number) { rows.splice(i + by, 0, ...rows.splice(i, 1)); }
  function tickOn(c: { name: string }) { current?.rows.push({ name: c.name, red: false, words: '', except: '', fresh: false, locked: false }); }
</script>
<svelte:head><title>Statuses · Settings · AadOS</title></svelte:head>

<main>
  <form method="POST" action="?/save" use:enhance={() => {
    busy = true; note = '';
    return async ({ result, update }) => {
      bad = result.type !== 'success';
      if (bad) note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : 'Not saved';
      else {
        await update({ reset: false });
        drafts = draftsOf(data.boxes); stored = pack(drafts); 
        const { run, github } = (result.type === 'success' && result.data) || {};
        bad = String(github ?? '').startsWith('GitHub: '); note = ['Saved', github, run && 'run started'].filter(Boolean).join(' · ');
        if (!drafts.some((d) => d.box === selected)) selected = drafts[0]?.box ?? '';
      }
      busy = false;
    };
  }}>
    <input type="hidden" name="statuses" {value}>
    <header><h1>Statuses</h1>
      {#if note && !(changed && !bad)}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{:else if changed}<small>Unsaved changes</small>{/if}
      <a href="/settings/github">GitHub</a>
      <button class="save" disabled={busy || !changed}>Save</button>
    </header>

    <div class="cols">
      <nav class="tree" aria-label="Mailboxes with statuses">
        {#each drafts as d (d.box)}
          <button type="button" class:active={d.box === selected} aria-current={d.box === selected ? 'true' : undefined} onclick={() => { selected = d.box; find = ''; }}><strong>{d.box}</strong><small>{d.rows.length}</small></button>
        {/each}
        {#if free.length}
          <select bind:value={adding} onchange={(e) => addBox(e.currentTarget.value)} aria-label="Add mailbox"><option value="">+ Mailbox</option>{#each free as b (b.name)}<option value={b.name}>{b.name}</option>{/each}</select>
        {/if}
      </nav>

      <section>
        {#if current}
          <div class="top"><h2>{current.box}</h2>{#if moved && box}<button type="button" onclick={() => (current.rows = rowsOf(box, box.start))}>Reset to default</button>{/if}</div>
          <div class="row head"><span></span><span title="Red statuses count with unread mail in the mailbox list. The others show green.">Red</span><span>Status</span><span title="An email that never had a status gets this one when its subject has one of these phrases. * = anything between words. Replies and forwards are skipped.">Set automatically when the subject has</span></div>
          {#each current.rows as row, i (row)}
            <div class="row">
              <input type="checkbox" checked disabled={row.locked} title={row.locked ? 'Used by a button or a background job' : 'Untick to remove the button. The Zoho tag stays on its emails.'} aria-label={`${row.name || 'New status'} is a status`} onchange={() => current.rows.splice(i, 1)}>
              <label class="red" title="Red: counts with unread mail in the mailbox list"><input type="checkbox" bind:checked={row.red} aria-label={`${row.name || 'New status'} is red`}><i style:background={statusColor(row.red)}></i></label>
              {#if row.fresh}<input class="name" bind:value={row.name} maxlength="40" placeholder="Name" aria-label="Status name">
              {:else}<b style:color={statusColor(row.red)}>{row.name}</b>{/if}
              {#if box?.computed && tagKey(row.name) === box.computed}<small>No status tag on the email</small>
              {:else}<div><textarea rows="1" bind:value={row.words} placeholder="Comma separated, * = anything between" aria-label={`Subject words that set ${row.name || 'this status'}`}></textarea>{#if splitPhrases(row.words).length || row.except}<details><summary>Except when it has <small>{splitPhrases(row.except).length}</small></summary><textarea rows="1" bind:value={row.except} placeholder="Comma separated" aria-label={`Subject words that keep ${row.name || 'this status'} off`}></textarea></details>{/if}</div>{/if}
              <button type="button" title="Move up" aria-label={`Move ${row.name} up`} disabled={!i} onclick={() => move(current.rows, i, -1)}>↑</button>
              <button type="button" title="Move down" aria-label={`Move ${row.name} down`} disabled={i === current.rows.length - 1} onclick={() => move(current.rows, i, 1)}>↓</button>
            </div>
          {/each}
          <div class="pick"><h3>Tick to add</h3><input bind:value={find} placeholder="Find a tag" aria-label="Find a tag" onkeydown={(e) => { if (e.key === 'Enter') e.preventDefault(); }}><button type="button" title="A status that is not in the list" onclick={() => current.rows.push(blank())}>+ New</button></div>
          {#each [{ title: `Zoho tags of ${current.box}`, list: choices.filter((c) => c.zoho) }, { title: 'From other mailboxes', list: choices.filter((c) => !c.zoho) }].filter((g) => g.list.length) as g (g.title)}
            <h4>{g.title}</h4>
            <div class="choices">{#each g.list as c (c.key)}<label title={c.zoho ? undefined : 'Its tag is created in this mailbox on first use.'}><input type="checkbox" checked={false} onchange={() => tickOn(c)}><i style:background={c.color}></i>{c.name}</label>{/each}</div>
          {:else}<p>No other tags.</p>{/each}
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
  .tree button{display:flex;align-items:center;justify-content:space-between;gap:7px;width:100%;border:0;background:none;text-align:left;padding:7px 10px}.tree button:hover{background:#eef1f8}.tree .active{background:#eef1ff;color:#3157de}
  select{width:100%;margin-top:6px;border:1px solid #dbe1eb;border-radius:7px;padding:6px 8px;font:inherit;font-size:13px;background:#fff}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}h2{margin:0;font-size:15px}section p{margin:0;color:#6f7b90;font-size:13px}
  .row{display:grid;grid-template-columns:18px 44px minmax(90px,170px) minmax(0,1fr) 32px 32px;gap:6px;align-items:center;margin-bottom:6px}.row b{font-size:13px;padding:0 4px;overflow-wrap:anywhere}.head{font-size:11px;font-weight:700;margin-bottom:4px}textarea{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font:inherit;font-size:13px;background:#fff;resize:vertical;field-sizing:content;min-height:32px}details{color:#6f7b90;font-size:12px}summary{cursor:pointer;margin:3px 0}input[type=checkbox]{margin:0}
  .row button{padding:5px 0}
  .red{display:flex;align-items:center;gap:5px;cursor:pointer}.red i{width:12px;height:12px;border-radius:3px}
  .name{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font:inherit;font-size:13px;font-weight:700;background:#fff}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .pick{display:flex;align-items:center;gap:8px;margin:14px 0 8px;border-top:1px solid #eef1f6;padding-top:12px}h3{margin:0;font-size:13px}h4{margin:10px 0 2px;font-size:11px;color:#6f7b90}.pick input{border:1px solid #dbe1eb;border-radius:7px;padding:5px 9px;font:inherit;font-size:13px}
  .choices{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:2px 12px;max-height:360px;overflow:auto}.choices label{display:flex;align-items:center;gap:7px;padding:4px 2px;font-size:13px;cursor:pointer;overflow-wrap:anywhere}.choices i{flex:none;width:10px;height:10px;border-radius:3px}
  .save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  @media(max-width:720px){.cols{grid-template-columns:1fr}}
</style>
