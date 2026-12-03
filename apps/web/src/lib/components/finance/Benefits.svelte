<script lang="ts">
  import { replaceState } from '$app/navigation';
  import { CATEGORIES, SPLITS, type Benefits, type BenefitRow, type Category } from '$lib/finance/benefits';
  let { benefits, initial = '' }: { benefits: Benefits; initial?: string } = $props();

  // Local editable copy; every change saves the whole record (small: ~20 rows, a few cards, a checklist, 10 guides).
  // svelte-ignore state_referenced_locally
  let B = $state<Benefits>(structuredClone(benefits));
  // svelte-ignore state_referenced_locally
  let sel = $state(CATEGORIES.some((c) => c.id === initial) ? initial : 'medical');
  let status = $state(''), uploadKind = $state(''), uploadPerson = $state(''), uploading = $state(''), newItem = $state(''), editing = $state(''), showSplit = $state(false);

  async function save() {
    try {
      const res = await fetch('/benefits/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'save', benefits: $state.snapshot(B) }) });
      const b = await res.json().catch(() => ({}));
      if (!res.ok || b.error) throw new Error(b.error || `HTTP ${res.status}`);
      status = 'Saved'; setTimeout(() => (status = ''), 1500);
    } catch (e) { status = e instanceof Error ? e.message : 'Save failed'; }
  }

  const usd = (v: number | null, d = 2) => (v == null ? '—' : v.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: d, maximumFractionDigits: d }));
  const rowsOf = (c: Category) => c.rows.map((id) => B.rows.find((r) => r.id === id)).filter((r): r is BenefitRow => Boolean(r));
  const cardsOf = (c: Category) => B.cards.filter((k) => c.cardKinds.includes(k.kind));
  const mine = (c: Category) => rowsOf(c).reduce((t, r) => t + (r.employeeCost ?? 0), 0);
  const theirs = (c: Category) => rowsOf(c).reduce((t, r) => t + (r.employerCost ?? 0), 0);
  /** Where this benefit comes from: elected at TD SYNNEX, through Wells Fargo, or not covered. */
  function source(c: Category): { text: string; tone: 'on' | 'wf' | 'off' | 'open' } {
    const rows = rowsOf(c), elected = rows.filter((r) => r.status === 'elected');
    if (rows.some((r) => r.split === 'Undecided') && elected.length) return { text: `${B.employer} · split open`, tone: 'open' };
    if (elected.length) return { text: B.employer, tone: 'on' };
    if (rows.some((r) => r.split === 'Wells Fargo' || r.split === 'Both')) return { text: 'Wells Fargo', tone: 'wf' };
    if (rows.some((r) => r.split === 'Undecided')) return { text: 'Not covered · decide', tone: 'open' };
    return { text: 'Not covered', tone: 'off' };
  }
  const short = (name: string) => name.split(' · ')[0].replace(/\s*\(.*?\)\s*/g, ' ').trim();

  const cat = $derived(CATEGORIES.find((c) => c.id === sel) ?? CATEGORIES[0]);
  const prov = $derived(B.providers[cat.id]);
  const youPay = $derived(B.rows.reduce((t, r) => t + (r.employeeCost ?? 0), 0));
  const employerPays = $derived(B.rows.reduce((t, r) => t + (r.employerCost ?? 0), 0));
  const undecided = $derived(B.rows.filter((r) => r.split === 'Undecided').length);
  const done = $derived(B.checklist.filter((c) => c.done).length);
  const costBars = $derived(CATEGORIES.map((c) => ({ c, v: mine(c) })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v));
  const maxBar = $derived(Math.max(1, ...costBars.map((x) => x.v)));

  function pick(id: string) {
    sel = id; editing = ''; uploadKind = '';
    replaceState(`?c=${id}`, {});
    document.getElementById('detail')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // Cards go through the Documents upload (stored in RustFS under the AadOS prefix); this record keeps only the document id.
  const rid = () => Math.random().toString(36).slice(2, 10);
  async function upload(e: Event) {
    const input = e.currentTarget as HTMLInputElement, files = [...(input.files || [])], kind = uploadKind || cat.cardKinds[0];
    for (const f of files) {
      uploading = f.name;
      try {
        const q = new URLSearchParams({ name: f.name, folder: 'Benefits', category: `${kind} card` });
        const res = await fetch(`/documents/upload?${q}`, { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream' }, body: f });
        const b = await res.json().catch(() => ({}));
        if (!res.ok || b.error) throw new Error(b.error || `HTTP ${res.status}`);
        B.cards.push({ id: rid(), docId: b.id, filename: b.filename, kind, person: uploadPerson.trim(), addedAt: new Date().toISOString() });
      } catch (err) { status = `${f.name}: ${err instanceof Error ? err.message : 'upload failed'}`; }
    }
    uploading = ''; input.value = ''; await save();
  }
  const isPdf = (n: string) => /\.pdf$/i.test(n);
  function unlink(id: string) { if (!confirm('Remove this card from Benefits? The file stays in Documents.')) return; B.cards = B.cards.filter((c) => c.id !== id); save(); }
  function toggle(i: number) { const c = B.checklist[i]; c.done = !c.done; c.doneAt = c.done ? new Date().toISOString() : null; save(); }
  function addItem() { const t = newItem.trim(); if (!t) return; B.checklist.push({ id: rid(), text: t, done: false, doneAt: null }); newItem = ''; save(); }
  function delItem(i: number) { B.checklist.splice(i, 1); save(); }
  const tel = (p: string) => `tel:${p.replace(/[^\d+]/g, '')}`;
</script>

<header class="top">
  <div><h1>Benefits {B.year}</h1><small class="muted">{B.employer} elections signed {B.signedOn} · Wells Fargo for reference{#if status} · <b class:err={status !== 'Saved'}>{status}</b>{/if}</small></div>
  <div class="kpis">
    <span><small>You / paycheck</small><b>{usd(youPay)}</b></span>
    <span><small>You / year</small><b>{usd(youPay * 26, 0)}</b></span>
    <span><small>Employer / paycheck</small><b>{usd(employerPays)}</b></span>
    <span><small>Split undecided</small><b class:warn={undecided > 0}>{undecided}</b></span>
    <span><small>Checklist</small><b>{done}/{B.checklist.length}</b></span>
  </div>
</header>

<nav class="tiles" aria-label="Benefits">
  {#each CATEGORIES as c (c.id)}
    {@const s = source(c)}{@const n = cardsOf(c).length}{@const m = mine(c)}
    <button class="tile {s.tone}" class:sel={sel === c.id} onclick={() => pick(c.id)} aria-pressed={sel === c.id}>
      <span class="ic">{c.icon}</span>
      <b>{c.label}</b>
      <small class="prov">{short(B.providers[c.id]?.name || '')}</small>
      <span class="foot"><i class="chip {s.tone}">{s.text}</i><em>{m ? `${usd(m)}/pay` : theirs(c) ? 'Employer-paid' : ''}</em>{#if n}<em title="Cards uploaded">▭ {n}</em>{/if}</span>
    </button>
  {/each}
</nav>

<section class="card detail" id="detail">
  <div class="dh">
    <span class="ic big">{cat.icon}</span>
    <div class="dt"><h2>{cat.label}</h2><small class="muted">{prov.name || 'Provider not set'}</small></div>
    <div class="links">
      {#if prov.phone}<a class="obtn" href={tel(prov.phone)}>Call {prov.phone}</a>{/if}
      {#if prov.website}<a class="obtn" href={prov.website} target="_blank" rel="noopener noreferrer">Website →</a>{/if}
    </div>
  </div>

  <div class="g3">
    <div class="box"><h3>What's covered {#if editing !== 'covers'}<button class="link" onclick={() => (editing = 'covers')}>Edit</button>{/if}</h3>
      {#if editing === 'covers'}<textarea bind:value={B.providers[cat.id].covers} rows="7"></textarea><button onclick={() => { editing = ''; save(); }}>Done</button>
      {:else}<p class="pre">{prov.covers || '—'}</p>{/if}</div>
    <div class="box"><h3>How to use it {#if editing !== 'howTo'}<button class="link" onclick={() => (editing = 'howTo')}>Edit</button>{/if}</h3>
      {#if editing === 'howTo'}<textarea bind:value={B.providers[cat.id].howTo} rows="7"></textarea><button onclick={() => { editing = ''; save(); }}>Done</button>
      {:else}<p class="pre">{prov.howTo || '—'}</p>{/if}</div>
    <div class="box"><h3>Provider & IDs</h3>
      <div class="kv">
        <label>Provider<input bind:value={B.providers[cat.id].name} onchange={save}></label>
        <label>Member services<input bind:value={B.providers[cat.id].phone} onchange={save} placeholder="Phone" inputmode="tel"></label>
        <label>Website<input bind:value={B.providers[cat.id].website} onchange={save} placeholder="https://"></label>
        <label>Group #<input bind:value={B.providers[cat.id].groupNo} onchange={save} placeholder="—"></label>
        <label>Member ID<input bind:value={B.providers[cat.id].memberId} onchange={save} placeholder="—"></label>
      </div>
    </div>
  </div>

  <h3>Plans</h3>
  <div class="scroll"><table><thead><tr><th>Plan</th><th>Coverage</th><th>Covered</th><th class="r">You</th><th class="r">Employer</th><th>From</th><th>Notes</th></tr></thead><tbody>
    {#each rowsOf(cat) as r (r.id)}<tr class:open={r.split === 'Undecided'} class:waived={r.status === 'waived'}>
      <td class="nm"><b>{r.plan}</b><small>{r.carrier}{r.status === 'waived' ? ' · waived at ' + B.employer : ''}</small>{#if r.wfc}<small class="wfc">WFC: {r.wfc}</small>{/if}</td>
      <td class="nm">{r.coverage}</td><td><small class="ppl">{r.covered || '—'}</small></td>
      <td class="r">{usd(r.employeeCost)}</td><td class="r muted">{usd(r.employerCost)}</td>
      <td><select bind:value={r.split} onchange={save} aria-label="Where {r.plan} comes from">{#each SPLITS as s (s)}<option>{s}</option>{/each}</select></td>
      <td class="nm"><input bind:value={r.notes} onchange={save} placeholder="—" aria-label="Notes for {r.plan}"></td>
    </tr>{/each}
  </tbody></table></div>

  <h3>Cards</h3>
  <div class="up">
    {#if cat.cardKinds.length > 1}<select bind:value={uploadKind} aria-label="Card type">{#each cat.cardKinds as k (k)}<option value={k}>{k}</option>{/each}</select>{/if}
    <input bind:value={uploadPerson} placeholder="Whose card (optional)" aria-label="Whose card">
    <label class="btn primary">{uploading ? `Uploading ${uploading}…` : `+ Upload ${cat.label} card`}<input type="file" accept="image/png,image/jpeg,application/pdf" multiple hidden onchange={upload} disabled={Boolean(uploading)}></label>
  </div>
  <div class="cards">
    {#each cardsOf(cat) as c (c.id)}<figure>
      <a href="/documents/{c.docId}/download?inline=1" target="_blank" rel="noopener">{#if isPdf(c.filename)}<span class="pdf">PDF</span>{:else}<img src="/documents/{c.docId}/download?inline=1" alt="{c.kind} card" loading="lazy">{/if}</a>
      <figcaption><b>{c.kind}</b>{#if c.person} · {c.person}{/if}<button class="x" title="Remove from Benefits" onclick={() => unlink(c.id)}>✕</button></figcaption>
    </figure>{:else}<p class="muted small">No cards yet. Front and back, PNG/JPEG/PDF; kept in Documents › Benefits.</p>{/each}
  </div>
</section>

<div class="g3 lower">
  <section class="card"><h2>Your cost per paycheck</h2>
    <div class="bars">
      {#each costBars as { c, v } (c.id)}<button class="bar" onclick={() => pick(c.id)} title="{c.label}: {usd(v)} per paycheck · {usd(v * 26, 0)} per year">
        <span class="bl">{c.label}</span><span class="track"><span class="fill" style="width:{(v / maxBar) * 100}%"></span></span><span class="bv">{usd(v)}</span>
      </button>{/each}
    </div>
    <details class="small"><summary>Table</summary><table><tbody>{#each costBars as { c, v } (c.id)}<tr><td>{c.label}</td><td class="r">{usd(v)}</td><td class="r muted">{usd(v * 26, 0)}/yr</td></tr>{/each}</tbody></table></details>
  </section>
  <section class="card"><h2>Who provides what <button class="link" onclick={() => (showSplit = !showSplit)}>{showSplit ? 'Hide none' : 'Show all'}</button></h2>
    <div class="board">
      {#each SPLITS.filter((s) => showSplit || s !== 'None') as s (s)}
        {@const list = B.rows.filter((r) => r.split === s)}
        <div class="col"><small class:warn={s === 'Undecided' && list.length > 0}>{s} · {list.length}</small>
          {#each list as r (r.id)}{@const c = CATEGORIES.find((k) => k.rows.includes(r.id))}<button class="pchip" class:waived={r.status === 'waived'} onclick={() => c && pick(c.id)}>{r.plan.replace(/^Supplemental /, '')}</button>{/each}
        </div>
      {/each}
    </div>
  </section>
  <section class="card"><h2>Checklist <small class="muted">{done}/{B.checklist.length}</small></h2>
    <ul class="check">{#each B.checklist as c, i (c.id)}<li class:done={c.done}><label><input type="checkbox" checked={c.done} onchange={() => toggle(i)}> <span>{c.text}</span></label><button class="x" title="Delete" onclick={() => delItem(i)}>✕</button></li>{/each}</ul>
    <form class="up" onsubmit={(e) => { e.preventDefault(); addItem(); }}><input bind:value={newItem} placeholder="Add an item"><button>Add</button></form>
  </section>
</div>

<details class="card"><summary>Beneficiaries</summary><table><tbody>{#each B.beneficiaries as b (b.plan)}<tr><td>{b.plan}</td><td class="nm">{b.people}</td></tr>{/each}</tbody></table></details>

<style>
  .top{display:flex;gap:12px;align-items:flex-end;justify-content:space-between;flex-wrap:wrap;margin-bottom:12px}h1{margin:0;font-size:22px}
  .kpis{display:flex;gap:6px;flex-wrap:wrap}.kpis span{background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:6px 10px;display:grid;min-width:96px}.kpis small{color:#8a95a8;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.03em}.kpis b{font-size:16px}
  .muted{color:#8a95a8}.small{font-size:12px}.warn{color:#c2410c}.err{color:#a5414d}
  .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:8px;margin-bottom:10px}
  .tile{all:unset;box-sizing:border-box;cursor:pointer;background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:10px 12px;display:grid;gap:3px;align-content:start;min-height:104px;transition:border-color .12s,box-shadow .12s}
  .tile:hover{border-color:#b9c6ea}.tile.sel{border-color:#3157de;box-shadow:0 0 0 2px #dfe6fb}.tile:focus-visible{outline:2px solid #3157de;outline-offset:2px}
  .tile.off{background:#fafbfc}.tile.off b,.tile.off .ic{color:#9aa3b5}
  .tile b{font-size:14px;color:#29344c}.prov{color:#6b778d;font-size:11px;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
  .ic{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;background:#eef2ff;color:#3157de;font-weight:800;font-size:14px}.ic.big{width:38px;height:38px;font-size:19px;border-radius:10px}
  .foot{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:auto;padding-top:4px}.foot em{font-style:normal;font-size:11px;color:#53607a;font-weight:600}
  .chip{font-style:normal;font-size:10px;font-weight:800;border-radius:99px;padding:2px 7px;background:#f0f2f7;color:#5b6a86}.chip.on{background:#e3f6f3;color:#0f7f74}.chip.wf{background:#fdf0e6;color:#9a4a12}.chip.open{background:#fff5e0;color:#8a5a00}
  .card{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:12px 14px;margin-bottom:10px}h2{margin:0 0 8px;font-size:14px;display:flex;gap:8px;align-items:baseline}h3{margin:12px 0 6px;font-size:12px;color:#53607a;text-transform:uppercase;letter-spacing:.03em;display:flex;gap:8px;align-items:baseline}
  .detail{scroll-margin-top:70px}.dh{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.dt{flex:1;min-width:200px}.dt h2{margin:0;font-size:17px}.links{display:flex;gap:6px;flex-wrap:wrap}
  .obtn{border:1px solid #3157de;border-radius:7px;padding:6px 11px;font-size:12px;font-weight:700;color:#3157de;text-decoration:none;white-space:nowrap}.obtn:hover{background:#eef2ff}
  .g3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}@media(max-width:980px){.g3{grid-template-columns:1fr}}
  .box{border:1px solid #eef0f5;border-radius:10px;padding:8px 10px;background:#fbfcfe}.box h3{margin-top:0}.pre{white-space:pre-line;margin:0;font-size:13px;line-height:1.5}
  textarea{width:100%;box-sizing:border-box;border:1px solid #dbe1eb;border-radius:7px;padding:6px 8px;font:inherit;font-size:12px;margin-bottom:6px;resize:vertical}
  .kv{display:grid;gap:5px}.kv label{display:grid;grid-template-columns:104px 1fr;gap:6px;align-items:center;font-size:11px;font-weight:700;color:#6b778d}
  .scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:12px}th{text-align:left;color:#8a95a8;font-weight:700;padding:5px 6px;border-bottom:1px solid #eef0f5;white-space:nowrap}td{padding:5px 6px;border-bottom:1px solid #f4f5f8;vertical-align:top}td.r,th.r{text-align:right;white-space:nowrap}td.nm{min-width:140px}td small{display:block;color:#8a95a8;font-size:11px}small.wfc{color:#7a5a12}small.ppl{color:#53607a}tr.open td:first-child{box-shadow:inset 3px 0 #f59e0b}tr.waived b{color:#6b778d}
  select,input{border:1px solid #dbe1eb;border-radius:7px;padding:5px 7px;font:inherit;font-size:12px;min-width:0}td input{width:100%;min-width:120px}
  button,.btn{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;cursor:pointer;color:#3157de;font-weight:700;font-size:12px}.btn.primary{background:#3157de;border-color:#3157de;color:#fff}
  .link{border:0;padding:0;background:none;font-size:11px;font-weight:700;color:#3157de;text-transform:none;letter-spacing:0}.x{border:0;padding:0 4px;color:#a0a8b8;background:none;margin-left:auto}
  .up{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px}.up input{flex:1;min-width:140px}
  .cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:8px}figure{margin:0;border:1px solid #eef0f5;border-radius:9px;overflow:hidden}figure a{display:block;aspect-ratio:1.586;background:#f4f6fa}figure img{width:100%;height:100%;object-fit:cover}.pdf{display:grid;place-items:center;height:100%;font-weight:800;color:#8a95a8}figcaption{display:flex;gap:4px;align-items:center;padding:5px 7px;font-size:11px}
  .lower .card{margin-bottom:0}.lower{margin-bottom:10px}
  .bars{display:grid;gap:4px;margin-bottom:6px}.bar{all:unset;cursor:pointer;display:grid;grid-template-columns:96px 1fr 66px;gap:8px;align-items:center;font-size:12px;padding:3px 0;border-radius:6px}.bar:hover .bl{color:#3157de}
  .bl{color:#53607a;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.track{height:10px;background:#f2f4f8;border-radius:4px;overflow:hidden}.fill{display:block;height:100%;background:#3157de;border-radius:0 4px 4px 0;min-width:2px}.bv{text-align:right;color:#29344c;font-variant-numeric:tabular-nums}
  .board{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}.col{display:flex;flex-direction:column;gap:4px;align-items:flex-start}.col small{font-size:11px;font-weight:800;color:#6b778d}
  .pchip{padding:3px 8px;font-size:11px;border-radius:99px;font-weight:600;color:#29344c;text-align:left}.pchip.waived{color:#8a95a8;border-style:dashed}
  .check{list-style:none;margin:0 0 8px;padding:0;display:grid;gap:2px}.check li{display:flex;gap:6px;align-items:center;font-size:12px;padding:3px 0;border-bottom:1px solid #f4f5f8}.check label{display:flex;gap:6px;align-items:flex-start;flex:1;cursor:pointer}.check li.done span{color:#8a95a8;text-decoration:line-through}
  summary{cursor:pointer;font-weight:700;font-size:13px}
</style>
