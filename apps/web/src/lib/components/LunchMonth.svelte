<script lang="ts">
  // Aad view → Lunch: the current month, Monday to Friday.
  import { viewDays } from '$lib/calendar/view';
  import type { LunchData } from '$lib/lunch';
  let { lunch }: { lunch: LunchData } = $props();
  const month = $derived(lunch.today.slice(0, 7));
  const title = $derived(new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' }));
  const entries = $derived(lunch.entries.filter((e) => e.date.startsWith(month)));
  // Weekends only appear if a lunch was read for one (a sign the email needs a look).
  const weekend = $derived(entries.some((e) => [0, 6].includes(new Date(`${e.date}T12:00:00Z`).getUTCDay())));
  const cols = $derived(weekend ? 7 : 5);
  const days = $derived(viewDays('month', lunch.today, 1).filter((_, i) => i % 7 < cols));
  const sum = $derived(entries.reduce((s, e) => s + e.price, 0));
  const holds = $derived(entries.filter((e) => !e.paid).length);
  const mail = (subject: string) => `/emails?view=all&q=${encodeURIComponent(subject)}`;
</script>

<p class="meta"><b>{title}</b> · {entries.length} lunch{entries.length === 1 ? '' : 'es'} · ${sum.toFixed(2)}{#if holds}<em>{holds} without a receipt</em>{/if} · Last receipt: {lunch.lastReceipt ? new Date(lunch.lastReceipt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : 'none found'}</p>
{#each lunch.unreadable as e (e.key)}<p class="warn"><a href={mail(e.subject)}>{e.subject}</a> ({e.receivedAt.slice(0, 10)}) couldn't be read.</p>{/each}
{#each lunch.mismatched as e (e.key)}<p class="warn"><a href={mail(e.subject)}>{e.subject}</a>: items read add up to ${e.sum.toFixed(2)}, the email's total is ${e.total.toFixed(2)}.</p>{/each}
<div class="scroll"><div class="month" style="--cols:{cols}">
  {#each ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].slice(0, cols) as d (d)}<small class="head">{d}</small>{/each}
  {#each days as d (d)}<div class="day" class:out={!d.startsWith(month)} class:today={d === lunch.today} class:past={d < lunch.today}>
    <time datetime={d}>{Number(d.slice(8))}</time>
    {#if d.startsWith(month)}{#each entries.filter((e) => e.date === d) as e, i (i)}<span class:hold={!e.paid} title={e.paid ? 'Paid' : 'On hold: no receipt yet'}>{e.item}<i>${e.price.toFixed(2)}{e.paid ? '' : ' · hold'}</i></span>{/each}{/if}
  </div>{/each}
</div></div>

<style>
  .meta{margin:10px 0 8px;font-size:13px;color:#53607a}.meta em{margin-left:8px;font-style:normal;font-size:11px;font-weight:800;background:#fff3d6;color:#8a5000;border-radius:999px;padding:1px 8px}
  .warn{margin:0 0 6px;padding:6px 10px;border-radius:8px;background:#fff0f1;color:#a5414d;font-size:12px}.warn a{color:inherit;font-weight:700}
  .scroll{overflow-x:auto}.month{display:grid;grid-template-columns:repeat(var(--cols),minmax(96px,1fr));gap:5px}
  .head{color:#8a95a8;font-size:11px;font-weight:700;padding-left:4px}
  .day{border:1px solid #e4e9f2;border-radius:9px;padding:5px 7px;min-height:64px;display:grid;gap:4px;align-content:start}
  .day time{font-size:11px;font-weight:700;color:#8a95a8}.day.out{opacity:.35}.day.past span{opacity:.6}.day.today{border-color:#3157de;box-shadow:0 0 0 1px #3157de}.day.today time{color:#3157de}
  .day span{background:#e7f6ee;color:#14633b;border-radius:6px;padding:3px 6px;font-size:12px;font-weight:700;overflow-wrap:anywhere}.day span.hold{background:#fff3d6;color:#8a5000}
  .day i{display:block;font-style:normal;font-size:11px;font-weight:600}
</style>
