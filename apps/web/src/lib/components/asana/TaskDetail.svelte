<script lang="ts">
  // Task detail panel: edit name/notes/due/repeat/stage, subtasks, comments, attachments, timer, delete.
  import { untrack } from 'svelte';
  import { asanaApi } from '$lib/asana-client';
  import { dueDay, recurrenceSummary, stageOf, type Task } from '$lib/asana-model';
  import RecurrenceEditor from './RecurrenceEditor.svelte';
  type Timer = { name: string; startedAt: string; note: string };
  let { task, sections, timeZone, timer, now, aiAvailable = false, onchange, onremove, onclose, ontimer, onopen, parent, onback }: {
    task: Task; sections: { gid: string; name: string }[]; timeZone: string; timer?: Timer; now: number; aiAvailable?: boolean;
    /** Open a subtask in this panel. */ onopen?: (t: Task) => void;
    /** Name of the task this subtask was opened from (Back returns to it; without one Back returns to the list). */ parent?: string; onback?: () => void;
    onchange: (t: Task) => void; onremove: (gid: string) => void; onclose: () => void; ontimer: (gid: string, timer: Timer | null) => void;
  } = $props();

  let name = $state(''), notes = $state(''), day = $state(''), time = $state(''), editingNotes = $state(false);
  type Sub = { gid: string; name: string; completed: boolean; dueOn?: string | null; dueAt?: string | null; assignee?: string };
  let detail = $state<{ subtasks: Sub[]; comments: { gid: string; text: string; html?: string; at: string; by: string }[]; attachments: { gid: string; name: string; url: string }[] } | null>(null);
  let newSub = $state(''), newComment = $state(''), error = $state(''), editingRepeat = $state(false), help = $state(''), helping = $state(false), timerNote = $state('');
  $effect(() => {
    const t = task;
    untrack(() => {
      name = t.name; notes = t.notes; day = dueDay(t, timeZone) || ''; time = t.dueAt ? new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t.dueAt)) : '';
      detail = null; picked = []; moving = false; error = ''; help = ''; editingRepeat = false; editingNotes = false; timerNote = timer?.note || '';
      asanaApi('detail', { gid: t.gid }).then((d) => { if (task.gid === t.gid) detail = d; }).catch((e) => (error = e.message));
    });
  });
  async function run<T>(fn: () => Promise<T>): Promise<T | null> { error = ''; try { return await fn(); } catch (e) { error = e instanceof Error ? e.message : 'Failed.'; return null; } }
  const save = async (fields: Record<string, unknown>) => { const r = await run(() => asanaApi('update', { gid: task.gid, ...fields })); if (r?.task) onchange(r.task); };
  const saveDue = async () => { const r = await run(() => asanaApi('due', { gid: task.gid, day: day || null, time })); if (r?.tasks?.[0]) onchange(r.tasks[0]); };
  async function moveTo(section: string) {
    const s = sections.find((x) => x.gid === section);
    if (s && stageOf(s.name) === 'done') { if (await run(() => asanaApi('complete', { gid: task.gid }))) onremove(task.gid); return; }
    if (await run(() => asanaApi('section', { gid: task.gid, section }))) onchange({ ...task, sectionGid: section, sectionName: s?.name || null });
  }
  async function addSub() { const n = newSub.trim(); if (!n) return; const r = await run(() => asanaApi('create', { name: n, parent: task.gid })); if (r?.task && detail) { detail.subtasks = [...detail.subtasks, { gid: r.task.gid, name: n, completed: false, assignee: r.task.assignee?.name || '' }]; newSub = ''; } }
  // Subtasks: the checkbox selects (bulk bar: complete / move under another task / delete); the circle completes one.
  let picked = $state<string[]>([]), moving = $state(false), moveQ = $state(''), moveHits = $state<{ gid: string; name: string }[]>([]), moveBusy = $state(false);
  let moveTimer: ReturnType<typeof setTimeout> | undefined;
  const pick = (gid: string, on: boolean) => (picked = on ? [...new Set([...picked, gid])] : picked.filter((g) => g !== gid));
  const subDue = (s: Sub) => { const d = s.dueAt ? new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(s.dueAt)) : s.dueOn; return d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : ''; };
  async function bulkComplete() {
    const list = detail?.subtasks.filter((s) => picked.includes(s.gid) && !s.completed) ?? [];
    if (list.length && await run(() => asanaApi('complete', { gids: list.map((s) => s.gid), completed: true }))) { for (const s of list) s.completed = true; picked = []; }
  }
  async function bulkDelete() {
    if (!picked.length || !confirm(`Delete ${picked.length} subtask${picked.length === 1 ? '' : 's'} in Asana?`)) return;
    const gids = [...picked];
    if (await run(() => asanaApi('delete', { gids })) && detail) { detail.subtasks = detail.subtasks.filter((s) => !gids.includes(s.gid)); picked = []; }
  }
  async function deleteSub(s: Sub) { if (!confirm(`Delete “${s.name}” in Asana?`)) return; if (await run(() => asanaApi('delete', { gid: s.gid })) && detail) { detail.subtasks = detail.subtasks.filter((x) => x.gid !== s.gid); picked = picked.filter((g) => g !== s.gid); } }
  // "Move under…": sibling subtasks match instantly; the rest of the workspace via Asana search.
  const localHits = $derived(moveQ.trim() ? (detail?.subtasks ?? []).filter((s) => !picked.includes(s.gid) && s.name.toLowerCase().includes(moveQ.trim().toLowerCase())).map((s) => ({ gid: s.gid, name: s.name })) : []);
  const hits = $derived([...localHits, ...moveHits.filter((h) => h.gid !== task.gid && !picked.includes(h.gid) && !localHits.some((l) => l.gid === h.gid))].slice(0, 12));
  function searchMove() {
    clearTimeout(moveTimer); const q = moveQ.trim();
    if (q.length < 2) { moveHits = []; return; }
    moveTimer = setTimeout(async () => { moveBusy = true; const r = await asanaApi<{ tasks: { gid: string; name: string }[] }>('search', { q }).catch(() => null); moveBusy = false; if (moveQ.trim() === q) moveHits = r?.tasks ?? []; }, 250);
  }
  async function moveUnder(parent: { gid: string; name: string }) {
    const gids = [...picked];
    if (await run(() => asanaApi('setParent', { gids, parent: parent.gid })) && detail) { detail.subtasks = detail.subtasks.filter((s) => !gids.includes(s.gid)); picked = []; moving = false; moveQ = ''; moveHits = []; }
  }
  async function openSub(s: Sub) { const r = await run(() => asanaApi<{ task: Task }>('task', { gid: s.gid })); if (r?.task) onopen?.(r.task); }
  async function toggleSub(s: { gid: string; completed: boolean }) { s.completed = !s.completed; if (!(await run(() => asanaApi('complete', { gid: s.gid, completed: s.completed })))) s.completed = !s.completed; }
  async function addComment() { const t = newComment.trim(); if (!t) return; if (await run(() => asanaApi('comment', { gid: task.gid, text: t })) && detail) { detail.comments = [...detail.comments, { gid: String(Date.now()), text: t, at: new Date().toISOString(), by: 'You' }]; newComment = ''; } }
  async function remove() { if (!confirm(`Delete “${task.name}” in Asana?`)) return; if (await run(() => asanaApi('delete', { gid: task.gid }))) onremove(task.gid); }
  async function startTimer() { if (await run(() => asanaApi('timerStart', { gid: task.gid, name: task.name }))) ontimer(task.gid, { name: task.name, startedAt: new Date().toISOString(), note: '' }); }
  async function stopTimer(complete = false) { if (await run(() => asanaApi('timerStop', { gid: task.gid, note: timerNote, complete }))) { ontimer(task.gid, null); if (complete) onremove(task.gid); else detail = await asanaApi('detail', { gid: task.gid }).catch(() => detail); } }
  async function askHelp() { helping = true; const r = await run(() => asanaApi('ai', { kind: 'help', gid: task.gid })); helping = false; if (r) help = r.text; }
  const elapsed = $derived(timer ? Math.max(0, Math.floor((now - Date.parse(timer.startedAt)) / 1000)) : 0);
  const clock = (s: number) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
</script>

<aside class="detail" aria-label="Task">
  {#if onback}<button class="link back" onclick={onback} title="Esc">← {parent ? `Back to ${parent}` : 'Back to tasks'}</button>{/if}
  <header><input class="name" bind:value={name} onblur={() => name.trim() && name !== task.name && save({ name })} aria-label="Task name"><button class="x" onclick={onclose} aria-label="Close">✕</button></header>
  {#if error}<p class="err">{error}</p>{/if}
  <div class="grid">
    <span>Status</span><select value={task.sectionGid || ''} onchange={(e) => moveTo(e.currentTarget.value)}>{#if !task.sectionGid}<option value="">—</option>{/if}{#each sections as s (s.gid)}<option value={s.gid}>{s.name}</option>{/each}</select>
    <span>Due</span><div class="row"><input type="date" bind:value={day} onchange={saveDue}><input type="time" bind:value={time} onchange={saveDue} disabled={!day}>{#if day}<button class="link" onclick={() => { day = ''; time = ''; saveDue(); }}>Clear</button>{/if}</div>
    <span>Repeat</span><div class="row rel"><button class="chip" onclick={() => (editingRepeat = !editingRepeat)}>⟳ {recurrenceSummary(task.recurrence) || 'Does not repeat'} ✎</button>
      {#if editingRepeat}<div class="pop"><RecurrenceEditor value={task.recurrence} oncancel={() => (editingRepeat = false)} onsave={async (r) => { const res = await run(() => asanaApi('recurrence', { gid: task.gid, recurrence: r })); if (res?.task) onchange(res.task); editingRepeat = false; }} /></div>{/if}</div>
    <span>Project</span><div>{task.projects.map((p) => p.name).join(', ') || '—'}</div>
    <span>Timer</span><div class="row">{#if timer}<b class="clock">{clock(elapsed)}</b><button onclick={() => stopTimer()}>⏸ Stop &amp; log</button><button class="done" onclick={() => stopTimer(true)}>✓ Done</button>{:else}<button onclick={startTimer}>▶ Start timer</button>{/if}</div>
  </div>
  {#if timer}<textarea rows="2" bind:value={timerNote} onblur={() => asanaApi('timerNote', { gid: task.gid, note: timerNote }).catch(() => undefined)} placeholder="Work note (logged with the time)"></textarea>{/if}
  <div class="description-head"><span class="lbl">Description</span>{#if task.htmlNotes && !editingNotes}<button class="link" onclick={() => (editingNotes = true)}>Edit</button>{/if}</div>
  {#if task.htmlNotes && !editingNotes}
    <!-- Whitelisted on the server (safeRichText): Asana headings, lists, emphasis, and links. -->
    <div class="description rich">{@html task.htmlNotes}</div>
  {:else}
    <textarea id="notes" aria-label="Description" rows="6" bind:value={notes} onblur={async () => { if (notes !== task.notes) await save({ notes }); editingNotes = false; }}></textarea>
  {/if}
  {#if aiAvailable}<div class="row"><button class="ai" onclick={askHelp} disabled={helping}>✦ {helping ? 'Thinking…' : 'Help me do this'}</button></div>{#if help}<pre class="help">{help}</pre>{/if}{/if}
  <h4>Subtasks</h4>
  {#if detail}
    {#if picked.length}<div class="bulk"><b>{picked.length} selected</b><span class="sp"></span>
      <button onclick={bulkComplete}>Mark complete</button>
      <span class="rel"><button onclick={() => { moving = !moving; moveQ = ''; moveHits = []; }}>Move under…</button>
        {#if moving}<div class="movepop"><b>Move under another task</b><small class="muted">Type to search — moves all {picked.length} selected.</small>
          <!-- svelte-ignore a11y_autofocus --><input autofocus bind:value={moveQ} oninput={searchMove} onkeydown={(e) => { if (e.key === 'Escape') moving = false; if (e.key === 'Enter' && hits[0]) moveUnder(hits[0]); }} placeholder="Task name">
          {#each hits as h (h.gid)}<button class="hit" onclick={() => moveUnder(h)}>{h.name}</button>{:else}{#if moveQ.trim().length >= 2}<small class="muted">{moveBusy ? 'Searching…' : 'No matching tasks.'}</small>{/if}{/each}
        </div>{/if}</span>
      <button class="del" onclick={bulkDelete}>Delete</button><button class="link" onclick={() => { picked = []; moving = false; }}>Clear</button></div>{/if}
    <ul class="subs">{#each detail.subtasks as s (s.gid)}<li class:sel={picked.includes(s.gid)}>
      <input type="checkbox" checked={picked.includes(s.gid)} onchange={(e) => pick(s.gid, e.currentTarget.checked)} aria-label="Select">
      <button class="circ" class:on={s.completed} onclick={() => toggleSub(s)} aria-label={s.completed ? 'Mark incomplete' : 'Complete'}>✓</button>
      {#if onopen}<button class="sn open" class:doneTxt={s.completed} onclick={() => openSub(s)}>{s.name}</button>{:else}<span class="sn" class:doneTxt={s.completed}>{s.name}</span>{/if}
      {#if subDue(s)}<small>{subDue(s)}</small>{/if}{#if s.assignee}<small>{s.assignee.split(' ')[0]}</small>{/if}
      <button class="icon del" onclick={() => deleteSub(s)} aria-label="Delete subtask">🗑</button>{#if onopen}<button class="icon" onclick={() => openSub(s)} aria-label="Open subtask">›</button>{/if}
    </li>{/each}</ul>{:else}<small class="muted">Loading…</small>{/if}
  <form class="row" onsubmit={(e) => { e.preventDefault(); addSub(); }}><input bind:value={newSub} placeholder="Add subtask"><button>Add</button></form>
  {#if detail?.attachments.length}<h4>Attachments</h4><ul class="atts">{#each detail.attachments as a (a.gid)}<li><a href={a.url} target="_blank" rel="noopener noreferrer">📎 {a.name}</a></li>{/each}</ul>{/if}
  <h4>Comments</h4>
  {#if detail}<ul class="comments">{#each detail.comments as c (c.gid)}<li><small>{c.by} · {when(c.at)}</small>{#if c.html}<!-- Whitelisted on the server (safeRichText): tables, lists, bold, links. --><div class="rich">{@html c.html}</div>{:else}<p>{c.text}</p>{/if}</li>{:else}<li class="muted">No comments.</li>{/each}</ul>{/if}
  <form class="row" onsubmit={(e) => { e.preventDefault(); addComment(); }}><input bind:value={newComment} placeholder="Add a comment"><button>Post</button></form>
  <footer>{#if task.permalink}<a href={task.permalink} target="_blank" rel="noopener noreferrer">Open in Asana ↗</a>{/if}<span class="sp"></span><button class="danger" onclick={remove}>Delete task</button></footer>
</aside>

<style>
  .detail{position:sticky;top:12px;align-self:start;max-height:calc(100vh - 40px);overflow:auto;background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:14px;display:grid;gap:9px;font-size:13px}
  header{display:flex;gap:8px}.name{flex:1;font-size:17px;font-weight:800;border:1px solid transparent;border-radius:7px;padding:4px 6px}.name:hover,.name:focus{border-color:#d9dfeb}
  .back{justify-self:start;font-size:13px;font-weight:800;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .x{border:0;background:none;font-size:15px;cursor:pointer;color:#8a95a8}
  .grid{display:grid;grid-template-columns:70px 1fr;gap:7px 10px;align-items:center}.grid>span{color:#8a95a8;font-size:11px;font-weight:800;text-transform:uppercase}
  .row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.rel{position:relative}.pop{position:absolute;top:34px;left:0;z-index:20}
  input,select,textarea{border:1px solid #d9dfeb;border-radius:7px;padding:5px 7px;font:inherit;font-size:13px;min-width:0}textarea{width:100%;box-sizing:border-box;resize:vertical;min-height:3.2em;flex:none}
  /* The description grows with its text and never collapses (in the old fixed-height panel it shrank to one thin line, so a
     description like "ADD HOURS IN COMMENTS" looked empty). */
  #notes{min-height:7em;field-sizing:content;max-height:60vh}form.row input{flex:1}
  .description-head{display:flex;align-items:center;gap:10px}.description{border:1px solid #d9dfeb;border-radius:7px;padding:8px 10px;min-height:7em;max-height:60vh;overflow:auto;background:#fff;color:#29364f}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;font-size:12px;font-weight:700;color:#43516c;cursor:pointer}button:hover{border-color:#8da2f0;color:#3157de}
  .chip{background:#eef3ff;border-color:#cfdcff;color:#3157de}.done{background:#2a9d5c;border-color:#2a9d5c;color:#fff}.danger{color:#b53c50}.ai{background:#f3edff;border-color:#d9c9ff;color:#6a3fd6}
  .link{border:0;background:none;color:#3157de;padding:0}.clock{font-variant-numeric:tabular-nums;color:#3157de}
  .lbl,h4{margin:4px 0 0;font-size:11px;font-weight:800;text-transform:uppercase;color:#8a95a8}
  ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}.subs li{display:flex;gap:7px;align-items:center;background:#f7f8fb;border-radius:8px;padding:4px 6px}.subs li.sel{background:#eef3ff}.sn{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.sn.open{border:0;background:none;padding:2px 0;text-align:left;font:inherit;font-weight:500;color:inherit}.sn.open:hover{color:#3157de;text-decoration:underline}.subs small{color:#8a95a8;font-size:11px;flex:none}
  .circ{width:20px;height:20px;border-radius:50%;padding:0;font-size:11px;color:transparent;border:1.5px solid #b6bfd0;flex:none}.circ:hover{color:#2a9d5c;border-color:#2a9d5c}.circ.on{background:#3157de;border-color:#3157de;color:#fff}
  .icon{border:0;background:none;padding:0 3px;font-size:13px;color:#8a95a8;flex:none}.icon.del{opacity:.6}.icon.del:hover{opacity:1}
  .bulk{display:flex;gap:6px;align-items:center;flex-wrap:wrap;background:#eef1ff;border:1px solid #cfd8fb;border-radius:9px;padding:6px 8px}.bulk b{color:#53607a;font-size:12px}.bulk .del{background:#3157de;border-color:#3157de;color:#fff}
  .movepop{position:absolute;right:0;top:32px;z-index:30;width:280px;background:#fff;border:1px solid #d9dfeb;border-radius:12px;box-shadow:0 10px 30px #1f2a4426;padding:10px;display:grid;gap:5px}.movepop input{width:100%;box-sizing:border-box}
  .hit{border:0;text-align:left;font-weight:500;padding:6px 7px;border-radius:7px}.hit:hover{background:#eef3ff}.doneTxt{text-decoration:line-through;color:#8a95a8}
  .comments li{background:#f7f8fb;border-radius:8px;padding:6px 8px}.comments small{color:#8a95a8}.comments p{margin:2px 0 0;white-space:pre-wrap}
  .rich{margin:2px 0 0;white-space:normal;overflow-x:auto;line-height:1.45}.rich :global(p),.rich :global(div){margin:5px 0}.rich :global(h1),.rich :global(h2),.rich :global(h3){margin:8px 0 4px;font-size:1em;font-weight:800}.rich :global(table){border-collapse:collapse;margin:6px 0;white-space:normal;background:#fff}.rich :global(td),.rich :global(th){border:1px solid #d9dfeb;padding:3px 8px;text-align:left;vertical-align:top}.rich :global(tr:first-child td){font-weight:700;background:#f2f4f9}.rich :global(ul),.rich :global(ol){display:block;padding-left:24px;margin:4px 0;white-space:normal}.rich :global(ul){list-style:disc}.rich :global(ol){list-style:decimal}.rich :global(ol ol){list-style:lower-alpha}.rich :global(ol ol ol){list-style:lower-roman}.rich :global(li){display:list-item;margin:2px 0}.rich :global(a){color:#3157de;text-decoration:underline;font-weight:600}
  .help{white-space:pre-wrap;font:12px/1.5 system-ui,sans-serif;background:#faf7ff;border:1px solid #ece3ff;border-radius:8px;padding:8px;margin:0}
  .err{color:#a5414d;margin:0}.muted{color:#8a95a8}footer{display:flex;align-items:center;gap:8px;border-top:1px solid #eef0f5;padding-top:8px}footer a{color:#3157de;font-weight:700;text-decoration:none}.sp{flex:1}
</style>
