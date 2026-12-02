<script lang="ts">
  import { onMount } from 'svelte';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import AppShell from '$lib/components/AppShell.svelte';
  import MailRowIcon from '$lib/components/MailRowIcon.svelte';
  import SharedRelatedPanel from '$lib/components/SharedRelatedPanel.svelte';
  import { asanaApi } from '$lib/asana-client';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  type Box = { address: string; name: string; total: number; unread: number };
  type Msg = { id: string; subject: string; from: string; to: string; summary: string; at: number; unread: boolean; attachments: boolean; tags: string[]; assignees: string[] };
  let accounts = $state<{ accountId: string; email: string; boxes: Box[]; error: string }[]>([]), loadingBoxes = $state(true);
  let sel = $state<{ accountId: string; address: string; name: string } | null>(null), unreadOnly = $state(true);
  let msgs = $state<Msg[]>([]), next = $state<number | null>(null), loading = $state(false), notice = $state('');
  let open = $state<Msg | null>(null), body = $state<{ html: string; text: string; note: string } | null>(null);
  let asanaFor = $state<{ name: string; notes: string; day: string } | null>(null);
  let compose = $state<{ to: string; subject: string; text: string; from?: string } | null>(null), findOpen = $state(false), findTerm = $state(''), moreOpen = $state(false);
  let q = $state(''), searchInfo = $state('');


  const api = async (op: string, payload: Record<string, unknown> = {}) => {
    const res = await fetch('/emails/shared/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...payload }) }).catch(() => null);
    const b = res ? await res.json().catch(() => ({})) : { error: 'Could not reach AadOS.' };
    if (!res?.ok || b.error) throw new Error(b.error || `HTTP ${res?.status}`);
    return b;
  };
  const when = (ms: number) => { if (!ms) return ''; const d = new Date(ms); return Date.now() - ms < 86_400_000 ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
  const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
  const doc = (b: { html: string; text: string }) => { const raw = b.html || `<pre style="white-space:pre-wrap;font:inherit">${esc(b.text)}</pre>`; const marked = findTerm.trim().length > 1 ? raw.replace(/(^|>)([^<]+)/g, (_m, a, t) => a + t.replace(new RegExp(findTerm.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x: string) => `<mark>${x}</mark>`)) : raw; return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:"><base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:16px;color:#29344c;word-break:break-word}img{max-width:100%;height:auto}mark{background:#ffe066}</style>${marked}`; };

  async function loadBoxes(fresh = false) {
    try { accounts = (await api('boxes', { fresh })).accounts; } catch (e) { notice = (e as Error).message; } finally { loadingBoxes = false; }
    if (!sel) { const want = accounts.flatMap((a) => a.boxes.map((x) => ({ accountId: a.accountId, ...x }))).find((x) => (!data.box || x.address === data.box) && (!data.account || x.accountId === data.account)); if (want) choose(want.accountId, want); }
  }
  async function choose(accountId: string, box: Box) {
    sel = { accountId, address: box.address, name: box.name }; q = ''; searchInfo = ''; open = null; body = null; moreOpen = false; facets = null; pool = []; members = []; fWho = ''; fTag = ''; picked = [];
    const u = new URL(page.url); u.searchParams.set('account', accountId); u.searchParams.set('box', box.address); replaceState(u, {});
    void loadTags();
    await loadList();
  }
  // Tags and assignment (Zoho shared-mailbox tags; assignees seen in this box, plus Me, plus any email).
  type Tag = { id: string; name: string; color: string };
  let boxTags = $state<Tag[]>([]), tagError = $state(''), people = $state<Record<string, string>>({}), tagMenu = $state(false), assignMenu = $state(false), newTag = $state(''), assignEmail = $state('');
  const tagById = $derived(new Map(boxTags.map((t) => [t.id, t])));
  // Dashboard tiles: tags first (all of them, 0 included), then members with Unassigned last. Counts and filtered lists
  // come from Zoho's per-tag / per-assignee / unassigned lists (`facets`), which also give every email its tags and
  // assignee for the inline labels. `pool` = one object per email, so tagging/assigning updates counts and rows at once.
  type Member = { id: string; name: string; email: string };
  type Facets = { tags: { id: string; messages: Msg[] }[]; members: { id: string; messages: Msg[] }[]; assigned: Msg[] | null; unassigned: Msg[] };
  let facets = $state<Facets | null>(null), pool = $state<Msg[]>([]), members = $state<Member[]>([]), facetError = $state('');
  let fWho = $state(''), fTag = $state(''); // fWho: member id, '?' = assigned (members unknown), 'none' = unassigned
  const inTab = (m: Msg) => !unreadOnly || m.unread;
  const matches = (m: Msg) => (!fWho || (fWho === 'none' ? !m.assignees.length : fWho === '?' ? m.assignees.length > 0 : m.assignees.includes(fWho))) && (!fTag || m.tags.includes(fTag));
  let visibleMsgs = $derived((fWho || fTag) && !searchInfo && facets ? pool.filter((m) => inTab(m) && matches(m)).sort((a, b) => b.at - a.at) : msgs);
  const tally = $derived.by(() => {
    const who: Record<string, number> = {}, tag: Record<string, number> = {}; let none = 0, any = 0;
    for (const m of pool) { if (!inTab(m)) continue; if (!m.assignees.length) none++; else any++; for (const a of m.assignees) who[a] = (who[a] || 0) + 1; for (const t of m.tags) tag[t] = (tag[t] || 0) + 1; }
    return { who, tag, none, any };
  });
  const whoTiles = $derived(members.length ? members.map((x) => ({ id: x.id || x.email, name: x.name, email: x.email })) : facets?.assigned ? [{ id: '?', name: 'Assigned', email: '' }] : []);
  const whoCount = (id: string) => (id === '?' ? tally.any : tally.who[id] || 0);
  // Give each email in the list its tags/assignee from the facets (same object as in the pool when known).
  function annotate(list: Msg[]): Msg[] {
    if (!facets) return list;
    const byId = new Map(pool.map((m) => [m.id, m]));
    return list.map((m) => { const x = byId.get(m.id); if (x) { x.unread = m.unread; return x; } m.tags = []; return m; });
  }
  const initials = (n: string) => n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const HUES = ['#6a4fe0', '#2f7cf6', '#2a9d5c', '#e8862a', '#d4628c', '#239aa5', '#b5532f', '#5b52e0'];
  const hue = (id: string) => HUES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];
  let openIndex = $derived(open ? visibleMsgs.findIndex((m) => m.id === open?.id) : -1);
  // Bulk: tick emails, then tag or assign them all (one Zoho call per email, four at a time).
  let picked = $state<string[]>([]), bulkMenu = $state<'' | 'tag' | 'assign'>(''), bulkBusy = $state(false);
  const pickedMsgs = $derived.by(() => { const all = new Map([...pool, ...msgs].map((m) => [m.id, m])); return picked.map((id) => all.get(id)).filter((m): m is Msg => Boolean(m)); });
  const allShown = $derived(visibleMsgs.length > 0 && visibleMsgs.every((m) => picked.includes(m.id)));
  async function eachPicked(list: Msg[], fn: (m: Msg) => Promise<void>) {
    bulkBusy = true; bulkMenu = '';
    let failed = 0;
    for (let i = 0; i < list.length; i += 4) { const r = await Promise.allSettled(list.slice(i, i + 4).map(fn)); failed += r.filter((x) => x.status === 'rejected').length; }
    bulkBusy = false;
    notice = failed ? `${failed} of ${list.length} failed.` : `Updated ${list.length} email${list.length === 1 ? '' : 's'}.`;
  }
  function bulkTag(t: Tag) {
    const list = pickedMsgs, add = !list.every((m) => m.tags.includes(t.id));
    return eachPicked(list.filter((m) => m.tags.includes(t.id) !== add), async (m) => {
      const before = m.tags;
      m.tags = add ? [...m.tags, t.id] : m.tags.filter((x) => x !== t.id);
      try { await api('tag', { accountId: sel!.accountId, address: sel!.address, id: m.id, tagIds: [t.id], add }); } catch (e) { m.tags = before; throw e; }
    });
  }
  function bulkAssign(to: { assigneeId?: string; assigneeEmail?: string }, memberId = '') {
    return eachPicked(pickedMsgs, async (m) => {
      const before = m.assignees;
      m.assignees = to.assigneeId ? [to.assigneeId] : memberId ? [memberId] : [];
      try { await api('assign', { accountId: sel!.accountId, address: sel!.address, id: m.id, ...to }); } catch (e) { m.assignees = before; throw e; }
    });
  }
  let facetSeq = 0;
  async function loadFacets(fresh = false) {
    if (!sel) return;
    const seq = ++facetSeq, box = sel;
    try {
      const f: Facets = await api('facets', { accountId: box.accountId, address: box.address, fresh });
      if (seq !== facetSeq) return;
      const byId = new Map<string, Msg>();
      for (const m of msgs) byId.set(m.id, m);
      const take = (m: Msg) => { let x = byId.get(m.id); if (!x) { x = m; byId.set(m.id, x); } return x; };
      const tags = new Map<string, Set<string>>(), who = new Map<string, Set<string>>();
      for (const t of f.tags) for (const m of t.messages) { take(m); (tags.get(m.id) ?? tags.set(m.id, new Set()).get(m.id)!).add(t.id); }
      for (const g of f.members) for (const m of g.messages) { take(m); (who.get(m.id) ?? who.set(m.id, new Set()).get(m.id)!).add(g.id); }
      for (const m of f.assigned || []) { take(m); if (!who.has(m.id)) who.set(m.id, new Set(m.assignees.length ? m.assignees : ['?'])); }
      for (const m of f.unassigned) take(m);
      for (const [id, x] of byId) { x.tags = [...(tags.get(id) || [])]; x.assignees = [...(who.get(id) || [])]; }
      facets = f; facetError = '';
      pool = [...byId.values()];
      msgs = msgs.map((m) => byId.get(m.id) ?? m);
    } catch (e) { if (seq === facetSeq) facetError = (e as Error).message; }
  }

  // Tag menu keyboard: type to filter (spaces ignored), ↑/↓ to move, Space/Enter to tick or untick, Enter on no match
  // creates the tag, Esc closes.
  let tagQuery = $state(''), tagHi = $state(0), tagInput = $state<HTMLInputElement>();
  const squash = (v: string) => v.toLowerCase().replace(/\s+/g, '');
  const tagList = $derived(boxTags.filter((t) => squash(t.name).includes(squash(tagQuery))));
  $effect(() => { if (tagMenu) { tagQuery = ''; tagHi = 0; queueMicrotask(() => tagInput?.focus()); } });
  function tagKey(e: KeyboardEvent, m: Msg) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); tagMenu = false; return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = tagList.length; if (n) tagHi = (tagHi + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; queueMicrotask(() => tagInput?.parentElement?.querySelector('label.hi')?.scrollIntoView({ block: 'nearest' })); return; }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      const t = tagList[Math.min(tagHi, tagList.length - 1)];
      if (t) void toggleTag(m, t);
      else if (e.key === 'Enter' && tagQuery.trim()) { newTag = tagQuery.trim(); tagQuery = ''; void createTag(m); }
    }
  }
  const myEmail = $derived(accounts.find((a) => a.accountId === sel?.accountId)?.email || '');
  async function loadTags() {
    if (!sel) return;
    try { const r = await api('tags', { accountId: sel.accountId, address: sel.address }); boxTags = r.tags; tagError = ''; people = { ...people, ...r.people }; members = r.members || []; } catch (e) { tagError = (e as Error).message; }
  }
  // Opening a message re-reads its tags and assignee from Zoho (list rows may not carry them).
  async function loadMeta(m: Msg) {
    if (!sel) return;
    try {
      const r = await api('meta', { accountId: sel.accountId, address: sel.address, id: m.id });
      if (r.tags) m.tags = r.tags; if (r.assignees) m.assignees = r.assignees; if (r.people) people = { ...people, ...r.people };
    } catch { /* keep what the list said */ }
  }
  const peopleSorted = $derived(Object.entries(people).sort((a, b) => a[1].localeCompare(b[1])));
  async function toggleTag(m: Msg, t: Tag) {
    const add = !m.tags.includes(t.id), before = m.tags;
    m.tags = add ? [...m.tags, t.id] : m.tags.filter((x) => x !== t.id);
    try { await api('tag', { accountId: sel!.accountId, address: sel!.address, id: m.id, tagIds: [t.id], add }); } catch (e) { m.tags = before; notice = (e as Error).message; }
  }
  async function createTag(m: Msg) {
    const name = newTag.trim(); if (!name || !sel) return;
    try { const r = await api('newTag', { accountId: sel.accountId, address: sel.address, name, color: ['#d83a3a', '#e8862a', '#2a9d5c', '#2f7cf6', '#6a4fe0', '#d4628c'][boxTags.length % 6] }); boxTags = [...boxTags, r.tag]; newTag = ''; await toggleTag(m, r.tag); } catch (e) { notice = (e as Error).message; }
  }
  async function assign(m: Msg, to: { assigneeId?: string; assigneeEmail?: string }, memberId = '') {
    const before = m.assignees; assignMenu = false;
    m.assignees = to.assigneeId ? [to.assigneeId] : memberId ? [memberId] : [];
    try { await api('assign', { accountId: sel!.accountId, address: sel!.address, id: m.id, ...to }); notice = to.assigneeEmail && !memberId ? `Assigned to ${to.assigneeEmail}.` : ''; if (to.assigneeEmail && !memberId) void loadList(); }
    catch (e) { m.assignees = before; notice = (e as Error).message; }
  }
  const assignee = (m: Msg) => m.assignees.length ? m.assignees.map((id) => people[id] || 'Assigned').join(', ') : '';
  async function loadList(more = false) {
    if (!sel) return;
    loading = true; notice = '';
    const term = q.trim();
    // Zoho has no shared-mailbox search API: the server scans the newest messages of this view and filters them.
    if (term.length > 1 && !more) {
      try { const r = await api('search', { accountId: sel.accountId, address: sel.address, unreadOnly, q: term }); msgs = annotate(r.messages); next = null; void prefetch(r.messages.slice(0, 6)); searchInfo = `${r.messages.length} match${r.messages.length === 1 ? '' : 'es'} in ${r.complete ? 'all' : 'the newest'} ${r.scanned} message${r.scanned === 1 ? '' : 's'}`; }
      catch (e) { notice = (e as Error).message; } finally { loading = false; }
      return;
    }
    searchInfo = '';
    try { const r = await api('list', { accountId: sel.accountId, address: sel.address, unreadOnly, start: more ? next : 0 }); msgs = annotate(more ? [...msgs, ...r.messages] : r.messages); next = r.next; if (r.people) people = { ...people, ...r.people }; if (!more) { void prefetch(r.messages.slice(0, 6)); if (!facets) void loadFacets(); } }
    catch (e) { notice = (e as Error).message; } finally { loading = false; }
  }
  // Bodies are fetched ahead (first messages of the list, then the next few after the one opened) so opening one is
  // instant. Fetching a body never marks it read. Kept per mailbox, newest 100.
  type Body = { html: string; text: string; note: string };
  const bodyKey = (m: Msg) => `${sel?.accountId}|${sel?.address}|${m.id}`;
  const ready = new Map<string, Body>(), pending = new Map<string, Promise<Body>>();
  function fetchBody(m: Msg): Promise<Body> {
    const k = bodyKey(m), hit = ready.get(k);
    if (hit) return Promise.resolve(hit);
    let p = pending.get(k);
    if (!p) {
      p = api('body', { accountId: sel!.accountId, address: sel!.address, id: m.id }).then((b: Body) => {
        ready.set(k, b); pending.delete(k);
        while (ready.size > 100) ready.delete(ready.keys().next().value!);
        return b;
      }, (e) => { pending.delete(k); throw e; });
      pending.set(k, p);
    }
    return p;
  }
  // Two at a time, in order; quietly skips failures (they load normally when opened).
  async function prefetch(list: Msg[]) {
    const todo = list.filter((m) => !ready.has(bodyKey(m)) && !pending.has(bodyKey(m)));
    for (let i = 0; i < todo.length; i += 2) await Promise.allSettled(todo.slice(i, i + 2).map(fetchBody));
  }
  async function show(m: Msg) {
    open = m;
    void loadAtts(m);
    void loadMeta(m);
    const cached = ready.get(bodyKey(m));
    body = cached ?? null;
    if (m.unread) void markPreviewRead(m);
    const i = visibleMsgs.findIndex((x) => x.id === m.id);
    void prefetch(visibleMsgs.slice(i + 1, i + 4));
    if (cached) return;
    try { const b = await fetchBody(m); if (open?.id === m.id) body = b; }
    catch (e) { if (open?.id === m.id) body = { html: '', text: m.summary, note: (e as Error).message }; }
  }
  // Attachments, listed per opened message and streamed through /emails/shared/attachment (PDF/PNG/JPEG open inline).
  type Att = { id: string; name: string; size: number; mime: string };
  let atts = $state<Att[]>([]), attNote = $state('');
  async function loadAtts(m: Msg) {
    atts = []; attNote = '';
    if (!sel) return;
    const q = new URLSearchParams({ accountId: sel.accountId, address: sel.address, id: m.id });
    try {
      const r = await fetch(`/emails/shared/attachment?${q}`).then((x) => x.json());
      if (open?.id === m.id) { atts = r.attachments || []; attNote = r.note || ''; }
    } catch { if (open?.id === m.id) attNote = 'Attachments could not be loaded.'; }
  }
  const attUrl = (a: Att, dl = false) => sel && open ? `/emails/shared/attachment?${new URLSearchParams({ accountId: sel.accountId, address: sel.address, id: open.id, att: a.id, name: a.name, ...(dl ? { dl: '1' } : {}) })}` : '#';
  const kb = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`;
  // Unread view: a message read here leaves the list 5 s after you move off it (the open one stays while open).
  const readAt = new Map<string, number>();
  onMount(() => {
    const t = setInterval(() => {
      if (!unreadOnly || !readAt.size) return;
      const now = Date.now(), gone = new Set<string>();
      for (const [id, at] of readAt) if (now - at > 5000 && id !== open?.id) gone.add(id);
      if (!gone.size) return;
      for (const id of gone) readAt.delete(id);
      msgs = msgs.filter((x) => !gone.has(x.id) || x.unread);
    }, 1000);
    return () => clearInterval(t);
  });
  const nextMessage = (m: Msg) => { const i = visibleMsgs.findIndex((x) => x.id === m.id); return visibleMsgs[i + 1] ?? visibleMsgs[i - 1] ?? null; };
  async function move(offset: number) { const m = visibleMsgs[openIndex + offset]; if (m) await show(m); }
  function relatedChanged(op: 'read' | 'trash', ids: string[], read = true) {
    if (op === 'trash') msgs = msgs.filter((m) => !ids.includes(m.id));
    else for (const m of msgs) if (ids.includes(m.id)) m.unread = !read;
    if (open && ids.includes(open.id) && op === 'trash') { open = null; body = null; moreOpen = false; }
    void loadBoxes(true);
  }
  const counts = (delta: number) => { for (const a of accounts) for (const b of a.boxes) if (a.accountId === sel?.accountId && b.address === sel?.address) b.unread = Math.max(0, b.unread + delta); };
  async function markPreviewRead(m: Msg) {
    m.unread = false; counts(-1); readAt.set(m.id, Date.now());
    try { await api('read', { accountId: sel!.accountId, address: sel!.address, id: m.id, read: true }); }
    catch (e) { m.unread = true; counts(1); readAt.delete(m.id); notice = (e as Error).message; }
  }
  async function setRead(m: Msg, read: boolean) {
    const was = m.unread, changed = was !== !read; m.unread = !read; if (changed) counts(read ? -1 : 1);
    try { await api('read', { accountId: sel!.accountId, address: sel!.address, id: m.id, read }); if (unreadOnly && read) msgs = msgs.filter((x) => x.id !== m.id); }
    catch (e) { m.unread = was; if (changed) counts(read ? 1 : -1); notice = (e as Error).message; }
  }
  async function trash(m: Msg) {
    const before = msgs, replacement = open?.id === m.id ? nextMessage(m) : null; msgs = msgs.filter((x) => x.id !== m.id); if (open?.id === m.id) { if (replacement) void show(replacement); else { open = null; body = null; } } if (m.unread) counts(-1);
    try { await api('trash', { accountId: sel!.accountId, address: sel!.address, id: m.id }); } catch (e) { msgs = before; notice = (e as Error).message; }
  }
  async function trashClose(m: Msg) { const was = open; open = null; body = null; await trash(m); if (msgs.some((x) => x.id === m.id)) open = was; }
  async function unread(m: Msg, closeAfter = false) { const replacement = closeAfter ? null : nextMessage(m); if (closeAfter) { open = null; body = null; } else if (replacement) void show(replacement); else { open = null; body = null; } await setRead(m, false); }
  async function sendReply() {
    if (!compose || !sel) return;
    try { await api('send', { accountId: sel.accountId, address: sel.address, ...compose }); compose = null; notice = 'Reply sent.'; }
    catch (e) { notice = (e as Error).message; }
  }
  async function createAsana() {
    const a = asanaFor; if (!a) return;
    try { await asanaApi('create', { name: a.name, notes: a.notes, day: a.day }); asanaFor = null; notice = 'Asana task created.'; if (open?.unread) await setRead(open, true); } catch (e) { notice = (e as Error).message; }
  }
  // Live like the rest of mail: refresh the open box and the counts every 2 minutes while visible.
  onMount(() => {
    loadBoxes();
    const t = setInterval(() => { if (document.visibilityState === 'visible') { loadBoxes(true); if (!open) loadList(); } }, 120_000);
    return () => clearInterval(t);
  });
</script>

<!-- Tag/Assign menus close on a click outside them or on Esc. -->
<svelte:window onclick={(e) => { if ((tagMenu || assignMenu || bulkMenu) && !(e.target as Element | null)?.closest?.('.rel')) { tagMenu = false; assignMenu = false; bulkMenu = ''; } }} onkeydown={(e) => { if (e.key === 'Escape' && (tagMenu || assignMenu || bulkMenu)) { e.preventDefault(); tagMenu = false; assignMenu = false; bulkMenu = ''; } }} />

<svelte:head><title>Shared mailboxes · AadOS</title></svelte:head>
<AppShell title="Shared mailboxes">
<main>
  {#if notice}<div class="alert">{notice} <button class="link" onclick={() => (notice = '')}>✕</button></div>{/if}
  <div class="wrap" class:reading={Boolean(open)}>
    <aside class="boxes">
      {#if loadingBoxes}<p class="muted">Finding your shared mailboxes…</p>{/if}
      {#each accounts.filter((x) => x.boxes.length || x.error) as a (a.accountId)}<div class="acct"><small>Zoho · {a.email}</small>
        {#if a.error}<small class="err">{a.error}</small>{/if}
        <!-- Boxes with unread mail on top; a box drops to "All read" once its last unread email is read. -->
        {#snippet boxBtn(b: Box)}<button class="box" class:on={sel?.accountId === a.accountId && sel?.address === b.address} onclick={() => choose(a.accountId, b)} title={b.address}><span>{b.name}</span>{#if b.unread}<i>{b.unread}</i>{/if}</button>{/snippet}
        {#if a.boxes.some((b) => b.unread)}<small class="grp">Unread</small>{#each a.boxes.filter((b) => b.unread) as b (b.address)}{@render boxBtn(b)}{/each}{/if}
        {#if a.boxes.some((b) => !b.unread)}<small class="grp">All read</small>{#each a.boxes.filter((b) => !b.unread) as b (b.address)}{@render boxBtn(b)}{/each}{/if}
      </div>{:else}{#if !loadingBoxes}<p class="muted">No Zoho account with shared mailboxes.</p>{/if}{/each}
    </aside>
    <section class="list">
      {#if sel}<header><strong>{sel.name}</strong><small>{sel.address}</small><span class="sp"></span>
        <div class="seg"><button class:on={unreadOnly} onclick={() => { unreadOnly = true; loadList(); }}>Unread</button><button class:on={!unreadOnly} onclick={() => { unreadOnly = false; loadList(); }}>All</button></div></header>
        <form class="search" onsubmit={(e) => { e.preventDefault(); open = null; body = null; loadList(); }}><input type="search" bind:value={q} placeholder="Search subject, sender, recipient, preview…" aria-label="Search this shared mailbox" oninput={() => { if (!q.trim() && searchInfo) loadList(); }}><button disabled={loading || q.trim().length < 2}>{loading && q.trim() ? "Searching…" : "Search"}</button>{#if searchInfo}<small>{searchInfo}</small>{/if}</form>
        {#if boxTags.length || facets}<div class="tiles">
          {#if boxTags.length}<div class="trow">{#each boxTags as t (t.id)}{@const n = tally.tag[t.id] || 0}<button class="tile tagt" class:on={fTag === t.id} class:zero={facets && !n} style={`--h:${t.color}`} onclick={() => (fTag = fTag === t.id ? '' : t.id)}><span class="tl">{t.name}</span><b>{facets ? n : '…'}</b></button>{/each}</div>{/if}
          {#if facets}<div class="trow">{#each whoTiles as w (w.id)}<button class="tile" class:on={fWho === w.id} class:zero={!whoCount(w.id)} style={`--h:${hue(w.id)}`} title={w.email || w.name} onclick={() => (fWho = fWho === w.id ? '' : w.id)}><span class="av">{initials(w.name)}</span><span class="tl">{w.name}</span><b>{whoCount(w.id)}</b></button>{/each}<span class="sp"></span><button class="tile" class:on={fWho === 'none'} style="--h:#8a95a8" onclick={() => (fWho = fWho === 'none' ? '' : 'none')}><span class="av">–</span><span class="tl">Unassigned</span><b>{tally.none}</b></button></div>{/if}
          {#if facetError || fWho || fTag}<small class="muted tnote">{#if facetError}Counts unavailable: {facetError}{/if}{#if fWho || fTag} <button class="link" onclick={() => { fWho = ''; fTag = ''; }}>Clear filter</button>{/if}</small>{/if}
        </div>{/if}
        {#if visibleMsgs.length}<div class="bulk"><input type="checkbox" checked={allShown} aria-label="Select all shown" onchange={(e) => { const ids = visibleMsgs.map((m) => m.id); picked = e.currentTarget.checked ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)); }}>
          {#if picked.length}<b>{picked.length} selected</b>
            <span class="rel"><button disabled={bulkBusy} class:on={bulkMenu === 'tag'} onclick={() => (bulkMenu = bulkMenu === 'tag' ? '' : 'tag')}>🏷 Tag</button>
              {#if bulkMenu === 'tag'}<div class="menu left">{#each boxTags as t (t.id)}{@const n = pickedMsgs.filter((m) => m.tags.includes(t.id)).length}<label><input type="checkbox" checked={n === pickedMsgs.length && n > 0} indeterminate={n > 0 && n < pickedMsgs.length} onchange={() => bulkTag(t)}><i class="tag" style={`--c:${t.color}`}>{t.name}</i></label>{:else}<small class="muted">No tags in this mailbox.</small>{/each}</div>{/if}</span>
            <span class="rel"><button disabled={bulkBusy} class:on={bulkMenu === 'assign'} onclick={() => (bulkMenu = bulkMenu === 'assign' ? '' : 'assign')}>👤 Assign</button>
              {#if bulkMenu === 'assign'}<div class="menu left"><button class="mi" onclick={() => bulkAssign({})}>Unassigned</button>
                {#if members.length}{#each members as mb (mb.email)}<button class="mi who" onclick={() => bulkAssign({ assigneeEmail: mb.email }, mb.id)}><span class="av" style={`--h:${hue(mb.id || mb.email)}`}>{initials(mb.name)}</span><span><b>{mb.name}</b><small>{mb.email}</small></span></button>{/each}
                {:else}{#each peopleSorted as [pid, pname] (pid)}<button class="mi" onclick={() => bulkAssign({ assigneeId: pid })}>{pname}</button>{/each}{/if}</div>{/if}</span>
            <button class="link" onclick={() => (picked = [])}>Clear</button>{#if bulkBusy}<small class="muted">Updating…</small>{/if}
          {:else}<small class="muted">Select all shown</small>{/if}</div>{/if}
        {#if loading && !msgs.length}<p class="muted pad">Loading…</p>{/if}
        <ul>{#each visibleMsgs as m (m.id)}<li class:unread={m.unread} class:on={open?.id === m.id} class:picked={picked.includes(m.id)}>
          <input type="checkbox" class="pick" aria-label="Select" checked={picked.includes(m.id)} onchange={(e) => (picked = e.currentTarget.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))}>
          <button class="ic" title={m.unread ? 'Mark read' : 'Mark unread'} aria-label={m.unread ? 'Mark read' : 'Mark unread'} onclick={() => setRead(m, m.unread)}><MailRowIcon kind={m.unread ? 'unread' : 'read'} /></button><button class="ic" title="Move to Trash" aria-label="Delete" onclick={() => trash(m)}><MailRowIcon kind="trash" /></button>
          <button class="row" onclick={() => show(m)}><span class="r1"><b>{m.from || '—'}</b>{#if m.tags.some((t) => tagById.has(t)) || m.assignees.length}<span class="meta">{#each m.tags as t (t)}{#if tagById.get(t)}<i class="tag" style={`--c:${tagById.get(t)?.color}`}>{tagById.get(t)?.name}</i>{/if}{/each}{#if m.assignees.length}<i class="who"><span class="av" style={`--h:${hue(m.assignees[0])}`}>{initials(assignee(m))}</span>{assignee(m)}</i>{/if}</span>{/if}<time>{when(m.at)}</time></span><span class="subj">{m.subject}{m.attachments ? ' 📎' : ''}</span><span class="sum">{m.summary}</span></button>
        </li>{:else}{#if !loading}<li class="muted pad">{searchInfo ? 'No matches.' : unreadOnly ? 'No unread mail.' : 'No messages.'}</li>{/if}{/each}</ul>
        {#if next !== null}<button class="more" onclick={() => loadList(true)} disabled={loading}>{loading ? 'Loading…' : 'Load more'}</button>{/if}
      {:else}<p class="muted pad">Pick a shared mailbox.</p>{/if}
    </section>
    {#if open}<section class="pane">
      <header><button class="back" onclick={() => { open = null; body = null; }}>✕</button><div><h3>{open.subject}</h3><small>{open.from}{open.to ? ` → ${open.to}` : ''} · {new Date(open.at).toLocaleString()}</small></div>
        <div class="acts"><div class="pair"><button class="del" onclick={() => open && trash(open)}>🗑 Delete</button><button class="alt del" onclick={() => open && trashClose(open)}>Delete &amp; close</button></div><div class="pair"><button onclick={() => open && unread(open)}>✉ Unread</button><button class="alt" onclick={() => open && unread(open, true)}>Unread &amp; close</button></div><button onclick={() => open && (compose = { from: sel?.address, to: open.from.replace(/^.*<([^>]+)>$/, '$1'), subject: /^re:/i.test(open.subject) ? open.subject : `Re: ${open.subject}`, text: '' })}>↩ Reply</button><button onclick={() => (findOpen = !findOpen)}>⌕ Find</button><button class:on={moreOpen} onclick={() => (moreOpen = !moreOpen)}>More from sender</button>{#if data.asana}<button class="asana" onclick={() => open && (asanaFor = { name: open.subject, notes: `From: ${open.from}\nTo: ${open.to}\nDate: ${new Date(open.at).toLocaleString()}\nShared mailbox: ${sel?.name}\n\n${body?.text || open.summary}`, day: new Date().toISOString().slice(0, 10) })}>→ Asana</button>{/if}<span class="rel"><button class:on={tagMenu} onclick={() => { tagMenu = !tagMenu; assignMenu = false; }}>🏷 Tags{#if open?.tags.some((t) => tagById.has(t))} ({open?.tags.filter((t) => tagById.has(t)).length}){/if}</button>
          {#if tagMenu && open}{@const o = open}<div class="menu"><input class="tfind" bind:this={tagInput} bind:value={tagQuery} oninput={() => (tagHi = 0)} onkeydown={(e) => tagKey(e, o)} placeholder="Type to find a tag · Space ticks · Esc closes" aria-label="Find a tag">{#each tagList as t, i (t.id)}<label class:hi={i === tagHi} onmouseenter={() => (tagHi = i)}><input type="checkbox" checked={o.tags.includes(t.id)} onchange={() => toggleTag(o, t)}><i class="tag" style={`--c:${t.color}`}>{t.name}</i></label>{:else}<small class="muted">{tagError ? `Couldn't load tags: ${tagError}` : tagQuery.trim() ? `No match · Enter creates “${tagQuery.trim()}”` : 'No tags in this mailbox yet.'}</small>{/each}
            <form class="mrow" onsubmit={(e) => { e.preventDefault(); createTag(o); }}><input bind:value={newTag} placeholder="New tag"><button disabled={!newTag.trim()}>Add</button></form></div>{/if}</span>
        <span class="rel"><button class:on={assignMenu} onclick={() => { assignMenu = !assignMenu; tagMenu = false; }}>👤 {open && assignee(open) ? assignee(open) : 'Assign'}</button>
          {#if assignMenu && open}{@const o = open}<div class="menu">
            <button class="mi" onclick={() => assign(o, {})}>Unassigned</button>
            {#if members.length}{#each members as mb (mb.email)}<button class="mi who" class:cur={o.assignees.includes(mb.id)} onclick={() => assign(o, { assigneeEmail: mb.email }, mb.id)}><span class="av" style={`--h:${hue(mb.id || mb.email)}`}>{initials(mb.name)}</span><span><b>{mb.name}</b><small>{mb.email}</small></span></button>{/each}
            {:else}{#if myEmail}<button class="mi" onclick={() => assign(o, { assigneeEmail: myEmail })}>Me ({myEmail})</button>{/if}
            {#each peopleSorted as [pid, pname] (pid)}<button class="mi" class:cur={o.assignees.includes(pid)} onclick={() => assign(o, { assigneeId: pid })}>{pname}</button>{/each}{/if}
            <form class="mrow" onsubmit={(e) => { e.preventDefault(); if (assignEmail.trim()) { assign(o, { assigneeEmail: assignEmail.trim() }); assignEmail = ''; } }}><input type="email" bind:value={assignEmail} placeholder="Assign to email"><button disabled={!assignEmail.trim()}>Assign</button></form></div>{/if}</span>
        <nav><button disabled={openIndex <= 0} onclick={() => move(-1)}>↑</button><button disabled={openIndex < 0 || openIndex >= visibleMsgs.length - 1} onclick={() => move(1)}>↓</button></nav></div></header>
      {#if findOpen}<div class="find"><input bind:value={findTerm} placeholder="Find in this email" aria-label="Find in this email"></div>{/if}
      <div class="paneBody"><div class="messageBody">{#if body?.note}<p class="note">{body.note}</p>{/if}
        {#if !body}<p class="muted pad">Loading…</p>{:else}<iframe title="Email body" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={doc(body)}></iframe>{/if}
        {#if atts.length || attNote}<div class="atts">{#if atts.length}<b>{atts.length} attachment{atts.length === 1 ? '' : 's'}</b>{/if}{#each atts as a (a.id)}<span class="att"><a href={attUrl(a)} target="_blank" rel="noopener noreferrer" title="Open">{a.name.toLowerCase().endsWith(".pdf") ? '📄' : '📎'} {a.name}{#if a.size}<small>{kb(a.size)}</small>{/if}</a><a class="dl" href={attUrl(a, true)} title="Download" aria-label={`Download ${a.name}`}>⬇</a></span>{/each}{#if attNote}<small class="muted">{attNote}</small>{/if}</div>{/if}</div>
        {#if moreOpen && sel}<SharedRelatedPanel item={open} initial={msgs} accountId={sel.accountId} address={sel.address} onopen={show} onchanged={relatedChanged} onclose={() => (moreOpen = false)} />{/if}
      </div>
    </section>{/if}
  </div>
  {#if asanaFor}<div class="backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) asanaFor = null; }}><form class="sheet" onsubmit={(e) => { e.preventDefault(); createAsana(); }}><h3>Create Asana task</h3><input bind:value={asanaFor.name} aria-label="Title"><label class="rowl">Due <input type="date" bind:value={asanaFor.day}></label><textarea rows="8" bind:value={asanaFor.notes}></textarea><small class="muted">The message is marked read after the task is created.</small><div class="end"><button type="button" onclick={() => (asanaFor = null)}>Cancel</button><button class="primary">Create task</button></div></form></div>{/if}
  {#if compose}<div class="backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) compose = null; }}><form class="sheet" onsubmit={(e) => { e.preventDefault(); sendReply(); }}><h3>Reply</h3><label>From<select bind:value={compose.from}><option value={sel?.address}>{sel?.name || sel?.address} &lt;{sel?.address}&gt;</option>{#if myEmail && myEmail.toLowerCase() !== sel?.address}<option value={myEmail}>{myEmail} (you)</option>{/if}</select></label><label>To<input bind:value={compose.to}></label><label>Subject<input bind:value={compose.subject}></label><textarea rows="10" bind:value={compose.text} placeholder="Write your reply…"></textarea><div class="end"><button type="button" onclick={() => (compose = null)}>Discard</button><button class="send">Send</button></div></form></div>{/if}
</main>
</AppShell>

<style>
  main{color:#29344c;font-size:13px}
  .alert{background:#eef1ff;border:1px solid #cfd8ff;color:#3157de;border-radius:10px;padding:8px 12px;margin-bottom:8px}
  .wrap{display:grid;grid-template-columns:230px minmax(280px,1fr);gap:12px;height:calc(100vh - 96px)}.wrap.reading{grid-template-columns:200px minmax(260px,28%) minmax(0,1fr)}
  .boxes,.list,.pane{background:#fff;border:1px solid #e4e9f2;border-radius:14px;display:flex;flex-direction:column;min-height:0;overflow:auto}
  .boxes{padding:8px;gap:6px}.acct{display:grid;gap:3px}.acct small{color:#8a95a8}.acct small.grp{font-size:10px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;margin:8px 8px 2px;color:#a0a8b8}
  .box{display:flex;justify-content:space-between;align-items:center;border:0;background:none;text-align:left;padding:4px 8px;border-radius:8px;font-weight:600;color:#29344c;cursor:pointer}.box:hover{background:#f4f6fb}.box.on{background:#eef1ff;color:#3157de}.box i{font-style:normal;background:#3157de;color:#fff;border-radius:999px;font-size:11px;padding:1px 7px}
  .list header,.pane header{display:flex;gap:8px;align-items:center;padding:10px 12px;border-bottom:1px solid #eef0f5}.list header small{color:#8a95a8}.sp{flex:1}.search{display:flex;gap:6px;align-items:center;padding:8px 12px;border-bottom:1px solid #eef0f5}.search input{flex:1;min-width:0;padding:6px 9px;border:1px solid #d8dde8;border-radius:7px;font:inherit}.search small{color:#8a95a8;white-space:nowrap}
  .seg{display:flex}.seg button{border-radius:0;padding:5px 10px}.seg button:first-child{border-radius:7px 0 0 7px}.seg button:last-child{border-radius:0 7px 7px 0;border-left:0}.seg .on{background:#3157de;border-color:#3157de;color:#fff}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;font-weight:700;color:#43516c;cursor:pointer;font-size:12px}.link{border:0;background:none;color:#3157de;padding:0}
  ul{list-style:none;margin:0;padding:0}li{display:grid;grid-template-columns:20px 44px 44px minmax(0,1fr);gap:4px;align-items:start;padding:8px 10px;border-top:1px solid #f1f3f7}li.unread{background:#fbfcff}li.on{background:#eef3ff}
  .ic{border:0;background:none;padding:3px 4px;border-radius:6px;cursor:pointer;line-height:0}.ic:hover{background:#eef1f8}.row{border:0;background:none;text-align:left;display:grid;gap:2px;padding:0;min-width:0;font-weight:500}
  .r1{display:flex;align-items:center;gap:8px}.r1 b{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.r1 time{margin-left:auto;flex:none}.r1 .meta{margin:0 0 0 auto;flex-wrap:nowrap;overflow:hidden}.r1 .meta + time{margin-left:8px}.r1 b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.r1 time{color:#8a95a8;font-size:11px;flex:none}
  .subj{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#1f2a44}li.unread .subj,li.unread b{font-weight:800}.sum{color:#8a95a8;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .more{margin:10px auto}li.pad{display:block;padding:14px}.muted{color:#8a95a8}.err{color:#a5414d}
  .pane header{align-items:flex-start}.pane header div{flex:1;min-width:0}.pane h3{margin:0;font-size:15px}.pane small{color:#8a95a8}.acts{display:flex;gap:6px;flex-wrap:wrap}.del{color:#b53c50}.asana{background:#fdeeee;border-color:#f5c9cb;color:#d2474c}
  .pair{display:flex!important;flex:none!important}.pair>button:first-child{border-radius:7px}.alt{max-width:0;opacity:0;overflow:hidden;white-space:nowrap;padding-left:0;padding-right:0;border-width:1px 0;pointer-events:none;transition:.15s}.pair:hover>button:first-child,.pair:focus-within>button:first-child{border-radius:7px 0 0 7px}.pair:hover .alt,.pair:focus-within .alt{max-width:120px;opacity:1;padding:5px 10px;border-width:1px;border-left:0;border-radius:0 7px 7px 0;pointer-events:auto}.acts nav{display:flex;gap:4px}.acts button.on{background:#eef1ff;color:#3157de}.find{padding:7px 12px;border-bottom:1px solid #eef0f5}.find input{width:100%;box-sizing:border-box}
  .paneBody{display:flex;flex:1;min-height:0}.messageBody{display:flex;flex:1;min-width:0;flex-direction:column}.note{margin:0;padding:6px 12px;background:#fff8e6;color:#8a6a1c;font-size:12px}iframe{flex:1;border:0;width:100%;min-height:300px}
  .meta{display:flex;flex-wrap:wrap;gap:4px;margin-top:2px;align-items:center}.meta .who{font-style:normal;font-size:12px;font-weight:600;color:#43516c;display:inline-flex;gap:5px;align-items:center;white-space:nowrap;margin-left:4px}.meta .who .av{width:18px;height:18px;border-radius:5px;display:grid;place-items:center;background:var(--h);color:#fff;font-size:9px;font-weight:800}.tag{font-style:normal;font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;color:var(--c);background:color-mix(in srgb,var(--c) 14%,#fff);border:1px solid color-mix(in srgb,var(--c) 40%,#fff)}.who{font-style:normal;font-size:11px;color:#53607a;font-weight:600}
  .rel{position:relative;display:inline-flex}.menu{position:absolute;top:calc(100% + 4px);right:0;z-index:40;min-width:240px;max-height:360px;overflow:auto;background:#fff;border:1px solid #d9dfeb;border-radius:12px;box-shadow:0 10px 30px #1f2a4426;padding:8px;display:grid;gap:4px}
  .menu label{display:flex;gap:7px;align-items:center;cursor:pointer;padding:3px 4px;border-radius:6px}.menu label:hover{background:#f4f6fb}.menu label.hi{background:#eef1ff}.mi.who{display:flex;gap:8px;align-items:center}.mi.who span:last-child{display:grid}.mi.who small{color:#8a95a8;font-weight:500;font-size:11px}.mi.who .av,.tile .av{width:24px;height:24px;border-radius:7px;display:grid;place-items:center;background:var(--h);color:#fff;font-size:10px;font-weight:800;flex:none}
  .tiles{padding:8px 12px;border-bottom:1px solid #eef0f5;display:grid;gap:6px}.trow{display:flex;flex-wrap:wrap;gap:6px}
  .tile{display:inline-flex;align-items:center;gap:7px;border:1px solid color-mix(in srgb,var(--h) 30%,#fff);background:color-mix(in srgb,var(--h) 9%,#fff);border-radius:11px;padding:5px 10px 5px 6px;cursor:pointer;font-size:12px;font-weight:700;color:#29344c;max-width:220px}
  .tile .tl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile b{font-size:16px;color:var(--h);font-variant-numeric:tabular-nums}.tile:hover{border-color:var(--h)}
  .tile.on{background:var(--h);border-color:var(--h);color:#fff}.tile.on b{color:#fff}.tile.on .av{background:#ffffff33}.tile.zero{opacity:.55}.tile.zero.on{opacity:1}
  .tile.tagt{padding-left:10px;text-transform:uppercase;letter-spacing:.3px;font-size:11px}.tnote{font-size:11px}
  .bulk{display:flex;gap:8px;align-items:center;padding:6px 12px;border-bottom:1px solid #eef0f5;position:sticky;top:0;z-index:5;background:#fff}.bulk input{width:16px;height:16px}.menu.left{right:auto;left:0}.pick{width:16px;height:16px;margin:12px 0 0}li.picked{background:#f3f6ff}.link{border:0;background:none;padding:0;color:#3157de;cursor:pointer;font-weight:700}.tfind{border:1px solid #d9dfeb;border-radius:8px;padding:6px 8px;font:inherit;font-size:12px;position:sticky;top:-8px;z-index:1;background:#fff}.mi{text-align:left;border:0;background:none;padding:6px 8px;border-radius:7px;font-weight:600}.mi:hover{background:#eef3ff}.mi.cur{background:#eef3ff;color:#3157de}.mrow{display:flex;gap:5px;border-top:1px solid #eef0f5;padding-top:6px}.mrow input{flex:1;min-width:0}
  .atts{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:8px 12px;border-top:1px solid #e4e9f2;background:#fafbfd}.atts b{font-size:12px;color:#53607a;margin-right:4px}
  .att{display:inline-flex;align-items:center;border:1px solid #d9dfeb;border-radius:8px;background:#fff;overflow:hidden}.att a{padding:5px 9px;color:#29344c;text-decoration:none;font-size:12.5px;font-weight:600;display:inline-flex;gap:6px;align-items:center;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.att a:hover{background:#eef3ff;color:#3157de}.att small{color:#8a95a8;font-weight:500}.att .dl{border-left:1px solid #e4e9f2;padding:5px 8px}
  .backdrop{position:fixed;inset:0;background:#151c2d55;z-index:60;display:grid;place-items:start center;padding:8vh 16px}.sheet{background:#fff;border-radius:14px;padding:18px;width:min(520px,100%);display:grid;gap:9px}.sheet h3{margin:0}
  input,textarea{border:1px solid #d9dfeb;border-radius:7px;padding:6px 8px;font:inherit}.sheet label{display:grid;gap:4px;font-weight:700}.rowl{display:flex!important;gap:6px;align-items:center;font-weight:600;color:#53607a}.end{display:flex;gap:8px;justify-content:flex-end}.primary{background:#e95f63;border-color:#e95f63;color:#fff}.send{background:#3157de;border-color:#3157de;color:#fff}
  @media(max-width:900px){.wrap,.wrap.reading{grid-template-columns:1fr;height:auto}.wrap.reading .list,.wrap.reading .boxes{display:none}}
</style>
