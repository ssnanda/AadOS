<script lang="ts">
  // Dashboard: red "time to order" reminders, then the hot lunch for today (from 4 PM: the next day).
  import { lunchDay, type LunchData } from '$lib/lunch';
  let { lunch, hour, monthHref }: { lunch: LunchData; /** Hour of day in the owner's time zone. */ hour: number; monthHref: string } = $props();
  const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const left = (d: string) => Math.round((Date.parse(d) - Date.parse(lunch.today)) / 86_400_000);
  const mail = (subject: string) => `/emails?view=all&q=${encodeURIComponent(subject)}`;
  // Today's lunch until 4 PM, then the next day's (Monday's over a weekend).
  const date = $derived(lunchDay(lunch.today, hour));
  const label = $derived(left(date) === 0 ? 'today' : left(date) === 1 ? 'tomorrow' : day(date));
  const now = $derived(lunch.entries.filter((e) => e.date === date));
  const nextDate = $derived(now.length ? '' : lunch.entries.find((e) => e.date > date)?.date || '');
  const next = $derived(lunch.entries.filter((e) => nextDate && e.date === nextDate));
  const names = (list: LunchData['entries']) => list.map((e) => `${e.item} · $${e.price.toFixed(2)}`).join(', ');
</script>

{#each lunch.reminders as r (r.key)}{@const n = r.deadline ? left(r.deadline) : -1}
  <a class="order" href={mail(r.subject)}><span>🍽</span><b>{[r.held ? 'Pay for' : 'Order', r.monthName, 'hot lunch'].filter(Boolean).join(' ')}</b>
    <i>{r.deadline ? `Closes ${day(r.deadline)}${r.deadlineTime ? `, ${r.deadlineTime}` : ''}` : 'Deadline in the email'}{r.held ? ' · order is only on hold' : ''}</i>
    {#if r.deadline}<em>{n === 0 ? 'Last day' : n === 1 ? '1 day left' : `${n} days left`}</em>{/if}</a>
{/each}
{#if now.length || next.length || lunch.unreadable.length}
  <a class="lunch" class:hold={[...now, ...next].some((e) => !e.paid)} href={monthHref} title="Month schedule">
    <span>🍕</span>
    <div><small>Hot lunch {label}</small><b>{now.length ? names(now) : 'None ordered'}</b>{#if now.some((e) => !e.paid)}<em>No receipt</em>{/if}</div>
    {#if next.length}<div><small>Next · {day(nextDate)}</small><b>{names(next)}</b>{#if next.some((e) => !e.paid)}<em>No receipt</em>{/if}</div>{/if}
    {#if lunch.unreadable.length}<div><small>Check</small><b class="bad">{lunch.unreadable.length} order email{lunch.unreadable.length === 1 ? '' : 's'} couldn't be read</b></div>{/if}
  </a>
{/if}

<style>
  a{text-decoration:none}
  .order{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;background:#d92d2d;color:#fff;border-radius:12px;padding:10px 14px;font-size:13px}
  .order:hover{background:#bd2222}.order b{font-size:15px}.order i{font-style:normal}.order em{margin-left:auto;font-style:normal;font-weight:800;background:#fff;color:#b91f1f;border-radius:999px;padding:2px 10px;font-size:12px}
  .lunch{display:flex;flex-wrap:wrap;gap:8px 22px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-left:3px solid #1e9a5b;border-radius:10px;padding:8px 12px;color:#29344c}
  .lunch:hover{border-color:#b9c6f5}.lunch.hold{border-left-color:#f0a33a}.lunch>span{font-size:20px}
  .lunch small{display:block;color:#8a95a8;font-size:11px;font-weight:700}.lunch b{font-size:13px}.lunch b.bad{color:#a5414d}
  .lunch em{margin-left:7px;font-style:normal;font-size:11px;font-weight:800;background:#fff3d6;color:#8a5000;border-radius:999px;padding:1px 8px}
</style>
