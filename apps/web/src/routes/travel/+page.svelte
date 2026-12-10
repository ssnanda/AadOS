<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import AppShell from '$lib/components/AppShell.svelte';
  import EmailViewer from '$lib/components/EmailViewer.svelte';
  import { dayLabel, TRAVEL_KINDS, touches } from '$lib/travel';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  type Entry = PageData['upcoming'][number];
  let open = $state<Entry | null>(null), showPast = $state(false);
  const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const week = $derived(data.upcoming.filter((e) => touches(e, data.today, addDays(data.today, 6))));
  const later = $derived(data.upcoming.filter((e) => !week.includes(e)));
  const underway = (e: Entry) => e.startDate < data.today && (e.endDate || e.startDate) >= data.today;
  const when = (day: string, time: string) => `${dayLabel(day, data.today)}${time ? ` · ${time}` : ''}`;
</script>

<svelte:head><title>Travel · AadOS</title></svelte:head>
<AppShell title="Travel">
<div class="travel">
  <header class="top"><h1>✈ Travel</h1><small class="muted">{data.upcoming.length} upcoming</small><span class="sp"></span><a href="/emails?view=all&category=Travel">Travel emails</a></header>
  {#if open}<div class="detail"><EmailViewer embedded accountId={open.accountId} item={open} onclose={() => (open = null)} onchanged={() => invalidateAll()} /></div>{/if}

  {#snippet list(entries: Entry[])}
    <ul>{#each entries as e (e.key)}{@const k = TRAVEL_KINDS[e.kind]}
      <li class:now={underway(e) || e.startDate === data.today}><button onclick={() => (open = e)}>
        <span class="ico" title={k.label}>{k.icon}</span>
        <span class="main">
          <b>{e.startLabel || k.label}: {when(e.startDate, e.startTime)}{#if underway(e)} <em>under way</em>{/if}</b>
          <span>{[e.route, e.location].filter(Boolean).join(' · ') || e.subject}</span>
          {#if e.endDate}<small>{e.endLabel || 'Ends'}: {when(e.endDate, e.endTime)}{e.endLocation ? ` · ${e.endLocation}` : ''}</small>{/if}
        </span>
        <span class="meta"><small>{e.sender.replace(/<.*>/, '').replace(/"/g, '').trim()}</small>{#if e.confirmation}<code>#{e.confirmation}</code>{/if}{#if e.others}<small class="muted">+{e.others} update{e.others === 1 ? '' : 's'}</small>{/if}</span>
      </button></li>
    {/each}</ul>
  {/snippet}

  <section class="card"><h2>Next 7 days <i>{week.length}</i></h2>{#if week.length}{@render list(week)}{:else}<p class="muted">No travel in the next 7 days.</p>{/if}</section>
  {#if later.length}<section class="card"><h2>Later <i>{later.length}</i></h2>{@render list(later)}</section>{/if}
  {#if data.undated.length}<section class="card"><h2>No date found <i>{data.undated.length}</i></h2>{@render list(data.undated)}</section>{/if}
  {#if data.past.length}<section class="card"><button class="link" onclick={() => (showPast = !showPast)}><h2>Past <i>{data.past.length}</i> {showPast ? '▾' : '▸'}</h2></button>{#if showPast}{@render list(data.past)}{/if}</section>{/if}
  {#if !data.upcoming.length && !data.past.length && !data.undated.length}<p class="muted">No Travel emails yet. Open a booking email and click <b>✈ Travel</b>.</p>{/if}
</div>
</AppShell>

<style>
  .travel{display:grid;gap:12px;color:#29344c;font-size:13px}.muted{color:#8a95a8}.sp{flex:1}a{color:#3157de;font-weight:700;font-size:12px;text-decoration:none}
  .top{display:flex;gap:10px;align-items:baseline}.top h1{margin:0;font-size:18px}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:14px;padding:12px 14px}
  h2{margin:0 0 8px;font-size:13px;font-weight:800;display:flex;gap:6px;align-items:center}h2 i{font-style:normal;background:#eef1ff;color:#3157de;border-radius:999px;padding:0 7px;font-size:11px}
  .link{border:0;background:none;padding:0;cursor:pointer;color:inherit}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
  li button{display:grid;grid-template-columns:32px minmax(0,1fr) auto;gap:10px;align-items:center;width:100%;text-align:left;border:0;border-left:3px solid #d9dfeb;background:#f8f9fc;border-radius:10px;padding:8px 10px;cursor:pointer;color:inherit;font:inherit}
  li button:hover{background:#f1f4ff}li.now button{border-left-color:#e24c4c;background:#fff6f5}
  .ico{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:#eef3ff;font-size:16px}
  .main{display:grid;min-width:0}.main>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.main b{color:#1f2a44}.main em{font-style:normal;background:#e24c4c;color:#fff;border-radius:999px;padding:0 6px;font-size:10px}.main span,.main small{color:#6b7690;font-size:12px}
  .meta{display:grid;justify-items:end;gap:2px}.meta small{font-size:11px;color:#6b7690}code{font-size:11px;background:#eef1f6;border-radius:5px;padding:0 5px}
  .detail :global(.viewer.embedded){position:relative;top:auto;height:min(720px,calc(100vh - 150px))}
</style>
