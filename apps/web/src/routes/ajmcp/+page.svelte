<script lang="ts">
  // AJMCP: the owner's AJMCP server seen from AadOS. Home = action buttons, then Activity as chat conversations.
  // Other tabs: Assistants, Sessions, Spam, Follow-ups, System. All data comes live from AJMCP through /ajmcp/api.
  import { onMount } from 'svelte';
  import AppShell from '$lib/components/AppShell.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();

  type Part<T = any> = { data: T | null; error: string };
  type Overview = { admin: Part; activity: Part; sessions: Part; spam: Part; followups: Part; github: Part; cli: Part; tools: Part };
  type Turn = { role: 'user' | 'assistant' | 'tool'; content: string; name?: string };
  type Entry = Record<string, any> & { t: string; transcript?: Turn[] };

  const TABS = [['home', 'Home'], ['assistants', 'Assistants'], ['sessions', 'Sessions'], ['spam', 'Spam'], ['followups', 'Follow-ups'], ['system', 'System']] as const;
  const MASTER = [['', 'Per assistant'], ['claude', 'Claude'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['copilot', 'Copilot'], ['nvidia', 'NVIDIA'], ['ollama', 'Ollama']] as const;
  const ROUTES: Record<string, string> = { '/v1/ajcore/reply': 'Chat / text', '/v1/chat': 'Chat', '/v1/assistant': 'Assistant', '/mcp': 'MCP', '/v1/agents/run': 'Agent' };

  let ov = $state<Overview | null>(data.connected ? (data.overview as Overview) : null);
  let tab = $state<(typeof TABS)[number][0]>('home');
  let busy = $state(''), notice = $state(''), bad = $state(false), onlyProblems = $state(false);
  let openConv = $state<string | null>(null);

  const admin = $derived(ov?.admin.data);
  const github = $derived(ov?.github.data);
  const entries = $derived<Entry[]>(ov?.activity.data?.entries || []);
  const pairs = (o: unknown) => Object.entries((o || {}) as Record<string, any>);
  const words = (v: unknown) => String(v ?? '').replace(/_/g, ' ');
  const when = (v: unknown) => { const d = new Date(typeof v === 'number' ? v : String(v || '')); return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const ago = (v: unknown) => { const t = new Date(typeof v === 'number' ? v : String(v || '')).getTime(); if (!t) return ''; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
  const isBad = (e: Entry) => !e.running && (Number(e.status) >= 400 || Boolean(e.error));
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
      if (op === 'refresh') ov = out;
      else if (op === 'activity' && ov) ov.activity = { data: out.activity, error: '' };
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

  // Activity refreshes itself every 20 s while Home is open.
  onMount(() => { const t = setInterval(() => { if (data.connected && tab === 'home' && !busy && document.visibilityState === 'visible') void call('activity'); }, 20_000); return () => clearInterval(t); });
</script>

<svelte:head><title>AJMCP · AadOS</title></svelte:head>

<AppShell title="AJMCP">
  {#if !data.connected}
    <section class="empty"><h2>Connect AJMCP</h2><p>Add an AJMCP integration token in <a href="/settings/ajmcp">Settings → AJMCP</a>.</p>{#if data.adminUrl}<a href={data.adminUrl} target="_blank" rel="noopener noreferrer">Open AJMCP admin ↗</a>{/if}</section>
  {:else if ov}
    <div class="wrap">
      <nav class="tabs">{#each TABS as [k, label] (k)}<button class:on={tab === k} onclick={() => (tab = k)}>{label}{#if k === 'spam' && ov.spam.data?.inbox?.length}<i>{ov.spam.data.inbox.length}</i>{/if}{#if k === 'followups' && ov.followups.data?.open?.length}<i>{ov.followups.data.open.length}</i>{/if}</button>{/each}
        <span class="sp"></span>{#if admin}<small class="muted">v{admin.version}</small>{/if}<button class="ghost" disabled={!!busy} onclick={() => refresh()}>{busy === 'refresh' ? 'Refreshing…' : '↻ Refresh'}</button><a class="ghost" href={data.adminUrl} target="_blank" rel="noopener noreferrer">AJMCP admin ↗</a></nav>
      {#if notice}<p class="notice" class:bad>{notice}</p>{/if}
      {#if ov.admin.error}<p class="notice bad">{ov.admin.error}</p>{/if}

      {#if tab === 'home'}
        <section class="actions">
          <div class="group"><b>GitHub</b>
            <button disabled={!!busy || !github?.repo} onclick={() => confirm('Push every assistant to GitHub?') && call('github-push', {}, 'Pushed all assistants.')}>{busy === 'github-push' ? 'Pushing…' : '⬆ Push all'}</button>
            <button disabled={!!busy || !github?.repo} onclick={() => confirm('Pull every assistant from GitHub? Local edits not yet pushed are replaced.') && call('github-pull', {}, 'Pulled all assistants.')}>{busy === 'github-pull' ? 'Pulling…' : '⬇ Pull all'}</button>
            <button disabled={!!busy || !github?.repo || !github?.syncChats} onclick={() => call('github-push-chats', {}, 'Chat transcripts pushed.')} title={github?.syncChats ? 'Send queued chat transcripts now' : 'Chat transcript sync is off in AJMCP'}>{busy === 'github-push-chats' ? 'Pushing…' : '💬 Push chats'}</button>
            <button disabled={!!busy || !github?.repo} onclick={tag}>🏷 Tag</button>
            {#if github}<small class="muted">{github.repo ? `${github.repo}@${github.branch}` : 'Not configured'}{#if at(github.status?.lastPush)} · push {ago(at(github.status.lastPush))}{/if}{#if at(github.status?.lastPull)} · pull {ago(at(github.status.lastPull))}{/if}</small>{#if github.status?.lastError}<small class="err" title={github.status.lastError}>⚠ {github.status.lastError}</small>{/if}{:else if ov.github.error}<small class="err">{ov.github.error}</small>{/if}
          </div>
          {#if admin}<div class="group"><b>AI master</b><div class="seg">{#each MASTER as [k, label] (k)}<button class:on={(admin.master?.provider || '') === k} disabled={!!busy} onclick={() => (admin.master?.provider || '') !== k && call('master', { provider: k }, `AI master: ${label}.`)}>{label}</button>{/each}</div></div>{/if}
        </section>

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
          <div class="box"><h3>AJMCP</h3><dl><dt>Version</dt><dd>{admin?.version || '—'}</dd><dt>Master</dt><dd>{admin?.master?.label || 'Per assistant'}</dd><dt>Storage</dt><dd>{admin?.storage ? 'Persistent' : 'None'}</dd>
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
  .wrap{display:grid;gap:12px;max-width:1200px}
  .tabs{display:flex;gap:4px;align-items:center;flex-wrap:wrap;border-bottom:1px solid #e6e9f0;padding-bottom:8px}
  .tabs button{border:0;background:none;padding:7px 12px;border-radius:8px;font-weight:600;color:#53607a;cursor:pointer}.tabs button.on{background:#eef2ff;color:#3157de}
  .tabs i{font-style:normal;margin-left:6px;background:#e3e8ff;color:#3157de;border-radius:9px;padding:0 6px;font-size:12px}
  .sp{flex:1}.muted{color:#8a95a8}.pad{padding:14px}.err{color:#b53c50}
  button,.ghost{border:1px solid #d9dfeb;background:#fff;border-radius:8px;padding:6px 11px;cursor:pointer;color:#29344c;font:inherit;font-weight:600;text-decoration:none;font-size:13px}
  button:disabled{opacity:.5;cursor:default}.ghost{color:#3157de}.danger{color:#b53c50}
  .notice{margin:0;padding:8px 12px;border-radius:8px;background:#eaf7ee;color:#22663a}.notice.bad{background:#fdeeee;color:#b53c50}
  .empty{padding:24px;border:1px solid #e6e9f0;border-radius:12px;background:#fff}
  .actions{display:grid;gap:10px;background:#fff;border:1px solid #e6e9f0;border-radius:12px;padding:12px}
  .group{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.group b{min-width:80px;color:#53607a;font-size:13px}
  .seg{display:flex}.seg button{border-radius:0;margin-left:-1px}.seg button:first-child{border-radius:8px 0 0 8px;margin-left:0}.seg button:last-child{border-radius:0 8px 8px 0}.seg .on{background:#3157de;border-color:#3157de;color:#fff}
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
  @media(max-width:700px){.bubble span{max-width:88%}dl{grid-template-columns:1fr}.road{columns:1}}
</style>
