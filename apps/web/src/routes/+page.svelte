<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { onMount } from 'svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import TaskDetail from '$lib/components/asana/TaskDetail.svelte';
  import EmailViewer from '$lib/components/EmailViewer.svelte';
  import LunchToday from '$lib/components/LunchToday.svelte';
  import { mailAction } from '$lib/mail-action';
  import { dueShort, type Task } from '$lib/asana-model';
  import { startAutoSync } from '$lib/sync';
  import { freeWindows, greeting, rankAttention, SOURCE_META, type Attention, type AttentionSource } from '$lib/attention';
  import { dayLabel, senderBrand, TRAVEL_KINDS } from '$lib/travel';
  import type { DashboardCard } from '$lib/dashboard';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  // ── Clock (drives the countdown, now-line and greeting) and live data (same auto sync as Emails).
  let now = $state(Date.now());
  onMount(() => {
    const auto = startAutoSync(() => ({}), () => invalidateAll()); void auto.run();
    const t = setInterval(() => (now = Date.now()), 30_000);
    return () => { auto.stop(); clearInterval(t); };
  });
  const hourIn = (ms: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: data.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value])); return Number(p.hour) + Number(p.minute) / 60; };
  const time = (iso: string) => new Date(iso).toLocaleTimeString([], { timeZone: data.tz, hour: 'numeric', minute: '2-digit' });
  const hourLabel = (h: number) => { const hh = Math.floor(h), mm = Math.round((h - hh) * 60); return `${hh % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${hh < 12 || hh === 24 ? 'AM' : 'PM'}`; };
  const dur = (ms: number) => { const m = Math.max(0, Math.round(ms / 60_000)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
  const ago = (iso?: string) => { if (!iso) return ''; const m = Math.round((now - Date.parse(iso)) / 60_000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
  const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const dateLine = $derived(new Date(now).toLocaleDateString([], { timeZone: data.tz, weekday: 'long', month: 'long', day: 'numeric' }));
  const hello = $derived(`${greeting(Math.floor(hourIn(now)))}${data.greetingName ? `, ${data.greetingName.split(' ')[0].replace(/^./, (c) => c.toUpperCase())}` : ''}`);

  // ── Needs your attention: synchronous items now, Messages / Asana / Finance merged as they stream in.
  let msgItems = $state<Attention[] | null>(null), asanaItems = $state<Attention[] | null>(null), fin = $state<Awaited<NonNullable<PageData['finance']>>>(null);
  type AsanaData = NonNullable<Awaited<NonNullable<PageData['asana']>>>;
  let asanaData = $state<AsanaData | null>(null), workTasks = $state<Task[]>([]), workTimers = $state<Record<string, { name: string; startedAt: string; note: string }>>({});
  let openTask = $state<Task | null>(null), openEmail = $state<PageData['workEmails'][number] | null>(null), hiddenEmails = $state<string[]>([]);
  const workEmails = $derived(data.workEmails.filter((e) => !hiddenEmails.includes(e.key)));
  let pending = $state<string[]>([]);
  $effect(() => {
    const m = data.messages, a = data.asana, f = data.finance;
    pending = [m && 'Messages', a && 'Asana', f && 'Finance'].filter(Boolean) as string[];
    const done = (name: string) => (pending = pending.filter((x) => x !== name));
    if (m) void m.then((x) => { msgItems = x; done('Messages'); }); else msgItems = null;
    if (a) void a.then((x) => { asanaData = x; workTasks = x?.tasks ?? []; workTimers = x?.timers ?? {}; asanaItems = x?.attention ?? null; done('Asana'); }); else { asanaData = null; workTasks = []; asanaItems = null; }
    if (f) void f.then((x) => { fin = x; done('Finance'); }); else fin = null;
  });
  // "Done for now" hides an item until tomorrow (this browser only).
  const SNOOZE = 'aados.dashboard.snoozed';
  let snoozed = $state<Record<string, string>>({});
  onMount(() => { try { const all = JSON.parse(localStorage.getItem(SNOOZE) || '{}') as Record<string, string>; snoozed = Object.fromEntries(Object.entries(all).filter(([, d]) => d >= data.calendar.today)); } catch { snoozed = {}; } });
  function snooze(id: string) { snoozed = { ...snoozed, [id]: data.calendar.today }; try { localStorage.setItem(SNOOZE, JSON.stringify(snoozed)); } catch { /* private window */ } }
  const ranked = $derived(rankAttention(data.attention as Attention[], msgItems, asanaItems, fin?.attention as Attention[] | undefined).filter((a) => snoozed[a.id] !== data.calendar.today));
  let filter = $state<AttentionSource | ''>('');
  let showAll = $state(false);
  const sources = $derived((Object.keys(SOURCE_META) as AttentionSource[]).map((s) => ({ s, n: ranked.filter((a) => a.source === s).length })).filter((x) => x.n));
  const shown = $derived(ranked.filter((a) => !filter || a.source === filter));
  const urgent = $derived(ranked.filter((a) => a.score >= 80).length);
  const band = (score: number) => (score >= 80 ? 'now' : score >= 60 ? 'today' : 'look');
  const workDate = (t: Task) => dueShort(t, data.calendar.today, data.tz).text;
  const emailIndex = $derived(openEmail ? workEmails.findIndex((e) => e.key === openEmail?.key) : -1);
  const replaceTask = (task: Task) => { workTasks = workTasks.map((t) => t.gid === task.gid ? task : t); openTask = task; };
  const removeTask = (gid: string) => { workTasks = workTasks.filter((t) => t.gid !== gid); openTask = null; };
  async function emailAct(op: string, close = false) {
    if (!openEmail) return;
    const current = openEmail, i = emailIndex;
    if (op === 'delete') hiddenEmails = [...hiddenEmails, current.key];
    if (close) openEmail = null; else openEmail = workEmails[i + 1] ?? workEmails[i - 1] ?? null;
    const r = await mailAction(op, [current.key]);
    if (!r.ok) { hiddenEmails = hiddenEmails.filter((k) => k !== current.key); openEmail = current; }
    else await invalidateAll();
  }

  // ── Saved coupons / gift cards, what expires soon, and travel in the next 7 days (streamed).
  let trips = $state<Awaited<NonNullable<PageData['travel']>> | null>(null), tripsLoading = $state(false);
  $effect(() => { const t = data.travel; tripsLoading = Boolean(t); if (t) void t.then((x) => { trips = x; tripsLoading = false; }); else trips = null; });
  let lunch = $state<Awaited<NonNullable<PageData['lunch']>>>(null), lunchFailed = $state(false);
  $effect(() => { const l = data.lunch; if (l) void l.then((x) => { if (x) lunch = x; lunchFailed = !x; }); else { lunch = null; lunchFailed = false; } });
  const daysLeft = (day: string) => Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${data.calendar.today}T12:00:00Z`)) / 86_400_000);
  const senderName = (s: string) => s.replace(/<.*>/, '').replace(/"/g, '').trim() || s;
  const savedHref = (r: { subject: string; kind: string }) => `/emails?view=all&saved=${r.kind}&q=${encodeURIComponent(r.subject || '')}`;
  const tripWhen = (day: string, t: string) => `${dayLabel(day, data.calendar.today)}${t ? ` ${t}` : ''}`;

  // ── Today: up next, timeline with focus windows, week strip.
  type Ev = PageData['calendar']['todayEvents'][number];
  const timed = $derived(data.calendar.todayEvents.filter((e) => !e.allDay));
  const allDay = $derived(data.calendar.todayEvents.filter((e) => e.allDay));
  const current = $derived(timed.find((e) => Date.parse(e.start) <= now && Date.parse(e.end) > now));
  const upNext = $derived(timed.find((e) => Date.parse(e.start) > now) ?? (data.calendar.next && Date.parse(data.calendar.next.start) > now ? data.calendar.next : null));
  const startH = 7, endH = 21;
  const busy = $derived(timed.map((e) => ({ s: new Intl.DateTimeFormat('en-CA', { timeZone: data.tz }).format(new Date(e.start)) < data.calendar.today ? 0 : hourIn(Date.parse(e.start)), e: hourIn(Date.parse(e.end)) || 24 })));
  const focus = $derived(freeWindows(busy, Math.max(startH, Math.ceil(hourIn(now) * 2) / 2), endH, 60).filter((w) => w.s < 18));
  type Slot = { kind: 'event'; e: Ev } | { kind: 'free'; s: number; e: number } | { kind: 'now' };
  const timeline = $derived.by(() => {
    const out: (Slot & { at: number })[] = [
      ...timed.map((e) => ({ kind: 'event' as const, e, at: hourIn(Date.parse(e.start)) })),
      ...focus.map((w) => ({ kind: 'free' as const, s: w.s, e: w.e, at: w.s })),
      { kind: 'now' as const, at: hourIn(now) }
    ];
    return out.sort((a, b) => a.at - b.at || (a.kind === 'now' ? -1 : 1));
  });
  const weekMax = $derived(Math.max(1, ...data.calendar.week.map((d) => d.count)));
  const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString([], { timeZone: 'UTC', weekday: 'short' });
  const spark = (v: number[]) => { if (v.length < 2) return ''; const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1; return v.map((x, i) => `${((i / (v.length - 1)) * 120).toFixed(1)},${(28 - ((x - lo) / r) * 26).toFixed(1)}`).join(' '); };

  // ── AI briefing (unchanged behaviour, now a collapsible strip).
  let briefing = $state<any>(null);
  let briefBusy = $state(false), briefError = $state(''), briefOpen = $state(false), srcOpen = $state(false);
  $effect(() => { briefing = data.briefing.cached ? { ...data.briefing.cached.content, generatedAt: data.briefing.cached.generatedAt, provider: data.briefing.cached.provider, model: data.briefing.cached.model } : null; });
  async function refreshBriefing() {
    briefBusy = true; briefError = ''; briefOpen = true;
    try { const res = await fetch('/briefing', { method: 'POST' }); const body = await res.json(); if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`); briefing = { ...body, generatedAt: new Date().toISOString() }; }
    catch (e) { briefError = e instanceof Error ? e.message : 'Failed.'; } finally { briefBusy = false; }
  }
  const escB = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const renderB = (b: any) => escB(b.summary || '').replace(/\[(S\d+)\]/g, (m: string, id: string) => { const s = (b.sources || []).find((x: any) => x.id === id); return s ? `<a class="cite" href="${escB(s.href)}" title="${escB(s.title)}">${id}</a>` : ''; }).replace(/\n/g, '<br>');
  const icon = (parser: string) => parser === 'shop' ? '🛍' : parser === 'health' ? '♡' : '✉';
  const SIDE_BY_SIDE = ['attention', 'today'];
  const cardRows = $derived(data.cards.reduce<DashboardCard[][]>((rows, id) => {
    const last = rows.at(-1);
    if (last?.length === 1 && SIDE_BY_SIDE.includes(last[0]) && SIDE_BY_SIDE.includes(id) && last[0] !== id) last.push(id); else rows.push([id]);
    return rows;
  }, []));
</script>

<svelte:head><title>Dashboard · AadOS</title></svelte:head>
<AppShell title="Dashboard">
<div class="dash">
  {#snippet card_lunch()}
  {#if lunch}<LunchToday {lunch} hour={hourIn(now)} monthHref={data.lunchHref} />{:else if lunchFailed}<p class="err">Hot lunch emails couldn't be read yet. Refresh in a minute.</p>{/if}
  {/snippet}
  {#snippet card_hero()}
  <!-- Hero: who/when, the one-line pulse, what's next, money pulse -->
  <section class="hero">
    <div class="hi">
      <small>{dateLine}</small>
      <h1>{hello}</h1>
      <p class="pulse">{#if ranked.length}{#if urgent}<b class="hot">{urgent} need{urgent === 1 ? 's' : ''} you now</b> · {/if}{ranked.length} thing{ranked.length === 1 ? '' : 's'} worth your attention{:else if pending.length}Checking {pending.join(', ')}…{:else}<b class="calm">You're all caught up.</b> Nothing needs you right now.{/if}</p>
      <div class="quick"><a href="/calendar">＋ Event</a><a href="/messages">＋ Text</a></div>
    </div>
    <div class="side">
      <div class="next" class:live={Boolean(current)}>
        {#if current}<small>Happening now · ends {time(current.end)}</small><b>{current.title}</b><span>{dur(Date.parse(current.end) - now)} left{current.location ? ` · ${current.location}` : ''}</span>
        {:else if upNext}<small>Up next · {Date.parse(upNext.start) - now < 86_400_000 ? `in ${dur(Date.parse(upNext.start) - now)}` : new Date(upNext.start).toLocaleDateString([], { timeZone: data.tz, weekday: 'short', month: 'short', day: 'numeric' })}</small><b>{upNext.title}</b><span>{upNext.allDay ? 'All day' : `${time(upNext.start)} – ${time(upNext.end)}`}{upNext.location ? ` · ${upNext.location}` : ''}</span>
        {:else if data.calendar.enabled}<small>Calendar</small><b>Clear schedule</b><span>Nothing coming up.</span>
        {:else}<small>Calendar</small><b>Not connected</b><a href="/settings/emails">Turn on Calendar</a>{/if}
      </div>
      {#if fin}<a class="money" href="/finance"><small>Net worth</small><b>{money(fin.netWorth)}</b>
        <span class:up={fin.dayChange > 0} class:down={fin.dayChange < 0}>{fin.dayChange >= 0 ? '▲' : '▼'} {money(Math.abs(fin.dayChange))} ({Math.abs(fin.dayPct).toFixed(2)}%) today</span>
        {#if fin.spark.length > 1}<svg viewBox="0 0 120 30" preserveAspectRatio="none" aria-hidden="true"><polyline points={spark(fin.spark)} /></svg>{/if}</a>{/if}
    </div>
  </section>
  {/snippet}
  {#snippet card_saved()}
  <!-- Coupons, gift cards and travel, with counts; expiring items and the next 7 days of travel listed under them -->
  {#if data.saved.coupons || data.saved.giftCards || trips?.length || tripsLoading}<section class="saved">
    <div class="tiles">
      <a href="/emails?view=all&saved=coupon"><span>🎟</span><b>Coupons</b><em>{data.saved.coupons}</em></a>
      <a href="/emails?view=all&saved=gift-card"><span>🎁</span><b>Gift cards</b><em>{data.saved.giftCards}</em></a>
      {#if data.saved.expiring.length}<a class="hot" href="/emails?view=all&saved=coupon" title="Coupons and gift cards expiring in the next 30 days"><span>⏳</span><b>Expiring soon</b><em>{data.saved.expiring.length}</em></a>{/if}
      <a href="/travel" title="Travel today through the next 7 days"><span>✈</span><b>Travel · 7 days</b><em>{tripsLoading ? '…' : trips?.length ?? 0}</em></a>
    </div>
    {#if data.saved.expiring.length}<ul class="exp">{#each data.saved.expiring.slice(0, 8) as x (x.key)}{@const d = daysLeft(x.expiresOn)}
      <li class:urgent={d <= 7}><a href={savedHref(x)}><span>{x.kind === 'gift-card' ? '🎁' : '🎟'}</span><b>{senderName(x.sender)}</b><i>{x.subject}</i><time>{d === 0 ? 'Expires today' : d === 1 ? 'Expires tomorrow' : `Expires ${new Date(`${x.expiresOn}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' })} · ${d}d`}</time></a></li>
    {/each}{#if data.saved.expiring.length > 8}<li class="more-exp"><a href="/emails?view=all&saved=coupon">+{data.saved.expiring.length - 8} more</a></li>{/if}</ul>{/if}
    {#if trips?.length}<ul class="trips">{#each trips as t (t.key)}{@const k = TRAVEL_KINDS[t.kind]}
      <li class:today={t.startDate <= data.calendar.today}><a href="/travel"><span title={k.label}>{k.icon}</span><b>{t.startLabel || k.label} {tripWhen(t.startDate, t.startTime)}</b><i>{[t.route, t.location].filter(Boolean).join(' · ') || t.subject}</i><time>{t.endDate ? `${t.endLabel || 'Ends'} ${tripWhen(t.endDate, t.endTime)}` : senderBrand(t.sender)}</time></a></li>
    {/each}</ul>{/if}
  </section>{/if}
  {/snippet}
  {#snippet card_work()}
  <section class="card work">
    <header><h2>Asana + Emails</h2><small class="muted">One work queue</small><span class="sp"></span><a href="/asana">All Asana</a><a href="/emails">All emails</a></header>
    {#if openTask && asanaData}<div class="work-detail"><TaskDetail task={openTask} sections={asanaData.sections} timeZone={data.tz} timer={workTimers[openTask.gid]} {now} aiAvailable={data.briefing.configured} onchange={replaceTask} onremove={removeTask} onclose={() => (openTask = null)} ontimer={(gid, timer) => { const next = { ...workTimers }; if (timer) next[gid] = timer; else delete next[gid]; workTimers = next; }} /></div>
    {:else if openEmail}<div class="work-detail"><EmailViewer embedded accountId={openEmail.accountId || openEmail.key.split(':')[0]} item={openEmail} unread={openEmail.unread} ai={data.briefing.configured} onclose={() => (openEmail = null)} onchanged={() => invalidateAll()} onmarkread={() => emailAct('mark-read', true)} onmarkunread={() => emailAct('mark-unread', true)} onkeepunread={() => emailAct('mark-unread')} ondelete={() => emailAct('delete')} ondeleteclose={() => emailAct('delete', true)} onprevious={() => { if (emailIndex > 0) openEmail = workEmails[emailIndex - 1]; }} onnext={() => { if (emailIndex >= 0 && emailIndex < workEmails.length - 1) openEmail = workEmails[emailIndex + 1]; }} canPrevious={emailIndex > 0} canNext={emailIndex >= 0 && emailIndex < workEmails.length - 1} onopen={(item) => (openEmail = workEmails.find((e) => e.key === item.key) ?? item)} /></div>
    {:else}<div class="work-cols">
      <section><h3><span>◉</span> Asana <b>{workTasks.length}</b></h3><div class="work-list">{#each workTasks.slice(0, 12) as task (task.gid)}<button onclick={() => (openTask = task)}><span class="dot"></span><span><strong>{task.name}</strong><small>{workDate(task)}{task.sectionName ? ` · ${task.sectionName}` : ''}</small></span><i>›</i></button>{:else}<p class="muted">{data.asana ? 'Loading Asana…' : 'No Asana tasks due.'}</p>{/each}</div></section>
      <section><h3><span>✉</span> Emails <b>{workEmails.length}</b></h3><div class="work-list">{#each workEmails.slice(0, 12) as email (email.key)}<button onclick={() => (openEmail = email)}><span class="mail-dot"></span><span><strong>{email.subject || '(no subject)'}</strong><small>{email.sender}</small></span><i>›</i></button>{:else}<p class="muted">No unread emails.</p>{/each}</div></section>
    </div>{/if}
  </section>
  {/snippet}
  {#snippet card_attention()}
    <!-- Ranked attention list -->
    <section class="card attn">
      <header><h2>Needs your attention</h2>{#if pending.length}<small class="muted">checking {pending.join(' · ')}…</small>{/if}</header>
      {#if sources.length > 1}<div class="filters"><button class:on={!filter} onclick={() => (filter = '')}>All {ranked.length}</button>{#each sources as x (x.s)}<button class:on={filter === x.s} onclick={() => (filter = filter === x.s ? '' : x.s)} style="--c:{SOURCE_META[x.s].color}">{SOURCE_META[x.s].icon} {SOURCE_META[x.s].label} {x.n}</button>{/each}</div>{/if}
      {#if shown.length}<ul>
        {#each shown.slice(0, showAll ? 60 : 9) as a (a.id)}
          <li class={band(a.score)} style="--c:{SOURCE_META[a.source].color}">
            <span class="ico" title={SOURCE_META[a.source].label}>{SOURCE_META[a.source].icon}</span>
            <a class="body" href={a.href} target={a.external ? '_blank' : undefined} rel={a.external ? 'noreferrer' : undefined}><b>{a.title}</b><span>{a.why}</span></a>
            {#if a.at}<time>{ago(a.at)}</time>{/if}
            <button class="done" title="Done for now — hide until tomorrow" onclick={() => snooze(a.id)}>✓</button>
          </li>
        {/each}
      </ul>
      {#if shown.length > 9}<button class="more" onclick={() => (showAll = !showAll)}>{showAll ? 'Show less' : `Show ${shown.length - 9} more`}</button>{/if}
      {:else if !pending.length}<div class="zero"><span>✨</span><b>Inbox zero, life edition.</b><small>No replies, bills, Asana tasks or texts waiting.</small></div>
      {:else}<p class="muted">Loading…</p>{/if}
    </section>
  {/snippet}
  {#snippet card_today()}
    <!-- Today: timeline with free focus windows -->
    <section class="card today">
      <header><h2><a href="/calendar?view=day">Today</a></h2><small class="muted">{timed.length} event{timed.length === 1 ? '' : 's'}{focus.length ? ` · ${dur(focus.reduce((t, w) => t + (w.e - w.s) * 3_600_000, 0))} free` : ''}</small></header>
      {#each allDay as e (e.key)}<div class="allday">{e.title}</div>{/each}
      {#if timed.length || focus.length}<ol class="tl">
        {#each timeline as x, i (x.kind === 'event' ? x.e.key : `${x.kind}-${i}`)}
          {#if x.kind === 'now'}<li class="nowline"><span>{time(new Date(now).toISOString())}</span></li>
          {:else if x.kind === 'free'}<li class="free"><time>{hourLabel(x.s)}</time><span>Free until {hourLabel(x.e)} · {dur((x.e - x.s) * 3_600_000)} for focus</span></li>
          {:else}<li class="ev" class:past={Date.parse(x.e.end) < now} class:on={current?.key === x.e.key}><time>{time(x.e.start)}</time><span><b>{x.e.title}</b>{#if x.e.location || x.e.calendar}<small>{[x.e.location, x.e.calendar].filter(Boolean).join(' · ')}</small>{/if}</span></li>{/if}
        {/each}
      </ol>{:else}<p class="muted">{data.calendar.enabled ? 'Nothing scheduled — the day is yours.' : 'Calendar not connected.'}</p>{/if}
      {#if data.calendar.week.length}<a class="week" href="/calendar?view=week" title="Next 7 days">
        {#each data.calendar.week as d (d.date)}<span class:td={d.date === data.calendar.today}><i style="height:{4 + (d.count / weekMax) * 26}px" class:none={!d.count}></i><small>{dayName(d.date)}</small><em>{d.count || ''}</em></span>{/each}
      </a>{/if}
    </section>
  {/snippet}
  {#snippet card_briefing()}
  {#if data.briefing.configured}<section class="card ai">
    <header><button class="link" onclick={() => (briefOpen = !briefOpen)}><b>✦ AI briefing</b></button>{#if briefing?.generatedAt}<small class="muted">{new Date(briefing.generatedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}{briefing.day && briefing.day !== data.calendar.today ? ' · out of date' : ''}</small>{/if}
      <span class="sp"></span>{#if data.briefing.aiEnabled}<button onclick={refreshBriefing} disabled={briefBusy}>{briefBusy ? 'Generating…' : briefing ? 'Refresh' : 'Generate'}</button>{:else}<a href="/settings/ai">Enable AI</a>{/if}</header>
    {#if briefError}<p class="err">{briefError}</p>{/if}
    {#if briefing}<div class="sum" class:clamp={!briefOpen}>{@html renderB(briefing)}</div>
      {#if briefOpen && briefing.sources?.length}<button class="link" onclick={() => (srcOpen = !srcOpen)}>{srcOpen ? 'Hide' : 'Show'} sources ({briefing.sources.length})</button>{#if srcOpen}<ul class="srcs">{#each briefing.sources as s (s.id)}<li><a href={s.href}><b>{s.id}</b> {s.title}{s.date ? ` · ${s.date}` : ''}</a></li>{/each}</ul>{/if}{/if}
    {/if}
  </section>{/if}
  {/snippet}
  {#snippet card_credit()}
  {#if data.inbox.disputes || data.inbox.unsure}<section class="views disputes"><h2>Credit card</h2><div>{#if data.inbox.disputes}<a href="/emails?view=disputes"><span>⚠</span><b>Dispute</b><em>{data.inbox.disputes}</em></a>{/if}{#if data.inbox.unsure}<a class="unsure" href="/emails?view=unsure"><span>?</span><b>Not sure</b><em>{data.inbox.unsure}</em></a>{/if}</div></section>{/if}
  {/snippet}
  {#snippet card_views()}
  {#if data.tiles.some((t) => t.count > 0)}<section class="views"><h2>Views with unread</h2><div>
    {#each data.tiles.filter((t) => t.count > 0) as t (t.id)}<a href={`/pipelines/${t.id}`} title={t.latest.map((m) => m.subject).join('\n')}><span>{icon(t.parser)}</span><b>{t.name}</b><em>{t.count}</em>{#if t.lastError}<i class="err" title={t.lastError}>!</i>{/if}</a>{/each}
  </div></section>{/if}
  {/snippet}
  {#snippet card(id: DashboardCard)}{#if id === 'lunch'}{@render card_lunch()}{:else if id === 'hero'}{@render card_hero()}{:else if id === 'saved'}{@render card_saved()}{:else if id === 'work'}{@render card_work()}{:else if id === 'attention'}{@render card_attention()}{:else if id === 'today'}{@render card_today()}{:else if id === 'briefing'}{@render card_briefing()}{:else if id === 'credit'}{@render card_credit()}{:else if id === 'views'}{@render card_views()}{/if}{/snippet}
  <!-- Cards in the owner's order (Settings → Dashboard); Needs your attention and Today side by side when next to each other. -->
  {#each cardRows as row (row.join())}
    {#if row.length === 2}<div class="grid">{@render card(row[0])}{@render card(row[1])}</div>{:else}{@render card(row[0])}{/if}
  {/each}
</div>
</AppShell>

<style>
  .dash{color:#29344c;font-size:13px;display:grid;gap:12px}
  .muted{color:#8a95a8}.sp{flex:1}a{color:#3157de}
  h2{margin:0;font-size:14px;font-weight:800}h2 a{color:inherit;text-decoration:none}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:14px;padding:14px 16px;min-width:0}.card header{display:flex;gap:10px;align-items:baseline;margin-bottom:10px}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:5px 11px;font-weight:700;color:#43516c;cursor:pointer;font-size:12px}button:disabled{opacity:.6}.link{border:0;background:none;padding:0;color:#3157de}

  /* Hero */
  .hero{display:grid;grid-template-columns:1fr minmax(260px,340px);gap:12px;background:linear-gradient(135deg,#1f2a5a 0%,#3157de 62%,#6a5ae0 100%);color:#fff;border-radius:14px;padding:12px 16px;box-shadow:0 6px 18px #3157de20}
  .hi small{opacity:.75;font-weight:600}.hi h1{margin:1px 0 2px;font-size:21px;letter-spacing:-.01em}
  .pulse{margin:0 0 7px;font-size:13px;opacity:.95}.pulse .hot{background:#ff6b6b;color:#fff;border-radius:999px;padding:1px 8px}.pulse .calm{color:#b9f5d0}
  .quick{display:flex;gap:6px;flex-wrap:wrap}
  .quick a{color:#dfe6ff;text-decoration:none;font-size:12px;font-weight:700;border:1px solid #ffffff40;border-radius:8px;padding:4px 10px}.quick a:hover{background:#ffffff1a}
  .side{display:grid;gap:10px;align-content:start}
  .next,.money{background:#ffffff17;border:1px solid #ffffff2e;border-radius:12px;padding:10px 12px;display:grid;gap:2px;color:#fff;text-decoration:none;position:relative;overflow:hidden}
  .next small,.money small{opacity:.75;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.04em}.next b{font-size:16px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.next span{opacity:.85;font-size:12px}.next a{color:#fff;font-weight:700}
  .next.live{background:#ff6b6b33;border-color:#ff9b9b66}
  .money b{font-size:20px}.money span{font-size:12px;font-weight:700;opacity:.9}.money .up{color:#a6f3c4}.money .down{color:#ffc2c2}
  .money svg{position:absolute;right:10px;bottom:8px;width:120px;height:30px;opacity:.6}.money polyline{fill:none;stroke:#fff;stroke-width:1.6;vector-effect:non-scaling-stroke}

  /* Saved values + travel strip */
  .saved{display:grid;gap:6px}.saved .tiles{display:flex;gap:8px;flex-wrap:wrap}
  .saved .tiles a{display:flex;gap:7px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:7px 12px;text-decoration:none;color:#29344c}.saved .tiles a:hover{border-color:#b9c6f5}
  .saved .tiles em{font-style:normal;background:#fff3d6;color:#8a5000;border-radius:999px;padding:0 8px;font-weight:800;font-size:12px}
  .saved .tiles a.hot{border-color:#f3b2b2;background:#fff6f5}.saved .tiles a.hot em{background:#e24c4c;color:#fff}
  .exp,.trips{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:5px}
  .exp a,.trips a{display:grid;grid-template-columns:20px auto minmax(0,1fr) auto;gap:7px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-left:3px solid #f0a33a;border-radius:9px;padding:6px 10px;text-decoration:none;color:#29344c;font-size:12px}
  .exp i,.trips i{font-style:normal;color:#6b7690;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.exp b,.trips b{white-space:nowrap}
  .exp time,.trips time{font-size:11px;font-weight:800;color:#8a5000;white-space:nowrap}
  .exp li.urgent a{border-left-color:#e24c4c;background:#fff6f5}.exp li.urgent time{color:#c03636}.more-exp a{display:block;border-left-color:#d9dfeb;color:#3157de;font-weight:700}
  .trips a{border-left-color:#3157de}.trips time{color:#3157de}.trips li.today a{border-left-color:#e24c4c;background:#fff6f5}

  /* Full-width combined work queue; detail components are the same ones used by the dedicated pages. */
  .work header a{font-size:12px;font-weight:700;text-decoration:none}.work-cols{display:grid;grid-template-columns:1fr 1fr;gap:14px}.work-cols>section{min-width:0;border:1px solid #eef1f6;border-radius:11px;overflow:hidden}.work h3{display:flex;align-items:center;gap:7px;margin:0;padding:8px 10px;background:#f8f9fc;font-size:13px}.work h3 b{margin-left:auto;background:#eef1ff;color:#3157de;border-radius:999px;padding:1px 7px;font-size:11px}.work-list{max-height:360px;overflow:auto}.work-list>button{display:grid;grid-template-columns:10px minmax(0,1fr) auto;gap:8px;align-items:center;width:100%;border:0;border-bottom:1px solid #f0f2f7;border-radius:0;padding:8px 10px;text-align:left}.work-list>button:hover{background:#f7f9ff}.work-list button>span:nth-child(2){display:grid;min-width:0}.work-list strong,.work-list small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.work-list strong{font-size:12px;color:#1f2a44}.work-list small{font-size:11px;color:#8a95a8;font-weight:500}.work-list i{font-style:normal;color:#a1aabd}.dot,.mail-dot{width:8px;height:8px;border-radius:50%;background:#e8566c}.mail-dot{background:#3157de}.work-list p{padding:12px;margin:0}.work-detail{min-height:420px}.work-detail :global(.detail){position:relative;top:auto;max-height:none}.work-detail :global(.viewer.embedded){position:relative;top:auto;height:min(720px,calc(100vh - 150px))}

  .grid{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(280px,1fr);gap:14px;align-items:start}

  /* Attention */
  .filters{display:flex;gap:5px;flex-wrap:wrap;margin-bottom:8px}.filters button{border-radius:999px;padding:3px 10px;font-size:11px;color:#53607a}.filters button.on{background:var(--c,#29344c);border-color:var(--c,#29344c);color:#fff}
  .attn ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
  .attn li{display:grid;grid-template-columns:30px minmax(0,1fr) auto auto;gap:10px;align-items:center;padding:8px 8px 8px 10px;border-radius:10px;border-left:3px solid transparent;background:#f8f9fc}
  .attn li.now{border-left-color:#e24c4c;background:#fff6f5}.attn li.today{border-left-color:#f0a33a}.attn li.look{border-left-color:#d9dfeb}
  .ico{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;background:color-mix(in srgb,var(--c) 14%,#fff);color:var(--c);font-weight:800;font-size:14px}
  .body{display:grid;min-width:0;text-decoration:none;color:inherit}.body b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#1f2a44}.body span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#6b7690;font-size:12px}.body:hover b{color:#3157de}
  .attn time{font-size:11px;color:#8a95a8;font-weight:700}
  .done{border-radius:999px;width:26px;height:26px;padding:0;color:#8a95a8;opacity:.55}.attn li:hover .done{opacity:1}.done:hover{background:#e9f7ef;border-color:#9fd8b6;color:#1e7a47}
  .more{margin-top:8px}
  .zero{display:grid;place-items:center;gap:3px;padding:26px 0;text-align:center}.zero span{font-size:28px}.zero b{font-size:15px}.zero small{color:#8a95a8}

  /* Today */
  .allday{background:#eef3ff;color:#2f4fa8;border-radius:7px;padding:4px 9px;font-weight:700;font-size:12px;margin-bottom:4px}
  .tl{list-style:none;margin:0;padding:0 0 0 4px;display:grid;gap:3px;border-left:2px solid #e4e9f2}
  .tl li{display:grid;grid-template-columns:64px 1fr;gap:8px;align-items:baseline;padding:4px 8px;margin-left:-2px;border-left:2px solid transparent}
  .tl time{font-size:11px;font-weight:800;color:#53607a}.tl b{display:block;color:#1f2a44}.tl small{color:#8a95a8;font-size:11px}
  .tl .ev{border-left-color:#3157de}.tl .ev.past{opacity:.45}.tl .ev.on{border-left-color:#e24c4c;background:#fff6f5;border-radius:0 8px 8px 0}
  .tl .free{border-left-color:#9fd8b6;color:#1e7a47;font-size:12px}.tl .free time{color:#1e7a47}
  .nowline{display:block!important;padding:0!important;position:relative;height:12px}.nowline::before{content:'';position:absolute;left:0;right:0;top:6px;border-top:2px solid #e24c4c}.nowline span{position:relative;background:#e24c4c;color:#fff;font-size:10px;font-weight:800;border-radius:999px;padding:0 7px;margin-left:4px}
  .week{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:12px;text-decoration:none;align-items:end;padding-top:8px;border-top:1px solid #eef1f6}
  .week span{display:grid;justify-items:center;gap:2px;align-self:end}.week i{width:16px;border-radius:5px 5px 2px 2px;background:#b8c6f6}.week i.none{background:#eef1f6}.week .td i{background:#3157de}
  .week small{color:#8a95a8;font-size:10px;font-weight:700}.week .td small{color:#3157de}.week em{font-style:normal;font-size:10px;color:#53607a;font-weight:800;min-height:12px}

  /* AI briefing */
  .ai{border-left:3px solid #7c4dde}.ai header{margin-bottom:4px;align-items:center}.ai .link b{color:#7c4dde}.ai header a{font-weight:700;font-size:12px}
  .sum{line-height:1.55}.sum.clamp{display:-webkit-box;-webkit-line-clamp:2;line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;color:#53607a}
  .sum :global(.cite){background:#eef1ff;color:#3157de;border-radius:5px;padding:0 5px;font-size:11px;font-weight:800;text-decoration:none}
  .srcs{list-style:none;padding:0;margin:6px 0;display:grid;gap:3px;font-size:12px}.srcs a{color:#53607a;text-decoration:none}.srcs b{color:#3157de;font-size:10px}.err{color:#a5414d;margin:6px 0 0}

  /* Views */
  .views h2{font-size:12px;color:#8a95a8;text-transform:uppercase;letter-spacing:.05em;margin-bottom:6px}
  .views div{display:flex;gap:8px;flex-wrap:wrap}.views a{display:flex;gap:7px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:7px 11px;text-decoration:none;color:#29344c}.views a:hover{border-color:#b9c6f5}
  .views em{font-style:normal;background:#eef1ff;color:#3157de;border-radius:999px;padding:0 8px;font-weight:800;font-size:12px}.views .err{font-style:normal;color:#a5414d;font-weight:800}
  .views.disputes a{border-color:#f0c36a;background:#fffaf0}.views.disputes span{color:#9a5b00}.views.disputes em{background:#fff0cd;color:#8a5000}
  .views.disputes a.unsure{border-color:#c9b8f5;background:#f8f5ff}.views.disputes a.unsure span{color:#5b3fa8}.views.disputes a.unsure em{background:#ece4ff;color:#5b3fa8}

  @media(max-width:900px){.hero,.grid,.work-cols{grid-template-columns:1fr}}
  @media(max-width:600px){.hero{padding:16px}.hi h1{font-size:22px}.attn li{grid-template-columns:28px minmax(0,1fr) auto}.attn time{display:none}}
</style>
