<script lang="ts">
  // History of a focused folder: one row per topic; a row opens to every email about it, with dates, amounts and receipts.
  import { enhance } from '$app/forms';
  import { invalidateAll } from '$app/navigation';
  import type { DigestViewData as Review } from '$lib/server/ai/weekly-digest-service';
  let { review }: { review: Review } = $props();
  let q = $state(''), year = $state(''), from = $state<'' | 'child' | 'other'>(''), openId = $state('');
  const all = $derived(review.topics ?? []);
  const years = $derived([...new Set(all.flatMap((t) => t.years))].sort().reverse());
  const rows = $derived(all.filter((t) => {
    if (year && !t.years.includes(year)) return false;
    if (from && !t.emails.some((e) => e.toChild === (from === 'child'))) return false;
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const text = `${t.name} ${t.emails.map((e) => `${e.subject} ${e.sender} ${e.items.map((i) => `${i.title} ${i.detail} ${i.receipt || ''}`).join(' ')}`).join(' ')}`.toLowerCase();
    return words.every((w) => text.includes(w));
  }));
  const day = (iso: string) => (iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const usd = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
  const LABEL = { due: 'To pay', upcoming: 'Upcoming', paid: 'Paid', past: 'Past' } as const;
  const busy = $derived(review.progress.running || review.older.syncing);
</script>

<div class="find">
  <input type="search" bind:value={q} placeholder="Search topic, email or receipt…" aria-label="Search history">
  <select bind:value={year} aria-label="School year"><option value="">All years</option>{#each years as y (y)}<option>{y}</option>{/each}</select>
  <select bind:value={from} aria-label="Sent to"><option value="">Sent to anyone</option><option value="child">Sent to {review.name}</option><option value="other">Sent to others</option></select>
  {#if review.older.on}<span class="note">{review.older.waiting ? `${review.older.waiting} older emails waiting` : 'All older emails read'}</span>
  {:else}<form method="POST" action="?/reviewOlder" use:enhance={() => async () => { await invalidateAll(); }}><button disabled={busy || review.blocked}>Read older emails</button></form>{/if}
</div>

{#if !review.topics}<p class="note">Loading…</p>
{:else if !rows.length}<p class="note">{all.length ? 'No topic matches.' : 'Nothing yet. Topics appear as AJMCP reads the emails.'}</p>
{:else}
  <div class="scroll"><table><thead><tr><th>Topic</th><th>Status</th><th>Next date</th><th class="n">To pay</th><th class="n">Paid</th><th class="n">Emails</th><th>Last email</th></tr></thead><tbody>
    {#each rows as t (t.id)}
      <tr class="topic" class:on={openId === t.id}>
        <td><button type="button" aria-expanded={openId === t.id} onclick={() => (openId = openId === t.id ? '' : t.id)}>{openId === t.id ? '▾' : '▸'} {t.name}</button></td>
        <td><span class="st {t.status}">{LABEL[t.status]}</span></td>
        <td>{t.next ? `${day(t.next.due)} · ${t.next.title}` : '—'}</td>
        <td class="n">{t.owed ? usd(t.owed) : '—'}{#if t.owed && t.owedBy}<small> by {day(t.owedBy)}</small>{/if}</td>
        <td class="n">{t.paid ? usd(t.paid) : '—'}</td><td class="n">{t.emails.length}</td><td>{day(t.last)}</td>
      </tr>
      {#if openId === t.id}<tr class="more"><td colspan="7">
        {#if t.payments.length}<h4>Payments</h4><ul>{#each t.payments as p}<li>{day(p.date)} · <b>{usd(p.amount)}</b>{p.receipt ? ` · Receipt ${p.receipt}` : ''} · <a href={t.emails.find((e) => e.key === p.key)?.href}>Email</a></li>{/each}</ul>{/if}
        <h4>Emails</h4>
        {#each t.emails as e (e.key)}<div class="mail">
          <div><a href={e.href}>{e.subject}</a> <small>{day(e.receivedAt)} · {e.sender.replace(/\s*<.*$/, '')}{e.toChild ? ` · to ${review.name}` : ''}{e.attachments.length ? ` · 📎 ${e.attachments.join(', ')}` : ''}</small></div>
          <ul>{#each e.items as i}<li>{i.due ? `${day(i.due)} · ` : ''}<b>{i.title}</b>{i.amountDue ? ` · ${usd(i.amountDue)} due` : ''}{i.amountPaid ? ` · ${usd(i.amountPaid)} paid` : ''}{i.receipt ? ` · Receipt ${i.receipt}` : ''}{#if i.detail}<span> {i.detail}</span>{/if}{#if i.url} <a href={i.url} target="_blank" rel="noreferrer">Open link ↗</a>{/if}</li>{/each}</ul>
        </div>{/each}
      </td></tr>{/if}
    {/each}
  </tbody></table></div>
{/if}

<style>
  .find{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0}.find form{margin:0}.find input{flex:1;min-width:180px}
  input,select{border:1px solid #d9dfeb;border-radius:8px;padding:6px 9px;font:inherit;font-size:12px;background:#fff;color:#29344c}
  .find button{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:6px 11px;font-weight:700;font-size:12px;color:#3157de;cursor:pointer}.find button:disabled{opacity:.5}
  .note{color:#8a95a8;font-size:12px}.scroll{overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-size:13px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid #edf0f5;vertical-align:top}th{color:#8a95a8;font-size:11px}.n{text-align:right;white-space:nowrap}td small,.mail small{color:#8a95a8;font-size:11px}
  .topic button{border:0;background:none;padding:0;font:inherit;font-weight:700;color:#29344c;cursor:pointer;text-align:left}.topic.on td{background:#f5f8ff}
  .st{font-size:10px;font-weight:800;text-transform:uppercase;border-radius:99px;padding:2px 8px;background:#f0f2f7;color:#6f7c94;white-space:nowrap}.st.due{background:#fde8eb;color:#a5414d}.st.upcoming{background:#fff4df;color:#9b6a18}.st.paid{background:#e3f6f3;color:#0f7f74}
  h4{margin:4px 0;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8a95a8}.more ul{margin:2px 0 8px;padding-left:18px;font-size:12px}.more li span{color:#53607a}.mail{padding:5px 0}a{color:#3157de;text-decoration:none}
</style>
