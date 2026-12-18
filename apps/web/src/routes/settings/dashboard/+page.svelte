<script lang="ts">
  // Settings → Dashboard: tick the cards to show, move them into order (lib/dashboard.ts).
  import { enhance } from '$app/forms';
  import { DASHBOARD_CARDS, DEFAULT_DASHBOARD, isDefaultDashboard, type DashboardCard } from '$lib/dashboard';
  import type { PageData } from './$types';

  let { data }: { data: PageData } = $props();
  const label = (id: DashboardCard) => DASHBOARD_CARDS.find((c) => c.id === id)?.label ?? id;
  // svelte-ignore state_referenced_locally
  let order = $state([...data.layout.order]), hidden = $state([...data.layout.hidden]), stored = $state(JSON.stringify(data.layout));
  let note = $state(''), bad = $state(false), busy = $state(false);
  const value = $derived(JSON.stringify({ order, hidden })), changed = $derived(value !== stored);
  function move(i: number, by: number) { order.splice(i + by, 0, ...order.splice(i, 1)); }
  function toggle(id: DashboardCard) { hidden = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id]; }
</script>
<svelte:head><title>Dashboard · Settings · AadOS</title></svelte:head>

<main>
  <form method="POST" action="?/save" use:enhance={() => {
    busy = true; note = '';
    return async ({ result, update }) => {
      bad = result.type !== 'success';
      if (bad) note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : 'Not saved';
      else {
        await update({ reset: false });
        order = [...data.layout.order]; hidden = [...data.layout.hidden]; stored = JSON.stringify(data.layout);
        const github = String((result.type === 'success' && result.data?.github) || '');
        bad = github.startsWith('GitHub: '); note = ['Saved', github].filter(Boolean).join(' · ');
      }
      busy = false;
    };
  }}>
    <input type="hidden" name="layout" {value}>
    <header><h1>Dashboard</h1>
      {#if note && !(changed && !bad)}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{:else if changed}<small>Unsaved changes</small>{/if}
      {#if !isDefaultDashboard({ order, hidden })}<button type="button" onclick={() => { order = [...DEFAULT_DASHBOARD.order]; hidden = []; }}>Reset to default</button>{/if}
      <a href="/">Open</a>
      <button class="save" disabled={busy || !changed}>Save</button>
    </header>
    <section>
      {#each order as id, i (id)}
        <div class="row" class:off={hidden.includes(id)}>
          <input type="checkbox" checked={!hidden.includes(id)} aria-label={`Show ${label(id)}`} onchange={() => toggle(id)}>
          <b>{label(id)}</b>
          <button type="button" title="Move up" aria-label={`Move ${label(id)} up`} disabled={!i} onclick={() => move(i, -1)}>↑</button>
          <button type="button" title="Move down" aria-label={`Move ${label(id)} down`} disabled={i === order.length - 1} onclick={() => move(i, 1)}>↓</button>
        </div>
      {/each}
    </section>
  </form>
</main>

<style>
  main{color:#29344c;max-width:560px}form{margin:0}
  header{display:flex;align-items:center;gap:10px;margin-bottom:12px}h1{margin:0 auto 0 0;font-size:20px}header a{color:#3157de;font-size:12px;text-decoration:none}
  small{color:#6f7b90;font-size:12px}.ok{color:#21833f}.err{color:#a5414d}
  section{background:#fff;border:1px solid #e3e8f1;border-radius:14px;padding:10px 14px}
  .row{display:grid;grid-template-columns:18px minmax(0,1fr) 32px 32px;gap:8px;align-items:center;padding:3px 0}.row b{font-size:13px}.row.off b{color:#9aa4b6;font-weight:500}.row button{padding:5px 0}input[type=checkbox]{margin:0}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
</style>
