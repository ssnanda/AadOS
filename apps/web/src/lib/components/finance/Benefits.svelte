<script lang="ts">
  import { CARD_KINDS, SPLITS, type Benefits, type BenefitRow } from '$lib/finance/benefits';
  let { benefits, api }: { benefits: Benefits; api: (op: string, payload?: Record<string, unknown>, label?: string) => Promise<any> } = $props();

  // Local editable copy; every change saves the whole record (small: ~20 rows, a few cards, a checklist).
  // Taken once on mount: the page keeps this component mounted (hidden on other tabs), so it stays the source of truth.
  // svelte-ignore state_referenced_locally
  let B = $state<Benefits>(structuredClone(benefits));
  let saved = $state(''), uploadKind = $state<string>('Medical'), uploadPerson = $state(''), uploading = $state(''), newItem = $state(''), showWaived = $state(true);
  async function save() { const r = await api('benefits.save', { benefits: $state.snapshot(B) }, 'benefits'); if (r) { saved = 'Saved'; setTimeout(() => (saved = ''), 1500); } }

  const usd = (v: number | null) => (v == null ? '—' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }));
  const sum = (k: 'employeeCost' | 'employerCost') => B.rows.reduce((t, r) => t + (r[k] ?? 0), 0);
  const elected = $derived(B.rows.filter((r) => r.status === 'elected'));
  const waived = $derived(B.rows.filter((r) => r.status === 'waived'));
  const undecided = $derived(B.rows.filter((r) => r.split === 'Undecided').length);
  const done = $derived(B.checklist.filter((c) => c.done).length);
  const rid = () => Math.random().toString(36).slice(2, 10);

  // Cards go through the Documents upload (stored in RustFS under the AadOS prefix); this record keeps only the document id.
  async function upload(e: Event) {
    const input = e.currentTarget as HTMLInputElement, files = [...(input.files || [])];
    for (const f of files) {
      uploading = f.name;
      try {
        const q = new URLSearchParams({ name: f.name, folder: 'Benefits', category: `${uploadKind} insurance card` });
        const res = await fetch(`/documents/upload?${q}`, { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream' }, body: f });
        const b = await res.json().catch(() => ({}));
        if (!res.ok || b.error) throw new Error(b.error || `HTTP ${res.status}`);
        B.cards.push({ id: rid(), docId: b.id, filename: b.filename, kind: uploadKind, person: uploadPerson.trim(), addedAt: new Date().toISOString() });
      } catch (err) { saved = `${f.name}: ${err instanceof Error ? err.message : 'upload failed'}`; }
    }
    uploading = ''; input.value = ''; await save();
  }
  const isPdf = (n: string) => /\.pdf$/i.test(n);
  function unlink(id: string) { if (!confirm('Remove this card from Benefits? The file stays in Documents.')) return; B.cards = B.cards.filter((c) => c.id !== id); save(); }
  function toggle(i: number) { const c = B.checklist[i]; c.done = !c.done; c.doneAt = c.done ? new Date().toISOString() : null; save(); }
  function addItem() { const t = newItem.trim(); if (!t) return; B.checklist.push({ id: rid(), text: t, done: false, doneAt: null }); newItem = ''; save(); }
  function delItem(i: number) { B.checklist.splice(i, 1); save(); }
</script>

{#snippet rowsTable(rows: BenefitRow[], costs: boolean)}
  <table><thead><tr><th>Plan</th><th>Coverage</th>{#if costs}<th>Covered</th><th class="r">You</th><th class="r">Employer</th>{/if}<th>Split</th><th>Notes</th></tr></thead><tbody>
    {#each rows as r (r.id)}<tr class:open={r.split === 'Undecided'}>
      <td class="nm"><b>{r.plan}</b><small>{r.carrier}</small>{#if r.wfc}<small class="wfc">WFC: {r.wfc}</small>{/if}</td>
      <td class="nm">{r.coverage}</td>
      {#if costs}<td class="nm"><small class="ppl">{r.covered}</small></td><td class="r">{usd(r.employeeCost)}</td><td class="r muted">{usd(r.employerCost)}</td>{/if}
      <td><select bind:value={r.split} onchange={save} aria-label="Split for {r.plan}">{#each SPLITS as s (s)}<option>{s}</option>{/each}</select></td>
      <td class="nm"><input bind:value={r.notes} onchange={save} placeholder="—" aria-label="Notes for {r.plan}"></td>
    </tr>{/each}
  </tbody></table>
{/snippet}

<div class="tiles">
  <div class="tile"><small>{B.employer} {B.year} · you, biweekly</small><b>{usd(sum('employeeCost'))}</b><em class="muted">statement total {usd(B.statementTotal)} · credit {usd(B.offsetCredit)}</em></div>
  <div class="tile"><small>Employer, biweekly</small><b>{usd(sum('employerCost'))}</b></div>
  <div class="tile"><small>Split undecided</small><b class:warn={undecided > 0}>{undecided}</b><em class="muted">of {B.rows.length} plans</em></div>
  <div class="tile"><small>Checklist</small><b>{done}/{B.checklist.length}</b></div>
  <div class="tile"><small>Cards</small><b>{B.cards.length}</b>{#if saved}<em class="muted">{saved}</em>{/if}</div>
</div>

<section class="card"><h2>Elected <small class="muted">signed {B.signedOn} · effective 1/1/{B.year}</small></h2>{@render rowsTable(elected, true)}</section>
<section class="card"><h2><button class="link" onclick={() => (showWaived = !showWaived)}>{showWaived ? '▾' : '▸'} Waived at {B.employer}</button> <small class="muted">{waived.length}</small></h2>{#if showWaived}{@render rowsTable(waived, false)}{/if}</section>

<div class="two">
  <section class="card"><h2>Insurance cards</h2>
    <div class="up">
      <select bind:value={uploadKind} aria-label="Card type">{#each CARD_KINDS as k (k)}<option>{k}</option>{/each}</select>
      <input bind:value={uploadPerson} placeholder="Whose card (optional)" aria-label="Whose card">
      <label class="btn">{uploading ? `Uploading ${uploading}…` : '+ Upload front/back'}<input type="file" accept="image/png,image/jpeg,application/pdf" multiple hidden onchange={upload} disabled={Boolean(uploading)}></label>
    </div>
    <div class="cards">
      {#each B.cards as c (c.id)}<figure>
        <a href="/documents/{c.docId}/download?inline=1" target="_blank" rel="noopener">{#if isPdf(c.filename)}<span class="pdf">PDF</span>{:else}<img src="/documents/{c.docId}/download?inline=1" alt="{c.kind} card" loading="lazy">{/if}</a>
        <figcaption><b>{c.kind}</b>{#if c.person} · {c.person}{/if}<button class="ic" title="Remove from Benefits" onclick={() => unlink(c.id)}>✕</button></figcaption>
      </figure>{:else}<p class="muted small">No cards yet. PNG, JPEG or PDF; files are kept in Documents › Benefits.</p>{/each}
    </div>
  </section>
  <section class="card"><h2>Checklist</h2>
    <ul class="check">{#each B.checklist as c, i (c.id)}<li class:done={c.done}><label><input type="checkbox" checked={c.done} onchange={() => toggle(i)}> <span>{c.text}</span></label>{#if c.doneAt}<time class="muted small">{new Date(c.doneAt).toLocaleDateString()}</time>{/if}<button class="ic" title="Delete" onclick={() => delItem(i)}>✕</button></li>{/each}</ul>
    <form class="up" onsubmit={(e) => { e.preventDefault(); addItem(); }}><input bind:value={newItem} placeholder="Add an item"><button>Add</button></form>
  </section>
</div>

<details class="card"><summary>Beneficiaries</summary><table><tbody>{#each B.beneficiaries as b (b.plan)}<tr><td>{b.plan}</td><td class="nm">{b.people}</td></tr>{/each}</tbody></table></details>

<style>
  .tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px;margin-bottom:10px}.tile{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:10px 12px;display:grid;gap:2px}.tile small{color:#8a95a8;font-size:11px;font-weight:700}.tile b{font-size:18px}.tile em{font-style:normal;font-size:11px}.warn{color:#c2410c}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:12px 14px;margin-bottom:10px;overflow-x:auto}h2{margin:0 0 8px;font-size:14px}summary{cursor:pointer;font-weight:700;font-size:14px}
  .muted{color:#8a95a8}.small{font-size:12px}.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}@media(max-width:900px){.two{grid-template-columns:1fr}}
  table{width:100%;border-collapse:collapse;font-size:12px}th{text-align:left;color:#8a95a8;font-weight:700;padding:5px 6px;border-bottom:1px solid #eef0f5;white-space:nowrap}td{padding:5px 6px;border-bottom:1px solid #f4f5f8;vertical-align:top}td.r,th.r{text-align:right;white-space:nowrap}td.nm{min-width:130px}td small{display:block;color:#8a95a8;font-size:11px}small.wfc{color:#7a5a12}small.ppl{color:#53607a}tr.open td:first-child{box-shadow:inset 3px 0 #f59e0b}
  select,input{border:1px solid #dbe1eb;border-radius:7px;padding:5px 7px;font:inherit;font-size:12px;min-width:0}td input{width:100%;min-width:120px}
  button,.btn{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;cursor:pointer;color:#3157de;font-weight:700;font-size:12px}.link{border:0;padding:0;font-size:14px;color:inherit}.ic{border:0;padding:0 4px;color:#a0a8b8;background:none;margin-left:auto}
  .up{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px}.up input{flex:1}
  .cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}figure{margin:0;border:1px solid #eef0f5;border-radius:9px;overflow:hidden}figure a{display:block;aspect-ratio:1.586;background:#f4f6fa}figure img{width:100%;height:100%;object-fit:cover}.pdf{display:grid;place-items:center;height:100%;font-weight:800;color:#8a95a8}figcaption{display:flex;gap:4px;align-items:center;padding:5px 7px;font-size:11px}
  .check{list-style:none;margin:0 0 8px;padding:0;display:grid;gap:2px}.check li{display:flex;gap:6px;align-items:center;font-size:12px;padding:3px 0;border-bottom:1px solid #f4f5f8}.check label{display:flex;gap:6px;align-items:flex-start;flex:1;cursor:pointer}.check li.done span{color:#8a95a8;text-decoration:line-through}
</style>
