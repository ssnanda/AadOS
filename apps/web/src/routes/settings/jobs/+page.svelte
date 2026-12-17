<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { PAYMENT_BOXES } from '$lib/shared-groups';

  // Keep the scope visible even when the job's instructions are collapsed.
  const guide: Record<string, { scope: string; steps: string[] }> = {
    shared: { scope: 'All connected Zoho shared mailboxes', steps: [
      'Download new messages and update read status.',
      'Refresh tags and assignments when new mail arrives or a refresh is due.'
    ] },
    labels: { scope: 'All connected Zoho shared mailboxes', steps: [
      'Copy Zoho tags and assignees into AadOS.',
      'Run now starts a full shared mailbox sync.'
    ] },
    history: { scope: 'All connected Zoho shared mailboxes', steps: [
      'Check older messages in batches and resume interrupted scans.',
      'Remove stale local copies after a complete scan.'
    ] },
    live: { scope: 'Regular mail · Gmail, Outlook, Zoho', steps: [
      'Check the open folder for new and removed messages.',
      'Run now checks connected inboxes and can trigger automatic rules.'
    ] },
    full: { scope: 'All connected regular mail views', steps: [
      'Refresh each view using its connected mail account.',
      'Track scanned and added messages across views.'
    ] },
    invoice: { scope: 'Invoice · Z-Invoice', steps: ['Read invoice references, amounts due and due dates from the message and PDFs.'] },
    insurance: { scope: 'Insurance · Z-Insurance', steps: ['Check renters and property coverage, insured location, policy number and expiration.', 'Flag ambiguous certificates and unreadable PDFs for review.'] },
    leads: { scope: 'Shared Leads', steps: ['Extract prospect name, email and phone from the message.'] },
    purchases: { scope: ['Shop', ...PAYMENT_BOXES.map(name => name.replace(/(^|-)[a-z]/g, part => part.toUpperCase()))].join(' · '), steps: [
      'Check unprocessed Lowe’s, Home Depot, Floor & Decor and Charlotte Water emails across all statuses, and Duke Energy in the mailboxes chosen in Parsing Logic.',
      'Read email bodies, supported PDFs and Floor & Decor receipt images.',
      'Save totals, POs and property addresses in AadOS. Zoho tags stay unchanged.',
      'Retry failed and Retry missing each target only the selected outcome.'
    ] },
    shop: { scope: 'Shop · marketing mail, Z-Invoice · AquaTech Visit Summary', steps: [
      'In Z-Invoice, match subjects that start with AquaTech and contain Visit Summary.',
      'Check promotional subjects and exclude likely receipts and orders.',
      'Write JUNK to Zoho only when no status is present or previously recorded.',
      'All years also checks older messages.'
    ] },
    community: { scope: 'Mailboxes chosen in Settings → Parsing Logic', steps: [
      'Match the account number, or a community name in the subject, to the list in Settings → Parsing Logic.',
      'Write the community tag to Zoho. A consolidated statement gets every community on it. Single bills that have a listed community, or had the tag removed by hand, are skipped.'
    ] },
    unverifiedReceipts: { scope: 'Shop only · UNVERIFIED', steps: [
      'Exclude messages tagged VERIFIED, JUNK or OLD.',
      'Reprocess supported vendors across all years, including prior attempts.',
      'Update local receipt details without changing Zoho tags.'
    ] },
    rules: { scope: 'Regular mail · enabled automatic rules', steps: [
      'Check new mail against each rule’s account and conditions.',
      'Apply the configured actions, which may move messages to Trash.'
    ] },
    triage: { scope: 'Regular mail · last 21 days', steps: [
      'Classify up to eight new or changed emails per pass when background AI is enabled.',
      'Retry eligible failures with increasing delays.'
    ] },
    digest: { scope: 'Enabled weekly review views', steps: [
      'Use AI to review mail for each enabled view when email body access is allowed.',
      'Run now checks every enabled review without waiting for its next scheduled review.'
    ] },
    calendar: { scope: 'Calendar-enabled accounts', steps: [
      'Refresh calendar lists and events for enabled calendars.',
      'Skip accounts with calendar sync turned off.'
    ] },
    contacts: { scope: 'Google accounts with Contacts enabled', steps: [
      'Refresh the cached contact list from Google.',
      'Run now bypasses the one-hour cache.'
    ] },
    asana: { scope: 'Asana · My Tasks', steps: [
      'Find tasks in Incoming or Recently assigned, including recurring tasks.',
      'Move them to To do when auto-acknowledge is enabled and the section exists.'
    ] },
    finance: { scope: 'Holdings, watchlist and benchmarks', steps: [
      'Fetch updated quotes for tracked symbols, excluding cash holdings.',
      'Check market alerts using refreshed prices.'
    ] },
    docs: { scope: 'Documents · pending extraction', steps: [
      'Read stored files in small batches and save searchable text.',
      'Retry failed selects only files with recorded extraction errors.'
    ] },
    upload: { scope: 'New uploads and saved attachments', steps: [
      'Extract searchable text when a file is saved to Documents.',
      'Retry individual files from Documents.'
    ] },
    mirror: { scope: 'AadOS search and dashboard data', steps: [
      'Ask the internal API to refresh derived data from stored records.',
      'Report the API response in the job log.'
    ] }
  };
  const blocks = [
    { title: 'Mail sync & history', ids: ['shared','labels','history','live','full'] },
    { title: 'Shared mailbox parsers · on open', ids: ['invoice','insurance','leads'] },
    { title: 'Email enrichment · receipts & Shop tags', ids: ['purchases','shop','community','unverifiedReceipts'] },
    { title: 'Inbox rules & AI reviews', ids: ['rules','triage','digest'] },
    { title: 'Calendar, contacts & Asana', ids: ['calendar','contacts','asana'] },
    { title: 'Market data', ids: ['finance'] },
    { title: 'Document enrichment & search', ids: ['docs','upload','mirror'] }
  ];
  let drafts = $state<Record<string, number>>({});
  type Job = {
    minutes?: number; minimum: number; year: number; backlog?: { done: number; total: number; failures?: number; missing?: number };
    position: number; trigger: string; log?: string[]; id: string; group: string; name: string; state: string; cadence: string; unit: string;
    done: number; total: number; junk: number; started: number; ended: number; next: number;
    skip: string; detail: string; error: string; manual: boolean; blocked: boolean; off: boolean;
  };
  let rows = $state<Job[]>([]), notice = $state(''), problem = $state(''), pending = $state(''), now = $state(Date.now());
  let sequence = 0;
  let filter = $state('All jobs'), opened = $state(''), copyNote = $state('');
  const tiles = ['All jobs','Running','Errors','Finished','Scheduled','Idle','Queued','Skipped','Off','Paused'];
  const matches = (j: Job, key: string) => key === 'All jobs' || (key === 'Errors' ? !!j.error || !!j.backlog?.failures : j.state === key);
  const visible = $derived(rows.filter(j => matches(j, filter)));
  const selected = $derived(rows.find(j => j.id === opened));
  const logText = $derived(selected?.log?.length ? [selected.name, ...selected.log.slice().reverse()].join('\n') : '');
  let checked = $state<string[]>([]);
  const chosen = $derived(rows.filter(j => checked.includes(j.id)));
  const selectable = $derived(visible.filter(j => j.id !== "unverifiedReceipts" && j.manual && !j.blocked));
  const allChecked = $derived(selectable.length > 0 && selectable.every(j => checked.includes(j.id)));
  const upcoming = $derived(rows.filter(j => j.next).sort((a,b) => a.next - b.next));
  const queue = $derived(rows.filter(j => j.position).sort((a,b) => a.position - b.position));
  const first = $derived(upcoming.find(j => j.manual));
  const runnable = $derived(rows.filter(j => j.id !== "unverifiedReceipts" && j.manual && !j.off && !j.position));
  function toggleAll() {
    const ids = selectable.map(j => j.id);
    checked = allChecked ? checked.filter(id => !ids.includes(id)) : [...new Set([...checked, ...ids])];
  }
  // Not bind:group: that forgets selected rows hidden by the tile filter.
  const toggle = (id: string) => { checked = checked.includes(id) ? checked.filter(x => x !== id) : [...checked, id]; };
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
  async function start(batch: Job[], bulk = false) {
    if (!batch.length || pending || batch.some(j => j.blocked)) return;
    const names = batch.map(j => j.name + ' · ' + j.cadence).join('\n');
    const shared = batch.some(j => j.id === 'shop');
    const warnings = [
      batch.some(j => j.id === 'unverifiedReceipts') ? 'Recheck every UNVERIFIED Shop email across all years? Only AadOS receipt details will be updated.' : '',
      shared ? 'Junk tagging writes JUNK tags to Zoho (Shop and Z-Invoice).' : '',
      batch.some(j => j.id === 'community') ? 'Community tagging writes tags to Zoho.' : '',
      batch.some(j => j.id === 'history') ? 'Reconciliation removes stale local entries.' : '',
      batch.some(j => ['live','rules'].includes(j.id)) ? 'Automatic rules may move mail to Trash.' : ''
    ].filter(Boolean);
    if (bulk && !confirm(['Run in table order?', names, ...warnings].join('\n\n'))) return;
    if (await send({ids:batch.map(j=>j.id)})) checked = checked.filter(id => !batch.some(j => j.id === id));
  }
  async function retryFailed(j: Job, missing = false) {
    if (!(missing ? j.backlog?.missing : j.backlog?.failures) || pending || j.blocked) return;
    await send({ ids: [j.id], retryFailed: !missing, retryMissing: missing });
  }
  async function saveClock(j: Job) {
    const minutes = drafts[j.id];
    if (pending || !Number.isInteger(minutes) || minutes < j.minimum || minutes > 1440) return;
    if (await send({ frequency: { id: j.id, minutes } })) {
      delete drafts[j.id];
      notice = j.name + ' · saved every ' + minutes + ' min';
    }
  }
  async function tagAll() {
    if (pending || !confirm('Tag JUNK in all old Shop and Z-Invoice email now?\n\nEmails that have or had a status are skipped.')) return;
    await send({ids:['shop'], full:true});
  }
  async function runAll() {
    if (pending || !runnable.length) return;
    if (!confirm(['Run all ' + runnable.length + ' jobs, one at a time' + (first ? ', starting with “' + first.name + '”' : '') + '?',
      'Jobs run even if not due, including AI reviews and the full mail sync. Zoho tags may be written and automatic rules may move mail to Trash.'].join('\n\n'))) return;
    await send({all:true});
  }
  async function send(body: object) {
    pending = 'send';
    let ok = false;
    try {
      const r = await fetch('/settings/jobs/api', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      ok = r.ok;
      if (r.ok) {
        notice = '';
      } else notice = r.status === 409 ? 'Worker busy or disabled.' : 'Could not queue jobs.';
      await refresh();
    } catch { notice = 'Could not reach AadOS.'; } finally { pending = ''; }
    return ok;
  }
</script>
<svelte:head><title>Background Jobs · AadOS</title></svelte:head>
<main>
  <header><h1>Background Jobs</h1><button onclick={refresh}>Refresh</button></header>
  <nav aria-label="Filter jobs">
    {#each tiles as key, i}
      <button class="tile" style:--accent={['#3854bc','#1263be','#b12432','#147448','#6550ab','#945200','#54627a','#17608b','#54627a','#945200'][i]}
        aria-pressed={filter === key} onclick={() => filter = filter === key ? 'All jobs' : key}>
        <b>{rows.filter(j => matches(j,key)).length}</b>{key}
      </button>
    {/each}
  </nav>
  <section class="schedule">
    <strong>Job frequencies</strong>
    <div class="clocks">
      {#each upcoming as j (j.id)}
        <form onsubmit={(e) => { e.preventDefault(); void saveClock(j); }}>
          <b>{j.id === 'calendar' ? 'Calendar · prices · Asana · weekly review checks' : j.name}</b>
          <label>Every <input type="number" required min={j.minimum} max="1440" step="1" aria-label={j.name + ' interval in minutes'} value={drafts[j.id] ?? j.minutes} oninput={e => drafts[j.id] = e.currentTarget.valueAsNumber}/> min</label>
          <button disabled={!!pending || !!problem || drafts[j.id] === undefined || drafts[j.id] === j.minutes}>Save</button>
          <small>Next check · {when(j.next)}</small>
        </form>
      {/each}
    </div>
  </section>
  <header>
    <div class="queue">{#each queue as j (j.id)}<span class:busy={j.state==='Running'}>#{j.position} {j.name}</span>{/each}</div>
    <div class="actions">
      {#if queue.length}<button disabled={!!pending} title="Clears the queue; the current job finishes" onclick={() => send({stop:true})}>Stop queue</button>{/if}
      {#if chosen.length}<button onclick={() => checked = []}>Clear</button>{/if}
      <button title={chosen.some(j => j.blocked) ? 'A selected job is active or queued' : ''} disabled={!chosen.length || !!pending || !!problem || chosen.some(j => j.blocked)} onclick={() => start(chosen, true)}>Run selected ({chosen.length})</button>
      <button class="primary" title={first ? 'Starts with ' + first.name : ''} disabled={!!pending || !!problem || !runnable.length} onclick={runAll}>Run all</button>
    </div>
  </header>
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
      <thead><tr><th><input type="checkbox" aria-label="Select all available jobs shown" checked={allChecked} disabled={!selectable.length} onchange={toggleAll}/></th><th>Job</th><th>Scope</th><th>Status</th><th>Last start / duration</th><th>Next check / trigger</th><th>Progress / error</th><th>Action</th></tr></thead>
      <tbody>
        {#each blocks as block (block.title)}
          {@const jobs = visible.filter(j => block.ids.includes(j.id))}
          {#if jobs.length}<tr class="group"><th colspan="8" scope="colgroup">{block.title} · {jobs.length}</th></tr>{/if}
          {#each jobs as j (j.id)}
          <tr>
            <td><input type="checkbox" aria-label={'Select ' + j.name} disabled={!j.manual || j.blocked} checked={checked.includes(j.id)} onchange={() => toggle(j.id)}/></td>
            <td><strong>{j.name}</strong><small>{j.cadence}</small>
              {#if guide[j.id]}
                <details>
                  <summary aria-label={'What ' + j.name + ' does'}>What it does</summary>
                  <ul>{#each guide[j.id].steps as step}<li>{step}</li>{/each}</ul>
                </details>
              {/if}
            </td>
            <td class="scope">{guide[j.id]?.scope ?? '—'}</td>
            <td><span class:busy={j.state==='Running'} class:bad={j.state==='Error'} class:paused={j.state==='Paused'} class:ok={j.state==='Finished'}>{j.state === 'Finished' && j.backlog ? 'Batch finished' : j.state}{j.position ? " #" + j.position : ""}</span></td>
            <td>{when(j.started)}{#if j.started}<small>{Math.max(0,((j.ended || now)-j.started)/1000).toFixed(1)}s</small>{/if}</td>
            <td>{#if j.next}{when(j.next)}{/if}<small>{j.trigger}</small></td>
            <td>
              {#if j.backlog}
                {@const left = j.backlog.total - j.backlog.done}
                <strong class="coverage">{j.year} backlog · {j.backlog.total ? Math.floor(100 * j.backlog.done / j.backlog.total) + '%' : 'No eligible mail'}</strong>
                {#if j.backlog.total}
                  <progress value={j.backlog.done} max={j.backlog.total} aria-label={j.name + ' backlog'}></progress>
                  <small>{j.backlog.done}/{j.backlog.total} {j.id === 'shop' ? 'handled' : 'attempted'} · {left} left</small>
                  {#if j.backlog.failures !== undefined && j.backlog.done}
                    <small class:bad={j.backlog.failures > 0}>{j.backlog.failures}/{j.backlog.done} failed in {j.year} backlog ({(100 * j.backlog.failures / j.backlog.done).toFixed(1)}%)</small>
                  {/if}
                  {#if j.backlog.missing}<small>{j.backlog.missing} missing details · no matching fields or job PO</small>{/if}
                {/if}
              {/if}
              {#if j.started && j.unit}{j.done}{j.total ? '/' + j.total : ''} {j.unit}{#if j.id==='shop'} · {j.junk} JUNK{/if}{/if}
              {#if j.total && (j.state==='Running' || j.state==='Paused')}<progress value={j.done} max={j.total} aria-label={j.name}></progress>{/if}
              <small>{j.skip || j.detail}</small>
              {#if j.id === 'unverifiedReceipts' && j.state === 'Running' && j.started && !j.ended && j.done >= 5 && j.total > j.done}
                {@const minutes = Math.ceil((now - j.started) * (j.total - j.done) / j.done / 60000)}
                <small>About {Math.max(1, minutes)} min left</small>
              {/if}
              {#if j.error}<small class="bad">{j.error}</small>{/if}
            </td>
            <td><div class="actions"><button aria-pressed={opened === j.id} aria-label={'Log for ' + j.name} onclick={() => toggleLog(j.id)}>Log</button>{#if j.manual}<button disabled={j.blocked || !!pending || !!problem} onclick={() => start([j])}>{j.state === 'Paused' ? (j.ended ? 'Resume' : 'Waiting') : 'Run now'}</button>{#if j.backlog?.failures}<button disabled={j.blocked || !!pending || !!problem} onclick={() => retryFailed(j)}>Retry failed ({Math.min(j.id === 'docs' ? 3 : 12, j.backlog.failures)})</button>{/if}{#if j.backlog?.missing}<button disabled={j.blocked || !!pending || !!problem} onclick={() => retryFailed(j, true)}>Retry missing ({Math.min(12, j.backlog.missing)})</button>{/if}{#if j.id === 'shop'}<button disabled={j.blocked || !!pending || !!problem} onclick={tagAll}>All years</button>{/if}{:else}<a href="/documents">Documents</a>{/if}</div></td>
          </tr>
          {/each}
        {/each}
        {#if !visible.length}<tr><td colspan="8">{problem || (rows.length ? 'No matching jobs.' : 'Loading…')}</td></tr>{/if}
      </tbody>
    </table>
  </div>
</main>
<style>
  .scope{min-width:125px;max-width:190px;color:#374867;font-weight:600;line-height:1.4}
  details{margin-top:5px;color:#405174;font-size:12px;line-height:1.45}
  summary{cursor:pointer;color:#254cb7;font-weight:600}
  details ul{padding-left:16px;margin:5px 0 0;min-width:200px;max-width:320px}
  details li+li{margin-top:4px}
  .schedule{margin:10px 0;font-size:13px;line-height:1.7}
  .clocks{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:8px;margin-top:6px}
  .clocks form{padding:8px 10px;background:#f6f8fd;border:1px solid #dfe6f3;border-radius:8px}
  .clocks b{display:block;margin-bottom:5px}.clocks input{width:68px;border:1px solid #b6c5e8;border-radius:6px;padding:6px;font:inherit}
  .clocks button{margin-left:8px;padding:5px 10px}.group th{background:#e6edff;color:#233f91;font-size:14px;border-left:4px solid #4264cb}
  .coverage{color:#166244}.coverage+progress{accent-color:#158054}
  input[type=checkbox]{width:17px;height:17px;accent-color:#254cb7;cursor:pointer}
  .primary{background:#254cb7;color:white}.primary:hover:enabled{background:#1d3d98}
  .queue{display:flex;flex-wrap:wrap;gap:4px}
  nav{display:grid;grid-template-columns:repeat(auto-fit,minmax(90px,1fr));gap:8px;margin-top:14px}
  .tile{text-align:left;border-left:4px solid var(--accent);padding:10px 12px;color:#34415b;font-weight:600}
  .tile b{display:block;color:var(--accent);font-size:24px;line-height:1.2;font-variant-numeric:tabular-nums}
  .tile[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,white)}
  .actions{display:flex;flex-wrap:wrap;gap:5px;align-items:center}.actions [aria-pressed=true]{background:#254cb7;color:white}
  section{padding:12px;background:white;border:1px solid #ccd6ea;border-radius:9px;margin-bottom:10px}
  textarea{display:block;box-sizing:border-box;width:100%;height:175px;resize:vertical;background:#142033;color:#eef5ff;padding:10px;font:13px/1.6 monospace;border:0;border-radius:6px;margin-top:6px}
  output{color:#136440;font-weight:600;margin-left:8px}
  main{padding:16px;min-width:0;color:#29344c}header{display:flex;align-items:center;justify-content:space-between}h1{font-size:21px;margin:0}
  small{color:#617089;font-size:12px}small,progress{display:block;margin-top:3px;overflow-wrap:anywhere}progress{width:100%}
  .scroll{overflow:auto;margin-top:10px;border:1px solid #dce2ed;border-radius:9px}
  table{width:100%;border-collapse:collapse;background:white;font-size:13px}th,td{text-align:left;padding:10px;border-bottom:1px solid #e7ebf2}
  th{background:#f4f6fa;white-space:nowrap}td:nth-child(2){min-width:155px}td:nth-child(7){min-width:135px;max-width:245px}
  span{display:inline-block;border-radius:5px;padding:4px 7px;background:#eef1f5;font-weight:600;font-size:12px}
  .paused{color:#854700;background:#fff1ce}
  .busy{color:#214bbe;background:#e5edff}.ok{color:#136440;background:#def6e9}.bad{color:#a12828;background:#fff1f0}
  button{background:white;border:1px solid #ccd6ea;color:#254cb7;padding:7px 10px;border-radius:6px;white-space:nowrap;cursor:pointer}
  button:disabled{opacity:.48;cursor:default}button:hover:enabled{background:#edf3ff}
</style>
