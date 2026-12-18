<script lang="ts">
  // Settings → Email views: mailboxes on the left; the selected one's views on the right, in the order its top row shows them.
  // A mailbox opens on the first one that has mail. Unread and All mail always stay; No Status needs statuses. "Hide at 0":
  // the view leaves the row while it has no mail (All mail always shows).
  import { enhance } from '$app/forms';
  import { ALL_VIEWS, LOCKED_VIEWS, VIEW_LABELS, type MailboxView } from '$lib/shared-groups';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  type Draft = { box: string; views: MailboxView[]; showEmpty: MailboxView[]; start: MailboxView[]; statuses: boolean };
  const draftsOf = (list: PageData['boxes']): Draft[] => list.map((b) => ({ box: b.name, views: [...b.views], showEmpty: [...b.showEmpty], start: [...b.start], statuses: b.statuses }));
  const pack = (list: Draft[]) => JSON.stringify(list.map((d) => ({ box: d.box, views: d.views, showEmpty: d.showEmpty.filter((v) => d.views.includes(v)) })));
  // svelte-ignore state_referenced_locally
  let drafts = $state(draftsOf(data.boxes)), stored = $state(pack(draftsOf(data.boxes)));
  // svelte-ignore state_referenced_locally
  let selected = $state(data.boxes[0]?.name ?? ''), note = $state(''), bad = $state(false), busy = $state(false);
  const value = $derived(pack(drafts)), changed = $derived(value !== stored);
  const current = $derived(drafts.find((d) => d.box === selected));
  const offered = (d: Draft) => ALL_VIEWS.filter((v) => !d.views.includes(v) && (v !== 'nolabel' || d.statuses));
  const moved = (d: Draft) => d.views.join() !== d.start.join() || d.showEmpty.some((v) => d.views.includes(v));
  const toggleHide = (d: Draft, v: MailboxView) => { d.showEmpty = d.showEmpty.includes(v) ? d.showEmpty.filter((x) => x !== v) : [...d.showEmpty, v]; };
  function move(list: MailboxView[], i: number, by: number) { list.splice(i + by, 0, ...list.splice(i, 1)); }
</script>
<svelte:head><title>Email views · Settings · AadOS</title></svelte:head>

<main>
  <form method="POST" action="?/save" use:enhance={() => {
    busy = true; note = '';
    return async ({ result, update }) => {
      bad = result.type !== 'success';
      if (bad) note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : 'Not saved';
      else {
        await update({ reset: false });
        drafts = draftsOf(data.boxes); stored = pack(drafts);
        const github = String((result.type === 'success' && result.data?.github) || '');
        bad = github.startsWith('GitHub: '); note = ['Saved', github].filter(Boolean).join(' · ');
      }
      busy = false;
    };
  }}>
    <input type="hidden" name="views" {value}>
    <header><h1>Email views</h1>
      {#if note && !(changed && !bad)}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{:else if changed}<small>Unsaved changes</small>{/if}
      <a href="/settings/github">GitHub</a>
      <button class="save" disabled={busy || !changed}>Save</button>
    </header>

    <div class="cols">
      <nav class="tree" aria-label="Shared mailboxes">
        {#each drafts as d (d.box)}
          <button type="button" class:active={d.box === selected} class:own={moved(d)} aria-current={d.box === selected ? 'true' : undefined} onclick={() => (selected = d.box)}><strong>{d.box}</strong><small>{d.views.length}</small></button>
        {:else}<p>No shared mailboxes yet.</p>{/each}
      </nav>

      <section>
        {#if current}
          <div class="top"><h2>{current.box}</h2>{#if moved(current)}<button type="button" onclick={() => { current.views = [...current.start]; current.showEmpty = []; }}>Reset to default</button>{/if}</div>
          <p class="hint">Opens on the first view with mail.</p>
          <div class="row head"><span></span><span>View</span><span></span><span class="hz">Hide at 0</span><span></span><span></span></div>
          {#each current.views as v, i (v)}
            <div class="row">
              <input type="checkbox" checked disabled={LOCKED_VIEWS.includes(v)} title={LOCKED_VIEWS.includes(v) ? 'Always shown' : 'Untick to remove'} aria-label={`${VIEW_LABELS[v].label} is shown`} onchange={() => current.views.splice(i, 1)}>
              <b>{VIEW_LABELS[v].label}</b><small>{VIEW_LABELS[v].hint}</small>
              {#if v === 'all'}<span class="hz" title="All mail always shows">—</span>{:else}<label class="hz" title="Untick to keep it in the row at 0"><input type="checkbox" checked={!current.showEmpty.includes(v)} aria-label={`Hide ${VIEW_LABELS[v].label} at 0`} onchange={() => toggleHide(current, v)}></label>{/if}
              <button type="button" title="Move up" aria-label={`Move ${VIEW_LABELS[v].label} up`} disabled={!i} onclick={() => move(current.views, i, -1)}>↑</button>
              <button type="button" title="Move down" aria-label={`Move ${VIEW_LABELS[v].label} down`} disabled={i === current.views.length - 1} onclick={() => move(current.views, i, 1)}>↓</button>
            </div>
          {/each}
          {#if offered(current).length}<h4>Tick to add</h4>
            <div class="choices">{#each offered(current) as v (v)}<label title={VIEW_LABELS[v].hint}><input type="checkbox" checked={false} onchange={() => current.views.push(v)}>{VIEW_LABELS[v].label}</label>{/each}</div>{/if}
        {/if}
      </section>
    </div>
  </form>
</main>

<style>
  main{color:#29344c}form{margin:0}
  header{display:flex;align-items:center;gap:10px;margin-bottom:12px}h1{margin:0 auto 0 0;font-size:20px}header a{color:#3157de;font-size:12px;text-decoration:none}
  small{color:#6f7b90;font-size:12px;font-weight:400}.ok{color:#21833f}.err{color:#a5414d}
  .cols{display:grid;grid-template-columns:minmax(190px,240px) minmax(0,1fr);gap:14px;align-items:start}
  .tree,section{background:#fff;border:1px solid #e3e8f1;border-radius:14px}.tree{padding:8px}section{padding:14px 18px}.tree p{margin:6px;color:#6f7b90;font-size:13px}
  .tree button{display:flex;align-items:center;justify-content:space-between;gap:7px;width:100%;border:0;background:none;text-align:left;padding:7px 10px}.tree button:hover{background:#eef1f8}.tree .active{background:#eef1ff;color:#3157de}.tree .own strong::after{content:' •';color:#3157de}
  .top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:4px}h2{margin:0;font-size:15px}.hint{margin:0 0 10px;color:#6f7b90;font-size:12px}
  .row{display:grid;grid-template-columns:18px minmax(90px,130px) minmax(0,1fr) 70px 32px 32px;gap:8px;align-items:center;margin-bottom:6px}.head{font-size:11px;font-weight:700;margin-bottom:2px}.hz{text-align:center;color:#6f7b90}.row b{font-size:13px}.row small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row button{padding:5px 0}input[type=checkbox]{margin:0}
  h4{margin:14px 0 4px;font-size:11px;color:#6f7b90;border-top:1px solid #eef1f6;padding-top:10px}
  .choices{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:2px 12px}.choices label{display:flex;align-items:center;gap:7px;padding:4px 2px;font-size:13px;cursor:pointer}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  @media(max-width:720px){.cols{grid-template-columns:1fr}}
</style>
