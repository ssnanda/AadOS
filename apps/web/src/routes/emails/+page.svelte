<script lang="ts">
  import { travelCategories } from '$lib/travel';
  import MailRowIcon from '$lib/components/MailRowIcon.svelte';
  import { enhance } from '$app/forms';
  import { goto, invalidateAll } from '$app/navigation';
  import RuleBuilder from '$lib/components/RuleBuilder.svelte';
  import { onMount, untrack } from 'svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import EmailViewer from '$lib/components/EmailViewer.svelte';
  import AsanaFromEmail from '$lib/components/asana/AsanaFromEmail.svelte';
  import { startAutoSync } from '$lib/sync';
  import { mailAction } from '$lib/mail-action';
  import { recipientLabel } from '$lib/recipients';
  import type { ActionData, PageData } from './$types';
  let { data, form }: { data: PageData; form: ActionData } = $props();
  let viewing = $state<PageData['rows'][number] | null>(null);
  let showFilters = $state(false);
  let headerOpen = $state(false);
  let selected = $state<string[]>([]);
  // Keep the list that was visible when the reader opened. In Unread views, marking the
  // current message read removes it from `rows`; navigation must still retain its position.
  let readingRows = $state<PageData['rows']>([]);
  let acting = $state(false);
  let notice = $state('');
  // Deleted rows disappear at once; the mailbox call and the data reload finish in the background.
  let hidden = $state<string[]>([]);
  let ruleKeys = $state<string[] | null>(null); // rule builder for the selection
  // Row → Asana task (replaces local follow-ups; Asana is the task system).
  let asanaRow = $state<{ key: string; subject: string } | null>(null);
  let saveFor = $state<string | null>(null); // row key whose Save gift card / coupon form is open
  const rows = $derived(data.rows.filter((row) => !hidden.includes(row.key)));

  // Auto sync of the open folder/inbox: on open, on folder change, every 2 minutes while visible.
  let auto: ReturnType<typeof startAutoSync> | undefined;
  // Property payment tabs must import matching read/archived mail too. A normal live refresh only checks Inbox
  // plus unread mail in other folders, which leaves older RentecDirect/Cash App/Zelle history absent from AadOS.
  const syncQuery = () => data.query.q || (data.query.view === 'rentec' ? 'ACH Payment Failed' : data.query.view === 'cashapp' ? 'cash@square.com OR alertnotifications@message.truist.com' : '');
  onMount(() => {
    auto = startAutoSync(() => ({ account: data.query.account, folder: data.query.folder, pipeline: data.query.pipeline, q: syncQuery() }), () => (acting ? undefined : invalidateAll()), '/sync/live', (b) => { syncing = b; if (!b) void fetch('/emails/prefetch', { method: 'POST' }).catch(() => undefined); });
    void auto.run();
    return () => auto?.stop();
  });
  $effect(() => { void [data.query.account, data.query.folder, data.query.pipeline, data.query.q, data.query.view]; untrack(() => void auto?.run()); });
  // While reading, load the next email's body ahead of time (not marked seen), so ↓ opens instantly.
  // Its remote images are warmed into the browser cache too (no referrer, like the viewer frame).
  const warmImages = (html: string) => {
    for (const [, src] of [...html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)].slice(0, 40)) {
      const img = new Image(); img.referrerPolicy = 'no-referrer'; img.src = src.replace(/&amp;/g, '&');
    }
  };
  $effect(() => { const next = viewing ? rows[viewingIndex + 1] : undefined; if (next) untrack(() => void fetch(`/pipelines/${next.pipelineId}/message/${encodeURIComponent(next.messageId)}?prefetch=1`).then((r) => (r.ok ? r.json() : null)).then((b) => b?.html && warmImages(b.html)).catch(() => undefined)); });

  // Unread, Recent (newest 10), active property tiles, All mail. Leads stays hidden when empty.
  // Needs attention / People / Bills / Bulk are no longer tabs; their ?view= links still work.
  const TABS = [['unread', 'Unread', 'Unread: every message the mail provider currently marks unread'], ['unread-today', 'Today', 'Unread received today (your AadOS time zone)'], ['unread-week', 'Last week', 'Unread received yesterday through 7 days ago'], ['unread-month', 'Last month', 'Unread received 8–30 days ago'], ['unread-older', 'Month before', 'Unread received 31–60 days ago'], ['recent', 'Recent', 'Recent: the newest 10 messages across the selected account scope'], ['statements', 'STMT', 'Bank and credit-card statement notices across all inboxes'], ['cc', 'CC', 'Credit-card purchases, debits and credits across all inboxes'], ['disputes', 'Dispute', 'Credit-card alerts explicitly marked for dispute'], ['unsure', 'Not sure', 'Credit-card alerts parked as Not sure: decide later (Dispute or Recognized)'], ['leads', '🏠 Leads', 'Leads: rental prospect mail from listing sites when the sender/subject identifies a lead, inquiry, message, tour, showing or application'], ['scans', '🖨 Scanned Docs', 'Scanned Docs: subject says “Scan from”, “Scanned from” or “scan … reception”; or sender is sandip.smtp@itspector.com with “scan” in the subject'], ['rentec', '🏦 Rentec', 'Rentec: mail from rentecdirect.com (except applications@) whose subject says failed, returned, rejected, declined, NSF, insufficient funds or reversed. Count = not handled'], ['cashapp', '💸 P2P', 'P2P payments to post. Includes: Cash App — from cash@square.com or sender name “Cash App”, subject “Payment received”, “sent you $”, “You accepted $” or “paid you $” (excludes Payment sent and statements). Zelle — subject “Money was sent to you with Zelle”, sent to mansasinghllc@gmail.com. Count = not posted'], ['attention', 'Needs attention', ''], ['people', 'People', ''], ['bills', 'Bills & renewals', ''], ['bulk', 'Bulk', ''], ['all', 'All mail', 'All mail: every stored message in the selected account scope']] as const;
  const tabCount = (v: string) => ({ all: data.counts.all, unread: data.counts.unread, 'unread-today': data.counts.unreadToday, 'unread-week': data.counts.unreadWeek, 'unread-month': data.counts.unreadMonth, 'unread-older': data.counts.unreadOlder, recent: data.counts.recent, statements: data.counts.statements, cc: data.counts.cc, disputes: data.counts.disputes, unsure: data.counts.unsure, leads: data.counts.leads, scans: data.counts.scans, rentec: data.counts.rentec, cashapp: data.counts.cashapp, attention: data.counts.attention, people: data.counts.people, bills: data.counts.bills, bulk: data.counts.bulk } as Record<string, number>)[v] ?? 0;
  const SHOWN = ['unread', 'unread-today', 'unread-week', 'unread-month', 'unread-older', 'recent', 'statements', 'cc', 'disputes', 'unsure', 'leads', 'scans', 'rentec', 'cashapp', 'all'];
  // P2P (Cash App, Zelle): mark payments posted. Rentec: mark ACH failures handled (same local flag).
  const payTab = $derived(data.query.view === 'cashapp' || data.query.view === 'rentec');
  const postedLabel = $derived(data.query.view === 'rentec' ? 'Handled' : 'Posted');
  const canPost = (r: { achFailure: boolean }) => data.query.view === 'cashapp' || (data.query.view === 'rentec' && r.achFailure);
  // Age tabs (Today … Month before) hide when empty, or when they hold every unread message (Unread already shows them).
  const AGE = ['unread-today', 'unread-week', 'unread-month', 'unread-older'];
  const ageHidden = (v: string) => AGE.includes(v) && v !== data.query.view && (tabCount(v) === 0 || tabCount(v) === data.counts.unread);
  const tabs = $derived(TABS.filter(([v]) => (SHOWN.includes(v) || v === data.query.view) && !ageHidden(v) && (v !== 'leads' || tabCount(v) > 0) && (v !== 'scans' || tabCount(v) > 0 || v === data.query.view) && (v !== 'unsure' || tabCount(v) > 0 || v === data.query.view) && (v !== 'rentec' || tabCount(v) > 0 || v === data.query.view) && (v !== 'cashapp' || tabCount(v) > 0 || v === data.query.view)));
  // Keeps every active filter when switching view/page, so "back" always lands on the same list.
  // Live search: navigate 1 s after typing stops; Escape clears and reloads. The box keeps its own text so a
  // finishing navigation never overwrites what is still being typed.
  let qText = $state('');
  let qInput: HTMLInputElement | undefined = $state();
  let qTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => { const q = data.query.q || ''; if (untrack(() => document.activeElement !== qInput || !qTimer)) qText = q; });
  const yearPattern = /^(19|20)\d{2}$/;
  const receivedYear = $derived(data.query.from?.endsWith('-01-01') && data.query.to === data.query.from.slice(0, 4) + '-12-31' ? data.query.from.slice(0, 4) : '');
  const setYear = (year: string, q = qText.trim()) => {
    if (year && !yearPattern.test(year)) return;
    clearTimeout(qTimer);
    qTimer = undefined;
    const allMail = year && data.query.view?.startsWith('unread');
    return goto(href({ ...(allMail ? { view: 'all' } : {}), q, from: year ? year + '-01-01' : '', to: year ? year + '-12-31' : '' }), { keepFocus: true, noScroll: true, replaceState: true });
  };
  const runSearch = async (q: string) => {
    clearTimeout(qTimer);
    qTimer = undefined;
    if (!data.query.searchScope && yearPattern.test(q.trim())) {
      qText = '';
      return setYear(q.trim(), '');
    }
    if (q.trim() !== (data.query.q || '')) await goto(href({ q: q.trim() }), { keepFocus: true, noScroll: true, replaceState: true });
  };
  const onSearchInput = () => { clearTimeout(qTimer); qTimer = setTimeout(() => runSearch(qText), 1000); };
  const onSearchKey = async (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault(); clearTimeout(qTimer); qTimer = undefined; qText = '';
    if (data.query.q) await goto(href({ q: '' }), { keepFocus: true, noScroll: true, replaceState: true }); else await invalidateAll();
  };
  // List header: a filter box per column (From, Subject, Body, Mailbox) and a date range. Typing filters 0.6 s after the
  // last key; Enter applies now, Escape clears that box. Like the search box, a box keeps its own text while typing.
  const COLS = ['sender', 'subject', 'body', 'mailbox'] as const;
  type Col = (typeof COLS)[number];
  let col = $state<Record<Col, string>>({ sender: '', subject: '', body: '', mailbox: '' });
  let colTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => { const v = { sender: data.query.sender || '', subject: data.query.subject || '', body: data.query.body || '', mailbox: data.query.mailbox || '' }; untrack(() => { if (!colTimer) col = v; }); });
  const runCols = () => { clearTimeout(colTimer); colTimer = undefined; if (COLS.every((k) => col[k].trim() === (data.query[k] || ''))) return; void goto(href({ sender: col.sender.trim(), subject: col.subject.trim(), body: col.body.trim(), mailbox: col.mailbox.trim() }), { keepFocus: true, noScroll: true, replaceState: true }); };
  const onColInput = () => { clearTimeout(colTimer); colTimer = setTimeout(runCols, 600); };
  const onColKey = (e: KeyboardEvent, k: Col) => { if (e.key === 'Enter') { e.preventDefault(); runCols(); } else if (e.key === 'Escape') { e.preventDefault(); col[k] = ''; runCols(); } };
  const DATES = [['', 'Any date'], ['1', 'Last day'], ['7', '7 days'], ['30', '30 days'], ['90', '90 days'], ['365', '1 year']] as const;
  const sinceDay = (days: number) => { const t = new Date(Date.now() - days * 86_400_000); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
  const dateSel = $derived(data.query.to ? 'custom' : data.query.from ? (DATES.find(([d]) => d && sinceDay(+d) === data.query.from)?.[0] ?? 'custom') : '');
  const colFiltered = $derived(Boolean(data.query.sender || data.query.subject || data.query.body || data.query.mailbox || data.query.from || data.query.to));
  const href = (over: Record<string, string | number>) => {
    const q = new URLSearchParams();
    const merged: Record<string, string | number | undefined> = { ...data.query, page: 1, ...over };
    for (const [k, v] of Object.entries(merged)) {
      if (!v || (k === 'view' && v === 'unread') || (k === 'page' && v === 1) || (k === 'pageSize' && Number(v) === 50)) continue;
      q.set(k, k === 'pageSize' && v === -1 ? 'all' : String(v));
    }
    const s = q.toString();
    return s ? `?${s}` : '?';
  };
  // Switching tabs starts a fresh, unsearched list (the P2P "All mail" link keeps the search on purpose).
  const viewHref = (view: string) => href(view === 'all' ? { view, q: '', searchScope: '' } : { view, q: '', searchScope: '', sender: '', subject: '', body: '', mailbox: '', from: '', to: '', read: '', category: '', thread: '', ...(['leads', 'scans', 'rentec', 'cashapp', 'cc', 'statements', 'disputes', 'unsure'].includes(view) ? { folder: '' } : {}) });
  const unreadHref = (over: Record<string, string>) => href({ view: 'unread', sender: '', subject: '', body: '', mailbox: '', from: '', to: '', read: '', category: '', thread: '', ...over });
  const hasFilters = $derived(Boolean(data.query.account || data.query.provider || data.query.sender || data.query.subject || data.query.body || data.query.mailbox || data.query.from || data.query.to || data.query.read || data.query.category || data.query.pipeline || data.query.thread || data.query.q));
  // Row date on the left: always date + time of day ("Jul 9 · 3:42 PM"; year added when not this year).
  const stamp = (iso: string) => { const d = new Date(iso); return `${d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })} · ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`; };
  const name = (s: string) => s.replace(/<[^>]*>/g, '').replace(/["']/g, '').trim() || s;
  const bad = $derived(data.accounts.filter((a) => a.lastError));
  // Header: when each account was last checked, and a button per folder with unread mail (all accounts).
  let syncing = $state(false);
  const clock = (iso: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'never');
  const checkedOf = (a: (typeof data.accounts)[number]) => [a.lastSync, a.unreadCheckedAt].filter(Boolean).sort().pop() || '';
  const lastChecked = $derived(data.accounts.map(checkedOf).filter(Boolean).sort().pop() || '');
  const shellAccounts = $derived((data.shell?.accounts ?? []) as { id: string; provider: string; email: string; unread: number; folders: { id: string; name: string; unread: number }[] }[]);
  const unreadFolders = $derived(shellAccounts.flatMap((a) => a.folders.filter((f) => f.unread > 0).map((f) => ({ account: a, folder: f }))));
  async function checkNow() {
    if (syncing) return;
    syncing = true;
    try { await fetch('/sync/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ account: data.query.account, folder: data.query.folder, pipeline: data.query.pipeline, force: true }) }); await invalidateAll(); }
    finally { syncing = false; }
  }
  // Undo the newest mailbox change (delete → back from Trash, mark read/unread). Same endpoint as the phone's shake to undo.
  async function undoLast() {
    const latest = await fetch('/emails/undo').then((r) => r.json()).catch(() => null);
    if (!latest?.undo) { alert('Nothing to undo.'); return; }
    if (!confirm(`Undo?\n\n${latest.undo.label}`)) return;
    const r = await fetch('/emails/undo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: latest.undo.id }) }).then((x) => x.json()).catch(() => ({ error: 'Undo failed.' }));
    hidden = [];
    await invalidateAll();
    alert(r.message || r.error || 'Done.');
  }
  function undoKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !(t && (t.isContentEditable || /^(input|textarea|select)$/i.test(t.tagName)))) { e.preventDefault(); void undoLast(); }
  }
  const allShown = $derived(rows.length > 0 && selected.length === rows.length);
  const viewingIndex = $derived(viewing ? readingRows.findIndex((r) => r.key === viewing?.key) : -1);
  // Opening a message marks it read in the mailbox; reflect that immediately in the preview.
  const openViewing = (row: PageData['rows'][number], keepOrder = false) => {
    if (!keepOrder || !readingRows.some((r) => r.key === row.key)) readingRows = [...rows];
    viewing = { ...row, unread: false };
  };
  const toggle = (key: string, checked: boolean) => selected = checked ? [...new Set([...selected, key])] : selected.filter((x) => x !== key);
  const toggleAll = (checked: boolean) => selected = checked ? rows.map((r) => r.key) : [];
  // Rentec: select shown rows by failure kind (ACH return vs card attempt) from the body's "Message:" line.
  const failureKeys = (kind: 'ach' | 'cc') => rows.filter((r) => data.failures?.[r.key]?.kind === kind).map((r) => r.key);
  const kindAll = (kind: 'ach' | 'cc') => { const k = failureKeys(kind); return k.length > 0 && k.every((x) => selected.includes(x)); };
  const toggleKind = (kind: 'ach' | 'cc', checked: boolean) => { const k = failureKeys(kind); selected = checked ? [...new Set([...selected, ...k])] : selected.filter((x) => !k.includes(x)); };
  // Background sync reloads rows every few seconds: keep selections that are still visible instead of clearing them.
  $effect(() => { const visible = new Set(rows.map((row) => row.key)); untrack(() => { const kept = selected.filter((k) => visible.has(k)); if (kept.length !== selected.length) selected = kept; }); });
  async function act(op: string, keys = selected, value = '') {
    const deleting = op === 'delete';
    // Deletes never wait for each other (the row is already gone); other actions run one at a time.
    if (!keys.length || (acting && !deleting)) return false;
    // A single delete is recoverable from the provider's Trash, so only bulk deletes ask first.
    if (deleting && keys.length > 1 && !confirm(`Move ${keys.length} emails to Trash in Gmail/Zoho?`)) return false;
    if (deleting) { hidden = [...hidden, ...keys]; selected = selected.filter((key) => !keys.includes(key)); }
    else acting = true;
    const result = await mailAction(op, keys, value);
    if (!deleting) acting = false;
    notice = result.message;
    if (!result.ok) { if (deleting) hidden = hidden.filter((key) => !keys.includes(key)); return false; }
    selected = selected.filter((key) => !keys.includes(key));
    if (deleting) void invalidateAll(); else await invalidateAll();
    return true;
  }
  // Leads tab: prospect name/phone/email per row (Rent.com from the body; Zillow via its contact link). Looked up once.
  type Lead = { name: string; phone: string; email: string; url: string; source: string; error: string; ajopsId?: number; scam?: string };
  let leads = $state<Record<string, Lead | 'loading'>>({});
  let ajops = $state<{ configured: boolean; url: string }>({ configured: false, url: '' });
  let addingAjops = $state(false);
  const ajopsHref = (id: number) => (ajops.url ? `${ajops.url}/leads/${id}` : '');
  // Leads → AJOps (owner's click only). Existing AJOps leads with the same email/phone are linked, not duplicated.
  async function addAjops(keys: string[]) {
    if (!keys.length || addingAjops) return;
    addingAjops = true;
    try {
      const res = await fetch('/emails/leads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'ajops', keys }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { notice = body.error || 'Could not add to AJOps.'; return; }
      const r = body.results as { key: string; status: string; id: number; error: string }[];
      for (const x of r) { const c = leads[x.key]; if (x.id && c && c !== 'loading') leads[x.key] = { ...c, ajopsId: x.id }; }
      const n = (s: string) => r.filter((x) => x.status === s).length;
      const fails = r.filter((x) => x.status === 'failed' || x.status === 'skipped');
      notice = `AJOps: ${n('created')} added, ${n('exists')} already there${fails.length ? `, ${fails.length} not added (${[...new Set(fails.map((x) => x.error))].join('; ')})` : ''}.`;
    } finally { addingAjops = false; }
  }
  async function loadLeads(keys: string[], force = false) {
    if (!keys.length) return;
    for (const k of keys) leads[k] = 'loading';
    try {
      const res = await fetch('/emails/leads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keys, force }) });
      const body = await res.json().catch(() => ({}));
      if (body.ajops) ajops = body.ajops;
      for (const k of keys) leads[k] = body.contacts?.[k] ?? { name: '', phone: '', email: '', url: '', source: '', error: body.error || 'Not found.' };
    } catch { for (const k of keys) delete leads[k]; }
  }
  $effect(() => { if (data.query.view !== 'leads') return; const keys = rows.map((r) => r.key); untrack(() => loadLeads(keys.filter((k) => !leads[k]))); });
  // Leads tab: residential reply to every selected email. Preview first (recipients, skips, errors); send only on confirm.
  // mode "all" = all-in-one: add to AJOps → residential reply → move the email to Trash. Each step runs only if the
  // previous one worked for that email, so nothing is deleted without its prospect in AJOps and the reply sent.
  type ResRow = { key: string; to: string; cc: string; subject: string; status: 'ready' | 'sent' | 'skipped' | 'failed'; error: string; steps?: string };
  let resBulk = $state<{ mode: 'reply' | 'all'; phase: 'loading' | 'preview' | 'sending' | 'done'; rows: ResRow[]; from: string; template: string; error: string } | null>(null);
  async function residentialCall(keys: string[], send: boolean) {
    const res = await fetch('/emails/tools', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'residentialBulk', keys, send }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body as { templateTitle: string; from: string; results: ResRow[] };
  }
  // All-in-one may reuse a lead already linked to AJOps, but creating a new AJOps lead requires a phone number.
  const canRunAllInOne = (key: string) => { const c = leads[key]; return Boolean(c && c !== 'loading' && !c.scam && (c.phone || c.ajopsId)); };
  async function previewResidential(keys = [...selected], mode: 'reply' | 'all' = 'reply') {
    if (!keys.length || (resBulk && resBulk.phase === 'sending')) return;
    resBulk = { mode, phase: 'loading', rows: [], from: '', template: '', error: '' };
    queueMicrotask(() => document.querySelector('.resbulk')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    try {
      await loadLeads(keys.filter((k) => !leads[k] || leads[k] === 'loading')); // scam check + contacts are saved before the server reads them
      const r = await residentialCall(keys, false);
      // All-in-one never creates an email-only AJOps lead; without a phone the email is left alone.
      const rows = mode === 'all' ? r.results.map((x) => x.status === 'ready' && !canRunAllInOne(x.key) ? { ...x, status: 'skipped' as const, error: 'No phone number found for AJOps.' } : x) : r.results;
      resBulk = { mode, phase: 'preview', rows, from: r.from, template: r.templateTitle, error: '' };
    } catch (e) { resBulk = { mode, phase: 'preview', rows: [], from: '', template: '', error: e instanceof Error ? e.message : 'Failed.' }; }
  }
  // Moves emails to Trash like the Delete button (Undo still works), without asking again.
  async function trashKeys(keys: string[]) {
    if (!keys.length) return true;
    hidden = [...hidden, ...keys]; selected = selected.filter((k) => !keys.includes(k));
    if (viewing && keys.includes(viewing.key)) viewing = null;
    const r = await mailAction('delete', keys);
    if (!r.ok) { hidden = hidden.filter((k) => !keys.includes(k)); notice = r.message || 'Delete failed.'; return false; }
    void invalidateAll();
    return true;
  }
  async function sendResidential() {
    if (!resBulk || resBulk.phase !== 'preview') return;
    const keys = resBulk.rows.filter((r) => r.status === 'ready').map((r) => r.key);
    const all = resBulk.mode === 'all';
    if (!keys.length || !confirm(all ? `For ${keys.length} email${keys.length === 1 ? '' : 's'}: add to AJOps, send the residential reply, then move the email to Trash?` : `Send the residential template to ${keys.length} prospect${keys.length === 1 ? '' : 's'}?`)) return;
    resBulk.phase = 'sending';
    try {
      if (!all) {
        const r = await residentialCall(keys, true);
        resBulk = { ...resBulk, phase: 'done', rows: r.results, error: '' };
        notice = `Residential reply sent to ${r.results.filter((x) => x.status === 'sent').length} of ${keys.length}.`;
        selected = selected.filter((k) => !r.results.some((x) => x.key === k && x.status === 'sent'));
        void invalidateAll();
        return;
      }
      const res = await fetch('/emails/leads', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: 'allInOne', keys }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      const aj = new Map((body.ajops as { key: string; status: string; id: number; error: string }[]).map((x) => [x.key, x]));
      const rep = new Map((body.replies as ResRow[]).map((x) => [x.key, x]));
      for (const x of aj.values()) { const c = leads[x.key]; if (x.id && c && c !== 'loading') leads[x.key] = { ...c, ajopsId: x.id }; }
      // Trash only emails whose reply went out (or whose prospect was already replied to earlier in this batch).
      const done = keys.filter((k) => rep.get(k)?.status === 'sent' || (rep.get(k)?.status === 'skipped' && aj.get(k)?.id));
      const trashed = await trashKeys(done);
      const rowsOut = resBulk.rows.map((row) => {
        if (!keys.includes(row.key)) return row;
        const a = aj.get(row.key), r = rep.get(row.key);
        const okA = a && (a.status === 'created' || a.status === 'exists');
        const steps = [okA ? `AJOps ${a!.status === 'created' ? '+' : '✓'}#${a!.id}` : `AJOps ✕`, r ? (r.status === 'sent' ? 'Sent' : r.status === 'skipped' ? 'Dup' : 'Send ✕') : '', done.includes(row.key) && trashed ? 'Deleted' : ''].filter(Boolean).join(' · ');
        const failed = !okA || !r || r.status === 'failed';
        return { ...row, status: failed ? 'failed' as const : 'sent' as const, steps, error: !okA ? (a?.error || 'Not added to AJOps.') : r?.status === 'failed' ? r.error : '' };
      });
      resBulk = { ...resBulk, phase: 'done', rows: rowsOut, error: '' };
      notice = `All-in-one: ${done.length} of ${keys.length} added, replied and deleted.`;
    } catch (e) { resBulk = { ...resBulk, phase: 'preview', error: e instanceof Error ? e.message : 'Failed.' }; }
  }
  function move(offset: number) { const row = readingRows[viewingIndex + offset]; if (row) openViewing(row, true); }
  async function deleteViewing() {
    if (!viewing) return;
    const current = viewing;
    const replacement = readingRows[viewingIndex + 1] ?? readingRows[viewingIndex - 1] ?? null;
    if (replacement) openViewing(replacement, true); else viewing = null;
    if (!(await act('delete', [current.key]))) viewing = current;
  }
  async function deleteViewingClose() {
    if (!viewing) return;
    const current = viewing;
    viewing = null;
    if (!(await act('delete', [current.key]))) viewing = current;
  }
  // Mark unread is the stop-reading action: return to the list instead of advancing.
  async function markViewingUnread() {
    if (!viewing) return;
    const current = viewing;
    if (await act('mark-unread', [current.key])) viewing = null;
  }
  // Opening marks an email seen; this leaves it unread (also in the mailbox) and moves on.
  async function keepUnreadNext() {
    if (!viewing) return;
    const current = viewing;
    const next = readingRows[viewingIndex + 1];
    if (next) openViewing(next, true); else viewing = null;
    await act('mark-unread', [current.key]);
  }
  async function resolveViewing() {
    if (!viewing) return;
    const current = viewing;
    const resolving = !current.posted;
    const replacement = readingRows[viewingIndex + 1] ?? readingRows[viewingIndex - 1] ?? null;
    if (await act(resolving ? 'posted' : 'clear-posted', [current.key])) {
      if (resolving && data.query.read !== 'all') {
        if (replacement) openViewing(replacement); else viewing = null;
      } else viewing = { ...current, posted: resolving ? new Date().toISOString() : '' };
    }
  }
</script>
<svelte:window onkeydown={(e) => { if (e.key === 'Escape' && (headerOpen || showFilters || saveFor)) { headerOpen = false; showFilters = false; saveFor = null; } else undoKey(e); }} />
{#if asanaRow}<AsanaFromEmail emailKey={asanaRow.key} subject={asanaRow.subject} onclose={() => (asanaRow = null)} oncreated={(note) => { notice = note; invalidateAll(); }} />{/if}
{#if ruleKeys}<RuleBuilder keys={ruleKeys} onclose={() => (ruleKeys = null)} onsaved={(m) => alert(m)} />{/if}
<svelte:head><title>Emails · AadOS</title></svelte:head>
<AppShell title="Emails">
<main class:previewing={Boolean(viewing)} class:scoped={Boolean(data.query.account)}>
  <header class:open={headerOpen}>
    <div><div class="title-row"><form class="find" method="GET" onsubmit={(e) => { e.preventDefault(); runSearch(qText); }}><span>⌕</span><select aria-label="Search in" value={data.query.searchScope} onchange={(e) => goto(href({ searchScope: e.currentTarget.value }), { keepFocus: true, noScroll: true, replaceState: true })}><option value="">Generic</option><option value="subject">Subject</option><option value="body">Body</option></select><input type="search" name="q" bind:this={qInput} bind:value={qText} oninput={onSearchInput} onkeydown={onSearchKey} placeholder="Search all accounts…" aria-label="Search all accounts">
    {#each Object.entries({ view: data.query.view === 'unread' ? '' : data.query.view, account: data.query.account, category: data.query.category, read: data.query.read, sender: data.query.sender, subject: data.query.subject, body: data.query.body, mailbox: data.query.mailbox, from: data.query.from, to: data.query.to, pipeline: data.query.pipeline, thread: data.query.thread, folder: data.query.folder, searchScope: data.query.searchScope }) as [k, v] (k)}{#if v}<input type="hidden" name={k} value={v}>{/if}{/each}
    {#if data.query.view === 'all'}<button type="button" class="link" onclick={() => showFilters = !showFilters}>Filters{hasFilters ? ' •' : ''}</button>{/if}</form>
      {#if data.query.view !== 'recent'}<label class="page-size">Emails per page
      <select aria-label="Emails per page" title="Emails per page" value={data.query.pageSize === -1 ? 'all' : String(data.query.pageSize)} onchange={(e) => goto(href({ pageSize: e.currentTarget.value }))}>
        {#each ['50', '100', '200', '500', 'all'] as size}<option value={size}>{size === 'all' ? 'All' : size}</option>{/each}
      </select>
      </label>{/if}
      <button class="header-toggle" aria-expanded={headerOpen} aria-controls="email-header-details" onclick={() => headerOpen = !headerOpen}>{headerOpen ? 'Hide' : 'Accounts'} <span>{headerOpen ? '▴' : '▾'}</span></button><button class="header-toggle" style="margin-left:0" onclick={undoLast} title="Undo the last delete / read / unread (⌘Z)">↶ Undo</button><a class="header-toggle" style="margin-left:0;text-decoration:none" href="/settings/rules" title="Rules">R</a></div><div class="header-details" id="email-header-details"><p>{data.accounts.length} account{data.accounts.length === 1 ? '' : 's'} · {data.counts.unread} unread · {data.counts.needsReply} need a reply · {syncing ? 'checking all folders…' : `checked ${clock(lastChecked)}`} <button class="link" onclick={checkNow} disabled={syncing}>↻ Check now</button></p>
      {#if data.accounts.length}<div class="checked">{#each data.accounts as a (a.id)}{@const sh = shellAccounts.find((x) => x.id === a.id)}<a class="acct" class:err={Boolean(a.lastError)} class:zero={!sh?.unread} href={unreadHref({ account: a.id, folder: '' })} title={a.lastError || `${a.email} · last check ${clock(checkedOf(a))}`}><i class={a.provider}>{a.provider === 'gmail' ? 'G' : a.provider === 'outlook' ? 'O' : 'Z'}</i>{a.email.split('@')[0]}{#if sh?.unread}<b>{sh.unread}</b>{/if}<small>{a.paused ? 'paused' : a.lastError ? 'error' : clock(checkedOf(a))}</small></a>{/each}</div>{/if}
      {#if unreadFolders.length}<div class="ufolders"><small>Unread</small>{#each unreadFolders as u (`${u.account.id}:${u.folder.id}`)}<a class:on={data.query.account === u.account.id && data.query.folder === u.folder.id} href={unreadHref({ account: u.account.id, folder: u.folder.id })} title={u.account.email}><i class={u.account.provider}>{u.account.provider === 'gmail' ? 'G' : u.account.provider === 'outlook' ? 'O' : 'Z'}</i>{u.folder.name.replace(/^inbox\//i, '')}<b>{u.folder.unread}</b></a>{/each}</div>{/if}
    </div></div>
  </header>
  {#if data.accounts.length === 0}<div class="empty">No accounts connected. <a href="/settings/emails">Connect Gmail or Zoho in Settings → Emails</a>.</div>{:else}
  {#each bad as a (a.id)}<div class="alert">{a.provider === 'gmail' ? 'Gmail' : a.provider === 'outlook' ? 'Outlook' : 'Zoho'} · {a.email}: {a.lastError} · <a href={`/settings/emails#acct-${a.id}`}>Fix in Settings</a></div>{/each}
  {#if form && 'error' in form && form.error}<div class="alert">{form.error}</div>{/if}
  {#if notice}<div class="alert">{notice}{#if /read-only access/.test(notice)} <a href="/settings/emails">Open Settings</a>{/if} <button class="link" onclick={() => notice = ''}>Dismiss</button></div>{/if}

  {#if data.query.view === 'all' && showFilters}
  <form class="filters" method="GET">
    <input type="hidden" name="pageSize" value={data.query.pageSize === -1 ? 'all' : data.query.pageSize}>
    <input type="hidden" name="view" value="all">{#if data.query.q}<input type="hidden" name="q" value={data.query.q}>{/if}{#if data.query.searchScope}<input type="hidden" name="searchScope" value={data.query.searchScope}>{/if}
    <label>Account<select name="account"><option value="">All</option>{#each data.accounts as a (a.id)}<option value={a.id} selected={data.query.account === a.id}>{a.provider === 'gmail' ? 'Gmail' : a.provider === 'outlook' ? 'Outlook' : 'Zoho'} · {a.email}</option>{/each}</select></label>
    <label>Category<select name="category"><option value="">All</option>{#each data.categories as c (c)}<option selected={data.query.category === c}>{c}</option>{/each}</select></label>
    <label>Status<select name="read"><option value="">Any</option><option value="unread" selected={data.query.read === 'unread'}>Unread</option><option value="read" selected={data.query.read === 'read'}>Read</option></select></label>
    <label>View<select name="pipeline"><option value="">Any</option>{#each data.views as v (v.id)}<option value={v.id} selected={data.query.pipeline === v.id}>{v.name}</option>{/each}</select></label>
    <label>Sender<input name="sender" value={data.query.sender} placeholder="name or address"></label>
    <label>From<input type="date" name="from" value={data.query.from}></label><label>To<input type="date" name="to" value={data.query.to}></label>
    <div class="go"><button class="btn">Apply</button>{#if hasFilters}<a class="link" href={href({ account: '', provider: '', sender: '', subject: '', body: '', mailbox: '', from: '', to: '', read: '', category: '', pipeline: '', thread: '', q: '', searchScope: '' })}>Clear</a>{/if}</div>
  </form>{/if}

  <div class="navrow">
  {#if data.query.account}{@const acc = data.accounts.find((a) => a.id === data.query.account)}<div class="scopebar"><span class="provider {acc?.provider}">{acc?.provider === 'gmail' ? 'G' : acc?.provider === 'outlook' ? 'O' : 'Z'}</span><strong>{acc?.email || data.query.account}</strong>{#if data.query.folder}<span class="fold">› {data.folderName}</span><a href={href({ folder: '' })}>✕ Folder</a>{/if}<a href={href({ account: '', folder: '' })} aria-label="Show all inboxes">✕ All inboxes</a></div>{/if}

  <nav class="tabs" aria-label="Message status">{#each tabs as [v, label, hint] (v)}<a class:on={data.query.view === v} class:secondary={v === 'all'} title={hint} href={viewHref(v)} onclick={() => { clearTimeout(qTimer); qTimer = undefined; qText = ''; }}>{label}{#if v !== 'recent'}<i>{tabCount(v)}</i>{/if}</a>{/each}</nav>
  </div>
  {#if data.query.view === 'all'}<details class="categories" open={Boolean(data.query.category)}><summary>Categories{data.query.category ? ` · ${data.query.category}` : ''}</summary><div class="chips">{#each data.categories.filter((c) => data.counts.categories[c]) as c (c)}<a class="chip" class:on={data.query.category === c} href={href({ category: data.query.category === c ? '' : c })}>{c}<i>{data.counts.categories[c]}</i></a>{/each}</div></details>{/if}

  <div class="split">
  <section class="listcol">
  {#if data.query.view === 'rentec' && !data.query.q}<nav class="seg" aria-label="Failed payments shown"><a class:on={data.query.read !== 'all'} href={href({ read: '' })}>Not handled</a><a class:on={data.query.read === 'all'} href={href({ read: 'all' })}>All failed payments</a></nav>{/if}
  {#if data.query.view === 'cashapp'}<nav class="seg" aria-label="Payments shown"><a class:on={data.query.read !== 'all'} href={href({ read: '' })}>Not posted</a><a class:on={data.query.read === 'all'} href={href({ read: 'all' })}>All payments</a>{#if data.query.q}<a href={href({ view: 'all', read: '' })}>All mail</a>{/if}</nav>{/if}
  {#if rows.length}<div class="bulk"><label><input type="checkbox" checked={allShown} onchange={(e) => toggleAll(e.currentTarget.checked)}> Select all shown</label>{#if data.query.view === 'rentec'}{#each [['ach', 'ACH failure'], ['cc', 'CC failure']] as const as [k, label] (k)}{@const n = failureKeys(k).length}<label class:dim={!n}><input type="checkbox" disabled={!n} checked={kindAll(k)} onchange={(e) => toggleKind(k, e.currentTarget.checked)}> {label} <i>{n}</i></label>{/each}{/if}{#if selected.length}<strong>{selected.length} selected</strong>{#if payTab}<button class="post-main" disabled={acting} onclick={() => act('posted')}>✓ Mark {postedLabel.toLowerCase()}</button>{/if}<div class="bulk-actions" class:end={payTab}><button class="danger" disabled={acting} onclick={() => act('delete')}>{data.query.view === 'cc' || data.query.view === 'disputes' || data.query.view === 'unsure' ? '✓ Recognized · Delete' : 'Delete'}</button>{#if data.query.view === 'cc'}<button disabled={acting} onclick={() => act('dispute')}>⚠ Dispute</button><button disabled={acting} onclick={() => act('unsure')}>? Not sure</button>{:else if data.query.view === 'disputes'}<button disabled={acting} onclick={() => act('clear-dispute')}>Clear dispute</button>{:else if data.query.view === 'unsure'}<button disabled={acting} onclick={() => act('dispute')}>⚠ Dispute</button><button disabled={acting} onclick={() => act('clear-unsure')}>Clear Not sure</button>{/if}<button disabled={acting} onclick={() => act('mark-read')}>Mark read</button><button disabled={acting} onclick={() => act('mark-unread')}>Mark unread</button><button disabled={acting} onclick={() => (ruleKeys = [...selected])} title="A rule from what the selected emails have in common, with a dry run">☰ Create rule</button>{#if data.query.view === 'leads'}<button class="primary" disabled={acting || !!resBulk} onclick={() => previewResidential()}>🏠 Reply with Residential</button>{#if ajops.configured}<button class="primary" disabled={acting || !!resBulk} onclick={() => previewResidential([...selected], 'all')} title="Add to AJOps, send the residential reply, then move the email to Trash">⚡ AJOps + Reply + Delete</button>{/if}{#if ajops.configured}<button disabled={acting || addingAjops} onclick={() => addAjops([...selected])}>{addingAjops ? 'Adding…' : '→ Add to AJOps'}</button>{:else}<a class="setup" href="/settings/ajops">Connect AJOps</a>{/if}{/if}</div>{/if}</div>{/if}
  {#if resBulk}<div class="resbulk">
    <div class="rb-head"><strong>{resBulk.mode === 'all' ? '⚡ AJOps + Reply + Delete' : 'Reply with Residential'}</strong>{#if resBulk.template}<small>{resBulk.template} · from {resBulk.from}</small>{/if}<span class="sp"></span>{#if resBulk.phase !== 'sending'}<button onclick={() => (resBulk = null)}>{resBulk.phase === 'done' ? 'Close' : 'Cancel'}</button>{/if}</div>
    {#if resBulk.phase === 'loading'}<p class="muted">Checking…</p>{/if}
    {#if resBulk.error}<p class="err">{resBulk.error}</p>{/if}
    {#if resBulk.rows.length}<ul><li class="hd"><b></b><span>To</span><span>Cc</span><em>Subject</em></li>{#each resBulk.rows as r (r.key)}<li class={r.status}><b title={r.steps}>{r.steps || (r.status === 'ready' ? (resBulk.mode === 'all' ? 'Will run' : 'Will send') : r.status === 'sent' ? '✓ Sent' : r.status === 'skipped' ? 'Skip' : '✕ Failed')}</b><span>{r.to || '—'}</span><span class="cc">{r.cc}</span><em>{r.error || r.subject}</em></li>{/each}</ul>{/if}
    {#if resBulk.phase === 'preview' && resBulk.rows.some((r) => r.status === 'ready')}<button class="primary" onclick={sendResidential}>{resBulk.mode === 'all' ? `Run for ${resBulk.rows.filter((r) => r.status === 'ready').length} emails` : `Send ${resBulk.rows.filter((r) => r.status === 'ready').length} replies`}</button>{/if}
    {#if resBulk.phase === 'sending'}<p class="muted">Sending one at a time…</p>{/if}
  </div>{/if}
  {#if rows.length || colFiltered}<div class="colhead" role="search" aria-label="Filter the list by column">
    <input type="search" placeholder="Year" aria-label="Received year" inputmode="numeric" maxlength="4" value={receivedYear} class:on={Boolean(receivedYear)} oninput={(e) => void setYear(e.currentTarget.value)}>
    <input type="search" placeholder="From" aria-label="Filter by sender" bind:value={col.sender} oninput={onColInput} onkeydown={(e) => onColKey(e, 'sender')} class:on={Boolean(data.query.sender)}>
    <input type="search" placeholder="Subject" aria-label="Filter by subject" bind:value={col.subject} oninput={onColInput} onkeydown={(e) => onColKey(e, 'subject')} class:on={Boolean(data.query.subject)}>
    <input type="search" placeholder="Body" aria-label="Filter by body text" title="Words in the email body (indexed mail)" bind:value={col.body} oninput={onColInput} onkeydown={(e) => onColKey(e, 'body')} class:on={Boolean(data.query.body)}>
    <input type="search" placeholder="Mailbox / To" aria-label="Filter by mailbox or recipient" bind:value={col.mailbox} oninput={onColInput} onkeydown={(e) => onColKey(e, 'mailbox')} class:on={Boolean(data.query.mailbox)}>
    <select aria-label="Received" class:on={Boolean(dateSel)} value={dateSel} onchange={(e) => { const d = e.currentTarget.value; if (d !== 'custom') void goto(href({ from: d ? sinceDay(+d) : '', to: '' }), { keepFocus: true, noScroll: true, replaceState: true }); }}>{#each DATES as [d, label] (d)}<option value={d}>{label}</option>{/each}{#if dateSel === 'custom'}<option value="custom">{data.query.from || '…'} – {data.query.to || 'now'}</option>{/if}</select>
    {#if colFiltered}<a class="clear" href={href({ sender: '', subject: '', body: '', mailbox: '', from: '', to: '' })} onclick={() => { clearTimeout(colTimer); colTimer = undefined; }} title="Clear column filters">✕</a>{/if}
  </div>{/if}
  {#if rows.length === 0}<div class="empty">{data.counts.all === 0 ? 'No messages yet.' : 'No messages match.'}</div>{/if}
  <ul class="list">{#each rows as r (r.key)}
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
    <li class:unread={r.unread} class:selected={selected.includes(r.key)} class:active={viewing?.key === r.key} onclick={(e) => { if (!(e.target as HTMLElement).closest('input,button,a,select,label,form')) openViewing(r); }}>
      <div class="email-line"><button type="button" class="ic" title={r.unread ? 'Mark read' : 'Mark unread'} aria-label={r.unread ? 'Mark read' : 'Mark unread'} onclick={() => act(r.unread ? 'mark-read' : 'mark-unread', [r.key])}><MailRowIcon kind={r.unread ? 'unread' : 'read'} /></button><button type="button" class="ic" title="Move to Trash" aria-label="Delete" onclick={() => act('delete', [r.key])}><MailRowIcon kind="trash" /></button><input class="pick" type="checkbox" checked={selected.includes(r.key)} aria-label={`Select ${r.subject || 'email'}`} onchange={(e) => toggle(r.key, e.currentTarget.checked)}>
      <button type="button" class="row" onclick={() => openViewing(r)}>
        <time datetime={r.receivedAt} title={new Date(r.receivedAt).toLocaleString()}>{stamp(r.receivedAt)}</time>
        <span class="from">{name(r.sender)}</span>
        <span class="subj"><strong>{r.subject || '(no subject)'}</strong><em>{r.summary}</em></span>
      </button></div>
      {#if data.query.view === 'leads' && leads[r.key]}{@const c = leads[r.key]}<div class="lead">{#if c === 'loading'}<span class="muted">Looking up contact…</span>{:else}{#if c.scam}<span class="scam" title="Excluded from Reply with Residential, AJOps and all-in-one">⚠ Likely scam · {c.scam}</span>{/if}{#if c.name}<b>{c.name}</b>{/if}{#if c.phone}<a href={`tel:${c.phone.replace(/\D/g, '')}`}>📞 {c.phone}</a>{/if}{#if c.email}<a href={`mailto:${c.email}`}>✉ {c.email}</a>{/if}{#if c.url && !(c.phone && c.email)}<a href={c.url} target="_blank" rel="noopener noreferrer" title={c.error}>{c.source === 'zillow' ? 'Zillow' : 'Open'} contact ↗</a><button type="button" class="link" title="Try the lookup again" onclick={() => loadLeads([r.key], true)}>↻</button>{/if}{#if !c.phone && !c.email && !c.url}<span class="muted">No contact details in this email</span>{/if}{#if c.ajopsId}{#if ajopsHref(c.ajopsId)}<a class="ajops in" href={ajopsHref(c.ajopsId)} target="_blank" rel="noopener noreferrer">✓ AJOps #{c.ajopsId}</a>{:else}<span class="ajops in">✓ AJOps #{c.ajopsId}</span>{/if}{:else if ajops.configured && !c.scam && (c.phone || c.email || c.source === 'zillow')}<button type="button" class="ajops" disabled={addingAjops} onclick={() => addAjops([r.key])}>→ AJOps</button>{/if}{/if}</div>{/if}
      <div class="meta">
        {#if data.query.view === 'cc' || data.query.view === 'disputes' || data.query.view === 'unsure'}{@const tx = data.ccTransactions?.[r.key]}{#if tx}<span class="ccfacts"><b>{tx.amount || 'Amount not included'}</b><span>{tx.merchant || 'Merchant not included'}</span>{#if tx.cardLast4}<small>••{tx.cardLast4}</small>{/if}<small>{tx.kind}</small></span>{/if}{/if}
        {#if data.insights[r.key]}{@const ai = data.insights[r.key]}<span class="aitag" title={`AI suggestion (${ai.confidence >= 0.8 ? 'high' : ai.confidence >= 0.5 ? 'medium' : 'low'} confidence): ${ai.summary}`}>✦ {ai.category}{ai.paymentDue ? ` · due ${ai.paymentDue}` : ''}</span>{/if}<span class="acct {r.provider}" title={r.accountEmail}>{r.provider === 'gmail' ? 'Gmail' : r.provider === 'outlook' ? 'Outlook' : 'Zoho'} · {r.accountEmail}</span>{#if r.to.length}<a class="tag to" href={href({ view: 'all', q: r.to[0] })} title={`Sent to ${r.to.join(', ')}`}>To {recipientLabel(r.to)}</a>{/if}
        {#each payTab ? [] : r.categories.filter((c) => c !== 'Other' || r.categories.length === 1) as c (c)}<a class="tag" href={href({ view: 'all', category: c })}>{c}</a>{/each}
        {#if r.threadCount > 1}<a class="tag thread" href={href({ thread: r.threadId, view: 'all' })} title="Show conversation">💬 {r.threadCount}</a>{/if}
        {#each r.pipelines as p (p)}<span class="tag view">{p}</span>{/each}
        {#if r.followUp}<span class="tag follow">Follow-up</span>{/if}
        {#if r.achFailure}{@const f = data.failures?.[r.key]}{#if f?.kind === 'cc'}<span class="tag ccfail" title="Card attempt failed — no fee">CC failure · {f.reason}</span>{:else if f}<span class="tag fail" title={`ACH return${f.code ? ` ${f.code}` : ''}`}>ACH failure · {f.code ? `${f.code}: ` : ''}{f.reason}</span>{#if f.fee}<span class="tag fee" title="Fee to charge the tenant">+${f.fee} fee</span>{/if}{:else}<span class="tag fail" title="Message line not read yet">Payment failure</span>{/if}{/if}
        {#if r.posted}<span class="tag posted" title={`Marked ${new Date(r.posted).toLocaleString()}`}>✓ {r.achFailure ? 'Handled' : 'Posted'}</span>{/if}
        {#if r.savedKind === 'coupon'}<span class="tag saved">Coupon{r.savedExpiry ? ` · expires ${r.savedExpiry}` : ''}</span>{:else if r.savedKind === 'gift-card'}<span class="tag saved">Gift Card{r.savedExpiry ? ` · expires ${r.savedExpiry}` : ''}</span>{/if}
        <form method="POST" action="?/mark" use:enhance class="ops"><input type="hidden" name="key" value={r.key}>
          {#if data.query.view === 'cc' || data.query.view === 'disputes' || data.query.view === 'unsure'}{#if r.disputed}<button name="op" value="clear-dispute">Clear dispute</button>{:else}<button name="op" value="dispute" class="dispute">⚠ Dispute</button>{#if r.unsure}<button name="op" value="clear-unsure">Clear Not sure</button>{:else}<button name="op" value="unsure" class="unsure" title="Park it in Not sure and decide later">? Not sure</button>{/if}{/if}<button type="button" class="recognized" onclick={() => act('delete', [r.key])}>✓ Recognized · Delete</button>{/if}
          {#if canPost(r)}{#if r.posted}<button name="op" value="clear-posted">↺ Mark not {postedLabel.toLowerCase()}</button>{:else}<button name="op" value="posted" class="post">Mark {postedLabel.toLowerCase()}</button>{/if}{/if}
          {#if data.query.view !== 'rentec'}<button type="button" onclick={() => (asanaRow = { key: r.key, subject: r.subject })} title="Create an Asana task from this email">→ Asana</button>{@const inTravel = r.categories.includes('Travel')}<button type="button" class="travel" class:on={inTravel} onclick={() => act('categories', [r.key], travelCategories(r.categories, !inTravel))} title={inTravel ? 'Remove from Travel' : 'Mark as Travel (shows on the Travel tab and Dashboard)'}>✈ {inTravel ? 'Remove from Travel' : 'Travel'}</button>{/if}
          {#if r.followUp}<button name="op" value="clear-follow-up" title="Older AadOS follow-up">Remove follow-up</button>{/if}
          {#if !payTab && data.query.view !== 'leads' && data.query.view !== 'scans'}{#if r.savedKind}<button name="op" value="clear-saved-value">Remove saved item</button>{:else}<button type="button" class:on={saveFor === r.key} onclick={() => (saveFor = saveFor === r.key ? null : r.key)} title="Save as a gift card or coupon">Gift card / Coupon</button>{/if}{/if}
        </form>
        {#if saveFor === r.key}<form method="POST" action="?/mark" class="ops saveform" use:enhance={() => async ({ update }) => { saveFor = null; await update(); }}><input type="hidden" name="key" value={r.key}>
          <label>Expires <input type="date" name="value" aria-label="Expiration date (optional)"></label><small>optional</small>
          <button name="op" value="save-gift-card">🎁 Save gift card</button><button name="op" value="save-coupon">🎟 Save coupon</button><button type="button" onclick={() => (saveFor = null)} aria-label="Cancel">✕</button>
        </form>{/if}
      </div>
    </li>{/each}</ul></section>
  {#if viewing}<div class="pane"><EmailViewer embedded accountId={viewing.accountId || viewing.key.split(':')[0]} onopen={(r) => openViewing(rows.find((x) => x.key === r.key) ?? r)} item={viewing} unread={viewing.unread} onmarkread={() => viewing && act('mark-read', [viewing.key])} onmarkunread={markViewingUnread} onkeepunread={keepUnreadNext} onchanged={() => invalidateAll()} ai={data.aiAvailable} aiBlocked={data.aiBlocked} onclose={() => viewing = null} onprevious={() => move(-1)} onnext={() => move(1)} ondelete={deleteViewing} ondeleteclose={deleteViewingClose} canPrevious={viewingIndex > 0} canNext={viewingIndex >= 0 && viewingIndex < readingRows.length - 1} primaryAction={payTab && canPost(viewing) ? (viewing.posted ? `Mark not ${postedLabel.toLowerCase()}` : `Mark ${postedLabel.toLowerCase()}`) : ''} onprimary={resolveViewing} residentialPrimary={data.query.view === 'leads'} onallinone={data.query.view === 'leads' && ajops.configured ? () => viewing && previewResidential([viewing.key], 'all') : undefined} /></div>{/if}
  </div>
  {#if data.pages > 1}<div class="pager">{#if data.page > 1}<a href={href({ page: data.page - 1 })}>← Newer</a>{/if}<span>Page {data.page} of {data.pages} · {data.total} messages</span>{#if data.page < data.pages}<a href={href({ page: data.page + 1 })}>Older →</a>{/if}</div>{/if}
  {/if}
</main>
</AppShell>
<style>
  main.previewing.scoped .acct{display:none} /* one account on screen: its pill is redundant */
  /* List + preview side by side; the list becomes compact while an email is open. */
  .split{display:block}main.previewing .split{display:grid;grid-template-columns:minmax(260px,24%) minmax(0,1fr);gap:14px;align-items:start}
  main.previewing .row{grid-template-columns:auto minmax(0,1fr);gap:2px 10px}main.previewing .subj{grid-column:1/-1;grid-row:2}main.previewing .meta .ops,main.previewing .meta .tag:not(.act),main.previewing .aitag{display:none}
  li{cursor:pointer}li.active{background:#eef3ff;box-shadow:inset 3px 0 0 #3157de}
  @media(max-width:900px){main.previewing .split{display:block}}header{display:flex;gap:16px;align-items:flex-start;margin-bottom:8px}header>div{flex:1}header p{margin:0;color:#8a95a8;font-size:12px}
  /* One compact top row: search, then Accounts / Undo / Rules (the shell bar already says "Emails"). */
  .page-size{display:inline-flex;align-items:center;gap:7px;white-space:nowrap;color:#253e99;font-size:13px;font-weight:700}.page-size select{appearance:auto;min-width:76px;font:inherit;color:inherit;background:#eef2ff;border:1px solid #859bfa;border-radius:7px;padding:7px 9px;cursor:pointer}
  .title-row{display:flex;align-items:center;gap:8px}.title-row{flex-wrap:wrap}.title-row .find{flex:1 1 240px;margin:0}.title-row .header-toggle{margin-left:0}
  .navrow{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:8px}.navrow .scopebar,.navrow .tabs{margin-bottom:0}.header-toggle{display:inline-flex;gap:6px;align-items:center;margin-left:auto;border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:6px 10px;color:#43516c;font-size:12px;font-weight:700}.header-details{display:none;padding-top:6px}header.open .header-details{display:block}
  header p .link{border:0;background:none;color:#3157de;font-weight:700;font-size:12px;padding:0 0 0 4px;cursor:pointer}header p .link:disabled{color:#a5b0c2;cursor:default}
  .checked,.ufolders{display:flex;flex-wrap:wrap;gap:5px;margin-top:7px;align-items:center}.ufolders>small{color:#8a95a8;font-weight:700;font-size:10px;text-transform:uppercase;letter-spacing:.06em;margin-right:2px}
  .checked a,.ufolders a{display:inline-flex;gap:5px;align-items:center;border:1px solid #e1e6f0;background:#fff;border-radius:999px;padding:2px 9px 2px 3px;font-size:11px;font-weight:600;color:#43516c;text-decoration:none}
  .checked a b,.ufolders a b{background:#e8eefe;color:#3157de;border-radius:999px;padding:0 6px;font-size:10px}.checked a small{color:#9aa4b6;font-weight:500}
  .checked a.zero{opacity:.65}.checked a.err{border-color:#f0c4c4;background:#fdf3f3}.checked a.err small{color:#b03a3a;font-weight:700}.ufolders a.on{border-color:#3157de;background:#eef3ff}
  .checked i,.ufolders i{font-style:normal;font-weight:800;font-size:9px;width:16px;height:16px;border-radius:50%;display:grid;place-items:center;background:#eef1fb;color:#3157de}.checked i.gmail,.ufolders i.gmail{background:#fdecea;color:#c5392f}
  .btn{border:1px solid #d9dfeb;background:#fff;border-radius:9px;padding:8px 13px;color:#43516c;font-weight:700;cursor:pointer;font-size:13px}.btn:hover{border-color:#8da2f0}
  .alert{padding:9px 14px;border-radius:9px;margin-bottom:10px;font-size:13px;background:#fff0f1;color:#a5414d}.alert a{color:#a5414d;font-weight:700}
  .tag.saved{background:#fff3c7;color:#735a12}
  .ccfacts{display:inline-flex;align-items:center;gap:7px;border:1px solid #c9b8f5;background:#f4f0ff;color:#4c2c88;border-radius:7px;padding:3px 8px}.ccfacts span{font-weight:700}.ccfacts small{text-transform:capitalize;color:#715b99}.ops button.dispute{color:#8a4b00;border-color:#e5b45b;background:#fff8e8}.ops button.unsure{color:#5b3fa8;border-color:#c9b8f5;background:#f6f2ff}.ops button.recognized{color:#177044;border-color:#acd8bf;background:#effaf4}
  .find{display:flex;align-items:center;gap:8px;background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:0 12px;margin-bottom:8px}.find:focus-within{border-color:#8da2f0}.find span{color:#8a95a8;font-size:18px}.find select{border:0;border-right:1px solid #e4e9f2;outline:0;background:#fff;color:#43516c;font-size:12px;font-weight:700;padding:8px 10px 8px 0}.find input[type=search]{border:0;outline:0;flex:1;padding:8px 0;font-size:14px;background:transparent}
  .link{border:0;background:none;color:#3157de;font-weight:700;cursor:pointer;padding:0;font-size:12px;text-decoration:none}
  .filters{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:12px;margin-bottom:10px}
  .filters label{display:grid;gap:4px;font-size:11px;font-weight:700;color:#53607a}.filters select,.filters input{border:1px solid #dbe1eb;border-radius:8px;padding:7px;font-size:12px;min-width:0}.go{display:flex;gap:12px;align-items:end}
  .scopebar{display:flex;align-items:center;gap:9px;margin-bottom:10px;font-size:13px}.scopebar a{margin-left:4px;color:#3157de;font-size:12px;font-weight:700;text-decoration:none}
  .fold{color:#53607a;font-weight:700}
  .provider{width:27px;height:27px;display:grid!important;place-items:center;border-radius:8px;flex:none;background:#eef1ff;color:#3157de;font-weight:800}.provider.gmail{background:#fff0ee;color:#d94d43}
  .tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}.tabs a{display:inline-flex;gap:7px;align-items:center;padding:7px 12px;border-radius:9px;background:#fff;border:1px solid #e4e9f2;font-size:13px;font-weight:700;color:#53607a;text-decoration:none}.tabs a.on{background:#3157de;border-color:#3157de;color:#fff}
  .tabs a.secondary:not(.on){color:#8a95a8;background:transparent}
  .tabs i,.chip i{font-style:normal;font-size:11px;background:#f0f2f7;color:#5b6a86;border-radius:99px;padding:1px 7px}.tabs a.on i,.chip.on i{background:#ffffff33;color:#fff}
  .categories{margin-bottom:14px}.categories summary{cursor:pointer;color:#53607a;font-size:12px;font-weight:700}.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.chip{display:inline-flex;gap:6px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-radius:99px;padding:4px 10px;font-size:12px;font-weight:700;color:#43516c;text-decoration:none}.chip.on{background:#3157de;border-color:#3157de;color:#fff}
  .seg{display:inline-flex;margin-bottom:7px;border:1px solid #d9dfeb;border-radius:8px;overflow:hidden;font-size:12px;font-weight:700}.seg a{padding:5px 11px;color:#43516c;text-decoration:none;background:#fff}.seg a+a{border-left:1px solid #d9dfeb}.seg a.on{background:#3157de;color:#fff}
  .bulk{display:flex;align-items:center;gap:12px;min-height:34px;margin:0;padding:7px 10px 7px 88px;border:1px solid #e4e9f2;border-radius:12px 12px 0 0;background:#fff;color:#53607a;font-size:12px}.bulk label{display:flex;align-items:center;gap:8px;font-weight:700;font-size:13px;cursor:pointer}.bulk label input{width:20px;height:20px;margin:0;accent-color:#3157de;cursor:pointer}.bulk strong{color:#3157de}.bulk label i{font-style:normal;color:#8a95a8;font-weight:600}.bulk label.dim{opacity:.5;cursor:default}.bulk-actions{display:flex;gap:5px;flex-wrap:wrap}.bulk button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 9px;color:#43516c;font-size:11px;font-weight:700;cursor:pointer}.bulk button:hover{border-color:#8da2f0;color:#3157de}.bulk button:disabled{opacity:.5}.bulk button.danger{color:#b53c50}.bulk-actions.end{margin-left:auto}.bulk button.post-main{margin-left:8px;padding:8px 18px;font-size:13px;background:#1f7a3a;border-color:#1f7a3a;color:#fff}.bulk button.post-main:hover{background:#17612d;color:#fff}
  .list{list-style:none;margin:0;padding:0;background:#fff;border:1px solid #e4e9f2;border-radius:12px;overflow:hidden}
  .bulk+.list,.colhead+.list{border-top:0;border-radius:0 0 12px 12px}
  .colhead{display:flex;gap:8px;align-items:center;padding:6px 14px;border:1px solid #e4e9f2;border-radius:12px 12px 0 0;background:#f8f9fc}.bulk+.colhead,.resbulk+.colhead{border-top:0;border-radius:0}
  .colhead input,.colhead select{height:28px;border:1px solid #d9dfeb;border-radius:7px;background:#fff;padding:0 8px;font:inherit;font-size:12px;font-weight:600;color:#29344c;min-width:0}.colhead input::placeholder{color:#8a95a8;text-transform:uppercase;letter-spacing:.04em;font-size:11px}
  .colhead input:focus,.colhead select:focus{outline:none;border-color:#8da2f0;box-shadow:0 0 0 2px #e8eeff}.colhead .on{border-color:#3157de;background:#eef3ff}
  .colhead{flex-wrap:wrap}.colhead input:nth-of-type(1){width:158px;flex:none}.colhead input:nth-of-type(2){width:182px;flex:none}.colhead input:nth-of-type(3){flex:1 1 130px}.colhead input:nth-of-type(4),.colhead input:nth-of-type(5){flex:1 1 120px}.colhead select{width:130px;flex:none}
  .colhead .clear{color:#a5414d;font-weight:800;text-decoration:none;padding:0 4px}
  main.previewing .colhead{padding-left:14px;flex-wrap:wrap}main.previewing .colhead input:nth-of-type(n){width:auto;flex:1 1 40%}
  .lead{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:3px 0 0 96px;font-size:12px;color:#43516c}.lead a{color:#3157de;font-weight:700;text-decoration:none}.lead a:hover{text-decoration:underline}.lead .muted{color:#8a95a8}.lead .scam{background:#fff0f1;color:#a5414d;border:1px solid #f1c4ca;border-radius:6px;padding:1px 7px;font-weight:700;font-size:11px}.lead .link{border:0;background:none;padding:0;color:#3157de;cursor:pointer;font-size:12px}.lead .ajops{border:1px solid #d9dfeb;background:#fff;border-radius:6px;padding:1px 7px;font-size:11px;font-weight:700;color:#43516c;cursor:pointer;text-decoration:none}.lead .ajops.in{border-color:#bfe3cf;background:#e9f7ef;color:#1e7a47;cursor:default}.lead a.ajops.in{cursor:pointer}.bulk .setup{font-size:11px;font-weight:700;color:#3157de;text-decoration:none;align-self:center}
  .bulk button.primary,.resbulk button.primary{background:#3157de;border-color:#3157de;color:#fff}.bulk button.primary:hover,.resbulk button.primary:hover{color:#fff;background:#2747c0}
  .resbulk{border:1px solid #e4e9f2;border-top:0;background:#fbfcff;padding:8px 10px;font-size:12px;display:grid;gap:6px}.rb-head{display:flex;gap:8px;align-items:center}.rb-head small{color:#8a95a8}.resbulk .sp{flex:1}
  .resbulk button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:5px 10px;color:#43516c;font-size:11px;font-weight:700;cursor:pointer;justify-self:start}
  .resbulk ul{list-style:none;margin:0;padding:0;display:grid;gap:2px;max-height:240px;overflow:auto}.resbulk li{display:grid;grid-template-columns:minmax(70px,auto) minmax(0,1fr) minmax(0,.6fr) minmax(0,1.4fr);gap:8px;padding:3px 0;border:0}.resbulk li span,.resbulk li em{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.resbulk li em{color:#8a95a8}.resbulk li.hd{color:#8a95a8;font-weight:700;font-size:11px;text-transform:uppercase}.resbulk li.hd em{font-style:normal}.resbulk li .cc{color:#53607a}
  .resbulk li.ready b{color:#3157de}.resbulk li.sent b{color:#0f7f74}.resbulk li.skipped b{color:#8a95a8}.resbulk li.failed b,.resbulk .err{color:#a5414d}.resbulk .err,.resbulk .muted{margin:0}.resbulk .muted{color:#8a95a8}
  li{padding:10px 14px;border-top:1px solid #eef0f5}li:first-child{border-top:0}li.unread{background:#fbfcff}li.selected{background:#f3f6ff}.email-line{display:grid;grid-template-columns:44px 44px 24px minmax(0,1fr);gap:6px;align-items:center}.ic{border:0;background:none;padding:3px 4px;border-radius:6px;cursor:pointer;line-height:0}.ic:hover{background:#eef1f8}.pick{width:20px;height:20px;margin:0;accent-color:#3157de;cursor:pointer}
  .row{display:grid;grid-template-columns:176px 200px minmax(0,1fr);gap:14px;align-items:baseline;width:100%;border:0;background:none;text-align:left;padding:0;cursor:pointer;font:inherit;color:#29344c}
  .from{font-size:15px;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}li.unread .from,li.unread .subj strong{font-weight:800}.star{color:#e0a21b;margin-right:4px}
  .subj{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px;line-height:1.35}.subj strong{font-weight:650}.subj em{font-style:normal;color:#7d899f;margin-left:8px;font-size:14px}time{font-size:13px;color:#7d899f;white-space:nowrap}
  .meta{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:6px 0 0 89px}
  .tag,.acct{font-size:11px;font-weight:800;border-radius:6px;padding:3px 8px;background:#f0f2f7;color:#5b6a86;text-decoration:none}.acct{background:#eef1ff;color:#3157de;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.acct.gmail{background:#fff0ee;color:#d94d43}
  .aitag{font-size:11px;font-weight:800;border-radius:6px;padding:3px 8px;background:#f1ebff;color:#7c4dde;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .tag.act{background:#fff4df;color:#a1752a}.tag.follow{background:#e3f6f3;color:#0f7f74}.tag.fail{background:#fde8e8;color:#b03a3a}.tag.ccfail{background:#fff1e0;color:#a35a12}.tag.fee{background:#b03a3a;color:#fff}.tag.posted{background:#e6f4ea;color:#1f7a3a}.tag.to{background:#eef6ff;color:#245c9e;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-transform:none}.tag.view{background:#f1ebff;color:#7c4dde}
  .ops{display:flex;gap:4px;margin:0 0 0 auto}.ops button{border:1px solid #e4e9f2;background:#fff;border-radius:6px;padding:2px 8px;font-size:11px;font-weight:700;color:#53607a;cursor:pointer}.ops button:hover{border-color:#8da2f0;color:#3157de}.ops button.post{border-color:#b7dfc3;color:#1f7a3a}.ops button.on{border-color:#8da2f0;color:#3157de}.saveform{flex-basis:100%;align-items:center;justify-content:flex-end;font-size:11px;color:#53607a}.saveform label{display:flex;align-items:center;gap:4px;font-weight:700}.saveform input{font:inherit;padding:1px 4px;border:1px solid #e4e9f2;border-radius:6px}.saveform small{color:#8a94a8}
  .pager{display:flex;gap:16px;align-items:center;justify-content:center;margin:16px 0;font-size:12px;color:#8a95a8}.pager a{color:#3157de;font-weight:700;text-decoration:none}
  .empty{background:#fff;border:1px solid #e4e9f2;border-radius:14px;padding:35px;text-align:center;color:#8c96a8}.empty a{color:#3157de}
  @media(max-width:700px){.colhead{padding-left:10px;flex-wrap:wrap}.colhead input:nth-of-type(n){width:auto;flex:1 1 40%}header{margin-bottom:8px}.bulk{align-items:flex-start;flex-wrap:wrap;padding-left:10px}.bulk-actions{margin-left:0;width:100%}.row{grid-template-columns:auto 1fr}.from,.subj{font-size:16px}.subj{grid-column:1/-1;grid-row:2}.subj em{font-size:14px}.ops{margin:6px 0 0;flex-wrap:wrap}}
  .ops .travel.on{background:#e8f1ff;border-color:#9dbcf5;color:#2456b8}
</style>
