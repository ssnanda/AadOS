<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import AppShell from '$lib/components/AppShell.svelte';
  import EmailViewer from '$lib/components/EmailViewer.svelte';
  import { mailAction } from '$lib/mail-action';
  import { dayLabel, groupTrips, TRAVEL_KINDS, travelCategories } from '$lib/travel';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  type Entry = PageData['upcoming'][number];
  let open = $state<Entry | null>(null), removing = $state<string[]>([]), error = $state('');
  const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const trips = $derived(groupTrips(data.upcoming.filter((e) => !removing.includes(e.key))));
  const pastTrips = $derived(groupTrips(data.past.filter((e) => !removing.includes(e.key))).reverse());
  const soon = (t: { start: string }) => t.start <= addDays(data.today, 6);
  const span = (t: { start: string; end: string }) => (t.end && t.end !== t.start ? `${dayLabel(t.start, data.today).replace(/ · in \d+ days$/, '')} – ${dayLabel(t.end, data.today).replace(/ · in \d+ days$/, '')}` : dayLabel(t.start, data.today));
  const status = (t: { start: string; end: string }) => {
    if (t.start <= data.today) return t.end > data.today ? 'Under way' : 'Today';
    const n = Math.round((Date.parse(`${t.start}T12:00:00Z`) - Date.parse(`${data.today}T12:00:00Z`)) / 86_400_000);
    return n === 1 ? 'Tomorrow' : `In ${n} days`;
  };
  const when = (day: string, time: string) => `${dayLabel(day, data.today)}${time ? ` · ${time}` : ''}`;

  /** Removes Travel from every email merged into this booking (each keeps its other categories). */
  async function remove(e: Entry) {
    removing = [...removing, e.key]; error = '';
    if (open?.key === e.key) open = null;
    for (const k of e.keys) {
      const r = await mailAction('categories', [k], travelCategories(e.categories[k], false));
      if (!r.ok) { error = r.message || 'Could not remove it.'; removing = removing.filter((x) => x !== e.key); return; }
    }
    await invalidateAll();
  }
</script>

<svelte:head><title>Travel · AadOS</title></svelte:head>
<AppShell title="Travel">
<div class="travel">
  <header class="top"><h1>✈ Travel</h1><small class="muted">{trips.length} upcoming trip{trips.length === 1 ? '' : 's'}</small><span class="sp"></span>
    <a href="/emails?view=all" title="Open any email and click ✈ Travel to add it">＋ Add from Emails</a><a href="/emails?view=all&category=Travel">Travel emails</a></header>
  {#if error}<p class="err">{error}</p>{/if}
  {#if open}<div class="detail"><EmailViewer embedded accountId={open.accountId} item={{ ...open, categories: open.categories[open.key] }} onclose={() => (open = null)} onchanged={() => invalidateAll()} /></div>{/if}

  {#snippet row(e: Entry)}{@const k = TRAVEL_KINDS[e.kind]}
    <li><button class="item" onclick={() => (open = e)}>
      <span class="ico" title={k.label}>{k.icon}</span>
      <span class="main">
        <b>{e.startLabel || k.label}: {when(e.startDate, e.startTime)}</b>
        <span>{[e.route, e.location].filter(Boolean).join(' · ') || e.subject}</span>
        {#if e.endDate}<small>{e.endLabel || 'Ends'}: {when(e.endDate, e.endTime)}{e.endLocation ? ` · ${e.endLocation}` : ''}</small>{/if}
      </span>
      <span class="meta"><small>{e.brand}</small>{#if e.confirmation}<code>#{e.confirmation}</code>{/if}{#if e.others}<small class="muted" title="Emails about the same booking, merged">{e.others + 1} emails</small>{/if}</span>
    </button><button class="rm" title={`Remove from Travel${e.others ? ` (all ${e.others + 1} emails)` : ''}`} disabled={removing.includes(e.key)} onclick={() => remove(e)}>✕</button></li>
  {/snippet}
  {#snippet plain(list: Entry[])}<ul>{#each list as e (e.key)}{@render row(e)}{/each}</ul>{/snippet}

  {#each trips as t (t.start + t.items[0].key)}
    <section class="card trip" class:soon={soon(t)}>
      <header><h2>{t.place || 'Trip'}</h2><span class="when">{span(t)}</span><em class:hot={soon(t)}>{status(t)}</em><span class="sp"></span><small class="muted">{t.items.length} booking{t.items.length === 1 ? '' : 's'}</small></header>
      {@render plain(t.items)}
    </section>
  {:else}<section class="card"><p class="muted">No upcoming travel. Open a booking email and click <b>✈ Travel</b>.</p></section>{/each}

  {#if data.undated.length}<details class="card"><summary><h2>No date found <i>{data.undated.length}</i></h2></summary>{@render plain(data.undated)}</details>{/if}
  {#if data.notices.length}<details class="card"><summary><h2>Notices <i>{data.notices.length}</i></h2><small class="muted">payment reminders, receipts, reviews</small></summary>
    <ul>{#each data.notices as e (e.key)}<li><button class="item" onclick={() => (open = e)}><span class="ico">🧾</span><span class="main"><b>{e.subject}</b><span>{e.brand} · {new Date(e.receivedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}</span></span><span></span></button><button class="rm" title="Remove from Travel" disabled={removing.includes(e.key)} onclick={() => remove(e)}>✕</button></li>{/each}</ul></details>{/if}
  {#if data.cancelled.length}<details class="card"><summary><h2>Cancelled <i>{data.cancelled.length}</i></h2></summary>{@render plain(data.cancelled)}</details>{/if}
  {#if pastTrips.length}<details class="card"><summary><h2>Past trips <i>{pastTrips.length}</i></h2></summary>
    {#each pastTrips as t (t.start + t.items[0].key)}<h3>{t.place || 'Trip'} · {span(t)}</h3>{@render plain(t.items)}{/each}</details>{/if}
</div>
</AppShell>

<style>
  .travel{display:grid;gap:12px;color:#29344c;font-size:13px}.muted{color:#8a95a8}.sp{flex:1}a{color:#3157de;font-weight:700;font-size:12px;text-decoration:none}
  .top{display:flex;gap:12px;align-items:baseline}.top h1{margin:0;font-size:18px}.err{color:#a5414d;margin:0}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:14px;padding:12px 14px}
  .trip header{display:flex;gap:8px;align-items:baseline;margin-bottom:8px}.trip h2{margin:0;font-size:15px;font-weight:800}
  .trip .when{font-weight:700;color:#53607a}.trip em{font-style:normal;font-size:11px;font-weight:800;background:#eef1ff;color:#3157de;border-radius:999px;padding:1px 8px}.trip em.hot{background:#e24c4c;color:#fff}
  .trip.soon{border-color:#f3b2b2;box-shadow:0 0 0 2px #fde7e7}
  summary{cursor:pointer;display:flex;gap:8px;align-items:baseline;list-style:none}summary::-webkit-details-marker{display:none}
  h2{margin:0;font-size:13px;font-weight:800;display:flex;gap:6px;align-items:center}h2 i{font-style:normal;background:#eef1ff;color:#3157de;border-radius:999px;padding:0 7px;font-size:11px}
  details[open] summary{margin-bottom:8px}h3{font-size:12px;margin:10px 0 4px;color:#53607a}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
  li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;align-items:stretch}
  .item{display:grid;grid-template-columns:32px minmax(0,1fr) auto;gap:10px;align-items:center;width:100%;text-align:left;border:0;border-left:3px solid #3157de;background:#f8f9fc;border-radius:10px;padding:8px 10px;cursor:pointer;color:inherit;font:inherit}
  .item:hover{background:#f1f4ff}
  .rm{border:1px solid #e4e9f2;background:#fff;border-radius:10px;width:30px;color:#a1aabd;cursor:pointer;font-weight:800}.rm:hover{color:#c03636;border-color:#f3b2b2;background:#fff6f5}.rm:disabled{opacity:.4}
  .ico{width:32px;height:32px;border-radius:9px;display:grid;place-items:center;background:#eef3ff;font-size:16px}
  .main{display:grid;min-width:0}.main>*{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.main b{color:#1f2a44}.main span,.main small{color:#6b7690;font-size:12px}
  .meta{display:grid;justify-items:end;gap:2px}.meta small{font-size:11px;color:#6b7690}code{font-size:11px;background:#eef1f6;border-radius:5px;padding:0 5px}
  .detail :global(.viewer.embedded){position:relative;top:auto;height:min(720px,calc(100vh - 150px))}
</style>
