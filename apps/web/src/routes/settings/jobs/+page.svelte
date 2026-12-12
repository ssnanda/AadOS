<script lang="ts">
  import { onMount, tick } from 'svelte';
  type Job = {
    log?: string[]; id: string; group: string; name: string; state: string; cadence: string; unit: string;
    done: number; total: number; junk: number; started: number; ended: number; next: number;
    skip: string; detail: string; error: string; manual: boolean; blocked: boolean;
  };
  let rows = $state<Job[]>([]), notice = $state(''), problem = $state(''), pending = $state(''), now = $state(Date.now());
  let sequence = 0;
  let filter = $state('All jobs'), opened = $state(''), copyNote = $state('');
  const tiles = ['All jobs','Running','Errors','Finished','Waiting','Skipped','Off'];
  const matches = (j: Job, key: string) => key === 'All jobs' || (key === 'Errors' ? !!j.error : j.state === key);
  const visible = $derived(rows.filter(j => matches(j, filter)));
  const selected = $derived(rows.find(j => j.id === opened));
  const logText = $derived(selected?.log?.length ? [selected.name, ...selected.log.slice().reverse()].join('\n') : '');
  function toggleLog(id: string) {
    opened = opened === id ? '' : id;
    copyNote = '';
    if (opened) void tick().then(() => document.querySelector('#joblog')?.closest('section')?.scrollIntoView({block:'nearest'}));
    void refresh();
  }
  async function copyLog() {
    const id = opened;
    try {
      await navigator.clipboard.writeText(logText);
      if (id === opened) copyNote = 'Copied';
    } catch {
      if (id !== opened) return;
      document.querySelector<HTMLTextAreaElement>('#joblog')?.select();
      copyNote = 'Text selected · copy manually';
    }
  }
  const when = (ms: number) => ms ? new Date(ms).toLocaleString([], { month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit' }) : '—';
  async function refresh() {
    const token = ++sequence;
    try {
      const res = await fetch('/settings/jobs/api?log=' + encodeURIComponent(opened), {cache:'no-store'});
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (token === sequence) { rows = data; now = Date.now(); problem = ''; }
    } catch { if (token === sequence) problem = 'Update failed. Displayed results may be stale.'; }
  }
  onMount(() => {
    void refresh();
    const tick = () => { if (!document.hidden) void refresh(); };
    const timer = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', tick); };
  });
  async function start(j: Job) {
    if (pending || !confirm('Run ' + j.name + ' now?\n' + j.cadence + (j.id === 'history' ? '\nReconciles stored history with Zoho, including removing stale local entries.' : j.group === 'shared' ? '\nShared sync can apply real Zoho tags.' : j.id === 'live' ? '\nNew mail may trigger automatic rules.' : ''))) return;
    pending = j.id;
    try {
      const r = await fetch('/settings/jobs/api', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:j.id})});
      notice = r.ok ? j.name + ' requested.' : r.status === 409 ? 'Worker busy or disabled.' : 'Could not start ' + j.name;
      await refresh();
    } catch { notice = 'Could not reach AadOS.'; } finally { pending = ''; }
  }
</script>
<svelte:head><title>Background Jobs · AadOS</title></svelte:head>
<main>
  <header><h1>Background Jobs</h1><button onclick={refresh}>Refresh</button></header>
  <nav aria-label="Filter jobs">
    {#each tiles as key, i}
      <button class="tile" style:--accent={['#3854bc','#1263be','#b12432','#147448','#6550ab','#945200','#54627a'][i]}
        aria-pressed={filter === key} onclick={() => filter = filter === key ? 'All jobs' : key}>
        <b>{rows.filter(j => matches(j,key)).length}</b>{key}
      </button>
    {/each}
  </nav>
  <p>Since worker restart · Refreshes every 5 seconds</p>
  {#if selected}
    <section aria-label="Job log">
      <header><strong>{selected.name}</strong><div><button disabled={!logText} onclick={copyLog}>Copy log</button>
        <button onclick={() => toggleLog(selected.id)}>Close</button></div></header>
      <small>Last 100 events · Newest first · UTC <output>{copyNote}</output></small>
      <textarea id="joblog" aria-label="Log entries" readonly value={logText || (selected.log ? 'No events since restart.' : 'Loading…')}></textarea>
    </section>
  {/if}
  <div role="status" class:bad={!!problem}>{problem || notice}</div>
  <div class="scroll">
    <table>
      <thead><tr><th>Job</th><th>Status</th><th>Last start / duration</th><th>Next check</th><th>Progress / error</th><th>Action</th></tr></thead>
      <tbody>
        {#each visible as j (j.id)}
          <tr>
            <td><strong>{j.name}</strong><small>{j.cadence}</small></td>
            <td><span class:busy={j.state==='Running'} class:bad={j.state==='Error'} class:ok={j.state==='Finished'}>{j.state}</span></td>
            <td>{when(j.started)}{#if j.started}<small>{Math.max(0,((j.ended || now)-j.started)/1000).toFixed(1)}s</small>{/if}</td>
            <td>{when(j.next)}</td>
            <td>
              {#if j.started && j.unit}{j.done}{j.total ? '/' + j.total : ''} {j.unit}{#if j.id==='shop'} · {j.junk} JUNK{/if}{/if}
              {#if j.total && j.state==='Running'}<progress value={j.done} max={j.total} aria-label={j.name}></progress>{/if}
              <small>{j.skip || j.detail}</small>
              {#if j.error}<small class="bad">{j.error}</small>{/if}
            </td>
            <td><div class="actions"><button aria-pressed={opened === j.id} aria-label={'Log for ' + j.name} onclick={() => toggleLog(j.id)}>Log</button>{#if j.manual}<button disabled={j.blocked || !!pending || !!problem} onclick={() => start(j)}>Run now</button>{:else}<a href="/documents">Documents</a>{/if}</div></td>
          </tr>
        {:else}<tr><td colspan="6">{problem || (rows.length ? 'No matching jobs.' : 'Loading…')}</td></tr>{/each}
      </tbody>
    </table>
  </div>
</main>
<style>
  nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:8px;margin-top:14px}
  .tile{text-align:left;border-left:4px solid var(--accent);padding:10px 12px;color:#34415b;font-weight:600}
  .tile b{display:block;color:var(--accent);font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums}
  .tile[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,white)}
  .actions{display:flex;gap:5px;align-items:center}.actions [aria-pressed=true]{background:#254cb7;color:white}
  section{padding:12px;background:white;border:1px solid #ccd6ea;border-radius:9px;margin-bottom:10px}
  textarea{display:block;box-sizing:border-box;width:100%;height:175px;resize:vertical;background:#142033;color:#eef5ff;padding:10px;font:13px/1.6 monospace;border:0;border-radius:6px;margin-top:6px}
  output{color:#136440;font-weight:600;margin-left:8px}
  main{padding:16px;min-width:0;color:#29344c}header{display:flex;align-items:center;justify-content:space-between}h1{font-size:21px;margin:0}
  p,small{color:#617089;font-size:12px}small,progress{display:block;margin-top:3px;overflow-wrap:anywhere}progress{width:100%}
  .scroll{overflow:auto;margin-top:10px;border:1px solid #dce2ed;border-radius:9px}
  table{width:100%;border-collapse:collapse;background:white;font-size:13px}th,td{text-align:left;padding:10px;border-bottom:1px solid #e7ebf2}
  th{background:#f4f6fa;white-space:nowrap}td:first-child{min-width:165px}td:nth-child(5){min-width:135px;max-width:245px}
  span{display:inline-block;border-radius:5px;padding:4px 7px;background:#eef1f5;font-weight:600;font-size:12px}
  .busy{color:#214bbe;background:#e5edff}.ok{color:#136440;background:#def6e9}.bad{color:#a12828;background:#fff1f0}
  button{background:white;border:1px solid #ccd6ea;color:#254cb7;padding:7px 10px;border-radius:6px;white-space:nowrap;cursor:pointer}
  button:disabled{opacity:.48;cursor:default}button:hover:enabled{background:#edf3ff}
</style>
