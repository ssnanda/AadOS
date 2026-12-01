<script lang="ts">
  import { invalidateAll } from '$app/navigation';
  import { onMount, tick } from 'svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import { prettyAddress } from '$lib/messages-model';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
  type Summary = Awaited<PageData['contacts']>;
  type Person = Summary['people'][number];
  type ContactRecord = Person['records'][number];
  type DuplicateGroup = { key: string; accountId: string; accountEmail: string; records: ContactRecord[]; reasons: string[] };
  const NO_LABEL = 'none';
  let q = $state(''), sel = $state<Person | null>(null), detail = $state<{ mails: any[]; chats: any[] } | null>(null), loading = $state(false), notice = $state('');
  let letter = $state(''), view = $state<'all' | 'duplicates'>('all'), refreshing = $state(false), normalizing = $state(false), merging = $state(''), labeling = $state(false), dismissed = $state<string[]>([]);
  let labelAccountId = $state(data.contactAccounts[0]?.id || ''), labelId = $state(''), selected = $state<string[]>([]);
  // The full list stays on the server: tiles + first page arrive streamed; other pages/tiles/searches come from /contacts/api.
  let summary = $state<Summary | null>(null), tile = $state(NO_LABEL), list = $state<Person[]>([]), matched = $state(0), searching = $state(false);
  let dups = $state<DuplicateGroup[] | null>(null), dupsAt = $state(''), dupLoading = $state(false), dupFetched = false;
  onMount(() => { try { dismissed = JSON.parse(localStorage.getItem('aados.contacts.notDuplicates') || '[]'); } catch { dismissed = []; } });
  $effect(() => { let live = true; data.contacts.then((v) => { if (live) summary = v; }); return () => { live = false; }; });
  let seq = 0;
  $effect(() => {
    const query = q.trim(), l = letter, t = tile, base = summary;
    if (!base) return;
    const id = ++seq;
    if (!query && !l && t === NO_LABEL) { list = base.people; matched = base.matched; searching = false; return; }
    searching = true;
    const timer = setTimeout(async () => {
      try { const r = await api('list', { q: query, letter: l, label: t }); if (id === seq) { list = r.people; matched = r.total; } }
      catch (e) { if (id === seq) notice = (e as Error).message; }
      finally { if (id === seq) searching = false; }
    }, query ? 250 : 0);
    return () => clearTimeout(timer);
  });
  async function showMore() {
    const id = seq; searching = true;
    try { const r = await api('list', { q: q.trim(), letter, label: tile, offset: list.length }); if (id === seq) { list = [...list, ...r.people]; matched = r.total; } }
    catch (e) { notice = (e as Error).message; } finally { if (id === seq) searching = false; }
  }
  function pickTile(id: string) { tile = id; q = ''; letter = ''; if (id !== NO_LABEL) { const label = summary?.labels.find((l) => l.resourceName === id); if (label) { labelAccountId = label.accountId; labelId = id; } } }
  // Manual only: opening the tab shows the last check; "Check now" runs the scan on the server.
  async function loadDuplicates(run = false) {
    if (dupLoading) return; dupLoading = true;
    try { const r = (await api('duplicates', { run })).result; dups = r?.groups ?? null; dupsAt = r?.at ?? ''; } catch (e) { notice = (e as Error).message; } finally { dupLoading = false; }
  }
  function showDuplicates() { view = 'duplicates'; if (!dupFetched) { dupFetched = true; void loadDuplicates(false); } }
  const phoneKey = (v: string) => v.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '').slice(-10);
  const duplicates = $derived((dups ?? []).filter((g) => !dismissed.includes(g.key)));
  const labelAccount = $derived(data.contactAccounts.find((account) => account.id === labelAccountId));
  const labels = $derived((summary?.labels ?? []).filter((label) => label.accountId === labelAccountId));
  const selectedLabel = $derived(labels.find((label) => label.resourceName === labelId));
  const recordsFor = (person: Person) => person.records.filter((record) => record.accountId === labelAccountId && record.resourceName);
  const selectedFor = (person: Person) => { const records = recordsFor(person); return records.length > 0 && records.every((record) => selected.includes(record.resourceName)); };
  const labelsFor = (person: Person) => [...new Set(recordsFor(person).flatMap((record) => record.groupIds).map((id) => labels.find((label) => label.resourceName === id)?.name).filter(Boolean))] as string[];
  function toggleContact(person: Person, on: boolean) { const next = new Set(selected); for (const record of recordsFor(person)) on ? next.add(record.resourceName) : next.delete(record.resourceName); selected = [...next]; }
  function changeLabelAccount(id: string) { labelAccountId = id; labelId = ''; selected = []; }
  function selectVisible() { const ids = list.flatMap(recordsFor).map((record) => record.resourceName); selected = ids.length && ids.every((id) => selected.includes(id)) ? selected.filter((id) => !ids.includes(id)) : [...new Set([...selected, ...ids])]; }
  async function api(op: string, payload: Record<string, unknown> = {}) {
    const res = await fetch('/contacts/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...payload }) });
    const b = await res.json().catch(() => ({})); if (!res.ok || b.error) throw new Error(b.error || `HTTP ${res.status}`); return b;
  }
  async function open(p: Person) { sel = p; detail = null; loading = true; try { detail = await api('detail', { emails: p.emails, phones: p.phones }); } catch (e) { notice = (e as Error).message; } finally { loading = false; } }
  const initials = (n: string) => n.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase();
  const when = (v: string | number) => new Date(v).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
  async function refresh() {
    if (refreshing) return; refreshing = true; notice = ''; await tick();
    try { await api('refresh'); await invalidateAll(); notice = 'Google Contacts refreshed.'; }
    catch (e) { notice = (e as Error).message; }
    finally { refreshing = false; }
  }
  async function saveLabel(rename = false) {
    if (!labelAccount?.writable) { notice = 'Allow Google Contacts editing for this account first.'; return; }
    const current = rename ? selectedLabel : undefined, name = prompt(rename ? 'Rename label' : 'New label', current?.name || '')?.trim(); if (!name) return;
    labeling = true; notice = '';
    try {
      const result = await api('label.save', { accountId: labelAccountId, ...(current ? { resourceName: current.resourceName } : {}), name });
      await invalidateAll(); labelId = result.resourceName; notice = `${current ? 'Renamed' : 'Created'} label “${result.name}”.`;
    } catch (e) { notice = (e as Error).message; } finally { labeling = false; }
  }
  async function changeMembers(remove = false) {
    if (!labelAccount?.writable || !selectedLabel || !selected.length) return;
    labeling = true; notice = '';
    try {
      const result = await api('label.members', { accountId: labelAccountId, resourceName: selectedLabel.resourceName, [remove ? 'remove' : 'add']: selected });
      await invalidateAll(); notice = `${remove ? 'Removed' : 'Applied'} “${selectedLabel.name}” ${remove ? 'from' : 'to'} ${remove ? result.removed : result.added} contact${(remove ? result.removed : result.added) === 1 ? '' : 's'}.`; selected = [];
    } catch (e) { notice = (e as Error).message; } finally { labeling = false; }
  }
  async function normalizePhones() {
    if (normalizing) return; normalizing = true; notice = '';
    try {
      let updated = 0, found = 0;
      for (const account of data.contactAccounts.filter((a) => a.writable)) {
        const plan = await api('normalize.preview', { accountId: account.id }); found += Number(plan.count || 0);
        if (!plan.count) continue;
        const examples = (plan.examples || []).map((x: any) => `${x.name}: ${x.from} → ${x.to}`).join('\n');
        if (!confirm(`Reformat ${plan.count} contact${plan.count === 1 ? '' : 's'} in ${account.email} to (###) ###-####?\n\n${examples}`)) continue;
        const done = await api('normalize.apply', { accountId: account.id }); updated += Number(done.updated || 0);
      }
      notice = updated ? `Normalized phone numbers on ${updated} contact${updated === 1 ? '' : 's'}.` : found ? 'No phone numbers changed.' : 'All US phone numbers are already normalized.';
      if (updated) await invalidateAll();
    } catch (e) { notice = (e as Error).message; } finally { normalizing = false; }
  }
  async function mergeGroup(group: DuplicateGroup) {
    const keep = [...group.records].sort((a, b) => (b.name.length + b.phones.length + b.emails.length) - (a.name.length + a.phones.length + a.emails.length))[0];
    const name = prompt('Merged contact name', keep.name)?.trim(); if (!name) return;
    if (!confirm(`Merge ${group.records.length} contacts into “${name}”? The other ${group.records.length - 1} contact${group.records.length === 2 ? '' : 's'} will go to Google Contacts Trash for 30 days.`)) return;
    merging = group.key; notice = '';
    try {
      const phones = [...new Map(group.records.flatMap((r) => r.phones).map((p) => [phoneKey(p), p])).values()];
      const emails = [...new Map(group.records.flatMap((r) => r.emails).map((e) => [e.toLowerCase(), e])).values()];
      await api('merge', { accountId: group.accountId, keep: keep.resourceName, remove: group.records.filter((r) => r.resourceName !== keep.resourceName).map((r) => r.resourceName), name, phones, emails });
      notice = `Merged ${group.records.length} contacts into ${name}.`; dups = (dups ?? []).filter((g) => g.key !== group.key); void invalidateAll();
    } catch (e) { notice = (e as Error).message; } finally { merging = ''; }
  }
  function dismissDuplicate(key: string) { dismissed = [...dismissed, key]; localStorage.setItem('aados.contacts.notDuplicates', JSON.stringify(dismissed)); }
</script>

<svelte:head><title>Contacts · AadOS</title></svelte:head>
<AppShell title="Contacts">
<main>
  <header class="head"><h1>Contacts</h1><small class="muted">{summary ? summary.total.toLocaleString() : '…'} from Google Contacts{data.accounts.length ? ` (${data.accounts.join(', ')})` : ''}</small><span class="sp"></span><nav class="views"><button class:on={view === 'all'} onclick={() => (view = 'all')}>All</button><button class:on={view === 'duplicates'} onclick={showDuplicates}>Duplicates{dups ? ` ${duplicates.length}` : ''}</button></nav>{#if data.owner}<button disabled={normalizing || !data.contactsWrite} title={data.contactsWrite ? 'Preview and reformat US phone numbers' : 'Reconnect Google Contacts to allow cleanup'} onclick={normalizePhones}>{normalizing ? 'Checking…' : 'Normalize phones'}</button>{/if}<button disabled={refreshing} onclick={refresh}>{refreshing ? 'Refreshing…' : '↻ Refresh'}</button></header>
  {#if !data.contactsOn}<div class="alert">Google Contacts is off. {#if data.owner}<a href="/settings/emails">Tick “Contacts” on a Gmail account in Settings → Emails &amp; Calendar</a>.{:else}Ask the owner to turn it on.{/if}</div>{/if}
  {#each data.errors as e (e)}<div class="alert">{e}</div>{/each}
  {#if data.owner && data.contactsReconnect}<div class="alert">Contact cleanup needs Google write access. <a href="/settings/emails#gmail">Select Allow contact editing for the listed Gmail account(s) in Settings → Emails &amp; Calendar</a>.</div>{/if}
  {#if notice}<div class="alert">{notice}</div>{/if}
  {#if view === 'duplicates'}
    <section class="dups"><div class="duphead">{#if dups}<b>{duplicates.length} possible duplicate group{duplicates.length === 1 ? '' : 's'}</b><small class="muted">checked {new Date(dupsAt).toLocaleString()}</small>{:else}<b>Not checked yet</b>{/if}<button disabled={dupLoading} onclick={() => loadDuplicates(true)}>{dupLoading ? 'Checking…' : 'Check now'}</button><small class="muted">Same phone/email or at least 75% full-name match · merges stay within one Google account</small></div>
      {#if dups}{#each duplicates as group (group.key)}<article class="dup"><div class="line"><b>{group.reasons.join(' · ')}</b><small class="muted">{group.accountEmail}</small><span class="sp"></span><button disabled={merging === group.key || !data.contactAccounts.find((a) => a.id === group.accountId)?.writable} onclick={() => mergeGroup(group)}>{merging === group.key ? 'Merging…' : 'Merge…'}</button><button class="ghost" onclick={() => dismissDuplicate(group.key)}>Not duplicates</button></div>{#each group.records as r (r.resourceName)}<div class="member"><b>{r.name}</b><span>{[...r.phones.map(prettyAddress), ...r.emails].join(' · ')}</span></div>{/each}</article>{:else}<p class="muted pad">No possible duplicates found.</p>{/each}{/if}
    </section>
  {:else}
  {#if !summary}<p class="muted pad">Loading Google Contacts…</p>{:else}
  <section class="tiles">{#each summary.tiles as t (t.id)}<button class="tile" class:on={!q.trim() && tile === t.id} onclick={() => pickTile(t.id)}><b>{t.count.toLocaleString()}</b><span>{t.name}</span>{#if t.accountEmail}<small>{t.accountEmail}</small>{/if}</button>{/each}</section>
  {/if}
  <section class="labelbar">
    <select aria-label="Google account" value={labelAccountId} onchange={(e) => changeLabelAccount(e.currentTarget.value)}>{#each data.contactAccounts as account (account.id)}<option value={account.id}>{account.email}</option>{/each}</select>
    <button onclick={selectVisible}>{selected.length ? `${selected.length} selected` : 'Select visible'}</button>
    <select aria-label="Contact label" bind:value={labelId}><option value="">Choose label</option>{#each labels as label (label.resourceName)}<option value={label.resourceName}>{label.name} ({label.memberCount})</option>{/each}</select>
    <button disabled={labeling || !labelAccount?.writable} onclick={() => saveLabel(false)}>+ Label</button>
    <button disabled={labeling || !selectedLabel || !labelAccount?.writable} onclick={() => saveLabel(true)}>Rename</button>
    <span class="sp"></span>
    <button class="primary" disabled={labeling || !selectedLabel || !selected.length || !labelAccount?.writable} onclick={() => changeMembers(false)}>{labeling ? 'Updating…' : 'Apply'}</button>
    <button disabled={labeling || !selectedLabel || !selected.length || !labelAccount?.writable} onclick={() => changeMembers(true)}>Remove</button>
  </section>
  <div class="wrap" class:reading={Boolean(sel)}>
    <section class="list">
      <input type="search" bind:value={q} placeholder="Search name, email or number" aria-label="Search contacts">
      <div class="letters"><button class:on={!letter} onclick={() => (letter = '')}>All</button>{#each summary?.letters ?? [] as l (l)}<button class:on={letter === l} onclick={() => (letter = letter === l ? '' : l)}>{l}</button>{/each}</div>
      <ul>{#each list as p (p.name + p.phones.join() + p.emails.join())}<li class="contact"><input type="checkbox" aria-label={`Select ${p.name}`} disabled={!recordsFor(p).length} checked={selectedFor(p)} onchange={(e) => toggleContact(p, e.currentTarget.checked)}><button class:on={sel === p} onclick={() => open(p)}><span class="av">{initials(p.name)}</span><span class="meta"><b>{p.name}</b><small>{p.phones[0] ? prettyAddress(p.phones[0]) : p.emails[0] || ''}</small>{#if labelsFor(p).length}<small class="labelnames">{labelsFor(p).join(' · ')}</small>{/if}</span></button></li>{:else}<li class="muted pad">{summary && !searching ? 'No contacts match.' : 'Loading…'}</li>{/each}</ul>
      {#if list.length < matched}<button class="more" disabled={searching} onclick={showMore}>{searching ? 'Loading…' : `Show more (${(matched - list.length).toLocaleString()} left)`}</button>{/if}
    </section>
    <section class="pane">
      {#if sel}
        <header><button class="back" onclick={() => (sel = null)}>‹</button><span class="av big">{initials(sel.name)}</span><div><h2>{sel.name}</h2><small class="muted">{sel.sources.join(' · ')}</small></div></header>
        <div class="kv">{#each sel.phones as ph (ph)}<div class="line"><span>📱 {prettyAddress(ph)}</span><a class="btn" href={`/messages?to=${encodeURIComponent(ph)}`}>Message</a><a class="btn ghost" href={`tel:${ph}`}>Call</a></div>{/each}
          {#each sel.emails as em (em)}<div class="line"><span>✉ {em}</span><a class="btn ghost" href={`mailto:${em}`}>Email</a><a class="btn ghost" href={`/emails?view=all&q=${encodeURIComponent(em)}`}>Find emails</a></div>{/each}</div>
        {#if loading}<p class="muted">Loading recent activity…</p>{:else if detail}
          <h3>Messages</h3>{#each detail.chats as c (c.guid)}<a class="act" href="/messages"><b>{c.title}</b><small>{when(c.at)} · {c.preview}</small></a>{:else}<p class="muted">No iMessage conversations.</p>{/each}
          <h3>Recent emails</h3>{#each detail.mails as m (m.key)}<a class="act" href={`/emails?view=all&q=${encodeURIComponent(m.subject)}`}><b>{m.subject || '(no subject)'}</b><small>{when(m.at)} · {m.account}</small></a>{:else}<p class="muted">No emails from this contact in AadOS.</p>{/each}
        {/if}
      {:else}<p class="muted pad">Pick a contact.</p>{/if}
    </section>
  </div>
  {/if}
</main>
</AppShell>

<style>
  main{color:#29344c;font-size:13px}.head{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap;margin-bottom:8px}h1{margin:0;font-size:22px}h2{margin:0;font-size:18px}h3{margin:14px 0 6px;font-size:12px;text-transform:uppercase;color:#8a95a8}.sp{flex:1}.muted{color:#8a95a8}.pad{padding:12px;display:block}
  .alert{background:#fff8e6;border:1px solid #f3dfa8;color:#8a6a1c;border-radius:9px;padding:8px 12px;margin-bottom:8px}.alert a{color:#3157de;font-weight:600}
  .views{display:inline-flex;border:1px solid #d9dfeb;border-radius:8px;overflow:hidden}.views button{border:0;border-radius:0}.views button.on{background:#2f7cf6;color:#fff}
  button,.btn{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:5px 10px;font-weight:700;color:#43516c;cursor:pointer;font-size:12px;text-decoration:none}button:disabled{opacity:.5;cursor:default}.primary,.btn{background:#2f7cf6;border-color:#2f7cf6;color:#fff}.btn.ghost{background:#fff;color:#43516c;border-color:#d9dfeb}.link{border:0;background:none;padding:0;color:#3157de}.danger{color:#b53c50}
  .tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:6px;margin:8px 0}.tile{display:grid;gap:1px;text-align:left;padding:7px 10px;border-radius:10px;font-weight:600}.tile b{font-size:18px;color:#1f2a44}.tile span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile small{color:#8a95a8;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.tile.on{border-color:#2f7cf6;background:#eef3ff}.more{margin:8px 10px 12px}
  .labelbar{display:flex;gap:6px;align-items:center;background:#fff;border:1px solid #e4e9f2;border-radius:10px;padding:7px;margin:8px 0}.labelbar select{border:1px solid #d9dfeb;border-radius:7px;padding:5px 7px;max-width:260px;color:#43516c;background:#fff}
  .wrap{display:grid;grid-template-columns:340px minmax(0,1fr);gap:12px;height:calc(100vh - 178px)}.list,.pane{background:#fff;border:1px solid #e4e9f2;border-radius:14px;overflow:auto;min-height:0}.pane{padding:14px}
  .list input[type=search]{margin:10px;width:calc(100% - 20px);box-sizing:border-box;border:1px solid #d9dfeb;border-radius:9px;padding:8px 10px;font:inherit}
  .letters{display:flex;flex-wrap:wrap;gap:2px;padding:0 10px 6px}.letters button{border:0;padding:2px 5px;font-size:11px;color:#6b7690;background:none}.letters button.on{background:#2f7cf6;color:#fff;border-radius:5px}
  ul{list-style:none;margin:0;padding:0}.contact{display:flex;align-items:center;border-top:1px solid #f1f3f7;padding-left:10px}.contact>input{flex:none}.contact>button{display:flex;gap:10px;align-items:center;width:100%;border:0;border-radius:0;padding:8px;background:#fff;text-align:left;font-weight:500}.contact>button:hover{background:#f7f8fb}.contact>button.on{background:#eef3ff}
  .av{width:34px;height:34px;border-radius:50%;background:#e7ecf6;color:#53607a;display:grid;place-items:center;font-weight:800;flex:none;font-size:12px}.av.big{width:48px;height:48px;font-size:16px}.meta{display:grid;min-width:0}.meta b{color:#1f2a44;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta small{color:#8a95a8}.meta .labelnames{color:#3157de;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pane header{display:flex;gap:12px;align-items:center;margin-bottom:8px}.back{display:none}.kv{display:grid;gap:6px}.line{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.line span{min-width:220px}
  .act{display:grid;gap:2px;padding:7px 9px;border-radius:8px;text-decoration:none;color:#29344c}.act:hover{background:#f4f6fb}.act small{color:#8a95a8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .dups{display:grid;gap:8px}.duphead{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}.dup{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:10px}.dup>.line>b{color:#a56b12;text-transform:capitalize}.member{display:flex;gap:12px;align-items:baseline;padding:6px 4px;border-top:1px solid #f1f3f7}.member:first-of-type{margin-top:6px}.member b{min-width:180px}.member span{color:#6b7690}.ghost{background:#fff;color:#6b7690}
  @media(max-width:800px){.labelbar{align-items:stretch;flex-wrap:wrap}.labelbar select{max-width:100%}.wrap{grid-template-columns:1fr;height:auto}.wrap.reading .list{display:none}.wrap:not(.reading) .pane > header{display:none}.back{display:block}}
</style>
