<script lang="ts">
  import { connectReports, reportWriter } from './report-folder';
  import { inSellerBlock } from '$lib/receipt-property';
  import { cleanSummary, filteredTotal, receiptInfo, propertySuggestions, quickFilters, emptyReview, type Quick } from './receipts';
  import { onMount, untrack, tick } from 'svelte';
  import { beforeNavigate, afterNavigate, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import AppShell from '$lib/components/AppShell.svelte';
  import MailRowIcon from '$lib/components/MailRowIcon.svelte';
  import SharedRelatedPanel from '$lib/components/SharedRelatedPanel.svelte';
  import { asanaApi } from '$lib/asana-client';
  import { EMAIL_IMG_CSS, linkify } from '$lib/email-html';
  import { SHARED_GROUPS, firstRed, hidesAtZero, needsYou, mailboxParser, groupIn, guessPlaces, isPaymentBox, newCommunity, PLAIN_PROFILE, profilesOf, SHOP_DEFAULT, SHOP_STATUSES, sortBoxes, statusTags, type MailboxView, tagKey as tagNameKey } from '$lib/shared-groups';
  import { communitiesNamed, ruleOf } from '$lib/community-accounts';
  import type { PageData } from './$types';
  const canCorrect = $derived(Boolean(page.data.shell?.user?.owner));
  let { data }: { data: PageData } = $props();

  // Every email carries its own mailbox, so one list can hold one mailbox or all of them. `id` is unique across
  // mailboxes (account|address|Zoho id); `mid` is Zoho's own id, used in calls.
  type Ref = { accountId: string; address: string };
  /** `red`: read emails with a red status; the list's number is unread + red (needsYou). */
  type Box = { address: string; name: string; total: number; unread: number; red?: number };
  type Purchase = { order?: string; vendor: string; total: string; po: string; propertyAddress: string; outcome?: 'parsed' | 'missing' | 'failed' | 'skipped'; bill?: { customer: string; account: string; due: string; billed: string; accounts?: { number: string; amount: string }[] } };
  /** Only what needs attention: a finished read shows nothing. */
  const readState = (m: Msg) => m.purchase?.outcome === 'failed' ? 'Reading failed' : !m.purchase && m.supportedReceipt ? 'Not read yet' : '';
  type Raw = { manualTotal?: string; id: string; subject: string; from: string; to: string; summary: string; at: number; unread: boolean; attachments: boolean; tags: string[]; assignees: string[]; threadCount: number; supportedReceipt?: boolean; purchase?: Purchase };
  type Msg = Raw & Ref & { mid: string; box: string };
  const bk = (r: Ref) => `${r.accountId}|${r.address}`;
  const call = (m: Msg) => ({ accountId: m.accountId, address: m.address, id: m.mid });

  let accounts = $state<{ accountId: string; email: string; boxes: Box[]; error: string }[]>([]), loadingBoxes = $state(true);
  // One mailbox (sel), or with sel = null every mailbox of one side of the business (group).
  let sel = $state<(Ref & { name: string }) | null>(null), group = $state<string>(SHARED_GROUPS[0].id);
  function groupName(id: string) {
    const entry = SHARED_GROUPS.find((g) => g.id === id);
    return entry?.id === 'nanda' ? entry.nav : entry?.name || 'Shared mailboxes';
  }
  const scopeKey = () => (sel ? bk(sel) : `*${group}`);
  let msgs = $state<Msg[]>([]), next = $state<{ at: number; id: string } | null>(null), loading = $state(false), notice = $state('');
  let open = $state<Msg | null>(null), body = $state<{ html: string; text: string; note: string } | null>(null);
  let asanaFor = $state<{ name: string; notes: string; day: string } | null>(null);
  let compose = $state<(Ref & { name: string; mine: string; residential?: boolean; to: string; subject: string; text: string; from: string }) | null>(null), findOpen = $state(false), findTerm = $state(''), moreOpen = $state(false);
  let q = $state(''), searchInfo = $state(''), showFilters = $state(false);
  const NO_FILTER = { sender: '', from: '', to: '', attachments: false, junk: false };
  const SHOP_VENDORS = [{ label: "Lowe's", sender: 'lowes' }, { label: 'HD', sender: 'homedepot' }, { label: 'F&D', sender: 'flooranddecor' }];
  let filter = $state({ ...NO_FILTER });
  const hasFilter = $derived(Boolean(filter.sender.trim() || filter.from || filter.to || filter.attachments || filter.junk));
  const selectedYear = $derived(filter.from.endsWith('-01-01') && filter.to === filter.from.slice(0, 4) + '-12-31' ? filter.from.slice(0, 4) : '');
  function searchMail(year = '') {
    if (/^(19|20)\d{2}$/.test(q.trim())) {
      year = q.trim();
      q = '';
    }
    if (year) {
      filter.from = year + '-01-01';
      filter.to = year + '-12-31';
      tab = 'all';
      defaulted = false;
      picked = [];
    }
    closeOpen();
    void loadList();
  }

  const api = async (op: string, payload: Record<string, unknown> = {}) => {
    const res = await fetch('/emails/shared/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...payload }) }).catch(() => null);
    const b = res ? await res.json().catch(() => ({})) : { error: 'Could not reach AadOS.' };
    if (op === 'trash' && b.canHideCached) throw new CachedTrashError(b.error);
    if (!res?.ok || b.error) throw new Error(b.error || `HTTP ${res?.status}`);
    return b;
  };
  const when = (ms: number) => ms ? new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '';
  const esc = (t: string) => t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
  const doc = (b: { html: string; text: string }) => { const raw = linkify(b.html || `<pre style="white-space:pre-wrap;font:inherit">${esc(b.text)}</pre>`); const marked = findTerm.trim().length > 1 ? raw.replace(/(^|>)([^<]+)/g, (_m, a, t) => a + t.replace(new RegExp(findTerm.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (x: string) => `<mark>${x}</mark>`)) : raw; return `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:"><base target="_blank"><style>body{font:14px/1.5 system-ui,sans-serif;margin:16px;color:#29344c;word-break:break-word}${EMAIL_IMG_CSS}mark{background:#ffe066}</style>${marked}`; };
  // Other recipients (the mailbox itself is already shown).
  const toLabel = (m: Msg) => { const l = [...new Set((m.to.match(/[\w.+'-]+@[\w.-]+\.[a-z]{2,}/gi) || []).map((x) => x.toLowerCase()))].filter((x) => x !== m.address); return l.length ? `To ${l[0]}${l.length > 1 ? ` +${l.length - 1}` : ''}` : ''; };

  // Mailboxes, each once (two Zoho accounts can share one).
  const groupOf = (name: string) => groupIn(data.layout, name);
  const allBoxes = $derived.by(() => { const seen = new Set<string>(); return accounts.flatMap((a) => a.boxes.map((b) => ({ accountId: a.accountId, ...b }))).filter((b) => !seen.has(b.address) && seen.add(b.address)); });
  // Sidebar: this side's All, then its mailboxes (unread first); mailboxes in neither side under Other. The other side
  // has its own menu entry.
  const sides = $derived([...SHARED_GROUPS.filter((g) => g.id === (sel ? groupOf(sel.name) || group : group)).map((g) => ({ id: g.id as string, name: g.name as string })), { id: '', name: 'Other' }].map((g) => ({ ...g, boxes: sortBoxes(data.layout, allBoxes.filter((b) => groupOf(b.name) === g.id)) })).filter((g) => g.id || g.boxes.length));
  const inScope = (r: Ref & { box?: string }) => (sel ? bk(r) === bk(sel) : groupOf(r.box ?? allBoxes.find((b) => bk(b) === bk(r))?.name ?? '') === group);
  let listPane = $state<HTMLElement>();
  let toolsHeight = $state(0);
  let focusId = $state(''), viewReady = $state(false);
  const storageKey = (key: string) => JSON.stringify(['shared-v1',page.data.shell?.user?.name, key]);
  function readLocal<T>(key: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem(storageKey(key)) || 'null') ?? fallback; }
    catch { return fallback; }
  }
  function storeLocal(key: string, value: unknown) {
    try { localStorage.setItem(storageKey(key),JSON.stringify(value)); }
    catch { notice = 'Browser storage unavailable.'; }
  }
  function viewState() {
    return { tab, q, filter, fWho, fTag, fPlace, dateFilter, subjectFilter, senderFilter, pageSize, review };
  }
  type View = ReturnType<typeof viewState>;
  let saved = $state<{ name:string; view:View }[]>([]);
  function restore(v: View) {
    tab = v.tab; q = v.q; filter = {...v.filter}; fWho = shop ? '' : v.fWho; fTag = v.fTag; fPlace = v.fPlace ?? '';
    // Views saved before the tag filter was separate kept either one in fTag.
    if (v.fPlace === undefined && fTag && fTag !== unsetKey && !(sel && statusKeysFor(sel.name).includes(fTag))) { fPlace = fTag; fTag = ''; }
    dateFilter = v.dateFilter; subjectFilter = v.subjectFilter; senderFilter = v.senderFilter ?? ''; pageSize = v.pageSize;
    review = {...emptyReview(),...v.review,flags:[...v.review.flags]};
    defaulted = false;
  }
  function saveView() {
    const name = prompt('Save filters as')?.trim();
    if (!name) return;
    saved = [...saved.filter(v => v.name !== name),{ name, view:$state.snapshot(viewState()) }];
    storeLocal('views:'+scopeKey(),saved);
  }
  function remember() {
    if (!viewReady || loading) return;
    // All mail opened by itself because nothing was unread: come back to Unread once there is some.
    const auto = defaulted && !fTag;
    storeLocal('position:'+scopeKey(),{view:{...viewState(),tab:auto ? 'unread' : tab},top:auto ? 0 : listPane?.scrollTop || 0,cursors:auto ? [] : cursors,unreadPage,expanded});
    storeLocal('last:'+(sel && groupOf(sel.name) || group),sel ? bk(sel) : '');
  }
  type Position = {view:View; top:number; cursors:Cursor[]; unreadPage:number; expanded:string[]};
  beforeNavigate(({cancel}) => {
    if (trashQueue.length) {
      if (!confirm('Cancel pending moves to Trash and leave?')) { cancel(); return; }
      for (const job of trashQueue) cancelTrash(job);
    }
    remember();
  });
  function keyAction(e: KeyboardEvent) {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || compose || asanaFor || filesDialog?.open || suggestionDialog?.open || correctionDialog?.open) return;
    if (e.key === 'Escape') {
      if (menu) menu = '';
      else if (preview) preview = null;
      else if (findOpen) findOpen = false;
      else if (moreOpen) moreOpen = false;
      else if (open) closeOpen();
      else showFilters = false;
      return;
    }
    if (busy || loading || menu || (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],dialog'))) return;
    const k = e.key.toLowerCase();
    if (!['j','k','x','p','t','v'].includes(k) || e.repeat && !['j','k'].includes(k)) return;
    const i = visibleMsgs.findIndex(m => m.id === (open?.id || focusId));
    if (k === 'j' || k === 'k') {
      // The open email may have left the list (a status set in No Status): go on from where it was.
      const row = i < 0 && open ? (k === 'j' ? nextMessage(open) : visibleMsgs.filter(m => m.at > open!.at).at(-1)) : visibleMsgs[i < 0 ? 0 : i + (k === 'j' ? 1 : -1)];
      if (!row) return;
      focusId = row.id;
      if (open) void show(row);
      void tick().then(() => listPane?.querySelector('li.focused')?.scrollIntoView({block:'nearest'}));
      return;
    }
    const m = open || visibleMsgs[i];
    if (!m) return;
    if (k === 'x') picked = picked.includes(m.id) ? picked.filter(id => id !== m.id) : [...picked,m.id];
    if (k === 'p' && m.attachments) void previewFiles(m);
    if (k === 't') toggleMenu(open ? 'tag' : 'row:'+m.id,[m]);
    if (k === 'v' && shop) void verify(m,e.shiftKey);
  }
  function lastBox(g: string) {
    const last = readLocal('last:'+g,'');
    return allBoxes.find(x => bk(x) === last && groupOf(x.name) === g);
  }
  async function loadBoxes() {
    const first = loadingBoxes;
    try { accounts = (await api('boxes')).accounts; } catch (e) { notice = (e as Error).message; } finally { loadingBoxes = false; }
    if (first) {
      const g = SHARED_GROUPS.some(x => x.id === data.group) ? data.group : group;
      const want = data.box
        ? allBoxes.find(x => x.address === data.box && (!data.account || x.accountId === data.account))
        : lastBox(g);
      await choose(want ?? null,g);
    }
  }
  async function choose(b: (Ref & { name: string }) | null, g = group) {
    remember();
    viewReady = false; review = emptyReview(); expanded = []; focusId = ''; lastTags = [];
    dateFilter = subjectFilter = senderFilter = '';
    sel = b && { accountId: b.accountId, address: b.address, name: b.name }; if (!b) group = g;
    q = ''; searchInfo = ''; filter = { ...NO_FILTER }; open = null; body = null; moreOpen = false; fWho = ''; fTag = ''; fPlace = ''; picked = []; menu = ''; next = null; cursors = []; unreadPage = 0;
    if (defaulted) { tab = 'unread'; defaulted = false; }
    unlabeled = null; if (!profile.views.includes(tab)) tab = 'unread';
    if (!unreadKnown[scopeKey()] && !(sel && unreadKnown[`*${groupOf(sel.name)}`])) tab = 'unread'; // the tab counts need this list
    const opens = profile.opensOn;
    // Shop always starts with the full unverified queue, including read mail.
    // Only restore its page size. Saved views remain available by explicit selection.
    const previous = readLocal<Position|null>('position:'+scopeKey(),null);
    // A mailbox with No Status always starts on its first view with mail (openView).
    const pos = opens || hasNoStatusView() ? null : previous;
    if (!pos) pageSize = previous?.view.pageSize ?? '50';
    if (opens) { tab = 'all'; fTag = tileKey(opens); defaulted = true; }
    else if (!pos) tab = openView();
    saved = readLocal('views:'+scopeKey(),[]);
    recent = readLocal('recent',[]);
    if (pos) restore(pos.view);
    // Nothing unread: there is no Unread view to open.
    if (!history(tab) && !boxUnread) { tab = openView(); defaulted = true; }
    // Opening on All mail: the first red status (UNPAID) is selected.
    if (!opens && tab === 'all' && (!pos || defaulted)) fTag = firstRed(profile);
    msgs = history(tab) ? [] : unreadList.filter((m) => inScope(m) && m.unread);
    const u = new URL(page.url);
    for (const k of ['account', 'box', 'group']) u.searchParams.delete(k);
    // The side stays in the address (the menu marks it), also with one mailbox open.
    if (sel) { u.searchParams.set('account', sel.accountId); u.searchParams.set('box', sel.address); }
    u.searchParams.set('group', (sel && groupOf(sel.name)) || group);
    if (u.search !== page.url.search) replaceState(u, {});
    const key = scopeKey();
    await loadList(pos?.cursors || []);
    if (scopeKey() !== key) return;
    unreadPage = pos?.unreadPage || 0;
    expanded = pos?.expanded || [];
    await tick();
    if (listPane) listPane.scrollTop = pos?.top || 0;
    viewReady = true;
  }
  // Explicit mailbox URLs take priority. The group heading still opens all mailboxes.
  afterNavigate(({ to }) => {
    if (loadingBoxes || !to || to.url.searchParams.get('box')) return;
    const g = SHARED_GROUPS.find(x => x.id === to.url.searchParams.get('group'))?.id ?? SHARED_GROUPS[0].id;
    void choose(lastBox(g) ?? null,g);
  });

  // Tabs: unread by age, non-overlapping, same windows as Emails (from the AadOS day start).
  type Tab = MailboxView;
  // All mail and No Status page through the stored history (read and unread); the other tabs are the unread list.
  const history = (t: Tab) => t === 'all' || t === 'nolabel';
  let unlabeled = $state<number | null>(null); // invoice mailbox: emails with no invoice-status tag
  const hasNoStatusView = () => profile.views.includes('nolabel');
  /** The first view, in the mailbox's order, that may have mail: Unread or an age view with unread mail, No Status unless
   *  known to be empty (an unknown count is tried; at 0 the next view opens), All mail. */
  const openView = (): Tab => profile.views.find((t) => t === 'all' || (t === 'nolabel' ? unlabeled !== 0 : unreadCount > 0 && (t === 'unread' || tabCounts[t] > 0))) ?? 'all';
  const DAY = 86_400_000;
  const TABS: [Tab, string, string][] = [['nolabel', 'No Status', 'Read and unread emails with no invoice status'], ['unread', 'Unread', 'Every unread email'], ['today', 'Today', 'Unread received today'], ['week', 'Last week', 'Unread received yesterday through 7 days ago'], ['month', 'Last month', 'Unread received 8–30 days ago'], ['older', 'Month before', 'Unread received 31–60 days ago'], ['all', 'All mail', 'Read and unread']];
  let tab = $state<Tab>('unread'), dayStart = $state(new Date().setHours(0, 0, 0, 0));
  let unreadList = $state<Msg[]>([]), unreadKnown: Record<string, boolean> = {};
  const inAge = (m: Msg, t: Tab = tab) => { const d = dayStart; return t === 'today' ? m.at >= d : t === 'week' ? m.at >= d - 7 * DAY && m.at < d : t === 'month' ? m.at >= d - 30 * DAY && m.at < d - 7 * DAY : t === 'older' ? m.at >= d - 60 * DAY && m.at < d - 30 * DAY : true; };
  const tabCounts = $derived.by(() => { const n: Record<string, number> = { unread: 0, today: 0, week: 0, month: 0, older: 0 }; for (const m of unreadList) if (m.unread && inScope(m)) for (const t of Object.keys(n)) if (inAge(m, t as Tab)) n[t]++; return n; });
  // The mailbox list's count covers unread mail that arrived while only the history is loaded.
  const boxUnread = $derived(allBoxes.reduce((n, b) => n + (inScope({ ...b, box: b.name }) ? b.unread : 0), 0));
  const unreadCount = $derived(Math.max(tabCounts.unread, boxUnread));
  let defaulted = false; // the All mail tab was opened by choose(), not by a click: the next mailbox starts on Unread again
  // Which views and statuses the open mailbox has: its profile in lib/shared-groups.ts, with the owner's statuses.
  const profileOf = $derived(profilesOf(data.statuses, data.views));
  const profile = $derived(sel ? profileOf(sel.name) : PLAIN_PROFILE);
  // Age tabs hide when empty, or when they hold every unread email (Unread already shows them).
  // In the mailbox's own order (Settings → Email views).
  // A view with "Hide at 0" unticked (Settings → Email views) always shows.
  const tabs = $derived(profile.views.flatMap((v) => TABS.filter(([t]) => t === v)).filter(([t]) => (t === tab || !hidesAtZero(profile, t) || t === 'all' || (t === 'nolabel' ? (unlabeled ?? 0) > 0 : t === 'unread' ? unreadCount > 0 : tabCounts[t] > 0 && tabCounts[t] !== tabCounts.unread))));
  // In an invoice mailbox a tab shows everything in it: the status tile is cleared (UNPAID is on by default there). Shop keeps its status.
  // Keep the computed tile distinct from a real tag with the same display name.
  const unsetKey = '\u0000shop-default';
  const tileKey = (key: string) => key === profile.computed ? unsetKey : key;
  function setTab(t: Tab) { unreadPage = 0; const unfilter = Boolean(profile.viewClearsStatus) && statusTags(profile).includes(fTag), reload = (t !== tab || unfilter) && (history(t) || history(tab)); if (unfilter) fTag = ''; defaulted = false; tab = t; picked = []; if (reload) { if (!history(t) && !searchInfo) msgs = unreadList.filter((m) => inScope(m) && m.unread); void loadList(); } }

  // Tags and members per mailbox. Tags with the same name in different mailboxes count and filter as one.
  type Tag = { id: string; name: string; color: string };
  type Member = { id: string; name: string; email: string };
  let meta = $state<Record<string, { tags: Tag[]; members: Member[]; people: Record<string, string> }>>({});
  const people = $derived(Object.assign({}, ...Object.values(meta).map((x) => x.people)) as Record<string, string>);
  const norm = tagNameKey;
  const tagById = $derived(new Map(Object.values(meta).flatMap((x) => x.tags).map((t) => [t.id, t])));

  // Dashboard tiles: tags first, then members with Unassigned last. Unread tabs count the list here (it is complete); All
  // mail is counted and filtered by the server over the whole stored history.
  type Tally = { tag: Record<string, number>; who: Record<string, number>; none: number; rest: number; unset?: number; scoped?: Record<string, number> };
  let allTally = $state<Tally | null>(null), loaded = $state(false), status = $state('');
  let fWho = $state(''), fTag = $state(''); // fWho: member id, '?' = assigned to someone not listed, 'none' = unassigned
  let fPlace = $state(''); // Zoho tag list: narrows the status (fTag), never replaces it
  function setPlace(key: string) { resetSelection(); fPlace = key; if (key && shop && filter.junk) filter.junk = false; if (history(tab)) void loadList(); }
  function setFilter(who: string, tag: string) { resetSelection(); fWho = who; fTag = tag; if (history(tab)) void loadList(); }
  /** Status tile: click to filter, again to clear. No Status emails carry none, so from there it opens All mail. */
  function pickStatus(key: string) { if (shop && filter.junk) filter.junk = false; const tag = fTag === key ? '' : key; if (tag && tab === 'nolabel') tab = 'all'; setFilter(fWho, tag); }
  const scopeMeta = $derived(Object.entries(meta).filter(([k]) => (sel ? k === bk(sel) : groupOf(allBoxes.find((b) => bk(b) === k)?.name ?? '') === group)).map(([, v]) => v));
  const members = $derived([...new Map(scopeMeta.flatMap((x) => x.members).map((x) => [x.email, x])).values()].sort((a, b) => a.name.localeCompare(b.name)));
  const memberIds = $derived(new Set(members.map((x) => x.id || x.email)));
  const mailboxTag = (m: Msg, id: string) => meta[bk(m)]?.tags.find(t => t.id === id);
  const tagKeys = (m: Msg) => new Set(m.tags.map((t) => mailboxTag(m, t)).filter((t): t is Tag => Boolean(t)).map((t) => norm(t.name)));
  /** A computed status (Shop's UNVERIFIED) means none of the mailbox's status tags is present. */
  const hasStatus = (m: Msg, key: string) => { const keys = tagKeys(m), p = profileOf(m.box); return key === p.computed ? !statusTags(p).some((k) => keys.has(k)) : keys.has(key); };
  /** Carries one of its mailbox's statuses: no longer a No Status email. */
  const anyStatus = (m: Msg) => { const keys = tagKeys(m); return statusTags(profileOf(m.box)).some((k) => keys.has(k)); };
  const other = (m: Msg) => m.assignees.length > 0 && !m.assignees.some((a) => memberIds.has(a));
  const matches = (m: Msg) => (!fWho || (fWho === 'none' ? !m.assignees.length : fWho === '?' ? other(m) : m.assignees.includes(fWho))) && (!fTag || (fTag === unsetKey ? hasStatus(m, profile.computed ?? '') : tagKeys(m).has(fTag))) && (!fPlace || tagKeys(m).has(fPlace));
  // Unread views: an email read here stays until 5 s after you move off it.
  let held = $state<Record<string, number>>({});
  const stays = (m: Msg) => history(tab) || m.unread || held[m.id] !== undefined || open?.id === m.id;
  let pageSize = $state('50');
  type Cursor = { at: number; id: string };
  let cursors = $state<Cursor[]>([]);
  let unreadPage = $state(0);
  let dateFilter = $state('');
  let senderFilter = $state('');
  const senderNeedle = $derived(senderFilter.trim().toLowerCase());
  let subjectFilter = $state('');
  function resetSelection() {
    unreadPage = 0; picked = []; menu = ''; focusId = '';
    if (listPane) listPane.scrollTop = 0;
  }
  const dateNeedle = $derived(dateFilter.trim().toLowerCase());
  const subjectNeedle = $derived(subjectFilter.trim().toLowerCase());
  const baseMsgs = $derived(msgs.filter((m) => !queuedIds.includes(m.id) && stays(m) && inAge(m) && matches(m) && (tab !== 'nolabel' || !anyStatus(m))
    && (!dateNeedle || when(m.at).toLowerCase().includes(dateNeedle))
    && (!senderNeedle || [m.from, m.to || m.address].some(value => value.toLowerCase().includes(senderNeedle)))
    && (!subjectNeedle || m.subject.toLowerCase().includes(subjectNeedle))));
  let review = $state(emptyReview());
  let expanded = $state<string[]>([]);
  // The server keys ungrouped corrections by Zoho message id, not the composite UI id.
  const rowInfo = (m: Msg) => receiptInfo({...m,id:m.mid});
  const info = $derived(new Map(msgs.map(m => [m.id, rowInfo(m)])));
  const sellerAddresses = $state<Record<string,string>>({});
  function detailsOf(m: Msg) {
    const d = info.get(m.id) ?? rowInfo(m);
    return d.property && !d.po && sellerAddresses[m.id] === d.property
      ? {...d, property:'', uncertain:true, fingerprint:d.key ? d.fingerprint : ''} : d;
  }
  const duplicateIds = $derived.by(() => {
    const seen = new Map<string,string>(), ids = new Set<string>();
    for (const m of msgs) {
      const { fingerprint } = detailsOf(m);
      if (!fingerprint || queuedIds.includes(m.id)) continue;
      const other = seen.get(fingerprint);
      if (other) { ids.add(other); ids.add(m.id); }
      seen.set(fingerprint, m.id);
    }
    return ids;
  });
  let pdf = $state<Record<string, boolean>>({}), pdfProgress = $state('');
  $effect(() => {
    if (!review.flags.includes('pdf') || loading) { pdfProgress = ''; return; }
    const controller = new AbortController();
    const targets = msgs.filter(m => m.attachments && untrack(() => pdf[m.id] === undefined));
    async function scan() {
      let failed = 0;
      for (let i = 0; i < targets.length && !controller.signal.aborted; i += 2) {
        pdfProgress = `Checking PDFs ${i}/${targets.length}`;
        await Promise.all(targets.slice(i,i+2).map(async m => {
          try {
            const response = await fetch('/emails/shared/attachment?' + new URLSearchParams(call(m)), { signal: controller.signal });
            if (!response.ok) throw new Error();
            const result = await response.json();
            if (result.note && !result.attachments?.length) throw new Error();
            pdf[m.id] = result.attachments.some((a: Att) => kindOf(a) === 'pdf');
          } catch { failed++; }
        }));
      }
      if (!controller.signal.aborted) pdfProgress = failed ? `${failed} PDF checks failed` : '';
    }
    void scan();
    return () => controller.abort();
  });
  let quickMenu = $state<HTMLDetailsElement>(), moreMenu = $state<HTMLDetailsElement>();
  const quickKeys = Object.keys(quickFilters) as Quick[];
  function qualifies(m: Msg, flag: Quick) {
    const d = detailsOf(m);
    switch (flag) {
      case 'untagged': return !m.tags.length;
      case 'property': return !d.property;
      case 'total': return d.receipt && !d.total;
      case 'duplicate': return duplicateIds.has(m.id);
      case 'receipt': return d.receipt;
      case 'pdf': return pdf[m.id] === true;
    }
  }
  function chooseFlag(key: Quick) {
    review.flags = review.flags.includes(key) ? review.flags.filter(x => x !== key) : [...review.flags,key];
    resetSelection();
  }
  const activeReview = $derived(Boolean(review.flags.length || review.query || review.min || review.max));
  const receiptQuery = $derived(review.query.trim().toLowerCase());
  const matchingMsgs = $derived.by(() => {
    if (!shop) return receiptQuery ? baseMsgs.filter(m => detailsOf(m).property.toLowerCase().includes(receiptQuery)) : baseMsgs;
    const rows = baseMsgs.filter(m => {
      const d = detailsOf(m);
      return review.flags.every(k => qualifies(m,k)) &&
        (!receiptQuery || [d.property,d.po,d.number].some(v => v.toLowerCase().includes(receiptQuery))) &&
        (!review.min || d.amount >= Number(review.min)) && (!review.max || d.amount <= Number(review.max));
    });
    return rows.sort((a,b) => {
      const x = detailsOf(a), y = detailsOf(b);
      if (review.sort === 'amount' && (!Number.isFinite(x.amount) || !Number.isFinite(y.amount)))
        return Number.isFinite(y.amount) ? 1 : Number.isFinite(x.amount) ? -1 : b.at - a.at;
      const diff = review.sort === 'amount' ? x.amount - y.amount : review.sort === 'vendor' ? x.vendor.localeCompare(y.vendor) :
        review.sort === 'property' ? x.property.localeCompare(y.property, 'en', { numeric:true }) : a.at - b.at;
      return (review.ascending ? diff : -diff) || b.at - a.at;
    });
  });
  function clearFilters(allStatus = false) {
    review = emptyReview(); q = dateFilter = subjectFilter = senderFilter = '';
    if (allStatus) { tab = 'all'; defaulted = false; review.grouped = false; expanded = []; }
    filter = {...NO_FILTER}; closeOpen(); resetSelection();
    fWho = fTag = fPlace = ''; void loadList();
  }
  const sizeLimit = $derived(Number(pageSize) || Infinity);
  const pageIndex = $derived(history(tab) ? cursors.length : Math.min(unreadPage, Math.max(0, Math.ceil(matchingMsgs.length / sizeLimit) - 1)));
  let correctionDialog: HTMLDialogElement | undefined;
  let editing = $state<Msg | null>(null), amountDraft = $state(''), correctionError = $state('');
  let latestReport = $state(''), reportNote = $state(''), needsFolder = $state(false);
  let syncingReports = $state(false);
  function editTotal(m: Msg) {
    editing = m;
    correctionError = '';
    const amount = detailsOf(m).amount;
    amountDraft = Number.isFinite(amount) ? amount.toFixed(2) : '';
    correctionDialog?.showModal();
    void tick().then(() => {
      const input = correctionDialog?.querySelector('input');
      input?.focus(); input?.select();
    });
  }
  type Report = { report_id: string; report: string };
  async function downloadReport() {
    if (!sel || !latestReport) return;
    try {
      const {item} = await api('getReport',{...sel,reportId:latestReport}) as {item:Report|null};
      if (!item) throw new Error('Report unavailable.');
      const url = URL.createObjectURL(new Blob([item.report],{type:'application/json'}));
      const link = document.createElement('a');
      link.href = url; link.download = 'receipt-' + item.report_id + '.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
    } catch (e) { notice = (e as Error).message; }
  }
  let exportChain = Promise.resolve();
  function syncReports(box: Ref) {
    const key = bk(box);
    exportChain = exportChain.then(async () => {
      if (scopeKey() !== key) return;
      syncingReports = true;
      try {
        let writer: Awaited<ReturnType<typeof reportWriter>> | undefined;
        let saved = 0;
        while (scopeKey() === key) {
          const {item} = await api('nextReport',box) as {item:Report|null};
          if (scopeKey() !== key || !item) break;
          if (!latestReport) latestReport = item.report_id;
          writer ??= await reportWriter();
          if (!writer) {
            needsFolder = true;
            reportNote = 'Report queued';
            return;
          }
          await writer(item.report_id,item.report);
          await api('reportWritten',{...box,reportId:item.report_id});
          saved++;
        }
        if (saved && scopeKey() === key) {
          reportNote = 'Saved to parser-reports';
          needsFolder = false;
        }
      } catch {
        if (scopeKey() === key) {
          needsFolder = true;
          reportNote = 'Local export pending';
        }
      } finally { syncingReports = false; }
    });
    return exportChain;
  }
  async function linkFolder() {
    if (!sel) return;
    const box = sel;
    try {
      await connectReports();
      needsFolder = false;
      reportNote = 'Folder connected';
      await syncReports(box);
    } catch (e) { if ((e as Error).name !== 'AbortError') notice = (e as Error).message; }
  }
  $effect(() => {
    if (!shop || !sel || !canCorrect) return;
    const box = {accountId:sel.accountId,address:sel.address};
    untrack(() => {
      latestReport = ''; reportNote = ''; needsFolder = false;
      void syncReports(box);
    });
  });
  async function correctTotal() {
    const m = editing;
    if (!m || busy) return;
    const amount = amountDraft.trim().replace(/^\$\s*/,'');
    if (!/^(?:\d{1,9}|\d{1,3}(?:,\d{3}){1,2})(?:\.\d{1,2})?$/.test(amount)) {
      correctionError = 'Use dollars and up to two decimal places.';
      return;
    }
    const key = detailsOf(m).correctionKey;
    busy = true; correctionError = '';
    try {
      const result = await api('correctTotal',{...call(m),key,amount:amount.replace(/,/g,'')});
      for (const row of new Set([...msgs,...unreadList,m,...(open ? [open] : [])])) {
        if (rowInfo(row).correctionKey === key) row.manualTotal = result.total;
      }
      correctionDialog?.close();
      latestReport = result.reportId;
      reportNote = 'Report saved';
      if (result.missing) notice = result.missing + ' of ' + result.count + ' email bodies unavailable. Report includes their summaries.';
      void syncReports({accountId:m.accountId,address:m.address});
    } catch (e) { correctionError = (e as Error).message; }
    finally { busy = false; }
  }
  const subtotal = $derived(filteredTotal(matchingMsgs.map(detailsOf)));
  const pageMsgs = $derived(history(tab) || pageSize === 'all' ? matchingMsgs : matchingMsgs.slice(pageIndex * sizeLimit, (pageIndex + 1) * sizeLimit));
  // Group only rows the current filters and page expose. Hidden children are never selected implicitly.
  const orders = $derived.by(() => {
    const out = new Map<string,Msg[]>();
    if (shop && review.grouped) for (const m of pageMsgs) {
      const { key } = detailsOf(m);
      if (!key) continue;
      if (!out.has(key)) out.set(key, []);
      out.get(key)!.push(m);
    }
    for (const group of out.values()) group.sort((a,b) => Number(detailsOf(b).receipt) - Number(detailsOf(a).receipt));
    return out;
  });
  const visibleMsgs = $derived.by(() => {
    const seen = new Set<string>(), out: Msg[] = [];
    for (const m of pageMsgs) {
      const key = detailsOf(m).key, batch = orders.get(key);
      if (!batch) out.push(m);
      else if (!seen.has(key)) {
        seen.add(key);
        if (expanded.includes(key)) out.push(...batch);
        else out.push(batch[0]);
      }
    }
    return out;
  });
  // Last unread email handled: Unread hides and All mail opens, once nothing from it is open or still held in the list.
  $effect(() => {
    if (history(tab) || !hidesAtZero(profile, tab) || !loaded || loading || loadingBoxes || unreadCount || open || menu || busy || searchInfo || hasFilter || matchingMsgs.length) return;
    untrack(openNext);
  });
  // Every email has a status: No Status hides and the next view with mail opens.
  $effect(() => {
    if (tab !== 'nolabel' || !hidesAtZero(profile, tab) || unlabeled !== 0 || !loaded || loading || loadingBoxes || open || menu || busy || searchInfo || hasFilter) return;
    untrack(openNext);
  });
  /** The next view with mail; on All mail with the first red status selected. */
  function openNext() { setTab(openView()); defaulted = true; const red = tab === 'all' ? firstRed(profile) : ''; if (red && !fTag) setFilter(fWho, red); }
  const hasNextPage = $derived(history(tab) ? Boolean(next) : (pageIndex + 1) * sizeLimit < matchingMsgs.length);
  function changePage(direction: -1 | 1) {
    if (loading || (direction === 1 ? !hasNextPage : !pageIndex)) return;
    closeOpen();
    if (listPane) listPane.scrollTop = 0;
    picked = [];
    if (!history(tab)) unreadPage = pageIndex + direction;
    else if (direction === -1) void loadList(cursors.slice(0, -1));
    else if (next) void loadList([...cursors, next]);
  }
  const tally = $derived.by((): Tally => {
    const out: Tally = { who: {}, tag: {}, none: 0, rest: 0 };
    if (history(tab)) {
      if (!allTally) return out;
      for (const [id, n] of Object.entries(allTally.tag)) { const t = tagById.get(id); if (t) out.tag[norm(t.name)] = (out.tag[norm(t.name)] || 0) + n; }
      if (profile.computed) out.tag[unsetKey] = allTally.unset ?? 0;
      return { ...allTally, tag: out.tag };
    }
    for (const m of unreadList) {
      if (!m.unread || !inScope(m) || !inAge(m)) continue;
      if (!m.assignees.length) out.none++; else if (other(m)) out.rest++;
      for (const a of m.assignees) out.who[a] = (out.who[a] || 0) + 1;
      for (const t of tagKeys(m)) out.tag[t] = (out.tag[t] || 0) + 1;
      if (profile.computed && hasStatus(m, profile.computed)) out.tag[unsetKey] = (out.tag[unsetKey] || 0) + 1;
    }
    return out;
  });
  // Counts beside each Zoho tag: only emails with the chosen status.
  const placeCounts = $derived.by(() => {
    const out: Record<string, number> = {};
    if (history(tab)) for (const [id, n] of Object.entries(allTally?.scoped ?? allTally?.tag ?? {})) { const t = tagById.get(id); if (t) out[norm(t.name)] = (out[norm(t.name)] || 0) + n; }
    else for (const m of unreadList) if (m.unread && inScope(m) && inAge(m) && (!fTag || hasStatus(m, fTag === unsetKey ? profile.computed ?? '' : fTag))) for (const t of tagKeys(m)) out[t] = (out[t] || 0) + 1;
    return out;
  });
  const groupTags = (list: Tag[]) => [...new Map(list.map((t) => [norm(t.name), { key: norm(t.name), name: t.name, color: t.color }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const scopeTags = $derived(groupTags(scopeMeta.flatMap((x) => x.tags)));
  const shop = $derived(sel && norm(sel.name) === 'shop');
  const statusesFor = (box: string) => profileOf(box).statuses;
  const statusKeysFor = (box: string) => statusTags(profileOf(box));
  const commonKeys = (list: Msg[]) => {
    const keys = list.length ? statusKeysFor(list[0].box) : [];
    return list.every(m => profileOf(m.box) === profileOf(list[0].box)) ? keys : [];
  };
  // Statuses have their own buttons, so the tag list leaves them out.
  const placeTags = $derived(scopeTags.filter((t) => !statusTags(profile).includes(t.key)));
  function readerStatuses(m: Msg) {
    const statuses = statusesFor(m.box);
    if (mailboxParser(m.box) !== 'insurance') return statuses;
    const coverage = parsedMail[m.id]?.find(([label]) => label === 'Coverage')?.[1];
    // Keep existing tags visible even if the parser disagrees. Uncertain mail allows manual classification.
    return statuses.filter(({ key }) => hasStatus(m, key) ||
      (coverage === 'Renters Insurance' ? !['paid', 'unpaid'].includes(key)
        : coverage === 'Property Insurance' ? key !== 'posted' : true));
  }
  const secondaryTagLabel = 'Zoho tags';
  const initials = (n: string) => n.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const HUES = ['#6a4fe0', '#2f7cf6', '#2a9d5c', '#e8862a', '#d4628c', '#239aa5', '#b5532f', '#5b52e0'];
  const hue = (id: string) => HUES[[...id].reduce((n, c) => n + c.charCodeAt(0), 0) % HUES.length];

  // Reuse the object we already have for an email, so every list shows the same tags and read state.
  function adopt(raw: (Raw & Ref & { box: string })[]): Msg[] {
    const known = new Map([...unreadList, ...msgs, ...(open ? [open] : [])].map((m) => [m.id, m])), out = new Map<string, Msg>();
    for (const r of raw) { const id = `${bk(r)}|${r.id}`, x = known.get(id); if (x) { x.unread = r.unread; x.purchase = r.purchase; x.manualTotal = r.manualTotal; x.supportedReceipt = r.supportedReceipt; if (r.tags) { x.tags = r.tags; x.assignees = r.assignees; } } out.set(id, x ?? { ...r, mid: r.id, id }); }
    return [...out.values()];
  }
  // Bulk: tick emails, then act on them all (one Zoho call per email, four at a time).
  let picked = $state<string[]>([]), busy = $state(false);
  const pickedMsgs = $derived.by(() => { const all = new Map(msgs.map((m) => [m.id, m])); return picked.map((id) => all.get(id)).filter((m): m is Msg => Boolean(m)); });
  const canParse = (m: Msg) => norm(m.box) === 'shop' || isPaymentBox(m.box) || Boolean(m.supportedReceipt); // supportedReceipt: also bills in mailboxes with Parsing Logic
  let parseProgress = $state('');
  async function parseSelected() {
    if (busy || !pickedMsgs.length) return;
    const list = [...pickedMsgs];
    const counts = { parsed: 0, missing: 0, skipped: 0, failed: 0 };
    busy = true;
    menu = '';
    try {
      for (const [i, m] of list.entries()) {
        parseProgress = `Parsing ${i + 1}/${list.length}…`;
        try {
          const { purchase } = await api('parseReceipt', call(m)) as { purchase: Purchase };
          m.purchase = purchase;
          counts[purchase.outcome ?? 'missing']++;
        } catch { counts.failed++; }
      }
      notice = `${counts.parsed} parsed · ${counts.missing} missing details · ${counts.skipped} skipped · ${counts.failed} failed`;
    } finally { busy = false; parseProgress = ''; }
  }
  const allShown = $derived(visibleMsgs.length > 0 && visibleMsgs.every((m) => picked.includes(m.id)));
  // Counts over the whole history (All mail tiles, No Status tab) after tags or assignees changed.
  function refreshTally() {
    if (!history(tab) && unlabeled === null) return;
    const scope = scopeKey();
    void api('feed', { accountId: sel?.accountId || '', address: sel?.address || '', group, tag: fTag === unsetKey ? profile.computed ?? '' : fTag, tagOnly: fTag !== unsetKey, unlabeled: tab === 'nolabel', tallyOnly: true }).then((r) => { if (scope !== scopeKey()) return; if (history(tab)) allTally = r.tally; unlabeled = r.unlabeled ?? null; refill(); }, () => undefined);
  }
  /** Every email on this No Status page got a status: show the ones after them. */
  function refill() {
    if (tab !== 'nolabel' || loading || busy || searchInfo || hasFilter || msgs.some((m) => !anyStatus(m))) return;
    if (next) void loadList(cursors); else if (cursors.length) void loadList();
  }
  /** No Status while an email is open, ticked or paged: drop the ones that got a status elsewhere, leave the rest as it is. */
  async function dropTagged() {
    const scope = scopeKey(), at = cursors, r = await api('feed', feedRequest(at)).catch(() => null);
    if (!r || scope !== scopeKey() || tab !== 'nolabel' || at !== cursors || loading || busy) return;
    const here = new Set(r.messages.map((m: Raw & Ref) => `${bk(m)}|${m.id}`)), last = r.messages.at(-1);
    const gone = msgs.filter((m) => !here.has(m.id) && (!r.next || m.at > last.at)).map((m) => m.id);
    if (gone.length) { msgs = msgs.filter((m) => !gone.includes(m.id)); picked = picked.filter((id) => !gone.includes(id)); }
    if (r.tally) allTally = r.tally;
    unlabeled = r.unlabeled ?? null;
    refill();
  }
  async function each(list: Msg[], fn: (m: Msg) => Promise<unknown>, extra = '') {
    busy = true;
    let failed = 0, why = '';
    for (let i = 0; i < list.length; i += 4) for (const r of await Promise.allSettled(list.slice(i, i + 4).map(fn))) if (r.status === 'rejected') { failed++; why = (r.reason as Error).message; }
    busy = false;
    if (tab === 'nolabel') picked = picked.filter((id) => { const m = msgs.find((x) => x.id === id); return m && !anyStatus(m); }); // they left the list
    refreshTally();
    const done = failed ? `${failed} of ${list.length} failed: ${why}` : list.length > 1 ? `Updated ${list.length} emails.` : '';
    if (done || extra) notice = `${done} ${extra}`.trim();
  }

  // One open menu at a time; `target` = the emails it acts on (the open email, one row, or the ticked ones).
  let menu = $state(''), target = $state<Msg[]>([]), assignEmail = $state(''), newTag = $state('');
  const bulkKeys = $derived(commonKeys(target));
  function toggleMenu(kind: string, list: Msg[]) {
    if (menu === kind) { menu = ''; return; }
    menuRecent = [...recent]; menu = kind; target = list;
    if (!kind.includes('assign')) void freshTags(list); // tag, bulk-tag and each row's own menu
  }
  // The stored tag list can be a few minutes old: opening a tag menu re-reads it, so a tag just made in Zoho is there.
  async function freshTags(list: Msg[]) {
    await Promise.all([...new Map(list.map((m) => [bk(m), m])).values()].map(async (m) => {
      try {
        const { tags } = await api('tagList', { accountId: m.accountId, address: m.address });
        const x = meta[bk(m)], hi = tagList[tagHi]?.key;
        if (!x) return;
        x.tags = tags;
        tagHi = Math.max(0, tagList.findIndex((t) => t.key === hi)); // the highlight stays on the same tag
      } catch { /* keep the stored list */ }
    }));
  }
  const targetMeta = $derived([...new Set(target.map(bk))].map((k) => meta[k]).filter(Boolean));
  const targetMembers = $derived([...new Map(targetMeta.flatMap((x) => x.members).map((x) => [x.email, x])).values()]);
  const targetPeople = $derived([...new Map(targetMeta.flatMap((x) => Object.entries(x.people))).entries()].sort((a, b) => a[1].localeCompare(b[1])));
  const emailOf = (m?: Msg | null) => accounts.find((a) => a.accountId === m?.accountId)?.email || '';

  // Tag menu keyboard: type to filter (spaces ignored), ↑/↓ to move, Space/Enter to tick or untick, Enter on no match
  // creates the tag, Esc closes.
  let tagQuery = $state(''), tagHi = $state(0), tagInput = $state<HTMLInputElement>();
  const squash = (v: string) => v.toLowerCase().replace(/\s+/g, '');
  // Tags already on the emails when the menu opened come first. The order then holds, so ticking never moves a row; a
  // typed search lists plain matches. The highlight starts below them, so a stray Enter does not remove a tag.
  let onTop = $state<string[]>([]);
  const tagList = $derived.by(() => {
    const all = groupTags([...(menu === 'bulk-tag' ? unmade : []), ...targetMeta.flatMap((x) => x.tags)]).filter((t) => squash(t.name).includes(squash(tagQuery)));
    return tagQuery.trim() ? all : [...all.filter((t) => onTop.includes(t.key)), ...all.filter(t => !onTop.includes(t.key)).sort((a,b) =>
      (menuRecent.includes(a.key) ? menuRecent.indexOf(a.key) : 10) - (menuRecent.includes(b.key) ? menuRecent.indexOf(b.key) : 10))];
  });
  const topCount = $derived(tagQuery.trim() ? 0 : tagList.filter((t) => onTop.includes(t.key)).length);
  $effect(() => { if (menu) untrack(() => { tagQuery = ''; newTag = ''; draft = {}; newTags = []; onTop = [...new Set(target.flatMap((m) => [...tagKeys(m)]))]; tagHi = topCount < tagList.length ? topCount : 0; queueMicrotask(() => tagInput?.focus()); }); });
  function tagKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = tagList.length; if (n) tagHi = (tagHi + (e.key === 'ArrowDown' ? 1 : n - 1)) % n; queueMicrotask(() => tagInput?.parentElement?.querySelector('label.hi')?.scrollIntoView({ block: 'nearest' })); return; }
    if (e.key === 'Enter' || (e.key === ' ' && tagList.length)) {
      e.preventDefault();
      const t = tagList[Math.min(tagHi, tagList.length - 1)];
      if (t) pickTag(t.key); else if (tagQuery.trim()) addTag(tagQuery);
    }
  }
  const tagIn = (m: Msg, key: string) => meta[bk(m)]?.tags.find((t) => norm(t.name) === key)?.id || '';
  const tagged = (list: Msg[], key: string) => list.filter((m) => m.tags.includes(tagIn(m, key))).length;
  // Ticks a normal tag. Invoice-status tags are radio-like: adding one removes every other status.
  let recent = $state<string[]>([]), menuRecent = $state<string[]>([]);
  type TagDelta = { m: Msg; added: string[]; removed: string[] };
  let lastTags = $state.raw<TagDelta[]>([]);
  function recordTags(list: Msg[]) {
    const before = list.map(m => ({ m, tags: [...m.tags] }));
    return () => {
      const delta = before.map(({m,tags}) => ({
        m, added: m.tags.filter(id => !tags.includes(id)), removed: tags.filter(id => !m.tags.includes(id))
      })).filter(d => d.added.length || d.removed.length);
      if (!delta.length) return;
      lastTags = delta;
      const used = delta.flatMap(d => d.added.map(id => mailboxTag(d.m,id)?.name)).filter((x): x is string => !!x).map(norm);
      recent = [...new Set([...used,...recent])].slice(0,10);
      storeLocal('recent', recent);
    };
  }
  async function undoTags() {
    if (busy) return;
    const batch = lastTags;
    lastTags = [];
    await each(batch.map(d => d.m), async m => {
      const d = batch.find(x => x.m.id === m.id)!;
      const current = msgs.find(x => x.id === m.id) ?? m;
      for (const [add, tagIds] of [[true,d.removed],[false,d.added]] as const) {
        if (!tagIds.length) continue;
        await api('tag',{...call(m),add,tagIds});
        current.tags = add ? [...new Set([...current.tags,...tagIds])] : current.tags.filter(id => !tagIds.includes(id));
      }
    });
    if (history(tab)) await loadList(cursors);
  }
  async function removeTag(m: Msg,id: string) {
    if (busy) return;
    const done = recordTags([m]);
    await each([m], async row => {
      await api('tag',{...call(row),add:false,tagIds:[id]});
      row.tags = row.tags.filter(t => t !== id);
    });
    done();
  }
  // Tagging one Shop email tags the loaded emails of the same order too. Statuses (Verified, Junk, Old) stay per email.
  function orderMates(m: Msg): Msg[] {
    const key = norm(m.box) === 'shop' ? detailsOf(m).key : '';
    return key ? msgs.filter((x) => x.id !== m.id && !queuedIds.includes(x.id) && detailsOf(x).key === key) : [];
  }
  async function applyTag(list: Msg[], key: string, force = false) {
    const keys = commonKeys(list);
    const add = keys.includes(key) || force || tagged(list, key) < list.filter((m) => tagIn(m, key)).length;
    if (add && list.length === 1 && !statusKeysFor(list[0].box).includes(key)) list = [list[0], ...orderMates(list[0])];
    const done = recordTags(list);
    const can = list.filter((m) => tagIn(m, key)), skipped = list.length - can.length;
    await each(can.filter((m) => m.tags.includes(tagIn(m, key)) !== add), async (m) => {
      const before = m.tags, id = tagIn(m, key);
      m.tags = add ? [...m.tags, id] : m.tags.filter((x) => x !== id);
      try { await api('tag', { ...call(m), tagIds: [id], add }); } catch (e) { m.tags = before; throw e; }
    }, skipped ? `${skipped} skipped: their mailbox doesn't have this tag (add it as a new tag to create it there).` : '');
    if (add && keys.includes(key)) {
      for (const otherKey of keys.filter((x) => x !== key)) {
        const remove = can.filter((m) => { if (!m.tags.includes(tagIn(m, key))) return false; const id = tagIn(m, otherKey); return id && m.tags.includes(id); });
        if (remove.length) await each(remove, async (m) => { const id = tagIn(m, otherKey); await api('tag', { ...call(m), tagIds: [id], add: false }); m.tags = m.tags.filter((x) => x !== id); });
      }
    }
    done();
    // A status change can move a read email in or out of the mailbox's red count.
    if (list.some((m) => statusKeysFor(m.box).includes(key))) void loadBoxes();
  }
  // Invoice mailboxes, email with no property/community tag yet: the guessed one(s). Clicking a guess applies it.
  const guessesFor = (m: Msg) => norm(m.box) === 'shop' ? (detailsOf(m).uncertain ? [] : propertySuggestions(m, meta[bk(m)]?.tags ?? [], m.tags)) : mailGuesses(m);
  /** Communities named anywhere in the email (Parsing Logic), then the guesses from the mailbox's own tags. */
  function mailGuesses(m: Msg): Tag[] {
    const tags = meta[bk(m)]?.tags ?? [], list = ruleOf(m.box, data.communities)?.list ?? [], on = tagKeys(m);
    const named = !tags.length || list.some((c) => on.has(norm(c.tag))) ? [] : communitiesNamed(`${m.subject} ${m.summary} ${m.purchase?.bill?.customer ?? ''}`, list)
      .map((name) => tags.find((t) => norm(t.name) === norm(name)) ?? { id: '', name, color: colorFor(norm(name)) });
    const own = isPaymentBox(m.box) ? invoiceGuesses(m) : [];
    return [...named, ...own.filter((g) => !named.some((x) => norm(x.name) === norm(g.name)))];
  }
  function invoiceGuesses(m: Msg): Tag[] {
    const tags = meta[bk(m)]?.tags;
    if (!tags) return [];
    const name = newCommunity(m, tags); // not in Zoho yet: no id, created when it is applied
    return [...(name ? [{ id: '', name, color: colorFor(norm(name)) }] : []), ...guessPlaces(m, tags.filter((t) => !statusKeysFor(m.box).includes(norm(t.name))))];
  }
  async function applyGuess(m: Msg, t: Tag) {
    if (busy) return;
    if (!t.id) {
      busy = true;
      try { await ensureTag([m], t.name, t.color); } catch (e) { notice = (e as Error).message; return; } finally { busy = false; }
    }
    await applyTag([m], norm(t.name), true);
  }
  const colorFor = (key: string) => scopeTags.find((t) => t.key === key)?.color || ['#d83a3a', '#e8862a', '#2a9d5c', '#2f7cf6', '#6a4fe0', '#d4628c'][scopeTags.length % 6];
  /** Create the tag in each of the emails' mailboxes that lacks it. */
  async function ensureTag(list: Msg[], name: string, color: string) {
    const key = norm(name);
    for (const r of new Map(list.map((m) => [bk(m), m])).values()) {
      const x = meta[bk(r)];
      if (!x) throw new Error('Tags could not be loaded.');
      if (!x.tags.some((t) => norm(t.name) === key)) x.tags = [...x.tags, (await api('newTag', { accountId: r.accountId, address: r.address, name, color })).tag];
    }
  }
  // Bulk tagging: ticks only mark changes (draft: tag → add or remove); nothing reaches Zoho before Save.
  let draft = $state<Record<string, boolean>>({}), newTags = $state<Tag[]>([]);
  // Tags Save may have to create: typed ones, and in invoice mailboxes every status.
  const unmade = $derived<Tag[]>([...(target.length && target.every((m) => statusesFor(m.box) === statusesFor(target[0].box)) ? statusesFor(target[0].box).filter((t) => t.key !== profileOf(target[0].box).computed).map((t) => ({ id: '', name: t.name, color: t.color })) : []), ...newTags]);
  $effect(() => { if (menu !== 'bulk-tag') return; if (pickedMsgs.length) target = pickedMsgs; else menu = ''; }); // follows the ticked emails
  /** What Save will do, per tag. `by`: an invoice status taken off because this other status is added. */
  const changes = $derived.by(() => {
    const out: { key: string; name: string; color: string; add: boolean; count: number; by?: string }[] = [], all = groupTags([...unmade, ...targetMeta.flatMap((x) => x.tags)]);
    const push = (key: string, add: boolean, count: number, by?: string) => { const t = all.find((x) => x.key === key); if (t && count) out.push({ ...t, add, count, by }); };
    for (const [key, add] of Object.entries(draft)) push(key, add, add ? target.length - tagged(target, key) : tagged(target, key));
    const status = bulkKeys.find((k) => draft[k]);
    if (status) for (const k of bulkKeys) if (draft[k] === undefined) push(k, false, tagged(target.filter((m) => tagIn(m, status) || unmade.some((t) => norm(t.name) === status)), k), status);
    return out;
  });
  /** Click: add to all, then remove from all (if some have it), then back to no change. */
  function stage(key: string) {
    if (busy) return;
    const n = tagged(target, key), now = draft[key], next = now === undefined ? n < target.length : now && n > 0 && n < target.length ? false : undefined;
    const rest = Object.entries(draft).filter(([k, add]) => k !== key && !(next && add && bulkKeys.includes(key) && bulkKeys.includes(k)));
    draft = Object.fromEntries(next === undefined ? rest : [...rest, [key, next]]);
  }
  function pickTag(key: string) {
    if (busy) return;
    if (menu === 'bulk-tag') stage(key);
    else if (menu.startsWith('row:') && target.length === 1 && tagged(target, key)) {
      void removeTag(target[0], tagIn(target[0], key));
    } else void applyTag(target, key);
    if (!tagQuery) return;
    tagQuery = '';
    tagHi = topCount < tagList.length ? topCount : 0;
    const input = tagInput;
    queueMicrotask(() => {
      if (!input?.isConnected || input !== tagInput) return;
      input.focus({ preventScroll: true });
      if (input.parentElement) input.parentElement.scrollTop = 0;
    });
  }
  function addTag(typed: string) {
    if (menu !== 'bulk-tag') { void createTag(typed); return; }
    const name = typed.trim(), key = norm(name);
    if (!name || busy) return;
    // Marked as new even when only some of the mailboxes have it, so Save creates it in the others.
    if (!newTags.some((t) => norm(t.name) === key)) newTags = [...newTags, { id: '', name: scopeTags.find((t) => t.key === key)?.name ?? name, color: colorFor(key) }];
    if (!draft[key] && tagged(target, key) < target.length) { if (draft[key] === false) stage(key); stage(key); }
    tagQuery = ''; newTag = '';
  }
  async function saveTags() {
    if (busy || !changes.length) return;
    const list = [...target], todo = $state.snapshot(changes), create = unmade.filter((t) => draft[norm(t.name)]).map((t) => ({ name: t.name, color: t.color }));
    busy = true;
    try { for (const t of create) await ensureTag(list, t.name, t.color); }
    catch (e) { notice = `Nothing was tagged: ${(e as Error).message}`; busy = false; return; }
    menu = '';
    const ids = (m: Msg, add: boolean) => todo.filter((c) => c.add === add && (!c.by || tagIn(m, c.by))).map((c) => tagIn(m, c.key)).filter((id) => id && m.tags.includes(id) !== add);
    const missing = list.filter((m) => todo.some((c) => c.add && !tagIn(m, c.key))).length;
    const done = recordTags(list);
    // One add call and one remove call per email, however many tags changed.
    await each(list.filter((m) => ids(m, true).length || ids(m, false).length), async (m) => {
      const add = ids(m, true), remove = ids(m, false);
      if (add.length) { await api('tag', { ...call(m), tagIds: add, add: true }); m.tags = [...m.tags, ...add]; }
      if (remove.length) { await api('tag', { ...call(m), tagIds: remove, add: false }); m.tags = m.tags.filter((x) => !remove.includes(x)); }
    }, missing ? `${missing} skipped for a tag their mailbox doesn't have (add it as a new tag to create it there).` : '');
    done();
  }
  /** Create the tag where it is missing, then put it on the emails. */
  async function createTag(typed: string) {
    const name = typed.trim(), key = norm(name), list = target;
    if (!name || busy) return;
    try {
      await ensureTag(list, name, colorFor(key));
      tagQuery = ''; newTag = '';
      await applyTag(list, key, true);
    } catch (e) { notice = (e as Error).message; }
  }
  async function setMailboxStatus(m: Msg, key: string) {
    if (busy || !statusesFor(m.box).length) return;
    busy = true;
    try {
      const x = meta[bk(m)];
      if (!x) throw new Error('Tags could not be loaded.');
      const spec = statusesFor(m.box).find((t) => t.key === key);
      if (!spec) throw new Error('Unknown mailbox status.');
      if (key === profileOf(m.box).computed) { // no tag to add: take the others off
        const done = recordTags([m]);
        const off = statusKeysFor(m.box).map((k) => tagIn(m, k)).filter((id) => id && m.tags.includes(id));
        if (off.length) { await api('tag', { ...call(m), tagIds: off, add: false }); m.tags = m.tags.filter((x) => !off.includes(x)); }
        done();
        return;
      }
      if (!x.tags.some((t) => norm(t.name) === key)) x.tags = [...x.tags, (await api('newTag', { accountId: m.accountId, address: m.address, name: spec.name, color: spec.color })).tag];
      await applyTag([m], key, true);
    } catch (e) { notice = (e as Error).message; }
    finally { busy = false; refreshTally(); }
  }
  let suggestionDialog: HTMLDialogElement | undefined;
  let proposals = $state.raw<{ m: Msg; tag: Tag }[]>([]);
  let approved = $state<string[]>([]);
  function suggest(rows: Msg[]) {
    proposals = rows.flatMap(m => guessesFor(m).map(tag => ({m,tag})));
    approved = [];
    suggestionDialog?.showModal();
  }
  async function approveSuggestions() {
    const selected = proposals.filter(p => approved.includes(p.m.id + ':' + p.tag.id));
    suggestionDialog?.close();
    const wanted = new Map<Msg, Set<string>>();
    for (const p of selected) if (!detailsOf(p.m).uncertain) for (const m of [p.m, ...orderMates(p.m)]) wanted.set(m, (wanted.get(m) ?? new Set()).add(p.tag.id));
    const rows = [...wanted.keys()];
    const done = recordTags(rows);
    await each(rows,async m => {
      const tagIds = [...wanted.get(m)!].filter(id => !m.tags.includes(id));
      if (!tagIds.length) return;
      await api('tag',{...call(m),tagIds,add:true});
      m.tags = [...m.tags,...tagIds];
    });
    done();
  }
  function groupTag(rows: Msg[]) {
    picked = rows.map(m => m.id);
    menu = '';
    void tick().then(() => toggleMenu('bulk-tag',rows));
  }
  // Ticked rows, plus the hidden emails of a ticked order that is still collapsed.
  const pickedWithOrders = $derived([...new Set(pickedMsgs.flatMap((m) => { const key = detailsOf(m).key, batch = orders.get(key); return batch && !expanded.includes(key) ? batch : [m]; }))]);
  const toVerify = $derived(shop ? pickedWithOrders.filter((m) => !hasStatus(m, 'verified')) : []);
  async function verifyPicked() {
    const rows = toVerify, hidden = rows.length - rows.filter((m) => picked.includes(m.id)).length;
    await verifyRows(rows, `Verify ${rows.length} emails?${hidden ? ` Includes ${hidden} more from the ticked orders.` : ''} This replaces any Junk or Old status.`);
  }
  const verifyOrder = (rows: Msg[]) => rows.length ? verifyRows(rows, "Verify " + rows.filter(m => !hasStatus(m,'verified')).length + " messages in this filtered order group for #" + detailsOf(rows[0]).number + "? This replaces any Junk or Old status.") : undefined;
  async function verifyRows(rows: Msg[], question: string) {
    if (busy || !shop || !rows.length) return;
    const pending = rows.filter(m => !hasStatus(m,'verified'));
    const spec = SHOP_STATUSES.find(t => t.key === 'verified');
    if (!spec || !pending.length) return;
    if (!confirm(question)) return;
    busy = true;
    try {
      await ensureTag(pending,spec.name,spec.color);
      await applyTag(pending,spec.key,true);
      picked = [];
      if (history(tab) && !open) await loadList(cursors); // the next emails of this filter move up
    } catch (e) { notice = (e as Error).message; }
    finally { busy = false; }
  }
  // The subject is the keyboard-accessible open button. Extend its pointer
  // target to the row without intercepting controls, menus or text selection.
  function openRow(node: HTMLLIElement, m: Msg) {
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element) ||
          event.target.closest('button,input,select,label,a,.menu,.tag') || window.getSelection()?.toString()) return;
      void show(m);
    };
    node.addEventListener('click',click);
    return { update(next: Msg) { m = next; }, destroy() { node.removeEventListener('click',click); } };
  }
  async function verify(m: Msg, advance = false) {
    if (busy || norm(m.box) !== 'shop') return;
    const scope = scopeKey();
    const index = pageMsgs.findIndex(x => x.id === m.id);
    const remaining = [...pageMsgs.slice(index+1),...pageMsgs.slice(0,Math.max(0,index))];
    if (!hasStatus(m,'verified')) await setMailboxStatus(m,'verified');
    if (!advance || scope !== scopeKey() || (open && open.id !== m.id) || !hasStatus(m,'verified') || statusKeysFor(m.box).some(k => k !== 'verified' && hasStatus(m,k))) return;
    const candidate = (x: Msg) => x.id !== m.id && hasStatus(x, SHOP_DEFAULT);
    let following = remaining.find(candidate) ?? pageMsgs.find(candidate);
    if (!following && history(tab) && next && fTag === unsetKey && !activeReview && !dateNeedle && !subjectNeedle) {
      await loadList([...cursors,next]);
      if (scope !== scopeKey()) return;
      following = pageMsgs.find(candidate);
    }
    if (following) {
      const key = detailsOf(following).key;
      if (orders.has(key) && !expanded.includes(key)) expanded = [...expanded,key];
      void show(following);
    } else {
      closeOpen();
      notice = 'No more unverified messages on this page.';
    }
  }
  function assignTo(to: { assigneeId?: string; assigneeEmail?: string }, memberId = '') {
    const list = target; menu = '';
    return each(list, async (m) => {
      const before = m.assignees;
      m.assignees = to.assigneeId ? [to.assigneeId] : memberId ? [memberId] : to.assigneeEmail ? ['?'] : [];
      try { await api('assign', { ...call(m), ...to }); if (to.assigneeEmail && !memberId) await loadMeta(m); } catch (e) { m.assignees = before; throw e; }
    });
  }
  // Opening a message re-reads its tags and assignee from Zoho (list rows may not carry them).
  let tagNote = $state('');
  async function loadMeta(m: Msg) {
    if (open?.id === m.id) tagNote = 'Checking Zoho…';
    try {
      const original = m.tags;
      const r = await api('meta', call(m));
      if (open?.id === m.id) tagNote = r.tags == null || (!r.tags.length && m.tags.length) ? 'Showing cached tags' : '';
      if (original !== m.tags || busy) return;
      if (r.tags?.length) m.tags = r.tags; if (r.assignees?.length) m.assignees = r.assignees;
      const x = meta[bk(m)]; if (x && r.people) x.people = { ...x.people, ...r.people };
    } catch { if (open?.id === m.id) tagNote = "Showing cached tags"; }
  }
  const assignee = (m: Msg) => m.assignees.map((id) => people[id] || members.find((x) => (x.id || x.email) === id)?.name || 'Assigned').join(', ');

  let listSeq = 0, again: ReturnType<typeof setTimeout> | undefined;
  function feedRequest(pageCursors: Cursor[]) {
    const term = q.trim();
    return { pageSize: pageSize === 'all' ? 500 : Number(pageSize), accountId: sel?.accountId || '', address: sel?.address || '', group, unreadOnly: !history(tab), q: term.length > 1 ? term : '', filter: $state.snapshot(filter), who: fWho, tag: fTag === unsetKey ? profile.computed ?? '' : fTag, tagOnly: fTag !== unsetKey, alsoTag: fPlace, unlabeled: tab === 'nolabel', cursor: pageCursors.at(-1) ?? null };
  }
  async function loadList(pageCursors: Cursor[] = []) {
    const seq = ++listSeq, unreadOnly = !history(tab), term = q.trim(), searching = term.length > 1 || hasFilter;
    loading = true; clearTimeout(again);
    try {
      const request = feedRequest(pageCursors);
      const r = await api('feed', request);
      // Unread counts and filters need the full list before slicing it for display.
      while (seq === listSeq && (unreadOnly || pageSize === 'all') && r.next) {
        const chunk = await api('feed', { ...request, cursor: r.next });
        r.messages.push(...chunk.messages);
        r.next = chunk.next;
      }
      if (seq !== listSeq) return;
      dayStart = r.dayStart; loaded = true;
      for (const b of r.boxes) meta[bk(b)] = { tags: b.tags, members: b.members, people: b.people };
      if (r.tally) allTally = r.tally;
      unlabeled = r.unlabeled ?? null;
      cursors = pageCursors;
      unreadPage = 0;
      msgs = adopt(r.messages);

      next = r.next;
      searchInfo = searching && pageIndex && history(tab) ? `${msgs.length} on this page` : searching ? `${msgs.length}${next ? '+' : ''} match${msgs.length === 1 && !next ? '' : 'es'}` : '';
      if (unreadOnly && !searching) {
        const ids = new Set(msgs.map((m) => m.id));
        unreadList = [...unreadList.filter((m) => !inScope(m) && !ids.has(m.id)), ...msgs];
        unreadKnown[scopeKey()] = true;
        for (const a of accounts) for (const b of a.boxes) if (sel ? b.address === sel.address : groupOf(b.name) === group) b.unread = msgs.filter((m) => m.address === b.address).length; // the count can be older than this list
      }
      if (r.errors.length) notice = `Couldn't check ${r.errors.join(' · ')}`;
      // First start: mailboxes appear as the server finishes loading them.
      status = r.waiting ? (r.waiting < 0 ? 'Loading your shared mailboxes for the first time…' : `${r.waiting} mailbox${r.waiting === 1 ? '' : 'es'} still loading for the first time…`) : !r.history && (history(tab) || searching) ? 'Older emails are still loading in the background.' : '';
      if (r.waiting) again = setTimeout(() => { if (!open && !menu && !picked.length && !pageIndex) { void loadBoxes(); void loadList(); } }, 5000);
      void prefetch(msgs.slice(0, 6));
    } catch (e) { if (seq === listSeq) notice = (e as Error).message; } finally { if (seq === listSeq) loading = false; }
  }
  // Bodies are fetched ahead (first messages of the list, then the next few after the one opened) so opening one is
  // instant. Fetching a body never marks it read. Newest 100 kept.
  type Body = { html: string; text: string; note: string };
  const ready = new Map<string, Body>(), pending = new Map<string, Promise<Body>>();
  function fetchBody(m: Msg): Promise<Body> {
    const hit = ready.get(m.id);
    if (hit) return Promise.resolve(hit);
    let p = pending.get(m.id);
    if (!p) {
      p = api('body', call(m)).then((b: Body) => {
        const d = receiptInfo(m);
        if (d.vendor === "Lowe's" && !d.po && d.property && inSellerBlock(bodyText(b),d.property)) {
          sellerAddresses[m.id] = d.property;
        }
        ready.set(m.id, b); pending.delete(m.id);
        while (ready.size > 100) ready.delete(ready.keys().next().value!);
        return b;
      }, (e) => { pending.delete(m.id); throw e; });
      pending.set(m.id, p);
    }
    return p;
  }
  // Two at a time, in order; quietly skips failures (they load normally when opened).
  async function prefetch(list: Msg[]) {
    const todo = list.filter((m) => !ready.has(m.id) && !pending.has(m.id));
    for (let i = 0; i < todo.length; i += 2) await Promise.allSettled(todo.slice(i, i + 2).map(fetchBody));
  }
  let parsedMail = $state<Record<string, string[][]>>({});
  const parsingMail = new Set<string>();
  async function loadMailboxDetails(m: Msg) {
    if (!mailboxParser(m.box) || parsedMail[m.id] || parsingMail.has(m.id)) return;
    parsingMail.add(m.id);
    try {
      const content = await fetchBody(m).catch(() => null);
      parsedMail[m.id] = await api('mailboxDetails', { ...call(m), text: content?.text || bodyText(content) || m.summary });
    } catch {
      if (open?.id === m.id) notice = 'Could not read mailbox details.';
    } finally { parsingMail.delete(m.id); }
  }
  async function show(m: Msg) {
    focusId = m.id;
    if (open && held[open.id] !== undefined) held[open.id] = Date.now();
    open = m; menu = '';
    void loadAtts(m);
    void loadMailboxDetails(m);
    void loadMeta(m);
    const cached = ready.get(m.id);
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
  const bodyText = (b: Body | null) => (b?.text || b?.html.replace(/<style\b[^>]*>[\s\S]*?<\/style>|<script\b[^>]*>[\s\S]*?<\/script>|<[^>]+>/gi, ' ') || '').replace(/&nbsp;|&#(?:32|160);|&#x(?:20|a0);/gi, ' ').replace(/\s+/g, ' ').trim();
  const readerInfo = $derived.by(() => {
    if (!open) return null;
    const text = bodyText(body);
    const row = detailsOf(open);
    const number = row.number || receiptInfo({...open,summary:text.slice(0,4000)}).number;
    const seller = row.uncertain || (row.vendor === "Lowe's" && !row.po && inSellerBlock(text,row.property));
    return {...row,number,seller,property:seller ? '' : row.property};
  });
  const compactBody = $derived(Boolean(body && atts.length && bodyText(body).length <= 300));
  const emptyBody = $derived(Boolean(body && atts.length && !bodyText(body)));
  // PDFs and PNG/JPEG preview inline, in place of the email body; everything else downloads.
  let preview = $state<Att | null>(null);
  const kindOf = (a: Att): 'pdf' | 'image' | '' => /pdf/i.test(a.mime) || /\.pdf$/i.test(a.name) ? 'pdf' : /^image\/(png|jpe?g)/i.test(a.mime) || /\.(png|jpe?g)$/i.test(a.name) ? 'image' : '';
  const senderName = (m: Msg) => m.from.replace(/<[^>]*>/g, '').replace(/["]/g, '').trim() || m.from;
  const senderAddress = (m: Msg) => (m.from.match(/[\w.+'-]+@[\w.-]+\.[a-z]{2,}/i)?.[0] || '').toLowerCase();
  async function loadAtts(m: Msg) {
    atts = []; attNote = ''; preview = null;
    try {
      const r = await fetch(`/emails/shared/attachment?${new URLSearchParams(call(m))}`).then((x) => x.json());
      if (open?.id === m.id) {
        atts = r.attachments || []; attNote = r.note || '';
        if (senderAddress(m) === 'sandip.smtp@itspector.com') preview = atts.find((a) => kindOf(a)) || null;
      }
    } catch { if (open?.id === m.id) attNote = 'Attachments could not be loaded.'; }
  }
  const attUrl = (a: Att, dl = false, message: Msg | null = open) => message ? `/emails/shared/attachment?${new URLSearchParams({ ...call(message), att: a.id, name: a.name, ...(dl ? { dl: '1' } : {}) })}` : '#';
  // Keep the list preview independent of the reader and its read-status updates.
  let filesDialog: HTMLDialogElement | undefined;
  let sourceMail = $state<Msg | null>(null);
  let files = $state<Att[]>([]), fileIndex = $state(0), fileNotice = $state('');
  let listing: AbortController | undefined;
  async function previewFiles(m: Msg) {
    listing?.abort();
    const request = listing = new AbortController();
    sourceMail = m;
    files = [];
    fileIndex = 0;
    fileNotice = 'Loading attachments…';
    filesDialog?.showModal();
    try {
      const response = await fetch(`/emails/shared/attachment?${new URLSearchParams(call(m))}`, { signal: request.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request.signal.aborted) return;
      files = data.attachments || [];
      fileIndex = Math.max(0, files.findIndex(a => a.id && kindOf(a)));
      fileNotice = files.length ? '' : 'No attachments available.';
    } catch {
      if (!request.signal.aborted) fileNotice = 'Could not load attachments. Close and try again.';
    }
  }
  const kb = (n: number) => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.ceil(n / 1024))} KB`;
  onMount(() => {
    const t = setInterval(() => { for (const [id, at] of Object.entries(held)) if (Date.now() - at > 5000 && id !== open?.id) delete held[id]; }, 1000);
    return () => clearInterval(t);
  });
  const nextMessage = (m: Msg) => { const i = visibleMsgs.findIndex((x) => x.id === m.id); if (i < 0) return visibleMsgs.find((x) => x.at <= m.at) ?? visibleMsgs.at(-1) ?? null; return visibleMsgs[i + 1] ?? visibleMsgs[i - 1] ?? null; };
  const closeOpen = () => { if (open && held[open.id] !== undefined) held[open.id] = Date.now(); open = null; body = null; menu = ''; moreOpen = false; };
  function shopVendor(sender: string, junk = false) {
    const status = junk ? '' : fTag; if (junk) fPlace = ''; // a vendor keeps the status and tag; Junk looks at every status
    q = ''; filter = { ...NO_FILTER, sender, junk }; fWho = ''; fTag = status; tab = 'all'; picked = []; closeOpen(); next = null;
    void loadList();
  }
  function drop(ids: string[]) { const keep = (m: Msg) => !ids.includes(m.id); msgs = msgs.filter(keep); unreadList = unreadList.filter(keep); picked = picked.filter((id) => !ids.includes(id)); }
  function relatedChanged(m: Ref, op: 'read' | 'trash', mids: string[], read = true) {
    const ids = mids.map((x) => `${bk(m)}|${x}`);
    if (op === 'trash') { if (open && ids.includes(open.id)) closeOpen(); drop(ids); }
    else for (const x of new Set([...msgs, ...unreadList])) if (ids.includes(x.id)) x.unread = !read;
    void loadBoxes();
  }
  // A red-status email read stays in the mailbox's number: unread moves, red moves the other way.
  const isRed = (m: Ref) => 'tags' in m && 'box' in m && profileOf((m as Msg).box).statuses.some((t) => t.red && t.key !== profileOf((m as Msg).box).computed && hasStatus(m as Msg, t.key));
  const bump = (m: Ref, delta: number) => { const red = isRed(m); for (const a of accounts) for (const b of a.boxes) if (b.address === m.address) { b.unread = Math.max(0, b.unread + delta); if (red) b.red = Math.max(0, (b.red ?? 0) - delta); } };
  async function markPreviewRead(m: Msg) {
    m.unread = false; bump(m, -1); held[m.id] = Date.now();
    try { await api('read', { ...call(m), read: true }); }
    catch (e) { m.unread = true; bump(m, 1); delete held[m.id]; notice = (e as Error).message; }
  }
  async function setRead(m: Msg, read: boolean) {
    const was = m.unread, changed = was === read;
    m.unread = !read; if (changed) bump(m, read ? -1 : 1); delete held[m.id];
    // Marked unread from All mail: the unread tabs count it at once.
    if (!read && !unreadList.some((x) => x.id === m.id)) unreadList = [...unreadList, m];
    try { await api('read', { ...call(m), read }); }
    catch (e) { m.unread = was; if (changed) bump(m, read ? 1 : -1); throw e; }
  }
  const mark = (m: Msg, read: boolean) => setRead(m, read).catch((e) => { notice = (e as Error).message; });
  type PendingTrash = { rows: Msg[]; timer: ReturnType<typeof setTimeout> };
  let trashQueue = $state.raw<PendingTrash[]>([]);
  let deleting = $state<string[]>([]);
  const queuedIds = $derived([...deleting,...trashQueue.flatMap(job => job.rows.map(m => m.id))]);
  function cancelTrash(job: PendingTrash) {
    clearTimeout(job.timer);
    trashQueue = trashQueue.filter(item => item !== job);
  }
  function queueTrash(rows: Msg[]) {
    picked = picked.filter(id => !rows.some(m => m.id === id));
    const job: PendingTrash = { rows, timer: setTimeout(async () => {
      cancelTrash(job);
      deleting = [...deleting,...rows.map(m => m.id)];
      for (let i = 0; i < rows.length; i += 4) {
        await Promise.all(rows.slice(i,i+4).map(async m => {
          try { await bin(m); } catch(e) { notice = (e as Error).message; }
          finally { deleting = deleting.filter(id => id !== m.id); }
        }));
      }
      refreshTally();
    }, 8000) };
    trashQueue = [...trashQueue,job];
  }
  class CachedTrashError extends Error {}
  let failedTrash = $state.raw<Msg | null>(null);
  async function hideCached(m: Msg) {
    if (!confirm(`Hide “${m.subject}” in ${m.address} for everyone using this AadOS mailbox? Zoho will be unchanged.`)) return;
    failedTrash = null;
    try {
      await api('hideCached', call(m));
      if (open?.id === m.id) closeOpen();
      drop([m.id]);
      if (m.unread) bump(m, -1);
      refreshTally();
      notice = 'Hidden in AadOS only.';
    } catch (e) { notice = (e as Error).message; }
  }
  async function bin(m: Msg) {
    const listed = msgs.some((x) => x.id === m.id), counts = unreadList.some((x) => x.id === m.id);
    drop([m.id]); if (m.unread) bump(m, -1);
    try { await api('trash', call(m)); }
    catch (e) {
      if (e instanceof CachedTrashError) failedTrash = m;
      if (listed && inScope(m)) msgs = [...msgs, m].sort((a, b) => b.at - a.at);
      if (counts) unreadList = [...unreadList, m];
      if (m.unread) bump(m, 1);
      throw e;
    }
  }
  async function trash(m: Msg, close = false) {
    const after = !close && open?.id === m.id ? nextMessage(m) : null;
    if (open?.id === m.id) { if (after) void show(after); else closeOpen(); }
    queueTrash([m]);
  }
  async function bulkTrash() {
    const list = pickedMsgs;
    if (list.length > 1 && !confirm(`Move ${list.length} emails to Trash?`)) return;
    if (list.some((m) => m.id === open?.id)) closeOpen();
    queueTrash(list);
  }
  async function bulkRead(read: boolean) { const list = pickedMsgs.filter((m) => m.unread === read); picked = []; await each(list, (m) => setRead(m, read)); }
  async function unread(m: Msg, closeAfter = false) { const after = closeAfter ? null : nextMessage(m); if (after) void show(after); else closeOpen(); await mark(m, false); }
  let preparingResidential = $state(false);
  const residentialBox = (m: Msg) => ['leads', 'invoice'].includes(norm(m.box));
  async function residentialReply(m: Msg) {
    preparingResidential = true;
    try {
      const draft = await api('residential', { accountId: m.accountId, address: m.address, sender: senderAddress(m), text: bodyText(body) });
      if (open?.id !== m.id || compose) return;
      compose = { accountId: m.accountId, address: m.address, name: m.box, mine: emailOf(m),
        from: m.address, to: draft.to, subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
        text: draft.template, residential: true };
    } catch (e) { notice = (e as Error).message; }
    finally { preparingResidential = false; }
  }
  async function sendReply() {
    const c = compose; if (!c) return;
    try { await api('send', { accountId: c.accountId, address: c.address, from: c.from, to: c.to, subject: c.subject, text: c.text }); compose = null; notice = `Reply sent from ${c.from}.`; }
    catch (e) { notice = (e as Error).message; }
  }
  async function createAsana() {
    const a = asanaFor; if (!a) return;
    try { await asanaApi('create', { name: a.name, notes: a.notes, day: a.day }); asanaFor = null; notice = 'Asana task created.'; if (open?.unread) await setRead(open, true); } catch (e) { notice = (e as Error).message; }
  }
  // The stored copy shows at once; the server then checks Zoho, and anything new appears. Again every 2 minutes while
  // visible (the list is left alone while reading, searching, selecting or paging, which a reload would disturb).

  async function refresh() {
    await api('sync').catch(() => undefined);
    await loadBoxes();
    if (!busy && !suggestionDialog?.open && !queuedIds.length && !open && !menu && !picked.length && !searchInfo && !hasFilter && !pageIndex) await loadList();
    else if (tab === 'nolabel' && !busy && !loading && !searchInfo && !hasFilter) await dropTagged();
  }
  // The Refresh button: a complete sync of the open mailbox (or this side's), then the list again.
  let refreshing = $state(false);
  async function refreshNow() {
    if (refreshing) return;
    refreshing = true; notice = '';
    const scope = scopeKey(), name = sel?.name || groupName(group), target = { accountId: sel?.accountId || '', address: sel?.address || '', group };
    try {
      let r = await api('refresh', target);
      while (r.running) r = await api('refresh', { ...target, poll: true });
      if (r.error) throw new Error(r.error);
      await loadBoxes();
      if (scope === scopeKey()) {
        if (history(tab)) { // the unread counts come from their own list
          const u = await api('feed', { ...target, unreadOnly: true });
          if (scope === scopeKey()) unreadList = [...unreadList.filter((m) => !inScope(m)), ...adopt(u.messages)];
        }
        if (scope === scopeKey()) await loadList(history(tab) ? cursors : []);
      }
      notice = [`${name} refreshed`, r.added ? `${r.added} new` : '', r.removed ? `${r.removed} removed` : '', r.junk ? `${r.junk} given a status` : '', r.labelled ? `${r.labelled} tagged with a community` : '', ...r.notes].filter(Boolean).join(' · ');
    } catch (e) { notice = `Refresh failed: ${(e as Error).message}`; }
    finally { refreshing = false; }
  }
  onMount(() => {
    window.addEventListener('pagehide',remember);
    void loadBoxes().then(refresh);
    const t = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 120_000);
    return () => {
      window.removeEventListener('pagehide',remember);
      clearInterval(t); clearTimeout(again);
      for (const job of trashQueue) clearTimeout(job.timer);
    };
  });
</script>

<!-- Menus close on a click outside them or on Esc; Esc also closes the filters. -->
<dialog class="file-dialog" bind:this={filesDialog} aria-label="Attachment preview"
  onclose={() => { listing?.abort(); files = []; sourceMail = null; }}>
  {#if sourceMail}
    {@const file = files[fileIndex]}
    <div class="pvbar">
      <strong title={sourceMail.subject}>{sourceMail.subject}</strong>
      <button onclick={() => filesDialog?.close()}>Close</button>
    </div>
    {#if fileNotice}<p class="muted pad" role="status">{fileNotice}</p>
    {:else if file}
      <div class="pvbar file-tools">
        <select aria-label="Attachment" bind:value={fileIndex}>
          {#each files as item, index}
            <option value={index}>{item.name || 'Attachment ' + (index + 1)}{item.size ? ' · ' + kb(item.size) : ''}</option>
          {/each}
        </select>
        {#if file.id}
          {#if kindOf(file)}<a href={attUrl(file, false, sourceMail)} target="_blank" rel="noopener noreferrer">Open in new tab</a>{/if}
          <a href={attUrl(file, true, sourceMail)} download={file.name}>Download</a>
        {/if}
      </div>
      {#if !file.id}<p class="muted pad">Attachment unavailable.</p>
      {:else if kindOf(file) === 'pdf'}<iframe title={file.name} src={attUrl(file, false, sourceMail)}></iframe>
      {:else if kindOf(file) === 'image'}<div class="pvimg"><img src={attUrl(file, false, sourceMail)} alt={file.name}></div>
      {:else}<p class="muted pad">Download this file to view it.</p>{/if}
    {/if}
  {/if}
</dialog>

<svelte:window onclick={(e) => { for (const d of [quickMenu, moreMenu]) if (d?.open && !d.contains(e.target as Node)) d.open = false; if (menu === 'bulk-tag' && changes.length) return; /* unsaved ticks: only Save, Cancel or Esc close it */ if (menu && !(e.target as Element | null)?.closest?.('.rel')) menu = ''; }} onkeydown={keyAction} onfocusin={(e) => { const id = (e.target as Element)?.closest?.("li[data-mail]")?.getAttribute("data-mail"); if (id) focusId = id; }} />

{#snippet tagMenu(left: boolean, bulk = false)}<div class="menu" class:left><input class="tfind" bind:this={tagInput} bind:value={tagQuery} oninput={() => (tagHi = 0)} onkeydown={tagKey} placeholder="Find a tag" title="Type to find · Space ticks · Esc closes" aria-label="Find a tag">
  {#each tagList as t, i (t.key)}{@const n = tagged(target, t.key)}{@const d = bulk ? draft[t.key] : undefined}{#if !tagQuery && i === topCount && menuRecent.includes(t.key)}<small class="muted">Recent</small>{/if}
  {#if !tagQuery && i > topCount && menuRecent.includes(tagList[i-1].key) && !menuRecent.includes(t.key)}<small class="muted">Other tags</small>{/if}
  <label class:hi={i === tagHi} class:cut={i === topCount - 1 && topCount < tagList.length} onmouseenter={() => (tagHi = i)}><input type="checkbox" disabled={busy} checked={d ?? (n > 0 && n === target.length)} indeterminate={d === undefined && n > 0 && n < target.length} onchange={() => pickTag(t.key)}><i class="tag">{t.name}</i>{#if bulk && n}<small class="cnt">{n} of {target.length}</small>{/if}</label>{/each}
  {#if !tagList.length}<small class="muted">{tagQuery.trim() ? `No match · Enter adds “${tagQuery.trim()}”` : 'No tags yet.'}</small>{/if}
  <form class="mrow" onsubmit={(e) => { e.preventDefault(); addTag(newTag); }}><input bind:value={newTag} placeholder="New tag" aria-label="New tag"><button disabled={busy || !newTag.trim()}>Add</button></form>
  {#if bulk}<div class="save">{#each changes as c (c.key)}<span class="chg"><b class:minus={!c.add}>{c.add ? 'Add' : 'Remove'}</b><i class="tag" style={`--c:${c.color}`}>{c.name}</i><small>{c.add ? 'to' : 'from'} {c.count} email{c.count === 1 ? '' : 's'}</small></span>{/each}
    <span class="btns"><button type="button" disabled={busy} onclick={() => (menu = '')}>Cancel</button><button type="button" class="go" disabled={busy || !changes.length} onclick={saveTags}>{busy ? 'Saving…' : 'Save'}</button></span></div>{/if}</div>{/snippet}
{#snippet assignMenu(left: boolean)}<div class="menu" class:left><button class="mi" onclick={() => assignTo({})}>Unassigned</button>
  {#if targetMembers.length}{#each targetMembers as mb (mb.email)}<button class="mi who" class:cur={target.every((m) => m.assignees.includes(mb.id || mb.email))} onclick={() => assignTo({ assigneeEmail: mb.email }, mb.id || mb.email)}><span class="av" style={`--h:${hue(mb.id || mb.email)}`}>{initials(mb.name)}</span><span><b>{mb.name}</b><small>{mb.email}</small></span></button>{/each}
  {:else}{#if emailOf(target[0])}<button class="mi" onclick={() => assignTo({ assigneeEmail: emailOf(target[0]) })}>Me ({emailOf(target[0])})</button>{/if}{#each targetPeople as [pid, pname] (pid)}<button class="mi" class:cur={target.every((m) => m.assignees.includes(pid))} onclick={() => assignTo({ assigneeId: pid })}>{pname}</button>{/each}{/if}
  <form class="mrow" onsubmit={(e) => { e.preventDefault(); const to = assignEmail.trim(); if (to) { assignEmail = ''; assignTo({ assigneeEmail: to }); } }}><input type="email" bind:value={assignEmail} placeholder="Assign to email"><button disabled={!assignEmail.trim()}>Assign</button></form></div>{/snippet}

<svelte:head><title>Shared mailboxes · AadOS</title></svelte:head>
<AppShell title="Shared mailboxes">
<main>
  <dialog class="suggestions correction" bind:this={correctionDialog} oncancel={(event) => { if (busy) event.preventDefault(); }}>
    {#if editing}
      {@const d = detailsOf(editing)}
      <form onsubmit={(e) => { e.preventDefault(); void correctTotal(); }}>
        <h3>{d.number ? 'Order #' + d.number : editing.subject}</h3>
        <label>Correct total ($)<input inputmode="decimal" required bind:value={amountDraft} placeholder="0.00"></label>
        <small>{d.number ? 'Applies to matching emails for this order.' : 'Applies to this email.'} Saves a private parser report.</small>
        {#if correctionError}<p class="warning" role="alert">{correctionError}</p>{/if}
        <footer><button type="button" disabled={busy} onclick={() => correctionDialog?.close()}>Cancel</button>
          <button class="verify" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button></footer>
      </form>
    {/if}
  </dialog>
  <dialog bind:this={suggestionDialog} class="suggestions">
    <h3>Review property tags</h3>
    {#each proposals as p (p.m.id + ':' + p.tag.id)}
      <label><input type="checkbox" bind:group={approved} value={p.m.id + ':' + p.tag.id}>
        <strong>{p.tag.name}</strong><span>{detailsOf(p.m).property || detailsOf(p.m).po} · {p.m.subject}</span></label>
    {:else}<p>No matching property tags.</p>{/each}
    <footer><button onclick={() => suggestionDialog?.close()}>Cancel</button>
      <button disabled={busy || !approved.length} onclick={approveSuggestions}>Apply selected ({approved.length})</button></footer>
  </dialog>
  {#if trashQueue.length || lastTags.length}
    <div class="undo">
      {#each trashQueue as job (job)}<button onclick={() => cancelTrash(job)}>Undo trash · {job.rows.length} (8s)</button>{/each}
      {#if lastTags.length}<button disabled={busy} onclick={undoTags}>Undo tag changes · {lastTags.length}</button><button aria-label="Dismiss undo" onclick={() => (lastTags = [])}>×</button>{/if}
    </div>
  {/if}
  {#if failedTrash && inScope(failedTrash) && msgs.some(m => m.id === failedTrash?.id)}
    {@const failed = failedTrash}
    <div class="alert">Zoho rejected Delete for “{failed.subject}”.
      <button onclick={() => hideCached(failed)}>Hide in AadOS only</button>
      <button class="link" aria-label="Dismiss" onclick={() => (failedTrash = null)}>✕</button>
    </div>
  {/if}
  {#if notice}<div class="alert">{notice} <button class="link" onclick={() => (notice = '')}>✕</button></div>{/if}
  <div class="wrap" class:reading={Boolean(open)}>
    <aside class="boxes">
      {#if loadingBoxes}<p class="muted">Finding your shared mailboxes…</p>{/if}
      {#each accounts.filter((x) => x.error) as a (a.accountId)}<small class="err">Zoho · {a.email}: {a.error}</small>{/each}
      {#each sides as g (g.id)}<div class="acct">
        {#if g.id}<button class="box all" class:on={!loadingBoxes && !sel && group === g.id} title={g.name} onclick={() => choose(null, g.id)}><span>{groupName(g.id)}</span>{#if g.boxes.reduce((n, b) => n + needsYou(b), 0)}<i class:hot={g.boxes.some((b) => b.red)}>{g.boxes.reduce((n, b) => n + needsYou(b), 0)}</i>{/if}</button>{:else}<small class="grp">Other</small>{/if}
        <!-- Unread first, then (with "read below") a gap and the read ones. -->
        {#each data.layout.readBelow ? [g.boxes.filter((b) => needsYou(b) > 0), g.boxes.filter((b) => !needsYou(b))] : [g.boxes] as part, pi (pi)}
          {#if pi > 0 && part.length && g.boxes.some((b) => needsYou(b) > 0)}<small class="sep">Read</small>{/if}
          {#each part as b, i (b.address)}<button class="box sub" class:alt={i % 2 === 1} class:read={!needsYou(b)} class:on={sel?.accountId === b.accountId && sel?.address === b.address} onclick={() => choose(b)} title={b.name + " · " + b.address + (b.red ? ` · ${b.unread} unread, ${b.red} read with a red status` : '')}><span>{b.name === 'NC Registered Agent' ? 'NC RA' : b.name}</span>{#if needsYou(b)}<i class:hot={b.red}>{needsYou(b)}</i>{/if}</button>{/each}
        {/each}
      </div>{:else}{#if !loadingBoxes}<p class="muted">No Zoho account with shared mailboxes.</p>{/if}{/each}
    </aside>
    <section class="list" bind:this={listPane} style:scroll-padding-top={toolsHeight + "px"}>
      <div class="fixed-tools" bind:clientHeight={toolsHeight}>
      <header><strong title={sel?.address}>{sel?.name || groupName(group)}</strong>
        <form class="search" onsubmit={(e) => { e.preventDefault(); searchMail(); }}><input type="search" bind:value={q} placeholder="Search mail…" aria-label="Search shared mail" oninput={() => { if (!q.trim() && searchInfo) loadList(); }}><input class="year" type="search" aria-label="Received year" placeholder="Year" inputmode="numeric" maxlength="4" pattern="(19|20)[0-9]{2}" value={selectedYear} oninput={(e) => {
          const year = e.currentTarget.value;
          if (/^(19|20)\d{2}$/.test(year)) searchMail(year);
          else if (!year && selectedYear) { filter.from = ''; filter.to = ''; searchMail(); }
        }}><button disabled={loading || (!selectedYear && q.trim().length < 2)}>{loading && q.trim() ? 'Searching…' : 'Search'}</button><button type="button" class:on={showFilters || hasFilter || activeReview} onclick={() => (showFilters = !showFilters)}>Filters</button><button type="button" disabled={refreshing || loadingBoxes} aria-busy={refreshing} title={`Sync ${sel?.name || groupName(group)} with Zoho: new and deleted mail, read status, tags and assignees`} onclick={refreshNow}>{refreshing ? 'Refreshing…' : 'Refresh'}</button></form>
        <div class="switches" role="group" aria-label="View">
        {#each tabs as [t, label, hint] (t)}<button class:on={tab === t && !filter.sender && !filter.junk} aria-pressed={tab === t && !filter.sender && !filter.junk} title={hint} onclick={() => { const reset = !!filter.sender || filter.junk; if (filter.junk) fTag = ''; filter.sender = ''; filter.junk = false; if (reset && t === tab && (shop || !fTag)) void loadList(); else setTab(t); }}>{label}{#if t !== 'all'}<i>{t === 'nolabel' ? (unlabeled ?? '…') : t === 'unread' ? unreadCount : tabCounts[t]}</i>{/if}</button>{/each}{#if sel && norm(sel.name) === 'shop'}<span class="vsep" aria-hidden="true"></span>{#each SHOP_VENDORS as v (v.sender)}<button class:on={tab === 'all' && filter.sender === v.sender} aria-pressed={tab === 'all' && filter.sender === v.sender} title={`All email from ${v.label}`} onclick={() => shopVendor(v.sender)}>{v.label}</button>{/each}<button class:on={filter.junk} aria-pressed={filter.junk} title="Marketing subjects, including emails without a Zoho JUNK tag" onclick={() => shopVendor('', true)}>Junk</button>{/if}</div>
      <div class="paging" role="group" aria-label="Pagination">
        {#if pageSize !== 'all' && (pageIndex > 0 || hasNextPage)}
          <div class="page-nav">
          <button disabled={loading || !pageIndex} onclick={() => changePage(-1)}>← Previous</button>
          <small aria-live="polite">Page {pageIndex + 1}</small>
          <button disabled={loading || !hasNextPage} onclick={() => changePage(1)}>Next →</button>
          </div>
        {/if}
      <label class="page-size">Per page
        <select aria-label="Emails per page" title="Emails per page" value={pageSize} onchange={(e) => {
          pageSize = e.currentTarget.value;
          picked = [];
          void loadList();
        }}>
          {#each ['50', '100', '200', '500', 'all'] as size}<option value={size}>{size === 'all' ? 'All' : size}</option>{/each}
        </select>
      </label></div>
      </header>
      {#if showFilters}<form class="filters" onsubmit={(e) => { e.preventDefault(); closeOpen(); loadList(); }}><label>Sender<input bind:value={filter.sender} placeholder="name or address"></label><label>From<input type="date" bind:value={filter.from}></label><label>To<input type="date" bind:value={filter.to}></label><label class="chk"><input type="checkbox" bind:checked={filter.attachments}> 📎 Attachments</label><button class="send" disabled={loading}>Apply</button>{#if hasFilter}<button type="button" class="link" onclick={() => { filter = { ...NO_FILTER }; loadList(); }}>Clear</button>{/if}</form>{/if}
      <nav class="tabs" aria-label="Mailbox filters">
        {#if searchInfo}<small class="muted">{searchInfo}</small>{/if}
        {#if loaded && profile.statuses.length}<div class="switches" role="group" aria-label="Status">
          {#each profile.statuses as t (t.key)}
            {#if t.key === profile.allBefore}{@const on = !fTag && !filter.junk && (!profile.viewClearsStatus || tab === 'all')}<button class:on={on} aria-pressed={on} title={shop ? 'Clear all filters and show individual emails' : profile.viewClearsStatus ? 'Every status, read and unread' : 'All statuses'} onclick={() => shop ? clearFilters(true) : profile.viewClearsStatus ? setTab('all') : setFilter(fWho, '')}>All</button>{/if}
            <button title={t.hint} class:red={t.red} class:on={fTag === tileKey(t.key)} aria-pressed={fTag === tileKey(t.key)} onclick={() => pickStatus(tileKey(t.key))}>{t.name}<i>{history(tab) && !allTally ? '…' : tally.tag[tileKey(t.key)] || 0}</i></button>{/each}</div>{/if}
        {#if loaded && !shop}
          <label class="assignment"><span>Assignment</span><select value={fWho} onchange={(e) => setFilter(e.currentTarget.value, fTag)}><option value="">Anyone</option>{#each members as w (w.email)}{@const id = w.id || w.email}<option value={id}>{w.name} ({tally.who[id] || 0})</option>{/each}{#if !members.length || tally.rest}<option value="?">{members.length ? 'Others' : 'Assigned'} ({tally.rest})</option>{/if}<option value="none">Unassigned ({tally.none})</option></select></label>
        {/if}
        {#if review.query}<button class="chip" onclick={() => { review.query = ''; resetSelection(); }}>{review.query} ×</button>{/if}
        {#if fWho || fTag || fPlace || dateFilter || senderNeedle || subjectFilter || hasFilter || activeReview || searchInfo}<button class="link" onclick={() => clearFilters()}>Clear filters</button>{/if}
      {#if shop}
        <div class="tools">
          <div class="page-summary">
          <strong class="subtotal" title={(history(tab) && pageSize !== 'all' ? 'This page' : 'Loaded') + `: ${matchingMsgs.length} emails. One amount per identified order. Receipts take priority. Unlinked messages count separately.`}>{subtotal.conflicts && !subtotal.counted ? 'Total unresolved' : 'Total ' + subtotal.value}</strong>
          {#if subtotal.conflicts}<small class="warning">{subtotal.conflicts} conflicting totals excluded</small>{/if}
          {#if subtotal.missing}<small class="muted">{subtotal.missing} without amounts</small>{/if}
          </div>
          <details class="extra-tools quick" bind:this={quickMenu}><summary class:on={review.flags.length > 0}>{review.flags.length === 1 ? quickFilters[review.flags[0]] : review.flags.length ? `${review.flags.length} quick filters` : 'Quick filters'}</summary><div>
          {#each quickKeys as key (key)}
            <button class:on={review.flags.includes(key)} aria-pressed={review.flags.includes(key)} onclick={() => chooseFlag(key)}>{quickFilters[key]}{#if key !== 'pdf'}<i>{baseMsgs.filter(m => qualifies(m,key)).length}</i>{/if}</button>
          {/each}
          </div></details>
          <button class:on={review.grouped} aria-pressed={review.grouped} onclick={() => { review.grouped = !review.grouped; resetSelection(); }}>Group orders</button>
          <div class="sort-options">
          <select aria-label="Sort by" bind:value={review.sort} onchange={resetSelection}>
            <option value="date">Date</option><option value="amount">Amount</option><option value="vendor">Vendor</option><option value="property">Property</option>
          </select>
          <button aria-label="Reverse sort" onclick={() => { review.ascending = !review.ascending; resetSelection(); }}>{review.ascending ? '↑' : '↓'}</button>
          </div>
          <details class="extra-tools" bind:this={moreMenu}><summary>More</summary><div>
          <button title="J/K move · T tag · V verify · Shift+V verify and next · X select · P preview · Esc close" aria-label="Keyboard shortcuts" onclick={() => (notice = 'J/K move · T tag · V verify · Shift+V verify and next · X select · P preview · Esc close')}>⌨</button>
          <button onclick={() => suggest(picked.length ? pickedMsgs : visibleMsgs)} disabled={busy}>Review suggestions</button>
          {#if canCorrect && (reportNote || latestReport)}
            <small aria-live="polite">{syncingReports ? 'Saving report…' : reportNote}</small>
            {#if needsFolder}<button onclick={linkFolder} disabled={syncingReports} title="Choose /Users/sandip/Projects/aados/parser-reports">Save to project</button>{/if}
            {#if latestReport}<button class="link" onclick={downloadReport}>Download report</button>{/if}
          {/if}
          </div></details>
          {#if pdfProgress}<small>{pdfProgress}</small>{/if}
        </div>
      {/if}
      </nav>
      {#if showFilters}
        <div class="review">
          {#if shop}
            <input type="search" placeholder="Property, PO or order #" aria-label="Property, PO or order" bind:value={review.query} oninput={resetSelection}>
            {#each (['min','max'] as const) as bound}
              <input class="amount" type="number" step="0.01" aria-label={bound + ' amount'} placeholder={bound === 'min' ? 'Min $' : 'Max $'} value={review[bound]} oninput={(e) => { review[bound] = e.currentTarget.value; resetSelection(); }}>
            {/each}
          {/if}
          {#if shop && canCorrect}<button onclick={linkFolder} disabled={syncingReports}>Connect parser-reports folder</button>{/if}
          <button onclick={saveView}>Save view</button>
          {#each saved as item (item.name)}
            <button onclick={() => { closeOpen(); resetSelection(); restore(item.view); void loadList(); }}>{item.name}</button>
            <button aria-label={'Forget '+item.name} onclick={() => { saved = saved.filter(v => v.name !== item.name); storeLocal('views:'+scopeKey(),saved); }}>×</button>
          {/each}
        </div>
      {/if}
      {#if status}<small class="muted cnote">{status}</small>{/if}
      {#if picked.length}
        <div class="bulk"><b>{picked.length} selected</b>
          {#if toVerify.length}<button class="parse" disabled={busy} onclick={verifyPicked}>Verify ({toVerify.length})</button>{/if}
          {#if pickedMsgs.length && pickedMsgs.every(canParse)}
            <button class="parse" disabled={busy} onclick={parseSelected} title="Extract receipt details again for the selected emails">{parseProgress || 'Parse'}</button>
          {/if}
          <span class="rel"><button class:on={menu === 'bulk-tag'} onclick={() => toggleMenu('bulk-tag', pickedMsgs)}>🏷 Tag</button>{#if menu === 'bulk-tag'}{@render tagMenu(true, true)}{/if}</span>
          <span class="rel"><button disabled={busy} class:on={menu === 'bulk-assign'} onclick={() => toggleMenu('bulk-assign', pickedMsgs)}>👤 Assign</button>{#if menu === 'bulk-assign'}{@render assignMenu(true)}{/if}</span>
          <button disabled={busy} onclick={() => bulkRead(true)}>Mark read</button><button disabled={busy} onclick={() => bulkRead(false)}>Mark unread</button><button class="del" disabled={busy} onclick={bulkTrash}>Delete</button>
          <button class="link" onclick={() => (picked = [])}>Clear</button>{#if busy}<small class="muted">Updating…</small>{/if}
        </div>
      {/if}
      {#if loaded}
        <div class="columns filterbar">
          <label><span>Date</span><input type="search" placeholder="Nov 24" bind:value={dateFilter} oninput={resetSelection}></label>
          <label><span>From</span><input type="search" placeholder="Sender or recipient" bind:value={senderFilter} oninput={resetSelection}></label>
          <label class="select-all"><span>Actions</span><span><input type="checkbox" checked={allShown} aria-label="Select all shown" onchange={(e) => { const ids = visibleMsgs.map((m) => m.id); picked = e.currentTarget.checked ? [...new Set([...picked, ...ids])] : picked.filter((id) => !ids.includes(id)); }}> All shown</span></label>
          <label><span>{secondaryTagLabel}</span><select value={placeTags.some((t) => t.key === fPlace) ? fPlace : ''} onchange={(e) => setPlace(e.currentTarget.value)}><option value="">All {secondaryTagLabel.toLowerCase()}</option>{#each placeTags as t (t.key)}<option value={t.key}>{t.name} ({placeCounts[t.key] || 0})</option>{/each}</select></label>
          <label><span>Subject</span><input type="search" placeholder="Filter loaded subjects" bind:value={subjectFilter} oninput={resetSelection}></label>
        </div>
      {/if}
      </div>
      {#if (loading || loadingBoxes) && !visibleMsgs.length}<p class="muted pad">Loading…</p>{/if}
      <ul>{#each visibleMsgs as m (m.id)}
        {@const guesses = guessesFor(m)}
        {@const d = detailsOf(m)}
        {@const batch = orders.get(d.key)}
        <li use:openRow={m} data-mail={m.id} class:focused={focusId === m.id} class:unread={m.unread} class:on={open?.id === m.id} class:picked={picked.includes(m.id)}>
        <button class="row date" onclick={() => show(m)}><time title={m.at ? new Date(m.at).toLocaleString() : undefined}>{when(m.at)}</time></button>
        <button class="row from" onclick={() => show(m)} title={`${m.from}\n${toLabel(m) || 'To ' + m.address}`}>
          <b>{shop || m.purchase?.bill ? d.vendor : senderName(m)}</b>
          {#if senderAddress(m)}<span>{senderAddress(m)}</span>{/if}
        </button>
        <div class="actions">
        <input type="checkbox" class="pick" aria-label="Select" checked={picked.includes(m.id)} onchange={(e) => (picked = e.currentTarget.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))}>
        <button class="ic" title="Move to Trash" aria-label="Delete" onclick={() => trash(m)}><MailRowIcon plain kind="trash" /></button>
            <span class="rel"><button class="chip addtag" class:on={menu === `row:${m.id}`} onclick={() => toggleMenu(`row:${m.id}`, [m])}>Tag</button>{#if menu === `row:${m.id}`}{@render tagMenu(true)}{/if}</span>
            {#if shop && !hasStatus(m,'verified')}
              <button class="verify" title="Mark as verified (V)" disabled={busy} onclick={() => verify(m)}>Verify</button>
            {/if}
        </div>
        <div class="details">
          {#each m.tags as t (t)}
            {@const tag = mailboxTag(m,t)}
            <span class="tag" style:--c={tag?.color || '#69758a'}>{tag?.name || 'Zoho #' + t}</span>
          {/each}
          {#each guesses as g (g.id || g.name)}
            <button class="guess" disabled={busy} title={'Apply suggested tag '+g.name} onclick={() => applyGuess(m,g)}>+ {g.name}</button>
          {/each}
        </div>
        <div class="cell">
          <div class="headline">
          {#if canParse(m) && (d.total || (shop && canCorrect && d.receipt))}
            <div class="lead">
              {#if shop && canCorrect}
                <button class="amt" class:none={!d.total} title={(m.manualTotal ? 'Entered manually. ' : '') + 'Edit total · Parsed ' + (m.purchase?.total || 'missing')} disabled={busy} onclick={() => editTotal(m)}>{d.total || 'Add total'}{#if m.manualTotal}<small>Manual</small>{/if}</button>
              {:else}<span class="amt">{d.total}</span>{/if}
            </div>
          {/if}
          <button class="row subj" title={m.subject} onclick={() => show(m)}>{m.subject || '(No subject)'}</button>
            {#if shop && d.receipt}<span class="receipt">Receipt</span>{:else if shop && d.number}<span>Order update</span>{/if}
            {#if canParse(m) && readState(m)}<strong class="read-state" class:failed={m.purchase?.outcome === 'failed'} title={m.purchase?.outcome === 'failed' ? 'Select this email and click Parse to retry' : 'Waiting for the receipt job'}>{readState(m)}</strong>{/if}
            {#if duplicateIds.has(m.id)}<span class="warning">Possible duplicate</span>{/if}
          </div>
          <div class="facts">
            {#if shop && batch && batch.length > 1 && batch[0].id === m.id}
              <button aria-expanded={expanded.includes(d.key)} onclick={() => {
                expanded = expanded.includes(d.key) ? expanded.filter(k => k !== d.key) : [...expanded,d.key];
                picked = [];
              }}>{expanded.includes(d.key) ? '▾' : '▸'} Order {d.number} ({batch.length})</button>
              <button disabled={busy} onclick={() => groupTag(batch)}>Tag order</button>
              <button disabled={busy || batch.every(row => hasStatus(row,'verified'))} onclick={() => verifyOrder(batch)}>Verify order</button>
            {/if}
            {#if shop && d.number && !(batch && batch.length > 1 && batch[0].id === m.id) && !m.subject.includes(d.number)}<span>Order {d.number}</span>{/if}
            {#if canParse(m)}
              {#if d.po && !d.combined}<span>PO {d.po}</span>{/if}
              {#if d.property}
                <button title="Filter by property" onclick={() => { review.query = review.query === d.property ? '' : d.property; resetSelection(); }}>{d.combined ? 'PO / Property' : 'Property'} {d.property}</button>
              {:else if d.uncertain}<span class="warning">Store address excluded</span>
              {:else if shop && (d.receipt || d.total)}<span class="warning">No property</span>{/if}
            {/if}
            {#if m.purchase?.bill}{@const bill = m.purchase.bill}
              {#if bill.customer}<span>{bill.customer}</span>{/if}{#if bill.account}<span>Account {bill.account}</span>{:else if bill.accounts}<span title={bill.accounts.map((a) => `${a.number} ${a.amount}`).join('\n')}>{bill.accounts.length} accounts</span>{/if}{#if bill.due}<span>Due {bill.due}</span>{/if}
            {/if}
            {#if mailboxParser(m.box) === 'insurance'}
              {#each parsedMail[m.id] ?? [] as [label, value]}{#if label === 'Coverage' || label === 'Property'}<span>{value}</span>{/if}{/each}
            {/if}
            {#if m.attachments}<button aria-haspopup="dialog" aria-label={`Preview attachments for ${m.subject}`} onclick={() => previewFiles(m)}>Attachments</button>{/if}
            {#if m.assignees.length}<span>Assigned to {assignee(m)}</span>{/if}
            {#if m.threadCount > 1}<span>{m.threadCount} in thread</span>{/if}
            {#if !sel}<button title={`Open ${m.address}`} onclick={() => choose({ accountId: m.accountId, address: m.address, name: m.box })}>{m.box} · {m.address}</button>{/if}
            <span class="snippet" title={cleanSummary(m.summary)}>{[toLabel(m), cleanSummary(m.summary)].filter(Boolean).join(' · ')}</span>
          </div>
        </div>
      </li>{:else}{#if !loading && !loadingBoxes}<li class="muted pad">{searchInfo || activeReview || dateFilter || senderNeedle || subjectFilter ? 'No matches.' : fWho || fTag || fPlace ? 'No emails match this filter.' : tab === 'nolabel' ? 'Every email has an invoice status.' : tab === 'all' ? 'No messages.' : 'No unread mail.'}</li>{/if}{/each}</ul>

    </section>
    {#if open}{@const o = open}<section class="pane">
      <header><button class="back" onclick={closeOpen}>✕</button><div><h3>{o.subject}</h3><small>{o.from}{o.to ? ` → ${o.to}` : ''} · {new Date(o.at).toLocaleString()} · <b>{o.box}</b></small></div>
        <div class="acts">
          {#if shop}<button class="verify" disabled={busy} onclick={() => verify(o,true)}>✓ Verify &amp; Next</button>{/if}
          <div class="grp"><div class="pair"><button class="del" onclick={() => trash(o)}>🗑 Delete</button><button class="alt del" onclick={() => trash(o, true)}>&amp; close</button></div><div class="pair"><button onclick={() => unread(o)}>✉ Unread</button><button class="alt" onclick={() => unread(o, true)}>&amp; close</button></div></div>
          <div class="grp"><span class="rel"><button class:on={menu === 'tag'} onclick={() => toggleMenu('tag', [o])}>🏷 Tags{#if o.tags.length} ({o.tags.length}){/if}</button></span><span class="rel"><button class:on={menu === 'assign'} onclick={() => toggleMenu('assign', [o])}>👤 {assignee(o) || 'Assign'}</button></span></div>
          <div class="grp"><button onclick={() => (compose = { accountId: o.accountId, address: o.address, name: o.box, mine: emailOf(o), from: o.address, to: o.from.replace(/^.*<([^>]+)>$/, '$1'), subject: /^re:/i.test(o.subject) ? o.subject : `Re: ${o.subject}`, text: '' })}>↩ Reply</button>
            {#if residentialBox(o) && emailOf(o).toLowerCase().endsWith('@intlord.com')}
              <button disabled={preparingResidential || !body} onclick={() => residentialReply(o)}>{preparingResidential ? 'Loading…' : 'Reply with Residential'}</button>
            {/if}
            {#if data.asana}<button class="asana" onclick={() => (asanaFor = { name: o.subject, notes: `From: ${o.from}\nTo: ${o.to}\nDate: ${new Date(o.at).toLocaleString()}\nShared mailbox: ${o.box}\n\n${body?.text || o.summary}`, day: new Date().toISOString().slice(0, 10) })}>→ Asana</button>{/if}</div>
          <div class="grp"><button class:on={findOpen} onclick={() => (findOpen = !findOpen)}>⌕ Find</button><button class:on={moreOpen} onclick={() => (moreOpen = !moreOpen)}>More from sender</button></div>
          {#if statusesFor(o.box).length}<div class="grp status">{#each readerStatuses(o) as { key, name: label, hint } (key)}<button title={hint} class:active={hasStatus(o, key)} disabled={busy} onclick={() => setMailboxStatus(o, key)}>{label}</button>{/each}</div>{/if}
        </div>
        {#if menu === 'tag' || menu === 'assign'}
          <div class="rel pane-menu">
            {#if menu === 'tag'}{@render tagMenu(true)}{:else}{@render assignMenu(true)}{/if}
          </div>
        {/if}
      </header>
      <div class="review-card">
        <div class="applied" aria-label="Zoho tags">
          <strong>Zoho tags</strong>
          {#each o.tags as id (id)}
            {@const tag = mailboxTag(o,id)}
            <i class="tag" style:--c={tag?.color || '#69758a'}>{tag?.name || 'Zoho #' + id}</i>
          {:else}<span class="muted">No tags</span>{/each}
          {#if tagNote}<small class="warning">{tagNote}</small>{/if}
          {#if shop && hasStatus(o,SHOP_DEFAULT)}<strong class="warning">Unverified</strong>{/if}
          {#if !readerInfo?.seller}
            {#each guessesFor(o) as g (g.id || g.name)}
              <button class="guess" disabled={busy} onclick={() => applyGuess(o,g)}>Suggested · + {g.name}</button>
            {/each}
          {/if}
        </div>
        {#if parsedMail[o.id]?.length && !o.purchase?.bill}
          <div class="purchase">
            {#each parsedMail[o.id] as [label, value]}<i><b>{label}</b> {value}</i>{/each}
          </div>
        {/if}
        {#if readerInfo && canParse(o)}
          {@const r = readerInfo}
          {@const warn = norm(o.box) === 'shop'}
          <div class="purchase">
            <strong>{r.vendor}</strong>
            {#if r.number}<i><b>Order</b> #{r.number}</i>{/if}
            {#if shop && canCorrect}
              <button class="total" disabled={busy} onclick={() => editTotal(o)}>{r.total ? 'Total ' + r.total : 'Add total'} ✎</button>
              {#if o.manualTotal}<small>Manual · Parsed {o.purchase?.total || 'missing'}</small>{/if}
            {:else if r.total}<i class="total">Total {r.total}</i>{:else if warn}<strong class="warning">Missing total</strong>{/if}
            {#if r.po && !r.combined}<i><b>PO</b> {r.po}</i>{:else if warn && !r.po}<small class="muted">No PO</small>{/if}
            {#if r.property}<i><b>{r.combined ? 'PO / Property' : 'Property'}</b> {r.property}</i>
            {:else if warn}<strong class="warning">{r.seller ? 'Store address excluded · check property' : 'Missing property'}</strong>{/if}
            {#if o.purchase?.bill}{@const bill = o.purchase.bill}
              {#each [['Customer', bill.customer], ['Account', bill.account], ['Due', bill.due], ['Billed', bill.billed]] as [label, value]}{#if value}<i><b>{label}</b> {value}</i>{/if}{/each}
              {#each bill.accounts ?? [] as a (a.number)}<i><b>{a.number}</b> {a.amount || '—'}</i>{/each}
            {/if}
            {#if duplicateIds.has(o.id)}<strong class="warning">Possible duplicate</strong>{/if}
            {#if o.purchase?.outcome === 'failed'}<strong class="warning">Extraction failed</strong>{/if}
          </div>
        {/if}
      </div>
      {#if findOpen}<div class="find"><input bind:value={findTerm} placeholder="Find in this email" aria-label="Find in this email"></div>{/if}
      <div class="paneBody"><div class="messageBody" class:compact={compactBody} class:empty={emptyBody}>
        {#if atts.length || attNote}<div class="atts">{#if atts.length}<b>{atts.length} attachment{atts.length === 1 ? '' : 's'}</b>{/if}{#each atts as a, i (a.id || `n${i}`)}<span class="att">{#if a.id}{#if kindOf(a)}<button class="nm" class:on={preview?.id === a.id} onclick={() => (preview = preview?.id === a.id ? null : a)} title="Preview">{kindOf(a) === 'pdf' ? '📄' : '🖼'} {a.name}{#if a.size}<small>{kb(a.size)}</small>{/if}</button><a class="dl" href={attUrl(a)} target="_blank" rel="noopener noreferrer" title="Open in new tab" aria-label={`Open ${a.name} in new tab`}>↗</a>{:else}<a href={attUrl(a, true)} title="Download">📎 {a.name}{#if a.size}<small>{kb(a.size)}</small>{/if}</a>{/if}<a class="dl" href={attUrl(a, true)} download={a.name} title="Download" aria-label={`Download ${a.name}`}>⬇</a>{:else}<span title="Download unavailable">{a.name.toLowerCase().endsWith(".pdf") ? '📄' : '📎'} {a.name}</span>{/if}</span>{/each}{#if attNote}<small class="muted">{attNote}</small>{/if}</div>{/if}
        {#if body?.note && !preview && !(o.attachments && senderAddress(o) === 'sandip.smtp@itspector.com')}<p class="note">{body.note}</p>{/if}
        {#if preview}{@const pv = preview}<div class="pvbar"><button onclick={() => (preview = null)} title="Back to email (Esc)">← Email</button><strong>{pv.name}</strong><a href={attUrl(pv)} target="_blank" rel="noopener noreferrer">Open in new tab</a><a href={attUrl(pv, true)} download={pv.name}>Download</a></div>
          {#if kindOf(pv) === 'image'}<div class="pvimg"><img src={attUrl(pv)} alt={pv.name}></div>{:else}<iframe title={pv.name} src={attUrl(pv)}></iframe>{/if}
        {:else if !body}<p class="muted pad">Loading…</p>{:else if !emptyBody}<iframe class="emailBody" title="Email body" sandbox="allow-popups allow-popups-to-escape-sandbox" srcdoc={doc(body)}></iframe>{/if}
      </div>
        {#if moreOpen}<SharedRelatedPanel item={o} activeId={o.mid} initial={msgs.filter((m) => bk(m) === bk(o)).map((m) => ({ ...m, id: m.mid }))} accountId={o.accountId} address={o.address} onopen={(r) => show(adopt([{ threadCount: 0, ...r, accountId: o.accountId, address: o.address, box: o.box }])[0])} onchanged={(op, ids, read) => relatedChanged(o, op, ids, read)} onclose={() => (moreOpen = false)} />{/if}
      </div>
    </section>{/if}
  </div>
  {#if asanaFor}<div class="backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) asanaFor = null; }}><form class="sheet" onsubmit={(e) => { e.preventDefault(); createAsana(); }}><h3>Create Asana task</h3><input bind:value={asanaFor.name} aria-label="Title"><label class="rowl">Due <input type="date" bind:value={asanaFor.day}></label><textarea rows="8" bind:value={asanaFor.notes}></textarea><small class="muted">The message is marked read after the task is created.</small><div class="end"><button type="button" onclick={() => (asanaFor = null)}>Cancel</button><button class="primary">Create task</button></div></form></div>{/if}
  {#if compose}{@const c = compose}<div class="backdrop" role="presentation" onclick={(e) => { if (e.target === e.currentTarget) compose = null; }}><form class="sheet" onsubmit={(e) => { e.preventDefault(); sendReply(); }}><h3>{c.residential ? 'Reply with Residential' : 'Reply'}</h3><label>From<select bind:value={compose.from}><option value={c.address}>{c.name} &lt;{c.address}&gt;</option>{#if c.mine && c.mine.toLowerCase() !== c.address}<option value={c.mine}>{c.mine} (you)</option>{/if}</select></label><label>To<input required={c.residential} bind:value={compose.to}></label><label>Subject<input bind:value={compose.subject}></label><textarea rows="10" bind:value={compose.text} placeholder="Write your reply…"></textarea><div class="end"><button type="button" onclick={() => (compose = null)}>Discard</button><button class="send">Send</button></div></form></div>{/if}
</main>
</AppShell>

<style>
  .file-dialog{position:fixed;inset:0;margin:auto;width:min(94vw,960px);height:min(92dvh,760px);padding:0;border:0;border-radius:12px}
  .file-dialog[open]{display:flex;flex-direction:column}
  .file-dialog::backdrop{background:rgb(15 23 42 / 52%)}
  .file-dialog iframe,.file-dialog .pvimg{min-height:0}
  .file-tools{flex-wrap:wrap}
  .file-tools select{flex:1 1 220px;min-width:0;max-width:100%}
  main{color:#29344c;font-size:13px}
  .alert{background:#eef1ff;border:1px solid #cfd8ff;color:#3157de;border-radius:10px;padding:8px 12px;margin-bottom:8px}
  .wrap{display:grid;grid-template-columns:125px minmax(280px,1fr);gap:8px;height:calc(100vh - 96px)}.wrap.reading{grid-template-columns:125px minmax(260px,28%) minmax(0,1fr)}
  .boxes,.list,.pane{background:#fff;border:1px solid #e4e9f2;border-radius:14px;display:flex;flex-direction:column;min-height:0;overflow:auto}
  .boxes{padding:5px;gap:4px}.box span{min-width:0;overflow-wrap:anywhere}.box i{flex:none}.acct{display:flex;flex-direction:column;gap:2px;flex:none}.acct small{color:#8a95a8}.acct small.grp{font-size:10px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;margin:8px 8px 2px;color:#a0a8b8}
  .box{display:flex;justify-content:space-between;align-items:center;border:0;background:none;text-align:left;padding:4px 8px;border-radius:8px;font-weight:600;color:#29344c;cursor:pointer}.box:hover{background:#f4f6fb}.box.on{background:#eef1ff;color:#3157de}.box.all{font-weight:800;padding:6px;gap:4px}.box.sub{padding:4px 6px;gap:4px;min-height:28px;font-size:13px;font-weight:650;letter-spacing:.1px;color:#1f2a44}.box.sub.alt{background:#f6f8fc}.box.sub.read{font-weight:500;color:#5d677d}.box.sub:hover{background:#eef2fa}.box.sub.on{background:#eef1ff;color:#3157de}.sep{display:flex;align-items:center;gap:8px;margin:5px 6px 2px;font-size:10px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;color:#a0a8b8}.sep::after{content:'';flex:1;border-top:1px solid #e4e9f2}.box i{font-style:normal;background:#3157de;color:#fff;border-radius:999px;font-size:11px;padding:1px 7px}.box i.hot{background:#d83a3a}
  .list header,.pane header{display:flex;gap:8px;align-items:center;padding:10px 12px;border-bottom:1px solid #eef0f5}.list header small{color:#8a95a8}.list header{flex-wrap:wrap;padding:8px 12px;gap:8px 10px}.search{display:flex;gap:6px;align-items:center;flex:1 1 260px}.search .on,.bulk .on{background:#eef1ff;color:#3157de}.search input{flex:1;min-width:0;padding:6px 9px;border:1px solid #d8dde8;border-radius:7px;font:inherit}
  .paging,.switches{display:flex;flex-wrap:wrap;align-items:center;gap:4px;min-width:0}
  .paging{margin-left:auto;gap:8px 14px;padding-left:6px}
  .page-nav,.sort-options{display:flex;align-items:center;gap:8px;white-space:nowrap}
  .page-nav small{color:#52617b;font-weight:600}
  .page-size{border-left:1px solid #dce2ef;padding-left:12px}
  .paging button,.switches button{font-size:12px;padding:4px 8px;white-space:nowrap}
  .switches{border:1px solid #dce2ef;background:#f7f9fd;padding:5px;gap:6px;border-radius:10px}
  .switches button:not(.on){background:transparent;border-color:transparent}
  .switches button:not(.on):hover{background:white;border-color:#c0cbea}
  .extra-tools{position:relative;margin-left:auto}
  .extra-tools summary{cursor:pointer;font-size:12px;font-weight:650;color:#43516c;padding:4px 7px}
  .extra-tools>div{display:grid;gap:6px;position:absolute;right:0;top:100%;width:190px;z-index:5;border:1px solid #d9dfeb;border-radius:9px;padding:8px;background:white;box-shadow:0 6px 18px #15234c1c}
  .extra-tools button{text-align:left}
  .page-size{display:inline-flex;align-items:center;gap:7px;white-space:nowrap;color:#253e99;font-size:13px;font-weight:700}.page-size select{appearance:auto;min-width:60px;font:inherit;color:inherit;background:#eef2ff;border:1px solid #859bfa;border-radius:7px;padding:5px 7px;cursor:pointer}
  .tabs{display:flex;gap:6px 10px;flex-wrap:wrap;align-items:center;padding:6px 12px;border-bottom:1px solid #eef0f5}:is(.tabs,.switches) button{display:inline-flex;gap:5px;align-items:center}:is(.tabs,.switches) i{font-style:normal;font-size:11px;background:#f0f2f7;color:#5b6a86;border-radius:99px;padding:0 6px}:is(.tabs,.switches) button.on{background:#3157de;border-color:#3157de;color:#fff}:is(.tabs,.switches) .on i{background:#ffffff33;color:#fff}.switches button.red{color:#d83a3a}.switches button.red i{background:#fde8e8;color:#d83a3a}.switches button.red.on{background:#d83a3a;border-color:#d83a3a;color:#fff}.switches button.red.on i{background:#ffffff33;color:#fff}
  .switches .vsep{height:18px;border-left:1px solid #d9dfeb;margin:0 3px}
  .filters{display:flex;flex-wrap:wrap;gap:8px;align-items:end;padding:8px 12px;border-bottom:1px solid #eef0f5;background:#fafbfd}.filters label{display:grid;gap:2px;font-size:11px;font-weight:700;color:#53607a}.filters .chk{display:flex;align-items:center;gap:5px;padding-bottom:7px}
  .chip{font-size:11px;font-weight:700;border:0;border-radius:6px;padding:2px 7px;background:#f0f2f7;color:#5b6a86;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.addtag{background:none;border:1px dashed #cfd6e4}.addtag:hover,.addtag.on{border-color:#3157de;color:#3157de}.cnote{padding:4px 12px;font-size:11px}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;font-weight:700;color:#43516c;cursor:pointer;font-size:12px}.link{border:0;background:none;color:#3157de;padding:0}
  ul{list-style:none;margin:0;padding:0}li{align-items:start;padding:8px 10px;border-top:1px solid #f1f3f7}li.unread{background:#fbfcff}li.on{background:#eef3ff}
  .ic{border:0;background:none;padding:3px 4px;border-radius:6px;cursor:pointer;line-height:0}.ic:hover{background:#eef1f8}.row{border:0;background:none;text-align:left;display:grid;gap:2px;padding:0;min-width:0;font-weight:500}
  .applied{display:flex;flex-wrap:wrap;gap:4px;padding:6px 12px;overflow-wrap:anywhere}
  li[data-mail]{cursor:pointer;padding-block:6px}
  .subtotal{color:#10603d;font-variant-numeric:tabular-nums}
  .review-card{padding:6px 12px;background:#f8faff;border-bottom:1px solid #dce4ef;overflow-wrap:anywhere}
  .review-card .applied{padding:0;align-items:center;gap:6px}
  .review-card .purchase{margin-top:5px}
  .acts .verify{white-space:nowrap;flex:none}
  .list{container-type:inline-size}
  .fixed-tools{position:sticky;top:0;z-index:50;background:white;flex:none}
  .actions .menu,.bulk .menu{max-height:min(360px,45vh);max-width:calc(100cqw - 20px);box-sizing:border-box}
  .menu .tag{font-size:13px;font-weight:800}
  .review,.suggestions footer,.undo{display:flex;gap:5px;align-items:center;flex-wrap:wrap}
  .page-summary{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;min-width:0}
  .page-summary>*{white-space:nowrap}
  .tools{display:flex;flex:1 1 auto;flex-wrap:wrap;align-items:center;gap:6px 8px;min-width:0}
  .tools>button,.tools select,.sort-options button,.quick summary{font-size:12px;font-weight:600;line-height:16px;padding:4px 8px;border:1px solid #d9dfeb;border-radius:7px;background:#fff;color:#43516c}
  .tools .quick{margin-left:0}.tools .quick>div{right:auto;left:0}
  .tools .quick summary.on{background:#eef1ff;border-color:#b9c6f5;color:#3157de}
  .quick button{justify-content:space-between}
  .review{gap:8px 12px;padding:7px 12px;border-bottom:1px solid #eef0f5}
  .review button,.review input{font-size:11px;padding:3px 6px;border:1px solid #d9dfeb;border-radius:6px;color:#43516c}
  .amount{width:80px}
  .undo{position:fixed;bottom:14px;right:20px;z-index:70;background:#253451;border-radius:10px;padding:6px;max-width:90vw}
  .suggestions{border:0;border-radius:12px;color:#29344c;width:min(560px,92vw);max-height:75vh}
  .suggestions::backdrop{background:#18213f66}
  .suggestions label{display:flex;align-items:center;gap:10px;padding:8px;border-top:1px solid #eef0f5}
  .suggestions footer{position:sticky;bottom:0;background:white;justify-content:end;padding-block:8px}
  .verify{color:#147644;background:#eefaf4;border-color:#a8d7be;font-weight:800}
  .warning{color:#a05200;font-weight:700}
  li:hover{background:#f5f7fb}
  li.focused{box-shadow:inset 3px 0 #3157de}
  .purchase{align-items:center}
  .correction{max-width:420px}
  .correction input{font-size:18px;min-width:0;width:150px;padding:6px;border:1px solid #bcc9df;border-radius:6px}
  .purchase i.total,.purchase button.total{color:#11633c;background:#effaf3;border-color:#bde3cb;min-width:76px;text-align:right;font-size:15px;font-weight:800;font-variant-numeric:tabular-nums}
  .purchase button{color:#43516c;background:#eef3ff;border-color:#bdccee;padding:2px 7px;overflow-wrap:anywhere}
  .columns.filterbar .select-all span:last-child{display:flex;gap:5px;align-items:center;height:30px;color:#53607a;text-transform:none}
  .columns .select-all input{width:16px;height:16px;margin:0}
  @container (max-width:760px){.fixed-tools{position:static}.page-summary{width:100%}.paging{margin-left:0;padding-left:0}.page-size{border:0;padding:0}}
  @media(max-height:630px){.fixed-tools{position:static}}
  li,.columns.filterbar{display:grid;grid-template-columns:72px minmax(0,24fr) 160px minmax(0,14fr) minmax(0,62fr);gap:12px;padding-inline:10px}
  .columns.filterbar label{min-width:0;grid-template-columns:minmax(0,1fr)}
  .columns input,.columns.filterbar select{width:100%;min-width:0;max-width:none;box-sizing:border-box;height:30px;border:1px solid #d9dfeb;border-radius:7px;padding:4px 8px;font-size:12px}

  .actions{display:flex;align-items:center;align-content:flex-start;flex-wrap:wrap;gap:5px;min-width:0}
  .actions .menu.left{min-width:min(240px,80vw)}
  .actions .pick{margin:0;flex:none}
  .purchase{justify-content:flex-start}
  .purchase i{border:1px solid #bdccee}
  @container (max-width:760px){
    .actions{max-width:calc(100cqw - 100px);justify-content:flex-end}
    .actions .rel .menu.left{left:auto;right:0;min-width:min(240px,60cqw)}
    li,.columns.filterbar{grid-template-columns:minmax(0,1fr) auto;gap:6px}
    .cell,.details,.from{grid-column:1/-1;order:1}
    .columns.filterbar{grid-template-columns:1fr 1fr}

  }
  @container (max-width:330px){
    li{grid-template-columns:minmax(0,1fr)}
    .actions{max-width:100%;justify-content:flex-start}
  }
  .date time{color:#485879;font-size:13px;font-weight:600;flex:none;font-variant-numeric:tabular-nums}.search input.year{flex:0 0 76px;width:76px;box-sizing:border-box}.search{flex-wrap:wrap}.search input:first-child{min-width:120px}
  /* Rows: plain table text on white. Colour is kept for tags and warnings. */
  li[data-mail]{padding-block:6px;align-items:center;border-top:1px solid #e6eaf1;font-size:13px;line-height:18px;color:#27324a}
  li .row{font-size:13px;line-height:18px}
  .from{width:100%}
  .row.from{color:#27324a;grid-template-columns:minmax(0,1fr)}
  .from b,.from span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .from b{font-weight:500}
  .from span{font-size:12px;color:#6a7690}
  /* Two lines per email: total, subject and kind; then order, PO, property, recipient and as much message text as fits. */
  .cell{min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
  .headline{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 10px}
  .headline>span{flex:none;font-size:12px;color:#6a7690}
  .subj{min-width:0;max-width:100%}
  .row.subj{display:block;font-weight:500;color:#17213a;cursor:pointer;overflow-wrap:anywhere}
  li.unread .row.subj,li.unread .from b{font-weight:700}
  .facts{display:flex;flex-wrap:wrap;align-items:baseline;gap:0 12px;min-height:18px;font-size:12px;color:#6a7690}
  .facts .snippet{flex:1 1 0;width:0;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#8791a6}
  .facts>span{overflow-wrap:anywhere}
  .facts button{border:0;background:none;padding:0;font-size:12px;font-weight:500;line-height:18px;color:#3157de;text-align:left;overflow-wrap:anywhere}
  .facts button:disabled{color:#9aa4b8;cursor:default}
  .facts button:hover:enabled,button.amt:hover{text-decoration:underline}
  .headline .receipt{color:#147644}
  .headline .warning,.facts .warning{color:#a05200;font-weight:500}
  .details{display:flex;flex-wrap:wrap;align-content:flex-start;gap:4px;min-width:0}
  .details .tag{max-width:100%;box-sizing:border-box;font-size:12px;font-weight:600;line-height:16px;padding:1px 7px;border-radius:4px;overflow-wrap:anywhere}
  .details .guess{border:1px dashed #c3ccdc;background:none;padding:0 6px;font-size:12px;font-weight:500;line-height:16px;border-radius:4px;color:#596987;max-width:100%;overflow-wrap:anywhere}
  .lead{min-width:66px}
  .read-state{flex:none;font-size:12px;font-weight:700;color:#33405a}.read-state.failed{color:#b3261e}
  .amt{border:0;background:none;padding:0;font-size:13px;font-weight:600;line-height:18px;color:#17213a;font-variant-numeric:tabular-nums}
  .amt.none{font-weight:500;color:#3157de}
  .amt small{margin-left:4px;font-size:11px;font-weight:400;color:#6a7690}
  .actions>.verify,.actions .addtag{font-size:12px;font-weight:500;line-height:16px;padding:2px 8px;border:1px solid #d3dae6;border-radius:5px;background:#fff;color:#33405a}
  .actions>.verify:hover:enabled,.actions .addtag:hover{border-color:#3157de;color:#3157de}
  .actions .ic{color:#6a7690}.actions .ic:hover{color:#17213a}
  @container (min-width:761px){
    .headline{flex-wrap:nowrap}.lead{flex:none}
    .row.subj{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  }
  .bulk{flex-wrap:wrap}.bulk .parse{background:#3157de;color:white;border-color:#3157de}
  .purchase{display:flex;flex-wrap:wrap;gap:5px;margin-top:2px}.purchase i{font-style:normal;font-size:12px;font-weight:650;color:#43516c;background:#eef3ff;border-radius:6px;padding:2px 7px}.purchase i b{color:#3157de;margin-right:3px}
  li.pad{display:block;padding:14px}.muted{color:#8a95a8}.err{color:#a5414d}
  .pane header{display:grid;grid-template-columns:auto minmax(0,1fr);align-items:start}.pane header>div:not(.acts){min-width:0}.pane h3{margin:0;font-size:15px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pane header>div>small{display:block;overflow-wrap:anywhere;color:#63718b}.acts{grid-column:1/-1;display:flex;flex-wrap:wrap;justify-content:flex-start;align-items:center;gap:6px 10px;padding-top:7px;scrollbar-width:thin}.del{color:#b53c50}.status button.active{background:#21833f;border-color:#21833f;color:#fff}.asana{background:#fdeeee;border-color:#f5c9cb;color:#d2474c}
  .grp{display:flex;gap:4px;align-items:center;flex-wrap:wrap;max-width:100%}.grp+.grp{padding-left:10px;border-left:1px solid #e4e9f2}.grp.status{justify-content:flex-start}
  .pair{display:flex!important;flex:none!important}.pair>button:first-child{border-radius:7px 0 0 7px}.pair .alt{border-radius:0 7px 7px 0;border-left-width:0;font-size:12px;opacity:.85}.pair .alt:hover{opacity:1}
  .paneBody{display:flex;flex:1;min-height:0}.messageBody{display:flex;flex:1;min-width:0;flex-direction:column}.messageBody.compact>iframe.emailBody{flex:0 0 140px;min-height:80px}.messageBody.empty>.atts{border-bottom:0}.note{margin:0;padding:6px 12px;background:#fff8e6;color:#8a6a1c;font-size:12px}iframe{flex:1;border:0;width:100%;min-height:300px}
  .applied .tag{font-size:15px;font-weight:800;line-height:1.25;padding:2px 9px;overflow-wrap:anywhere}
  .who{font-style:normal;font-size:12px;font-weight:600;color:#43516c;display:inline-flex;gap:5px;align-items:center;white-space:nowrap;margin-left:4px}.who .av{width:18px;height:18px;border-radius:5px;display:grid;place-items:center;background:var(--h);color:#fff;font-size:9px;font-weight:800}.tag{font-style:normal;font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;color:color-mix(in srgb,var(--c) 39%,#101828);background:color-mix(in srgb,var(--c) 13%,#fff);border:1px solid color-mix(in srgb,var(--c) 40%,#fff)}.who{font-style:normal;font-size:11px;color:#53607a;font-weight:600}.guess{font-size:14px;font-weight:800;padding:4px 9px;border-radius:7px;color:#734100;border:1px dashed #a76b00;background:#ffecae;white-space:normal;cursor:pointer}.guess:hover{background:#ffdc76}
  .pane-menu{grid-column:1/-1;height:0;justify-self:start;width:100%}.pane-menu .menu{max-width:100%;box-sizing:border-box;max-height:min(360px,55vh)}
  .rel{position:relative;display:inline-flex}.menu{position:absolute;top:calc(100% + 4px);right:0;z-index:40;min-width:240px;max-height:360px;overflow:auto;background:#fff;border:1px solid #d9dfeb;border-radius:12px;box-shadow:0 10px 30px #1f2a4426;padding:8px;display:grid;gap:4px}
  .menu label{display:flex;gap:7px;align-items:center;cursor:pointer;padding:3px 4px;border-radius:6px}.menu label:hover{background:#f4f6fb}.menu label.hi{background:#eef1ff}.menu .cnt{margin-left:auto;color:#8a95a8;font-size:11px}.save{position:sticky;bottom:-8px;display:grid;gap:4px;margin:0 -8px -8px;padding:8px;background:#fff;border-top:1px solid #eef0f5}.chg{display:flex;gap:6px;align-items:center;font-size:12px}.chg b{color:#168252}.chg b.minus{color:#b43c4c}.chg small{color:#8a95a8}.save .btns{display:flex;justify-content:flex-end;gap:6px}.save .go{background:#3157de;color:#fff;border-color:#3157de}.save button:disabled{opacity:.5}.menu label.cut{margin-bottom:5px;box-shadow:0 5px 0 -4px #d9dfeb}.mi.who{display:flex;gap:8px;align-items:center}.mi.who span:last-child{display:grid}.mi.who small{color:#8a95a8;font-weight:500;font-size:11px}.mi.who .av{width:24px;height:24px;border-radius:7px;display:grid;place-items:center;background:var(--h);color:#fff;font-size:10px;font-weight:800;flex:none}
  .assignment{display:flex;align-items:center;gap:5px;font-size:12px;font-weight:700;flex-wrap:wrap}
  .assignment select{max-width:180px;border:1px solid #d9dfeb;border-radius:7px;background:white;padding:5px;font:inherit;color:inherit}
  .filterbar{display:flex;flex-wrap:wrap;align-items:end;gap:7px;padding:6px 12px;border-bottom:1px solid #eef0f5;background:#fafbfd}.filterbar label{display:grid;gap:2px;min-width:130px}.filterbar label span{font-size:10px;font-weight:800;letter-spacing:.35px;text-transform:uppercase;color:#8a95a8}.filterbar select{height:30px;max-width:220px;border:1px solid #d9dfeb;border-radius:7px;background:#fff;padding:3px 26px 3px 8px;font:inherit;font-size:12px;font-weight:650;color:#29344c}
  .bulk{display:flex;gap:8px;align-items:center;padding:6px 12px;border-bottom:1px solid #eef0f5;background:#fff}.menu.left{right:auto;left:0}.pick{width:16px;height:16px;margin:12px 0 0}li.picked{background:#f3f6ff}.link{border:0;background:none;padding:0;color:#3157de;cursor:pointer;font-weight:700}.tfind{border:1px solid #d9dfeb;border-radius:8px;padding:6px 8px;font:inherit;font-size:12px;position:sticky;top:-8px;z-index:1;background:#fff}.mi{text-align:left;border:0;background:none;padding:6px 8px;border-radius:7px;font-weight:600}.mi:hover{background:#eef3ff}.mi.cur{background:#eef3ff;color:#3157de}.mrow{display:flex;gap:5px;border-top:1px solid #eef0f5;padding-top:6px}.mrow input{flex:1;min-width:0}
  .atts{display:flex;flex-wrap:wrap;gap:6px;align-items:center;max-height:35%;overflow:auto;flex-shrink:0;padding:8px 12px;border-bottom:1px solid #e4e9f2;background:#fafbfd}.atts b{font-size:12px;color:#53607a;margin-right:4px}
  .att{display:inline-flex;align-items:center;border:1px solid #d9dfeb;border-radius:8px;background:#fff;overflow:hidden}.att a{padding:5px 9px;color:#29344c;text-decoration:none;font-size:12.5px;font-weight:600;display:inline-flex;gap:6px;align-items:center;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.att a:hover{background:#eef3ff;color:#3157de}.att small{color:#8a95a8;font-weight:500}.att .dl{border-left:1px solid #e4e9f2;padding:5px 8px}
  .att .nm{border:0;background:none;padding:5px 9px;color:#29344c;font:inherit;font-size:12.5px;font-weight:600;display:inline-flex;gap:6px;align-items:center;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}.att .nm:hover,.att .nm.on{background:#eef3ff;color:#3157de}.att .nm small{color:#8a95a8;font-weight:500}
  .pvbar{display:flex;align-items:center;gap:12px;padding:6px 12px;border-bottom:1px solid #e4e9f2;background:#f6f8fc;font-size:12.5px}.pvbar strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pvbar a{color:#3157de;font-weight:600;text-decoration:none}.pvbar button{border:1px solid #d9dfeb;border-radius:6px;background:#fff;padding:3px 8px;font:inherit;font-weight:600;cursor:pointer}
  .pvimg{flex:1;min-height:300px;overflow:auto;display:flex;align-items:flex-start;justify-content:center;padding:12px;background:#f3f5f9}.pvimg img{max-width:100%;height:auto}
  .backdrop{position:fixed;inset:0;background:#151c2d55;z-index:60;display:grid;place-items:start center;padding:8vh 16px}.sheet{background:#fff;border-radius:14px;padding:18px;width:min(520px,100%);display:grid;gap:9px}.sheet h3{margin:0}
  input,textarea{border:1px solid #d9dfeb;border-radius:7px;padding:6px 8px;font:inherit}.sheet label{display:grid;gap:4px;font-weight:700}.rowl{display:flex!important;gap:6px;align-items:center;font-weight:600;color:#53607a}.end{display:flex;gap:8px;justify-content:flex-end}.primary{background:#e95f63;border-color:#e95f63;color:#fff}.send{background:#3157de;border-color:#3157de;color:#fff}
  @media(max-width:900px){.acct{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr))}.acct .sep{grid-column:1/-1}.wrap,.wrap.reading{grid-template-columns:1fr;height:auto}.wrap.reading .list,.wrap.reading .boxes{display:none}}
</style>
