<script lang="ts">
  // Weekly review (AI) for a view: actions / dates / updates / FYI with sources, ignored emails, and tutoring trends.
  import { enhance } from '$app/forms';
  import { goto, invalidateAll } from '$app/navigation';
  import type { DigestEntry } from '$lib/server/ai/weekly-digest';
  import type { DigestViewData as Review } from '$lib/server/ai/weekly-digest-service';
  import { page } from '$app/state';
  import TopicHistory from './TopicHistory.svelte';
  import LunchMonth from './LunchMonth.svelte';
  import { READ_WINDOWS, pastDue } from '$lib/digest-defaults';
  import type { LunchData } from '$lib/lunch';
  let { review, lunch = null, owner = false }: { review: Review; lunch?: Promise<LunchData | null> | null; owner?: boolean } = $props();
  type Tab = 'week' | 'sessions' | 'lunch' | 'history';
  const asked = page.url.searchParams.get('tab');
  let tab = $state<Tab>(asked === 'lunch' || asked === 'history' ? asked : 'week');
  // History is loaded only while its tab is open.
  const pick = (to: Tab) => { tab = to; const q = new URLSearchParams(page.url.searchParams); if (to === 'week') q.delete('tab'); else q.set('tab', to); void goto(`?${q}`, { replaceState: true, noScroll: true, keepFocus: true }); };
  const usd = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  // Kept while the page refreshes, so the calendar doesn't flash.
  let lunchNow = $state<LunchData | null>(null), lunchFailed = $state(false);
  $effect(() => { if (lunch) void lunch.then((x) => { if (x) lunchNow = x; lunchFailed = !x; }); });
  let showDone = $state(false);
  const d = $derived(review.digest);
  const s = $derived(review.sessions);
  // Poll while a run is in progress (the run happens in the background on the server).
  $effect(() => { if (!review.progress.running) return; const t = setInterval(() => void invalidateAll(), 4000); return () => clearInterval(t); });
  const fmt = (iso: string) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '');
  const when = (iso: string) => (iso ? new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never');
  const open = (list: DigestEntry[]) => list.filter((i) => showDone || !i.mark);
  const late = (i: DigestEntry) => i.kind === 'action' && i.due && i.due < review.today;
  const activeActions = $derived(d.actions.filter((i) => !i.mark && !i.paid && !pastDue(i, review.today)));
  const currentActions = $derived(open(d.actions).filter((i) => !pastDue(i, review.today)));
  const pastActions = $derived(open(d.actions).filter((i) => pastDue(i, review.today) && (showDone || !i.paid)));
  const pastOpen = $derived(pastActions.filter((i) => !i.mark && !i.paid));
  // A date that has passed needs no click: it leaves by itself.
  const dates = $derived(open(d.dates).filter((i) => showDone || !i.due || i.due >= review.today));
  const urgentActions = $derived(activeActions.filter((i) => i.priority === 'urgent' || late(i)));
  const nextDate = $derived(d.dates.filter((i) => !i.mark && i.due >= review.today).sort((a, b) => a.due.localeCompare(b.due))[0]);
  const maxWeek = $derived(Math.max(1, ...(s?.trends.weeks.map((w) => w.sessions) || [1])));
</script>

<section class="review" id="review">
  <div class="bar">
    <form method="POST" action="?/review" use:enhance={() => async () => { await invalidateAll(); }}><button class="review-now" disabled={review.progress.running || review.blocked}>{review.progress.running ? `Reading ${review.progress.done}/${review.progress.total}…` : 'Read with AI'}</button></form>
    {#if owner && review.progress.running}<form method="POST" action="?/reviewStop" use:enhance={() => async () => { await invalidateAll(); }}><button disabled={review.progress.cancel}>{review.progress.cancel ? 'Stopping…' : 'Stop'}</button></form>{/if}
    <div class="tabs"><button class:on={tab === 'week'} onclick={() => pick('week')}>Action report <i>{activeActions.length}</i></button>{#if s}<button class:on={tab === 'sessions'} onclick={() => pick('sessions')}>{s.label} <i>{s.trends.totals.sessions}</i></button>{/if}{#if lunch}<button class:on={tab === 'lunch'} onclick={() => pick('lunch')}>Lunch</button>{/if}<button class:on={tab === 'history'} onclick={() => pick('history')}>History <i>{review.topicCount}</i></button></div>
    <span class="meta">{#if review.progress.running}Reading {review.progress.done}/{review.progress.total}… {review.progress.note}{:else}Last read {when(review.lastRun)}{review.reading.backlog ? ` · ${review.reading.backlog} waiting` : ''}{/if}</span>
    {#if owner}<form class="reading" method="POST" action="?/reviewSettings" use:enhance={() => async ({ update }) => update({ reset: false })}>
      <label class="inline"><input type="checkbox" name="on" checked={review.reading.on} onchange={(e) => e.currentTarget.form?.requestSubmit()}> Read new mail hourly</label>
      <label class="inline">Last <select name="days" value={review.reading.days} onchange={(e) => e.currentTarget.form?.requestSubmit()}>{#each READ_WINDOWS as n (n)}<option value={n}>{n} days</option>{/each}</select></label>
      <a href="/settings/ajmcp" title="AJMCP assistant">{review.reading.assistant || 'Default assistant'}</a>
    </form>{/if}
  </div>
  {#if review.error}<div class="alert">{review.error}{#if review.blocked} <a href="/settings/ai#focused">Open settings</a>{/if}</div>{/if}

  {#if tab === 'week'}
    {#if review.brief}<div class="brief"><ul>{#each review.brief.lines as line}<li>{line}</li>{/each}</ul><small>AJMCP · {when(review.brief.at)}</small></div>{/if}
    <p class="meta">AJMCP reviewed {d.reviewed} of {d.inWindow} emails since {fmt(d.from.slice(0, 10))}, including readable PDFs · {d.ignored.length} not for this focus{d.pending.length ? ` · ${d.pending.length} waiting` : ''}{d.failed.length ? ` · ${d.failed.length} failed` : ''} · <label class="inline"><input type="checkbox" bind:checked={showDone}> show done and past</label></p>
    <div class="overview">
      <div class:hot={urgentActions.length > 0}><b>{urgentActions.length}</b><span>urgent</span><small>{urgentActions[0]?.title || 'Nothing urgent'}</small></div>
      <div><b>{activeActions.length}</b><span>open actions</span><small>{pastOpen.length ? `${pastOpen.length} more past due` : activeActions.length ? 'Assigned to parent, Aad, or both' : 'Nothing waiting'}</small></div>
      <div><b>{nextDate ? fmt(nextDate.due) : '—'}</b><span>next date</span><small>{nextDate?.title || 'No upcoming date'}</small></div>
      <div><b>{review.owed.total ? usd(review.owed.total) : '—'}</b><span>to pay</span><small>{review.owed.topics.map((t) => t.name).join(', ') || 'Nothing due'}</small></div>
      <div><b>{d.updates.length}</b><span>updates</span><small>{d.fyi.length} additional FYI</small></div>
    </div>
    {#snippet entry(i: DigestEntry)}
      <li class:muted={i.mark} class:late={late(i) && !i.mark}>
        <div class="main"><b>{i.title}</b>{#if i.priority && i.kind === 'action'}<span class="priority {i.priority}">{i.priority}</span>{/if}{#if i.owner}<span class="owner">{i.owner}</span>{/if}{#if i.due}<span class="due">{i.kind === 'action' ? 'Due ' : ''}{fmt(i.due)}</span>{/if}{#if i.amountDue}<span class="amt">{usd(i.amountDue)}</span>{/if}{#if i.paid}<span class="priority paid">paid</span>{/if}{#if i.audience}<span class="aud">{i.audience}</span>{/if}
          {#if i.detail}<p>{i.detail}</p>{/if}
          {#if i.url}<a class="go" href={i.url} target="_blank" rel="noreferrer">Open form or link ↗</a>{/if}
          <small>{#each i.sources as src, n}{n ? ' · ' : ''}<a href={src.href}>{src.subject}</a> ({src.receivedAt.slice(5, 10)}){/each}</small></div>
        <div class="ops">
          {#if i.mark}<form method="POST" action="?/reviewMark" use:enhance><input type="hidden" name="item" value={i.id}><button name="op" value="clear">Undo</button></form>
          {:else}<form method="POST" action="?/reviewMark" use:enhance><input type="hidden" name="item" value={i.id}>{#if i.kind === 'action' || i.kind === 'date'}<button name="op" value="done" title="Done">✓</button>{/if}{#if /^https?:/.test(i.taskId)}<a class="task" href={i.taskId} target="_blank" rel="noopener">◉ In Asana</a>{:else if i.kind === 'action'}<button name="op" value="task" title="Create an Asana task from this item">→ Asana</button>{/if}<button name="op" value="dismissed" title="Not needed">✕</button></form>{/if}
        </div>
      </li>
    {/snippet}
    <div class="cols">
      <div><h3>Action items</h3>{#if !currentActions.length}<p class="none">Nothing to do.</p>{/if}<ul>{#each currentActions as i (i.id)}{@render entry(i)}{/each}</ul>
        {#if pastActions.length}<details class="past"><summary>Past due ({pastActions.length})</summary>
          {#if pastOpen.length > 1}<form method="POST" action="?/reviewMark" use:enhance>{#each pastOpen as i (i.id)}<input type="hidden" name="item" value={i.id}>{/each}<button name="op" value="dismissed">✕ All not needed</button></form>{/if}
          <ul>{#each pastActions as i (i.id)}{@render entry(i)}{/each}</ul></details>{/if}
        <h3>Dates</h3>{#if !dates.length}<p class="none">No dates.</p>{/if}<ul>{#each dates as i (i.id)}{@render entry(i)}{/each}</ul></div>
      <div><h3>Updates</h3>{#if !open(d.updates).length}<p class="none">None.</p>{/if}<ul>{#each open(d.updates) as i (i.id)}{@render entry(i)}{/each}</ul>
        <h3>FYI</h3>{#if !open(d.fyi).length}<p class="none">None.</p>{/if}<ul>{#each open(d.fyi) as i (i.id)}{@render entry(i)}{/each}</ul></div>
    </div>
    {#if d.ignored.length}<details><summary>Not for this focus ({d.ignored.length})</summary><ul class="plain">{#each d.ignored as e (e.key)}<li><a href={e.href}>{e.subject}</a> <small>{e.receivedAt.slice(5, 10)} · {e.reason}</small></li>{/each}</ul></details>{/if}
    {#if d.failed.length}<details open><summary>Could not read ({d.failed.length})</summary><ul class="plain">{#each d.failed as e (e.key)}<li><a href={e.href}>{e.subject}</a> <small>{e.error}</small></li>{/each}</ul></details>{/if}
    <details><summary>Focus</summary><p class="meta">{review.focus} <a href="/settings/ai#focused">Edit</a></p></details>
  {:else if tab === 'lunch'}
    {#if lunchNow}<LunchMonth lunch={lunchNow} />{:else}<p class="meta">{lunchFailed ? "Lunch emails couldn't be read. Refresh to try again." : 'Reading lunch emails…'}</p>{/if}
  {:else if tab === 'history'}
    <TopicHistory {review} />
  {:else if s}
    {@const t = s.trends}
    <div class="stats">
      <div><b>{t.totals.sessions}</b><small>sessions</small></div>
      <div><b>{t.totals.last30}</b><small>last 30 days{#if t.totals.prev30} <em class:up={t.totals.last30 > t.totals.prev30} class:down={t.totals.last30 < t.totals.prev30}>{t.totals.last30 >= t.totals.prev30 ? '▲' : '▼'} vs {t.totals.prev30}</em>{/if}</small></div>
      <div><b>{t.totals.mastered}</b><small>skills mastered</small></div>
      <div><b>{t.totals.checksTotal ? `${t.totals.checksPassed}/${t.totals.checksTotal}` : '—'}</b><small>checks passed</small></div>
      <div><b>{t.totals.avgGapDays ?? '—'}</b><small>avg days between</small></div>
      <div><b>{fmt(t.totals.lastDate) || '—'}</b><small>last session</small></div>
    </div>
    {#if s.pending || s.failed}<p class="meta">{s.pending ? `${s.pending} reports waiting` : ''}{s.pending && s.failed ? ' · ' : ''}{s.failed ? `${s.failed} could not be read` : ''}</p>{/if}
    {#if s.narrative}<div class="narr"><p>{s.narrative}</p><small>AI note from the session data · {when(s.narrativeAt)}</small></div>{/if}
    {#if t.weeks.length}
      <h3>Sessions per week</h3>
      <svg class="chart" viewBox="0 0 {t.weeks.length * 28} 70" preserveAspectRatio="none" role="img" aria-label="Sessions per week">
        {#each t.weeks as w, n (w.week)}<rect x={n * 28 + 4} y={60 - (w.sessions / maxWeek) * 54} width="20" height={(w.sessions / maxWeek) * 54} rx="3"><title>Week of {w.week}: {w.sessions} sessions, {w.mastered} mastered</title></rect>{#if w.mastered}<circle cx={n * 28 + 14} cy={60 - (w.sessions / maxWeek) * 54 - 5} r="2.5" class="m" />{/if}{/each}
        <line x1="0" x2={t.weeks.length * 28} y1="60" y2="60" />
      </svg>
      <p class="meta">{t.weeks[0].week} → {t.weeks[t.weeks.length - 1].week} · dot = a skill mastered that week</p>
    {/if}
    <div class="cols three">
      <div><h3>Needs practice</h3>{#if !t.stuck.length}<p class="none">Nothing stuck.</p>{/if}<ul class="plain">{#each t.stuck as k (k.name)}<li><b>{k.name}</b> <small>{k.sessions} sessions since {k.first.slice(5)} · {k.status}</small></li>{/each}</ul></div>
      <div><h3>Working on</h3>{#if !t.working.length}<p class="none">—</p>{/if}<ul class="plain">{#each t.working.slice(0, 12) as k (k.name)}<li>{k.name} <small>{k.last.slice(5)} · {k.status}</small></li>{/each}</ul></div>
      <div><h3>Mastered</h3>{#if !t.mastered.length}<p class="none">—</p>{/if}<ul class="plain">{#each t.mastered.slice(0, 15) as k (k.name)}<li>✓ {k.name} <small>{k.mastered.slice(5)}</small></li>{/each}</ul></div>
    </div>
    <details><summary>All sessions ({t.sessions.length})</summary>
      <table><thead><tr><th>Date</th><th>Skills</th><th>Checks</th><th>Notes</th></tr></thead><tbody>
        {#each [...t.sessions].reverse() as x (x.key)}<tr><td>{fmt(x.date)}{x.durationMin ? ` · ${x.durationMin}m` : ''}</td><td>{x.skills.map((k) => `${k.name}${k.status === 'mastered' ? ' ✓' : k.status === 'struggled' ? ' !' : ''}`).join('; ')}</td><td>{x.checks.map((c) => `${c.topic} ${c.score}`).join('; ')}</td><td>{x.notes}{x.homework ? ` · HW: ${x.homework}` : ''}</td></tr>{/each}
      </tbody></table>
    </details>
  {/if}
</section>

<style>
  .review{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:12px 14px;margin-bottom:16px;color:#29344c}
  .bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.bar form{margin:0}.tabs{display:inline-flex;border:1px solid #e4e9f2;border-radius:9px;overflow:hidden}
  .tabs button{border:0;background:#fff;padding:6px 13px;font-weight:700;font-size:13px;color:#53607a;cursor:pointer}.tabs button.on{background:#3157de;color:#fff}.tabs i{font-style:normal;font-size:11px;opacity:.75;margin-left:4px}
  .meta{color:#8a95a8;font-size:12px;margin:6px 0;flex:1}.inline{display:inline-flex;gap:4px;align-items:center;cursor:pointer}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:5px 10px;font-weight:700;font-size:12px;color:#43516c;cursor:pointer}button:disabled{opacity:.5}
  button.review-now{background:#168a55;border-color:#168a55;color:#fff;border-radius:10px;padding:11px 22px;font-size:15px;box-shadow:0 4px 12px #168a5530}button.review-now:hover{background:#107446;border-color:#107446}
  .alert{padding:8px 12px;background:#fff0f1;color:#a5414d;border-radius:8px;margin:8px 0;font-size:13px}
  .brief{background:#f5f8ff;border-radius:10px;padding:10px 14px;margin:8px 0}.brief ul{display:block;list-style:disc;padding-left:18px}.brief li{display:list-item;border:0;padding:2px 0;font-size:14px;font-weight:600}.brief small{color:#8a95a8;font-size:11px}.amt{margin-left:7px;font-size:11px;font-weight:800;color:#0f7f74}.priority.paid{background:#e3f6f3;color:#0f7f74}.alert a{color:inherit;font-weight:700}
  .overview{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin:10px 0 4px}.overview>div{display:grid;gap:2px;border:1px solid #e4e9f2;border-radius:10px;padding:10px 12px;min-width:0}.overview>div.hot{background:#fff3f4;border-color:#efc2c8}.overview b{font-size:20px;color:#29344c}.overview span{font-size:10px;font-weight:800;color:#7d899f;text-transform:uppercase;letter-spacing:.06em}.overview small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#53607a;font-size:11px}
  .cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}.cols.three{grid-template-columns:1fr 1fr 1fr}
  h3{font-size:11px;font-weight:800;letter-spacing:1px;text-transform:uppercase;color:#8a95a8;margin:12px 0 6px}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:6px}.none{color:#a3adbf;font-size:12px;margin:0}
  li{display:flex;gap:8px;align-items:flex-start;border:1px solid #edf0f5;border-radius:9px;padding:7px 9px}.main{flex:1;min-width:0;font-size:13px}
  li.late{border-color:#f1c2c8;background:#fff8f9}li.muted{opacity:.5}li.muted b{text-decoration:line-through}
  .main p{margin:3px 0;color:#53607a;font-size:12px}.main small,.plain small{color:#8a95a8;font-size:11px}.main a,.plain a{color:#3157de;text-decoration:none}
  .due{margin-left:7px;font-size:11px;font-weight:700;color:#c27a12}.late .due{color:#a5414d}.aud{margin-left:6px;font-size:10px;background:#f0f2f7;border-radius:99px;padding:1px 7px;color:#6f7c94}
  .priority,.owner{margin-left:6px;font-size:9px;font-weight:800;text-transform:uppercase;border-radius:99px;padding:2px 7px}.priority{background:#eef1ff;color:#3157de}.priority.urgent{background:#fde8eb;color:#a5414d}.priority.soon{background:#fff4df;color:#9b6a18}.owner{background:#e3f6f3;color:#0f7f74}.go{display:inline-block;margin:1px 0 3px;font-size:11px;font-weight:700;color:#3157de!important}
  .ops form{display:flex;gap:4px;margin:0}.ops button{padding:3px 7px}.task{font-size:11px;color:#d2474c;align-self:center;text-decoration:none}
  .plain li{border:0;padding:2px 0;display:block;font-size:13px}
  .past form{margin:8px 0}.past ul{margin-top:8px}
  details{margin-top:10px;font-size:13px}summary{cursor:pointer;color:#43516c;font-weight:700;font-size:12px}
  .stats{display:grid;grid-template-columns:repeat(6,1fr);gap:8px;margin-top:10px}.stats div{border:1px solid #edf0f5;border-radius:9px;padding:8px}.stats b{display:block;font-size:18px}.stats small{color:#8a95a8;font-size:11px}
  em{font-style:normal;font-weight:700}em.up{color:#1e7a47}em.down{color:#a5414d}
  .narr{background:#f5f8ff;border-radius:9px;padding:9px 12px;margin-top:10px;font-size:13px;white-space:pre-line}.narr p{margin:0 0 4px}.narr small{color:#8a95a8;font-size:11px}
  .chart{width:100%;height:90px}.chart rect{fill:#3157de}.chart .m{fill:#1e7a47}.chart line{stroke:#dbe1eb}
  table{width:100%;border-collapse:collapse;font-size:12px;margin-top:6px}th,td{text-align:left;padding:5px 6px;border-bottom:1px solid #edf0f5;vertical-align:top}th{color:#8a95a8;font-size:11px}
  @media(max-width:760px){.overview{grid-template-columns:1fr 1fr}.cols,.cols.three{grid-template-columns:1fr}.stats{grid-template-columns:repeat(3,1fr)}}
  .bar .reading{display:flex;gap:12px;align-items:center;font-size:12px;color:#53607a}.reading select{border:1px solid #d9dfeb;border-radius:8px;padding:4px 6px;font:inherit;background:#fff}.reading a{color:#3157de;text-decoration:none;font-weight:700}
</style>
