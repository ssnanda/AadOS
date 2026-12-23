<script lang="ts">
  // AJMCP: the owner's AJMCP server seen from AadOS. Home, most important first: status strip (live provider, running
  // work, problems), AI master switch as an ordered list with usage and health, usage left, then Activity as chat
  // conversations. Other tabs: Assistants, Sessions, Spam, Follow-ups, System (GitHub sync lives there). All data comes
  // live from AJMCP through /ajmcp/api; Home refreshes itself every 20 s.
  import { onMount } from 'svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  type Part<T = any> = { data: T | null; error: string };
  type Overview = { admin: Part; activity: Part; sessions: Part; spam: Part; followups: Part; github: Part; cli: Part; tools: Part; workload?: Part };
  type Limit = { window: string; left: number; resetAt: number | null };
  type Group = { name: string; pool?: string; limits: Limit[] };
  type Master = { provider: string; fallback?: string[]; preferred?: { provider: string; fallback?: string[] }; models?: Record<string, string>; usage?: Record<string, { groups?: Group[] }>; health?: Record<string, { code: string; until: number }>; ready?: Record<string, boolean>; disabled?: string[]; sites?: { id: string; own: string; running: string }[] };
  type Turn = { role: 'user' | 'assistant' | 'tool'; content: string; name?: string };
  type Entry = Record<string, any> & { t: string; transcript?: Turn[] };

  const TABS = [['home', 'Home'], ['assistants', 'Assistants'], ['sessions', 'Sessions'], ['spam', 'Spam'], ['followups', 'Follow-ups'], ['system', 'System']] as const;
  // Same choices and order as AJMCP admin. Antigravity is two choices on one sign-in (Claude and Gemini pools).
  const MASTER: Record<string, string> = { '': 'Per assistant', claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity Claude', gemini: 'Antigravity Gemini', copilot: 'Copilot', muse: 'Muse', nvidia: 'NVIDIA', ollama: 'Ollama' };
  const USAGE = [['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity']] as const;
  const ROUTES: Record<string, string> = { '/v1/ajcore/reply': 'Chat / text', '/v1/chat': 'Chat', '/v1/assistant': 'Assistant', '/mcp': 'MCP', '/v1/agents/run': 'Agent' };

  let ov = $state<Overview | null>(data.connected ? (data.overview as Overview) : null);
  let tab = $state<(typeof TABS)[number][0]>('home');
  let busy = $state(''), notice = $state(''), bad = $state(false), onlyProblems = $state(false);
  let openConv = $state<string | null>(null);
  let liveMaster = $state<Master | null>(null);
  let workload = $state<{ count: number; elapsed: number; purpose?: string; route?: string } | null>(data.connected ? ((data.overview as Overview).workload?.data ?? null) : null);

  const admin = $derived(ov?.admin.data);
  const master = $derived<Master | null>(liveMaster || admin?.master || null);
  const orderOf = (m?: { provider: string; fallback?: string[] } | null) => (m ? [m.provider, ...(m.fallback || []).filter((k) => k !== m.provider)] : ['']);
  const preferred = $derived(orderOf(master?.preferred || master));
  const liveOrder = $derived(orderOf(master));
  const cli = $derived<Record<string, any>>(ov?.cli.data || {});
  // Signed in / key set, same rule as AJMCP admin's isSetUp().
  const isSetUp = (k: string) => !k || k === 'ollama' || (k === 'nvidia' ? Boolean(admin?.keys?.nvidia?.set) : !cli[k] || Boolean(cli[k].loggedIn));
  const addable = $derived(Object.keys(MASTER).filter((k) => k && !preferred.includes(k) && !master?.disabled?.includes(k) && isSetUp(k)));
  // Usage groups for a switch choice: Antigravity's Claude pool vs everything else (Gemini).
  const groupsFor = (k: string): Group[] => { const u = master?.usage?.[k === 'gemini' ? 'antigravity' : k]?.groups || []; return k === 'antigravity' || k === 'gemini' ? u.filter((g) => (g.pool === 'claude') === (k === 'antigravity')) : u; };
  const limitName = (w: string) => (w === 'weekly' ? 'Week' : w);
  const usageText = (k: string) => { const left: Record<string, number> = {}; for (const l of groupsFor(k).flatMap((g) => g.limits)) left[l.window] = Math.min(left[l.window] ?? 100, l.left); const ws = Object.keys(left).sort((a, b) => Number(b === '5h') - Number(a === '5h')); return ws.length === 1 ? `${left[ws[0]]}% left` : ws.map((w) => `${limitName(w)} ${left[w]}%`).join(' · '); };
  const tightest = (k: string) => { const all = groupsFor(k).flatMap((g) => g.limits.map((l) => l.left)); return all.length ? Math.min(...all) : null; };
  const clock = (t: number) => { const d = new Date(t); return d.toLocaleString([], { ...(d.toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }); };
  const secs = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  /** One status for a switch row: out of usage / failing, not set up, or usage left. */
  function status(k: string): { text: string; tone: 'bad' | 'off' | 'ok' | 'warn' | '' } {
    if (!k) return { text: 'each assistant uses its own provider', tone: '' };
    const h = master?.health?.[k];
    if (h && h.until > Date.now()) return { text: h.code === 'cli_usage_limit' ? `out of usage · back ${clock(h.until)}` : `${words(h.code)} · skipped until ${clock(h.until)}`, tone: 'bad' };
    if (master?.ready && master.ready[k] === false) return { text: 'not set up', tone: 'off' };
    if (!isSetUp(k)) return { text: 'login needed', tone: 'off' };
    const left = tightest(k);
    return left == null ? { text: 'ready', tone: 'ok' } : { text: usageText(k), tone: left < 15 ? 'bad' : left < 40 ? 'warn' : 'ok' };
  }
  const saveOrder = (order: string[], ok: string) => call('master', { order: order[0] ? order : ['', ...order.filter(Boolean)] }, ok);
  function moveTo(k: string, to: number) {
    const next = preferred.filter((x) => x !== k);
    if (to === 0 && !next[0]) next.shift(); // replaces "Per assistant"
    next.splice(to, 0, k);
    void saveOrder(next, to === 0 ? `AI master: ${MASTER[k]} first.` : 'Order saved.');
  }
  const github = $derived(ov?.github.data);
  const entries = $derived<Entry[]>(ov?.activity.data?.entries || []);
  const pairs = (o: unknown) => Object.entries((o || {}) as Record<string, any>);
  const words = (v: unknown) => String(v ?? '').replace(/_/g, ' ');
  const when = (v: unknown) => { const d = new Date(typeof v === 'number' ? v : String(v || '')); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const ago = (v: unknown) => { const t = new Date(typeof v === 'number' ? v : String(v || '')).getTime(); if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
  const isBad = (e: Entry) => !e.running && (Number(e.status) >= 400 || Boolean(e.error));
  const problemCount = $derived(entries.filter(isBad).length);
  const at = (v: any) => (v && typeof v === 'object' ? v.at || v.time || '' : v);
  // "line|customer" (AJOps phone conversation keys) → the customer's number.
  const peer = (key: string) => { const p = String(key || '').split('|').pop() || ''; return /^\d{10,15}$/.test(p) ? `+${p}` : key; };

  // One conversation per site + channel + session (same rule as AJMCP admin's Activity), newest conversation first.
  const conversations = $derived.by(() => {
    const groups: { key: string; e: Entry; items: Entry[] }[] = []; const byKey = new Map<string, { key: string; e: Entry; items: Entry[] }>();
    for (const e of entries) {
      if (onlyProblems && !isBad(e)) continue;
      const key = e.sessionId != null ? `${e.site}|${e.channel || ''}|${e.sessionId}|${e.sessionStart || ''}` : e.conversation ? `${e.site}|${e.channel || ''}|c:${e.conversation}` : e.requestId || e.t;
      let g = byKey.get(key);
      if (!g) { g = { key, e, items: [] }; byKey.set(key, g); groups.push(g); }
      g.items.push(e);
    }
    return groups.map(({ key, e, items }) => {
      let turns: Turn[] = items.find((x) => x.transcript)?.transcript || [];
      // Clients that send only the newest message each time: stitch every request's turns, oldest first.
      if (items.length > 1 && turns.length <= 2) turns = items.filter((x) => x.transcript).reverse().flatMap((x) => x.transcript || []);
      const answered = [...new Set(items.map((x) => x.assistant).filter((a) => a && a !== e.site))];
      return { key, e, items, turns, who: answered.length ? `${e.site} → ${answered.join(', ')}` : e.site || '—', failed: items.filter(isBad).length, models: [...new Set(items.map((x) => x.model).filter(Boolean))], visitor: items.find((x) => x.visitor)?.visitor || '', filtered: items.find((x) => x.filtered)?.filtered || '' };
    });
  });

  async function call(op: string, payload: Record<string, unknown> = {}, ok = '') {
    busy = op; notice = ''; bad = false;
    try {
      const res = await fetch('/ajmcp/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, ...payload }) });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
      if (op === 'refresh') { ov = out; liveMaster = null; workload = out.workload?.data ?? null; }
      else if (op === 'activity' && ov) ov.activity = { data: out.activity, error: '' };
      else if (op === 'live' && ov) { ov.activity = { data: out.activity, error: '' }; workload = out.workload; liveMaster = out.master; }
      else if (op === 'usage') { liveMaster = out.master; if (ok) notice = ok; }
      else { if (ok) notice = ok; await refresh(true); }
      return out;
    } catch (e) { notice = (e as Error).message; bad = true; }
    finally { busy = ''; }
  }
  const refresh = async (quiet = false) => { const n = notice, b = bad; await call('refresh'); if (quiet) { notice = n; bad = b; } };

  function tag() {
    const name = prompt('Tag name (e.g. v0.0.12):')?.trim();
    if (!name) return;
    void call('github-tag', { name, message: prompt('Tag message (optional):') || '' }, `Tag ${name} created.`);
  }
  const markSpam = (e: Entry) => confirm('Mark this conversation as spam? The AI stops replying to it.') && call('spam-status', { key: `${e.site}|${e.channel || 'chat'}|${e.conversationKey || e.sessionId}`, status: 'spam' }, 'Marked as spam.');

  // Home (status, switch, usage, activity) refreshes itself every 20 s while open and visible.
  onMount(() => { const t = setInterval(() => { if (data.connected && tab === 'home' && !busy && document.visibilityState === 'visible') void call('live'); }, 20_000); return () => clearInterval(t); });
</script>

<svelte:head><title>AJMCP · AadOS</title></svelte:head>

<AppShell title="AJMCP">
  {#if !data.connected}
    <section class="empty"><h2>Connect AJMCP</h2><p>Sign in to AJMCP in <a href="/settings/ajmcp">Settings → AJMCP</a>.</p>{#if data.adminUrl}<a href={data.adminUrl} target="_blank" rel="noopener noreferrer">Open AJMCP admin ↗</a>{/if}</section>
  {:else if ov}
    <div class="wrap">
      <nav class="tabs">{#each TABS as [k, label] (k)}<button class:on={tab === k} onclick={() => (tab = k)}>{label}{#if k === 'spam' && ov.spam.data?.inbox?.length}<i>{ov.spam.data.inbox.length}</i>{/if}{#if k === 'followups' && ov.followups.data?.open?.length}<i>{ov.followups.data.open.length}</i>{/if}</button>{/each}
        <span class="sp"></span>{#if admin}<small class="muted">v{admin.version}</small>{/if}<button class="ghost" disabled={!!busy} onclick={() => refresh()}>{busy === 'refresh' ? 'Refreshing…' : '↻ Refresh'}</button><a class="ghost" href={data.adminUrl} target="_blank" rel="noopener noreferrer">AJMCP admin ↗</a></nav>
      {#if notice}<p class="notice" class:bad>{notice}</p>{/if}
      {#if ov.admin.error}<p class="notice bad">{ov.admin.error}</p>{/if}

      {#if tab === 'home'}
        <nav class="strip" aria-label="AJMCP status">
          <span class="chip" class:on={!!preferred[0]}><small>Live</small><b>{MASTER[liveOrder[0]] || liveOrder[0]}</b></span>
          <span class="chip" class:run={!!workload?.count}><small>Working</small><b>{workload?.count ? `${workload.count} · ${secs(workload.elapsed)}` : 'idle'}</b></span>
          <button class="chip" class:warn={problemCount > 0} onclick={() => (onlyProblems = !onlyProblems)}><small>Problems</small><b>{problemCount}</b></button>
          <button class="chip" class:warn={!!ov.spam.data?.inbox?.length} onclick={() => (tab = 'spam')}><small>Spam</small><b>{ov.spam.data?.inbox?.length || 0}</b></button>
          <button class="chip" onclick={() => (tab = 'followups')}><small>Follow-ups</small><b>{ov.followups.data?.open?.length || 0}</b></button>
        </nav>

        {#if master}
          <section class="card master">
            <header><h2>AI master</h2>{#if preferred.join() !== liveOrder.join()}<i class="pill warn" title={`Running now: ${liveOrder.map((k, i) => `${i + 1} ${MASTER[k]}`).join(' · ')}`}>Live · {MASTER[liveOrder[0]]}</i>{/if}<span class="sp"></span><small class="muted">1 runs everything, the rest take over in order</small></header>
            <ol class="order">
              {#each preferred as k, i (k || 'per')}
                {@const st = status(k)}
                <li class:first={i === 0}>
                  <span class="rank">{i + 1}</span>
                  <span class="name"><b>{MASTER[k] ?? k}</b>{#if k && master.models?.[k]}<small class="muted"> · {master.models[k]}</small>{/if}<span class="st {st.tone}">{st.text}</span></span>
                  {#if k}<span class="moves">
                    {#if i > 0}<button class="ghost" disabled={!!busy} title="Make it run everything" onclick={() => moveTo(k, 0)}>1st</button><button class="ghost" disabled={!!busy} aria-label="Move up" onclick={() => moveTo(k, i - 1)}>↑</button>{/if}
                    {#if i < preferred.length - 1}<button class="ghost" disabled={!!busy} aria-label="Move down" onclick={() => moveTo(k, i + 1)}>↓</button>{/if}
                    {#if i > 0}<button class="ghost danger" disabled={!!busy} aria-label="Remove" onclick={() => saveOrder(preferred.filter((x) => x !== k), `${MASTER[k]} removed.`)}>✕</button>{/if}
                  </span>{/if}
                </li>
              {/each}
            </ol>
            {#if addable.length || preferred[0]}<div class="adds"><small class="muted">Add</small>
              {#each addable as k (k)}<button class="ghost" disabled={!!busy} onclick={() => saveOrder([...preferred, k], `${MASTER[k]} added.`)}>+ {MASTER[k]}</button>{/each}
              {#if preferred[0]}<button class="ghost danger" disabled={!!busy} onclick={() => confirm('Turn the master switch off? Each assistant goes back to its own provider.') && saveOrder(['', ...preferred], 'Master switch off: per assistant.')}>Switch off</button>{/if}
            </div>{/if}
          </section>

          <section class="card usage">
            <header><h2>Usage left</h2></header>
            {#each USAGE as [k, label] (k)}
              {@const groups = master.usage?.[k]?.groups || []}
              <div class="sub"><b>{label}</b>
                {#each groups as g (g.name + (g.pool || ''))}
                  <div class="grp">{#if groups.length > 1 || g.name !== label}<small class="muted">{g.name}</small>{/if}
                    {#each g.limits as l (l.window)}<div class="lim"><span class="win">{limitName(l.window)}</span><span class="bar"><i style:width="{Math.max(2, l.left)}%" class:low={l.left < 15} class:mid={l.left >= 15 && l.left < 40}></i></span><span class="pct">{l.left}%</span>{#if l.resetAt}<small class="muted">resets {clock(l.resetAt)}</small>{/if}</div>{/each}
                  </div>
                {:else}<small class="muted">{cli[k]?.loggedIn === false ? 'Not signed in' : 'No numbers yet'}</small>{/each}
                <button class="ghost" disabled={!!busy || cli[k]?.loggedIn === false} onclick={() => call('usage', { provider: k }, `${label} usage updated.`)}>{busy === 'usage' ? '…' : '↻'}</button>
              </div>
            {/each}
          </section>
        {/if}

        <section class="activity">
          <header><h2>Activity</h2><label><input type="checkbox" bind:checked={onlyProblems}> Problems only</label><span class="sp"></span>{#if ov.activity.data?.since}<small class="muted">since {when(ov.activity.data.since)}</small>{/if}<button class="ghost danger" disabled={!!busy || !entries.length} onclick={() => confirm('Clear AJMCP Activity? Transcripts in memory are removed (GitHub copies stay).') && call('activity-clear', {}, 'Activity cleared.')}>Clear</button></header>
          {#if ov.activity.error}<p class="notice bad">{ov.activity.error}</p>{/if}
          {#each conversations as c (c.key)}
            {@const open = openConv === c.key}
            <article class="conv" class:bad={isBad(c.e)}>
              <button class="head" onclick={() => (openConv = open ? null : c.key)}>
                <span class="who"><b>{c.who}</b>{#if c.e.via && c.e.via !== 'primary'}<small> · {c.e.via}</small>{/if}<small> · {c.e.purpose ? words(c.e.purpose) : ROUTES[c.e.route] || c.e.route}{c.e.channel ? ` · ${c.e.channel}` : ''}{c.e.sessionId != null ? ` · #${c.e.sessionId}` : ''}</small></span>
                <span class="meta">{#if c.e.running}<i class="pill run">running…</i>{:else if isBad(c.e)}<i class="pill err" title={c.e.error ? words(c.e.error) : ''}>{c.e.status || 'error'}</i>{/if}{#if c.failed && !isBad(c.e)}<i class="pill warn">{c.failed} failed</i>{/if}{#if c.filtered}<i class="pill warn">{c.filtered}</i>{/if}<time>{when(c.e.t)}</time></span>
                {#if c.visitor}<small class="visitor">{c.visitor}</small>{/if}
                {#if !open && c.turns.length}<span class="preview">{c.turns.filter((t) => t.role !== 'tool').at(-1)?.content.slice(0, 160)}</span>{/if}
              </button>
              {#if open}
                <div class="chat">
                  {#each c.turns as t, i (i)}
                    {#if t.role === 'tool'}<p class="note">{t.name ? `${t.name}: ` : ''}{t.content}</p>
                    {:else}<div class="bubble {t.role}"><span>{t.content}</span></div>{/if}
                  {:else}<p class="note">{c.e.error ? `No transcript · ${words(c.e.error)}` : 'No transcript captured for this request.'}</p>{/each}
                </div>
                <footer><small class="muted">{c.items.length} request{c.items.length === 1 ? '' : 's'}{c.models.length ? ` · ${c.models.join(', ')}` : ''}{c.e.provider ? ` · ${c.e.provider}` : ''}{c.e.ms ? ` · ${(c.e.ms / 1000).toFixed(1)}s` : ''}{c.e.error ? ` · ${words(c.e.error)}` : ''}</small><span class="sp"></span>
                  {#if c.e.conversationKey}<button class="ghost" disabled={!!busy} onclick={() => call('session-reset', { site: c.e.site, key: c.e.conversationKey }, 'Session reset: the next message starts fresh.')}>Reset session</button>{/if}
                  {#if c.e.sessionId != null || c.e.conversationKey}<button class="ghost danger" disabled={!!busy} onclick={() => markSpam(c.e)}>Mark spam</button>{/if}
                </footer>
              {/if}
            </article>
          {:else}<p class="muted pad">{onlyProblems ? 'No problems.' : 'No activity since AJMCP last restarted.'}</p>{/each}
        </section>

      {:else if tab === 'assistants'}
        <section class="cards">
          {#each admin?.sites || [] as a (a.id)}
            {@const running = admin.master?.sites?.find((x: any) => x.id === a.id)}
            <details class="card" class:off={a.disabled}>
              <summary><b>{a.name || a.id}</b><small>{a.id}{a.assistantVersion ? ` · v${a.assistantVersion}` : ''}</small><span class="sp"></span><code>{running ? `${running.running}${running.model ? ` · ${running.model}` : ''}` : `${a.provider} · ${a.model || 'default'}`}</code>
                <button class="ghost" class:danger={!a.disabled} disabled={!!busy} onclick={(e) => { e.preventDefault(); if (confirm(`${a.disabled ? 'Enable' : 'Disable'} ${a.name || a.id}?`)) call('site-enable', { id: a.id, disabled: !a.disabled }, `${a.name || a.id} ${a.disabled ? 'enabled' : 'disabled'}.`); }}>{a.disabled ? 'Enable' : 'Disable'}</button></summary>
              <dl>
                <dt>Own provider</dt><dd>{a.provider} · {a.model || 'default'}{running && running.running !== a.provider ? ` (master → ${running.running})` : ''}</dd>
                <dt>Options</dt><dd>{a.strict ? 'Strict' : 'Not strict'} · lead capture {a.leadCapture ? 'on' : 'off'}{a.routeLabel ? ` · route “${a.routeLabel}”` : ''}</dd>
                {#if a.transferTargets?.length}<dt>Transfers to</dt><dd>{a.transferTargets.join(', ')}</dd>{/if}
                <dt>Tokens</dt><dd>…{a.tokenHint || '—'}{#each a.tokens || [] as t (t.id)}, {t.label} …{t.hint}{/each}</dd>
                <dt>Knowledge</dt><dd>{a.knowledge?.length || 0} docs · {Number(a.knowledgeChars || 0).toLocaleString()} chars{#if a.knowledge?.length}<ul>{#each a.knowledge as k (k.id)}<li>{k.title} <small class="muted">{k.chars.toLocaleString()}</small></li>{/each}</ul>{/if}</dd>
                {#if a.stats}<dt>Stats</dt><dd>{Object.entries(a.stats).map(([k, v]) => `${words(k)} ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · ')}</dd>{/if}
                {#if a.fallback}<dt>Fallback</dt><dd>{a.fallback}</dd>{/if}
                <dt>System prompt</dt><dd><pre>{a.systemPrompt || '—'}</pre></dd>
                {#if a.leadInstructions}<dt>Lead instructions</dt><dd><pre>{a.leadInstructions}</pre></dd>{/if}
                {#if a.tests?.length}<dt>Tests</dt><dd><ul>{#each a.tests as t, i (i)}<li>{typeof t === 'string' ? t : t.question || t.q || JSON.stringify(t)}</li>{/each}</ul></dd>{/if}
              </dl>
            </details>
          {:else}<p class="muted pad">No assistants.</p>{/each}
        </section>

      {:else if tab === 'sessions'}
        <section class="list">{#if ov.sessions.error}<p class="notice bad">{ov.sessions.error}</p>{/if}
          <table><thead><tr><th>Line</th><th>Customer</th><th>Assistant now</th><th>Started</th><th>Last</th><th></th></tr></thead><tbody>
            {#each ov.sessions.data?.sessions || [] as x (x.entryId + x.key)}<tr><td>{x.entryId}</td><td>{peer(x.key)}</td><td>{x.active}</td><td>{x.sessionStart ? when(x.sessionStart) : '—'}</td><td>{ago(x.updatedAt)}</td><td><button class="ghost" disabled={!!busy} onclick={() => call('session-reset', { site: x.entryId, key: x.key }, 'Session reset.')}>Reset</button></td></tr>
            {:else}<tr><td colspan="6" class="muted">No active sessions.</td></tr>{/each}</tbody></table></section>

      {:else if tab === 'spam'}
        <section class="list">{#if ov.spam.error}<p class="notice bad">{ov.spam.error}</p>{/if}
          {#if ov.spam.data?.stats}<p class="muted">Since {when(ov.spam.data.stats.since)} · checked {ov.spam.data.stats.checked} · filtered {ov.spam.data.stats.filtered} · clarified {ov.spam.data.stats.clarified} · AI calls avoided {ov.spam.data.stats.aiAvoided}</p>{/if}
          <table><thead><tr><th>Who</th><th>Status</th><th>Why</th><th>Since</th><th>Recent</th><th></th></tr></thead><tbody>
            {#each ov.spam.data?.inbox || [] as x (x.key)}<tr><td><b>{x.label || peer(x.conversationKey) || x.key}</b><br><small class="muted">{x.site} · {x.channel}</small></td><td>{words(x.status)}{x.until ? ` until ${when(x.until)}` : ''}</td><td>{words(x.kind)}{x.reason ? ` · ${x.reason}` : ''}</td><td>{when(x.since)}</td><td class="recent">{(x.recent || []).map((r: any) => (typeof r === 'string' ? r : r.text || r.message || '')).filter(Boolean).join(' / ').slice(0, 200)}</td>
              <td><button class="ghost" disabled={!!busy} onclick={() => call('spam-status', { key: x.key, status: 'restore' }, 'Restored.')}>Restore</button>{#if x.status !== 'spam'}<button class="ghost danger" disabled={!!busy} onclick={() => call('spam-status', { key: x.key, status: 'spam' }, 'Marked as spam.')}>Spam</button>{/if}</td></tr>
            {:else}<tr><td colspan="6" class="muted">Nothing filtered.</td></tr>{/each}</tbody></table></section>

      {:else if tab === 'followups'}
        <section class="list">{#if ov.followups.error}<p class="notice bad">{ov.followups.error}</p>{/if}
          {#if ov.followups.data}{@const st = ov.followups.data.stats || {}}<p class="muted">{ov.followups.data.quietNow ? 'Quiet hours now · ' : ''}sent {st.sent ?? 0} · responded {st.responded ?? 0}{st.responseRate != null ? ` (${st.responseRate}%)` : ''} · skipped {st.skipped ?? 0}</p>{/if}
          <h3>Pending</h3>
          <table><thead><tr><th>Conversation</th><th>Assistant</th><th>Due</th><th>Status</th><th></th></tr></thead><tbody>
            {#each ov.followups.data?.open || [] as x (x.id)}<tr><td>{x.site} · {x.channel} · {x.sessionId != null ? `#${x.sessionId}` : peer(x.conversationKey || x.key)}</td><td>{x.assistant || '—'}</td><td>{when(x.dueAt)}</td><td>{words(x.status)}</td><td><button class="ghost danger" disabled={!!busy} onclick={() => call('followup-cancel', { id: x.id }, 'Follow-up cancelled.')}>Cancel</button></td></tr>
            {:else}<tr><td colspan="5" class="muted">None pending.</td></tr>{/each}</tbody></table>
          <h3>Recent</h3>
          <table><thead><tr><th>Conversation</th><th>Result</th><th>When</th><th>Text</th></tr></thead><tbody>
            {#each (ov.followups.data?.done || []).slice(0, 50) as x (x.id)}<tr><td>{x.site} · {x.channel} · {x.sessionId != null ? `#${x.sessionId}` : peer(x.conversationKey || x.key)}</td><td>{words(x.status)}{x.reason ? ` · ${words(x.reason)}` : ''}</td><td>{when(x.updatedAt)}</td><td class="recent">{x.text || ''}</td></tr>
            {:else}<tr><td colspan="4" class="muted">None yet.</td></tr>{/each}</tbody></table></section>

      {:else}
        <section class="sys">
          <div class="box wide"><h3>GitHub</h3><div class="ghbar">
            <button disabled={!!busy || !github?.repo} onclick={() => confirm('Push every assistant to GitHub?') && call('github-push', {}, 'Pushed all assistants.')}>{busy === 'github-push' ? 'Pushing…' : '⬆ Push all'}</button>
            <button disabled={!!busy || !github?.repo} onclick={() => confirm('Pull every assistant from GitHub? Local edits not yet pushed are replaced.') && call('github-pull', {}, 'Pulled all assistants.')}>{busy === 'github-pull' ? 'Pulling…' : '⬇ Pull all'}</button>
            <button disabled={!!busy || !github?.repo || !github?.syncChats} onclick={() => call('github-push-chats', {}, 'Chat transcripts pushed.')} title={github?.syncChats ? 'Send queued chat transcripts now' : 'Chat transcript sync is off in AJMCP'}>{busy === 'github-push-chats' ? 'Pushing…' : '💬 Push chats'}</button>
            <button disabled={!!busy || !github?.repo} onclick={tag}>🏷 Tag</button>
            {#if github}<small class="muted">{github.repo ? `${github.repo}@${github.branch}` : 'Not configured'}{#if at(github.status?.lastPush)} · push {ago(at(github.status.lastPush))}{/if}{#if at(github.status?.lastPull)} · pull {ago(at(github.status.lastPull))}{/if}</small>{#if github.status?.lastError}<small class="err" title={github.status.lastError}>⚠ {github.status.lastError}</small>{/if}{:else if ov.github.error}<small class="err">{ov.github.error}</small>{/if}
          </div></div>
          <div class="box"><h3>AJMCP</h3><dl><dt>Version</dt><dd>{admin?.version || '—'}</dd><dt>Master</dt><dd>{liveOrder.map((k, i) => `${i + 1} ${MASTER[k] ?? k}`).join(' · ')}</dd><dt>Storage</dt><dd>{admin?.storage ? 'Persistent' : 'None'}</dd>
            {#if admin?.keys}<dt>API keys</dt><dd>{pairs(admin.keys).map(([k, v]) => `${k} ${v?.set ? `✓ ${v.source}` : "—"}`).join(' · ')}</dd>{/if}
            {#if admin?.ollama}<dt>Ollama</dt><dd>{admin.ollama.sshHost || 'not set'} · tunnel {admin.ollama.tunnelConnected ? 'up' : 'down'}</dd>{/if}
            {#if admin?.timeouts && Object.keys(admin.timeouts).length}<dt>Timeouts</dt><dd>{Object.entries(admin.timeouts).map(([k, v]) => `${k} ${v}s`).join(' · ')}</dd>{/if}</dl></div>
          <div class="box"><h3>AI CLIs</h3>{#if ov.cli.error}<p class="err">{ov.cli.error}</p>{/if}<dl>{#each pairs(ov.cli.data) as [k, v] (k)}<dt>{k}</dt><dd>{v.version || 'not installed'} · {v.loggedIn ? 'signed in' : 'not signed in'}{v.tokenSet ? ' · token' : ''}</dd>{/each}</dl></div>
          <div class="box"><h3>Bundled CLI versions</h3>{#if ov.tools.error}<p class="err">{ov.tools.error}</p>{/if}<dl>{#each pairs(ov.tools.data?.tools) as [k, v] (k)}<dt>{k}</dt><dd>pinned {v.pinned || '—'} · installed {v.installed || '—'} · latest {v.latest || '—'}{#if v.updateAvailable}<i class="pill warn">update</i>{/if}</dd>{/each}</dl>{#if ov.tools.data?.checkedAt}<small class="muted">Checked {when(ov.tools.data.checkedAt)}</small>{/if}</div>
          <div class="box"><h3>GitHub sync</h3>{#if github}<dl><dt>Repo</dt><dd>{github.repo || '—'}@{github.branch || '—'}</dd><dt>Options</dt><dd>push on save {github.pushOnSave ? 'on' : 'off'} · pull on webhook {github.pullOnWebhook ? 'on' : 'off'} · chats {github.syncChats ? 'on' : 'off'}</dd><dt>Last push</dt><dd>{at(github.status?.lastPush) ? when(at(github.status.lastPush)) : '—'}</dd><dt>Last pull</dt><dd>{at(github.status?.lastPull) ? when(at(github.status.lastPull)) : '—'}</dd><dt>Last chats</dt><dd>{at(github.status?.lastChats) ? when(at(github.status.lastChats)) : '—'}</dd>{#if github.status?.lastError}<dt>Last error</dt><dd class="err">{github.status.lastError}</dd>{/if}</dl>{:else}<p class="err">{ov.github.error}</p>{/if}</div>
          {#if admin?.roadmap?.length}<div class="box wide"><h3>Roadmap</h3><ul class="road">{#each admin.roadmap as r, i (i)}<li class:done={r.done}>{r.done ? '✓' : '○'} {r.text || r.title || r.label || JSON.stringify(r)}</li>{/each}</ul></div>{/if}
        </section>
      {/if}
    </div>
  {/if}
</AppShell>

<style>
  .wrap{display:grid;gap:12px}
  .tabs{display:flex;gap:4px;align-items:center;flex-wrap:wrap;border-bottom:1px solid #e6e9f0;padding-bottom:8px}
  .tabs button{border:0;background:none;padding:7px 12px;border-radius:8px;font-weight:600;color:#53607a;cursor:pointer}.tabs button.on{background:#eef2ff;color:#3157de}
  .tabs i{font-style:normal;margin-left:6px;background:#e3e8ff;color:#3157de;border-radius:9px;padding:0 6px;font-size:12px}
  .sp{flex:1}.muted{color:#8a95a8}.pad{padding:14px}.err{color:#b53c50}
  button,.ghost{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:6px 11px;cursor:pointer;color:#29344c;font:inherit;font-weight:600;text-decoration:none;font-size:13px}
  button:disabled{opacity:.5;cursor:default}.ghost{color:#3157de}.danger{color:#b53c50}
  .notice{margin:0;padding:8px 12px;border-radius:8px;background:#eaf7ee;color:#22663a}.notice.bad{background:#fdeeee;color:#b53c50}
  .empty{padding:24px;border:1px solid #e6e9f0;border-radius:12px;background:#fff}
  .strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(96px,1fr));gap:6px}
  .chip{display:flex;flex-direction:column;align-items:flex-start;gap:1px;background:#fff;border:1px solid #e6e9f0;border-radius:10px;padding:7px 10px;text-align:left;font-weight:400;min-width:0}
  .chip small{color:#8a95a8;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.03em}.chip b{font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
  .chip.on{border-color:#c9d4fb;background:#f4f6ff}.chip.run b{color:#3157de}.chip.warn{border-color:#f2c4cb;background:#fff7f8}.chip.warn b{color:#b53c50}
  .card{background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:10px 12px}
  .card>header{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px}.card h2{margin:0;font-size:15px}.card>header small{font-size:12px}
  .order{list-style:none;margin:0;padding:0;display:grid;gap:4px}
  .order li{display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:8px;align-items:center;padding:7px 8px;border:1px solid #eef0f5;border-radius:10px}
  .order li.first{border-color:#c9d4fb;background:#f4f6ff}
  .rank{width:22px;height:22px;border-radius:11px;background:#eef1f8;color:#53607a;font-size:12px;font-weight:700;display:grid;place-items:center}.first .rank{background:#3157de;color:#fff}
  .name{min-width:0;display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 6px}.name small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
  .st{flex-basis:100%;font-size:12px;color:#53607a}.st.ok{color:#22663a}.st.warn{color:#8a5a00}.st.bad{color:#b53c50;font-weight:600}.st.off{color:#8a95a8}
  .moves{display:flex;gap:4px}.moves button{padding:4px 8px;min-width:32px}
  .adds{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px}
  .usage .sub{display:grid;grid-template-columns:96px minmax(0,1fr) auto;gap:6px 10px;align-items:start;padding:6px 0;border-top:1px solid #f1f3f7}.usage .sub:first-of-type{border-top:0}
  .usage .sub>b{font-size:13px;padding-top:2px}.grp{display:grid;gap:3px;grid-column:2}.grp+.grp{margin-top:4px}
  .usage .sub>button{grid-column:3;grid-row:1;padding:3px 9px}
  .lim{display:grid;grid-template-columns:44px minmax(60px,1fr) 38px auto;gap:6px;align-items:center;font-size:12px}
  .win{color:#53607a}.pct{font-weight:700;text-align:right}
  .bar{height:7px;border-radius:4px;background:#eef1f8;overflow:hidden}.bar i{display:block;height:100%;background:#2f9e5b}.bar i.mid{background:#d99a12}.bar i.low{background:#d0465d}
  .ghbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:0 12px 12px}
  .activity{display:grid;gap:8px}.activity header{display:flex;gap:10px;align-items:center}.activity h2{margin:0;font-size:16px}.activity label{font-size:13px;color:#53607a;display:flex;gap:4px;align-items:center}
  .conv{background:#fff;border:1px solid #e6e9f0;border-radius:12px;overflow:hidden}.conv.bad{border-color:#f2c4cb}
  .head{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;width:100%;border:0;border-radius:0;background:none;text-align:left;padding:10px 12px;font-weight:400}
  .head:hover{background:#fafbfe}.who{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.who small,.visitor{color:#8a95a8}
  .meta{display:flex;gap:6px;align-items:center}.meta time{color:#8a95a8;font-size:12px;white-space:nowrap}
  .visitor{grid-column:1/-1;font-size:12px}.preview{grid-column:1/-1;color:#53607a;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .pill{font-style:normal;font-size:11px;font-weight:700;border-radius:9px;padding:1px 7px;background:#eef1f8;color:#53607a;margin-left:4px}.pill.err{background:#fdeeee;color:#b53c50}.pill.warn{background:#fff4dc;color:#8a5a00}.pill.run{background:#e3e8ff;color:#3157de}
  .chat{display:flex;flex-direction:column;gap:6px;padding:12px;background:#f6f7fb;border-top:1px solid #eef0f5;max-height:520px;overflow:auto}
  .bubble{display:flex}.bubble span{max-width:75%;padding:8px 12px;border-radius:14px;white-space:pre-wrap;word-break:break-word;font-size:14px;line-height:1.4}
  .bubble.user span{background:#fff;border:1px solid #e3e7ef;border-bottom-left-radius:4px}
  .bubble.assistant{justify-content:flex-end}.bubble.assistant span{background:#3157de;color:#fff;border-bottom-right-radius:4px}
  .note{align-self:center;margin:2px 0;font-size:12px;color:#8a95a8;background:#eef0f5;border-radius:8px;padding:3px 9px;max-width:85%;text-align:center}
  .conv footer{display:flex;gap:6px;align-items:center;padding:8px 12px;border-top:1px solid #eef0f5}
  .cards{display:grid;gap:8px}.card{background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:0}.card.off{opacity:.7}
  .card summary{display:flex;gap:10px;align-items:center;padding:10px 12px;cursor:pointer}.card summary small{color:#8a95a8}.card code{font-size:12px;color:#53607a}
  dl{display:grid;grid-template-columns:130px minmax(0,1fr);gap:6px 12px;margin:0;padding:4px 12px 12px;font-size:13px}dt{color:#8a95a8}dd{margin:0;min-width:0}
  pre{white-space:pre-wrap;margin:0;font:12px/1.45 ui-monospace,monospace;background:#f6f7fb;border-radius:8px;padding:8px;max-height:280px;overflow:auto}
  dd ul{margin:4px 0 0;padding-left:18px}
  .list{background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:10px 12px;overflow:auto}.list h3{font-size:14px;margin:12px 0 6px}.list p{margin:0 0 8px;font-size:13px}
  table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;color:#8a95a8;font-weight:600;padding:6px}td{padding:6px;border-top:1px solid #f1f3f7;vertical-align:top}td button{margin-right:4px}
  .recent{max-width:360px;color:#53607a}
  .sys{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:10px}.box{background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:10px 0 0}.box h3{margin:0 12px 6px;font-size:14px}.box>small,.box>p{display:block;margin:0 12px 10px}.wide{grid-column:1/-1}
  .road{margin:0;padding:0 12px 12px;list-style:none;columns:2;font-size:13px}.road .done{color:#8a95a8}
  @media(max-width:700px){.bubble span{max-width:88%}dl{grid-template-columns:1fr}.road{columns:1}
    .usage .sub{grid-template-columns:minmax(0,1fr) auto}.usage .sub>b{grid-column:1}.grp{grid-column:1/-1}.usage .sub>button{grid-column:2}
    .lim{grid-template-columns:40px minmax(50px,1fr) 36px}.lim small{grid-column:2/-1}}
</style>
