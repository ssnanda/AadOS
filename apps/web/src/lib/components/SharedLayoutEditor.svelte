<script lang="ts">
  // Settings → Mail & People → Zoho: which shared mailboxes each menu side (SM NAC / SM Wozig) shows, in what order.
  // Mailboxes come live from the shared API's `boxes` op; every change autosaves through ?/sharedLayout.
  import { onMount, tick } from 'svelte';
  import { enhance } from '$app/forms';
  import { SHARED_GROUPS, type SharedLayout } from '$lib/shared-groups';

  let { layout }: { layout: SharedLayout } = $props();
  type Box = { name: string; unread: number; total: number };
  const key = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();

  let groups = $state<Record<string, string[]>>(Object.fromEntries(SHARED_GROUPS.map((g) => [g.id, [...(layout.groups[g.id] ?? [])]])));
  let readBelow = $state(layout.readBelow);
  let found = $state<Box[]>([]), loading = $state(true), error = $state(''), saved = $state(''), form = $state<HTMLFormElement>();
  let dragging = $state<{ name: string; from: string } | null>(null);

  const info = (name: string) => found.find((b) => key(b.name) === key(name));
  const listed = $derived(new Set(Object.values(groups).flat().map(key)));
  const other = $derived(found.filter((b) => !listed.has(key(b.name))).map((b) => b.name).sort((a, b) => a.localeCompare(b)));
  const cols = $derived([...SHARED_GROUPS.map((g) => ({ id: g.id as string, title: g.nav as string, names: groups[g.id] })), { id: '', title: 'Not in a menu', names: other }]);

  let adding = $state(''), addNote = $state('');
  onMount(() => load());
  // Live from Zoho (not the synced copy), so a mailbox found or added just now shows at once.
  async function load() {
    loading = true;
    try {
      const r = await fetch('/emails/shared/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'boxes', fresh: true }) }).then((x) => x.json());
      const seen = new Set<string>();
      found = (r.accounts ?? []).flatMap((a: { boxes?: Box[] }) => a.boxes ?? []).filter((b: Box) => !seen.has(key(b.name)) && seen.add(key(b.name)));
      error = (r.accounts ?? []).map((a: { error?: string }) => a.error).filter(Boolean).join(' · ');
    } catch { error = 'Could not load shared mailboxes.'; }
    loading = false;
  }

  async function save() { await tick(); form?.requestSubmit(); }

  /** Move a mailbox to column `to` ('' = no menu) before `before` (end when absent). */
  function place(name: string, to: string, before?: string) {
    for (const id of Object.keys(groups)) groups[id] = groups[id].filter((n) => key(n) !== key(name));
    if (to) {
      const list = groups[to], at = before ? list.findIndex((n) => key(n) === key(before)) : -1;
      list.splice(at < 0 ? list.length : at, 0, name);
    }
    void save();
  }
  function nudge(col: string, i: number, by: number) {
    const list = groups[col], j = i + by;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    void save();
  }
  const drop = (to: string, before?: string) => (e: DragEvent) => { e.preventDefault(); e.stopPropagation(); if (dragging && dragging.name !== before) place(dragging.name, to, before); dragging = null; };
</script>

<section class="sl" aria-labelledby="sl-h">
  <header><h3 id="sl-h">Shared mailboxes</h3>
    <label class="chk"><input type="checkbox" bind:checked={readBelow} onchange={save}> Read mailboxes below unread</label>
    {#if loading}<small>Loading from Zoho…</small>{:else if saved}<small class="ok">{saved}</small>{/if}
  </header>
  {#if error}<p class="err">{error}</p>{/if}
  <div class="cols">
    {#each cols as c (c.id)}
      <div class="col" class:none={!c.id} role="list" ondragover={(e) => e.preventDefault()} ondrop={drop(c.id)}>
        <b>{c.title} <small>{c.names.length}</small></b>
        {#each c.names as name, i (name)}{@const b = info(name)}
          <div class="row" class:gone={!loading && !b} role="listitem" draggable="true" ondragstart={() => (dragging = { name, from: c.id })} ondragend={() => (dragging = null)} ondragover={(e) => e.preventDefault()} ondrop={drop(c.id, c.id ? name : undefined)} title={!loading && !b ? 'Not found in Zoho' : ''}>
            <span class="grip">⋮⋮</span><span class="nm">{name}</span>{#if b?.unread}<i>{b.unread}</i>{/if}
            <span class="acts">
              {#if c.id}
                <button type="button" disabled={i === 0} onclick={() => nudge(c.id, i, -1)} title="Up">↑</button><button type="button" disabled={i === c.names.length - 1} onclick={() => nudge(c.id, i, 1)} title="Down">↓</button>
                {#each SHARED_GROUPS.filter((g) => g.id !== c.id) as g (g.id)}<button type="button" onclick={() => place(name, g.id)} title={`Move to ${g.nav}`}>⇄</button>{/each}
                <button type="button" class="x" onclick={() => place(name, '')} title="Remove from menu">✕</button>
              {:else}
                {#each SHARED_GROUPS as g (g.id)}<button type="button" onclick={() => place(name, g.id)}>+ {g.nav}</button>{/each}
              {/if}
            </span>
          </div>
        {/each}
        {#if !c.names.length}<p class="empty">{c.id ? 'Drop mailboxes here' : loading ? '' : 'Every mailbox is in a menu'}</p>{/if}
      </div>
    {/each}
  </div>
  <form class="add" method="POST" action="?/sharedAdd" use:enhance={() => async ({ result }) => {
    if (result.type !== 'success') { addNote = result.type === 'failure' ? String(result.data?.error ?? 'Not added') : 'Not added'; return; }
    const want = adding.split('@')[0].toLowerCase(); await load();
    addNote = found.some((b) => b.name.toLowerCase() === want || b.name.toLowerCase().includes(want)) ? '' : 'Zoho did not accept this as a shared mailbox you can read.';
    adding = '';
  }}>
    <input name="address" bind:value={adding} placeholder="Missing one? shop@example.com" aria-label="Shared mailbox address"><button disabled={!adding.trim()}>Add</button>{#if addNote}<small class="errs">{addNote}</small>{/if}
  </form>
  <form method="POST" action="?/sharedLayout" bind:this={form} use:enhance={() => async ({ result }) => { saved = result.type === 'success' ? 'Saved' : 'Not saved'; setTimeout(() => (saved = ''), 1500); }}>
    <input type="hidden" name="layout" value={JSON.stringify({ groups, readBelow })}>
  </form>
</section>

<style>
  .sl{border:1px solid #e3e8f1;border-radius:10px;padding:12px 14px;margin:12px 0;background:#fbfcfe}
  header{display:flex;align-items:center;gap:14px;margin-bottom:8px}h3{margin:0;font-size:14px}small{color:#8a95a8;font-size:12px}.ok{color:#21833f}
  .chk{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600}.chk input{padding:0}
  .err{margin:0 0 8px;color:#a5414d;font-size:12px}
  .cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}@media(max-width:860px){.cols{grid-template-columns:1fr}}
  .col{border:1px solid #e4e9f2;border-radius:8px;background:#fff;padding:8px;min-height:80px;display:flex;flex-direction:column;gap:3px}.col.none{background:#f7f8fb}
  .col>b{font-size:12px;color:#53607a;margin-bottom:3px}
  .row{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:6px;font-size:13px;cursor:grab}.row:hover{background:#f1f4fb}.row.gone .nm{color:#a3acbd;text-decoration:line-through}
  .grip{color:#c2c9d6;font-size:11px}.nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  i{font-style:normal;font-size:11px;font-weight:700;color:#3157de;background:#eef1ff;border-radius:9px;padding:0 6px}
  .acts{display:flex;gap:2px;opacity:.35}.row:hover .acts{opacity:1}
  .acts button{border:1px solid #d9dfeb;background:#fff;border-radius:5px;padding:1px 6px;font-size:11.5px;cursor:pointer}.acts button:disabled{opacity:.35;cursor:default}.acts .x{color:#b53c50}
  .empty{margin:6px 2px;color:#a3acbd;font-size:12px}
  .add{display:flex;gap:6px;align-items:center;margin-top:10px}.add input{border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font-size:13px;width:260px}.add button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}.errs{color:#a5414d}
</style>
