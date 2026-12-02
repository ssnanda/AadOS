<script lang="ts">
  // Reader tools for one email. Nothing is sent unless the owner presses Send in the compose form.
  // The viewer puts its title (`header`) and its own buttons (`lead` first, `trail` last) in the same row.
  import type { Snippet } from 'svelte';
  import RuleBuilder from './RuleBuilder.svelte';
  type Item = { key: string; pipelineId: string; messageId: string; subject: string; sender: string; receivedAt: string; unread?: boolean };
  // `footer`: an element below the email body where the same button row is mounted again (shared state).
  let { item, accountId = '', aiAvailable = false, aiBlocked = '', onfind, header, lead, trail, footer = null, moreOpen = false, onmore, residentialPrimary = false, onallinone }: { item: Item; accountId?: string; aiAvailable?: boolean; aiBlocked?: string; onfind?: (term: string) => void; header?: Snippet; lead?: Snippet; trail?: Snippet; footer?: HTMLElement | null; moreOpen?: boolean; onmore?: () => void; residentialPrimary?: boolean; onallinone?: () => void } = $props();
  // Moves the node into `target`, keeping it reactive and owned by this component.
  function portal(node: HTMLElement, target: HTMLElement) {
    target.appendChild(node);
    return { update(t: HTMLElement) { t.appendChild(node); }, destroy() { node.remove(); } };
  }

  type Details = { from: string; to: string; cc: string; account: string; provider: string; unsubscribe: { url: string; mailto: string }; canSend: boolean; canFilter: boolean };
  let info = $state<Details | null>(null);
  // Leads tab: the residential reply is the main action, shown as its own large button.
  const canResidential = $derived(info?.provider === 'zoho' && info.account.toLowerCase().endsWith('@intlord.com'));
  let error = $state('');
  let note = $state('');
  let menu = $state<'' | 'top' | 'bottom'>(''); // which Reply dropdown is open
  let busy = $state('');
  let compose = $state<{ mode: 'reply' | 'replyAll' | 'forward'; from: string; to: string; cc: string; bcc: string; subject: string; text: string; quoted: string; quotedHtml: string; signatures: { id: string; name: string; html: string }[]; signature: string; files: { name: string; mime: string; size: number; data: string }[]; showQuoted: boolean; showBcc: boolean; attachments: boolean; provider: string; residential: boolean; templateTitle: string } | null>(null);
  let findOpen = $state(false);
  let term = $state('');
  let rulesOpen = $state(false);
  let ruleOpen = $state(false); // rule builder for this email
  let rulesData = $state<{ filters: { id: string; criteria: Record<string, string>; action: { addLabelIds?: string[]; removeLabelIds?: string[] } }[]; labels: { id: string; name: string }[] } | null>(null);
  let rule = $state({ field: 'from' as 'from' | 'subject', text: '', labelId: '', markRead: false, archive: false });

  async function call(op: string, payload: Record<string, unknown> = {}, path = '/emails/tools') {
    const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op, key: item.key, ...payload }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  }
  async function run<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
    busy = label; error = '';
    try { return await fn(); } catch (e) { error = e instanceof Error ? e.message : 'Failed.'; return null; } finally { busy = ''; }
  }
  $effect(() => {
    const k = item.key;
    info = null; compose = null; rulesOpen = false; note = ''; error = ''; term = ''; findOpen = false; onfind?.('');
    call('details').then((d) => { if (k === item.key) info = d; }).catch(() => undefined);
  });
  const copy = async (text: string, label: string) => { await navigator.clipboard.writeText(text); note = `${label} copied.`; setTimeout(() => (note = ''), 1500); };

  async function startCompose(mode: 'reply' | 'replyAll' | 'forward', withAi = false) {
    menu = '';
    const p = await run('compose', () => call('prepare', { mode }));
    if (!p) return;
    compose = { mode, from: p.from, to: p.to, cc: p.cc, bcc: '', subject: p.subject, text: '', quoted: p.quoted, quotedHtml: p.quotedHtml || '', signatures: p.signatures || [], signature: p.signature || '', files: [], showQuoted: false, showBcc: false, attachments: mode === 'forward', provider: p.provider, residential: false, templateTitle: '' };
    void loadQuoted();
    if (withAi) await aiDraft();
  }
  // The form opens from the details already loaded; the quoted conversation with its pictures follows in the background
  // (also warms the server cache that Send uses).
  async function loadQuoted() {
    const c = compose;
    if (!c) return;
    const r = await call('quoted', { mode: c.mode }).catch(() => null);
    if (r?.html && compose === c) c.quotedHtml = r.html;
  }
  async function startResidential() {
    menu = '';
    const p = await run('compose', () => call('prepareResidential'));
    if (!p) return;
    compose = { mode: 'reply', from: p.from, to: p.to, cc: p.cc, bcc: '', subject: p.subject, text: p.template, quoted: p.quoted, quotedHtml: p.quotedHtml || '', signatures: p.signatures || [], signature: '', files: [], showQuoted: false, showBcc: false, attachments: false, provider: p.provider, residential: true, templateTitle: p.templateTitle };
    void loadQuoted();
  }
  async function aiDraft() {
    if (!compose) return;
    // Text already typed = the owner's draft/notes: polish it instead of replacing it.
    const mine = compose.text.trim();
    const r = await run('ai', () => call('draft', mine ? { tone: 'polish', current: mine } : { tone: 'reply' }, '/emails/ai'));
    if (r && compose) compose.text = r.draft.content;
  }
  const sigHtml = $derived(compose ? compose.signatures.find((g) => g.id === compose?.signature)?.html || '' : '');
  // Picked files are read as base64 and sent with the message (server limit: 10 files, 18 MB in all).
  let fileInput = $state<HTMLInputElement>();
  const MAX_FILES_BYTES = 18 * 1024 * 1024;
  async function addFiles(list: FileList | null) {
    if (!compose || !list) return;
    const c = compose;
    for (const f of Array.from(list)) {
      if (c.files.length >= 10) { error = 'At most 10 attachments.'; break; }
      if (c.files.reduce((n, x) => n + x.size, 0) + f.size > MAX_FILES_BYTES) { error = `${f.name}: attachments are limited to 18 MB in all.`; continue; }
      const data = await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).replace(/^data:[^,]*,/, '')); r.onerror = () => fail(r.error); r.readAsDataURL(f); });
      c.files = [...c.files, { name: f.name, mime: f.type || 'application/octet-stream', size: f.size, data }];
    }
    if (fileInput) fileInput.value = '';
  }
  const frame = (html: string) => `<base target="_blank"><style>body{margin:8px;font:13px/1.45 Verdana,Arial,sans-serif;color:#222}img{max-width:100%}</style>${html}`;
  const fit = (e: Event) => { const f = e.currentTarget as HTMLIFrameElement; const h = f.contentDocument?.body?.scrollHeight; if (h) f.style.height = `${Math.min(h + 24, 360)}px`; };
  // Preview before sending: the whole email as it will go out, or one attached file (from the bytes already read).
  let pv = $state<{ title: string; html?: string; url?: string; image?: boolean } | null>(null);
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const PREVIEWABLE = /^(image\/(png|jpe?g|gif|webp|svg\+xml)|application\/pdf|text\/)/;
  function closePreview() { if (pv?.url) URL.revokeObjectURL(pv.url); pv = null; }
  function previewEmail() {
    if (!compose) return;
    const body = esc(compose.text).replace(/\r?\n/g, '<br>');
    const quoted = compose.quotedHtml || (compose.quoted ? `<pre>${esc(compose.quoted)}</pre>` : '');
    closePreview();
    pv = { title: compose.subject || '(no subject)', html: `<div style="font-family:Verdana,Arial,sans-serif;font-size:10pt">${body}${sigHtml ? `<br><div>${sigHtml}</div>` : ''}${quoted}</div>` };
  }
  function previewFile(f: { name: string; mime: string; data: string }) {
    const bin = atob(f.data), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const url = URL.createObjectURL(new Blob([bytes], { type: f.mime }));
    if (!PREVIEWABLE.test(f.mime)) { const a = document.createElement('a'); a.href = url; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10_000); return; }
    closePreview();
    pv = { title: f.name, url, image: f.mime.startsWith('image/') };
  }
  const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  async function sendNow() {
    if (!compose) return;
    const c = compose;
    // The form closes at once and the email goes out in the background; on failure the draft comes back with the error.
    const k = item.key;
    compose = null; note = 'Sending…';
    const r = await run('send', () => call('send', { mode: c.mode, to: c.to, cc: c.cc, bcc: c.bcc, subject: c.subject, text: c.text, quote: true, signature: c.signature, files: c.files.map(({ name, mime, data }) => ({ name, mime, data })), attachments: c.attachments, residential: c.residential }));
    const here = item.key === k;
    if (r) { if (here) note = r.note ? `Sent. ${r.note}` : 'Sent.'; }
    else if (here) { note = ''; if (!compose) compose = c; }
    else window.alert(`Your reply “${c.subject}” was not sent: ${error}`); // owner moved on; don't lose the failure
  }
  async function openRules() {
    rulesOpen = !rulesOpen; menu = '';
    if (!rulesOpen) return;
    rule = { field: 'from', text: (info?.from.match(/[\w.+'-]+@[\w.-]+/) || [''])[0], labelId: '', markRead: false, archive: false };
    rulesData = await run('rules', () => call('rules', { accountId }));
  }
  async function addRule() {
    if (await run('rule', () => call('createRule', { accountId, ...rule }))) { note = 'Gmail filter created (applies to new mail).'; rulesData = await run('rules', () => call('rules', { accountId })); }
  }
  async function deleteRule(id: string) {
    if (!confirm('Delete this Gmail filter?')) return;
    if (await run('rule', () => call('deleteRule', { accountId, id }))) rulesData = await run('rules', () => call('rules', { accountId }));
  }
  const labelName = (id: string) => rulesData?.labels.find((l) => l.id === id)?.name || id;
  const describe = (f: { criteria?: Record<string, string>; action?: { addLabelIds?: string[]; removeLabelIds?: string[] } }) =>
    `${Object.entries(f.criteria || {}).map(([k, v]) => `${k}: ${v}`).join(', ')} → ${[...(f.action?.addLabelIds || []).map((l) => `label ${labelName(l)}`), ...(f.action?.removeLabelIds?.includes('UNREAD') ? ['mark read'] : []), ...(f.action?.removeLabelIds?.includes('INBOX') ? ['skip inbox'] : [])].join(', ') || 'no action'}`;
</script>

<svelte:window onkeydown={(e) => { if (e.key !== 'Escape') return; if (pv) { e.preventDefault(); e.stopPropagation(); closePreview(); } else if (menu) { e.preventDefault(); menu = ''; } }} onclick={(e) => { if (menu && !(e.target as Element | null)?.closest?.('.menuwrap')) menu = ''; }} />

{#snippet buttons(where: 'top' | 'bottom')}
    {@render lead?.()}
    {#if residentialPrimary && canResidential}<button class="primary" onclick={startResidential} disabled={!!busy}>🏠 Reply with Residential</button>{/if}{#if residentialPrimary && canResidential && onallinone}<button class="primary" onclick={onallinone} disabled={!!busy} title="Add to AJOps, send the residential reply, then move this email to Trash (preview first)">⚡ AJOps + Reply + Delete</button>{/if}
    <div class="menuwrap">
      <button onclick={() => (menu = menu === where ? '' : where)} aria-haspopup="menu" aria-expanded={menu === where}>↩ Reply ▾</button>
      {#if menu === where}<div class="menu" role="menu">
        <button role="menuitem" onclick={() => startCompose('reply')}>Reply</button>
        <button role="menuitem" onclick={() => startCompose('replyAll')}>Reply All</button>
        <button role="menuitem" onclick={() => startCompose('forward')}>Forward</button>
        {#if canResidential}<hr><button role="menuitem" onclick={startResidential}>Reply with Residential Template</button>{/if}
        <hr><button role="menuitem" disabled={!aiAvailable} title={aiBlocked} onclick={() => startCompose('reply', true)}>✦ Reply using AI</button><button role="menuitem" disabled={!aiAvailable} title={aiBlocked} onclick={() => startCompose('replyAll', true)}>✦ Reply All using AI</button>
        {#if !aiAvailable && aiBlocked}<a class="aihint" href="/settings/ai">{aiBlocked}</a>{/if}
      </div>{/if}
    </div>
    <button onclick={() => (ruleOpen = true)} title="Create a rule from this email (AadOS or Gmail), with a dry run">☰ Rules</button>
    {#if info?.provider === 'gmail'}<button onclick={openRules} class:on={rulesOpen}>Gmail filters</button>{/if}
    <button onclick={() => { findOpen = !findOpen; if (!findOpen) { term = ''; onfind?.(''); } }} class:on={findOpen}>⌕ Find</button>
    {#if onmore}<button onclick={onmore} class:on={moreOpen}>More from sender</button>{/if}
    {#if busy}<span class="busy">{busy === 'send' ? 'Sending…' : 'Working…'}</span>{/if}
    {#if note}<span class="ok">{note}</span>{/if}
    {@render trail?.()}
{/snippet}

<section class="tools">
  <div class="top">{@render header?.()}
  <div class="bar">{@render buttons('top')}</div>
  </div>
  {#if footer}<div class="bar foot" use:portal={footer}>{@render buttons('bottom')}</div>{/if}
  {#if ruleOpen}<RuleBuilder keys={[item.key]} onclose={() => (ruleOpen = false)} onsaved={(m) => { note = m; setTimeout(() => (note = ''), 4000); }} />{/if}
  {#if info}
    <div class="who">
      <span><b>From:</b> {info.from}<button class="cp" title="Copy" onclick={() => copy(info!.from, 'From')}>⧉</button></span>
      {#if info.to}<span><b>To:</b> {info.to}<button class="cp" title="Copy" onclick={() => copy(info!.to, 'To')}>⧉</button></span>{/if}
      {#if info.cc}<span><b>Cc:</b> {info.cc}</span>{/if}
      {#if info.unsubscribe.url}<a class="unsub" href={info.unsubscribe.url} target="_blank" rel="noopener noreferrer">✉ Unsubscribe from this sender</a>{:else if info.unsubscribe.mailto}<a class="unsub" href={info.unsubscribe.mailto}>✉ Unsubscribe (email)</a>{/if}
    </div>
  {/if}
  {#if error}<p class="err">{error}{#if /Allow changes/.test(error)} <a href="/settings/emails">Open Settings</a>{/if}</p>{/if}

  {#if findOpen}<div class="find"><input bind:value={term} placeholder="Find in this email" aria-label="Find in this email" oninput={() => onfind?.(term)}></div>{/if}

  {#if compose}
    <form class="compose" onsubmit={(e) => { e.preventDefault(); sendNow(); }}>
      <div class="actions">
        <button class="send" disabled={busy === 'send'}>Send</button>
        {#if aiAvailable}<button type="button" onclick={aiDraft} disabled={!!busy}>✦ {compose.text.trim() ? 'Polish with AI' : 'Draft with AI'}</button>{/if}
        <button type="button" onclick={() => fileInput?.click()} disabled={!!busy}>📎 Attach</button><button type="button" onclick={previewEmail}>👁 Preview</button><input type="file" multiple hidden bind:this={fileInput} onchange={(e) => addFiles(e.currentTarget.files)}>
        {#if compose.mode === 'forward'}<label class="chk"><input type="checkbox" bind:checked={compose.attachments}> Include original attachments</label>{/if}
        <span class="sp"></span><button type="button" onclick={() => (compose = null)}>Discard</button>
      </div>
      <div class="row"><label>From</label><strong>{compose.from}</strong>{#if compose.residential}<small>{compose.templateTitle}</small>{/if}</div>
      <div class="row"><label for="c-to">To</label><input id="c-to" bind:value={compose.to} placeholder="name@example.com, …">{#if !compose.showBcc}<button type="button" class="link" onclick={() => compose && (compose.showBcc = true)}>Bcc</button>{/if}</div>
      <div class="row"><label for="c-cc">Cc</label><input id="c-cc" bind:value={compose.cc}></div>
      {#if compose.showBcc}<div class="row"><label for="c-bcc">Bcc</label><input id="c-bcc" bind:value={compose.bcc}></div>{/if}
      <div class="row"><label for="c-subj">Subject</label><input id="c-subj" bind:value={compose.subject}></div>
      <textarea bind:value={compose.text} rows="7" placeholder="Write your message…" aria-label="Message" ondragover={(e) => e.preventDefault()} ondrop={(e) => { if (e.dataTransfer?.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } }}></textarea>
      {#if compose.files.length}<div class="files">{#each compose.files as f, i (i)}<span class="file"><button type="button" class="fname" title={PREVIEWABLE.test(f.mime) ? 'Preview' : 'Download'} onclick={() => previewFile(f)}>📎 {f.name}</button> <small>{kb(f.size)}</small><button type="button" class="link" aria-label={`Remove ${f.name}`} onclick={() => compose && (compose.files = compose.files.filter((_, j) => j !== i))}>×</button></span>{/each}</div>{/if}
      {#if compose.signatures.length}<div class="row"><label for="c-sig">Signature</label><select id="c-sig" bind:value={compose.signature}><option value="">No signature</option>{#each compose.signatures as g (g.id)}<option value={g.id}>{g.name}</option>{/each}</select></div>{/if}
      <!-- Previews of what goes under the typed text, as sent (sandboxed, no scripts): the signature, then behind the
           toggle the whole earlier conversation (the original with everything it quotes). -->
      {#if sigHtml}<iframe class="quoted" title="Signature" sandbox="allow-same-origin" srcdoc={frame(sigHtml)} onload={fit}></iframe>{/if}
      <button type="button" class="link" onclick={() => compose && (compose.showQuoted = !compose.showQuoted)}>{compose.showQuoted ? 'Hide' : 'Show'} {compose.mode === 'forward' ? 'forwarded message' : 'quoted text (earlier emails)'}</button>
      {#if compose.showQuoted}<iframe class="quoted" title="Quoted earlier emails" sandbox="allow-same-origin" srcdoc={frame(compose.quotedHtml || `<pre>${compose.quoted.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`)} onload={fit}></iframe>{/if}
    </form>
    {#if pv}
      <div class="pvx" role="dialog" aria-modal="true" aria-label={`Preview ${pv.title}`}>
        <div class="pvbar"><strong>{pv.title}</strong>{#if pv.url}<a href={pv.url} target="_blank" rel="noopener">Open in new tab</a>{/if}<button type="button" onclick={closePreview} title="Close (Esc)">✕</button></div>
        {#if pv.html}<div class="pvhead"><div><b>From</b> {compose.from}</div><div><b>To</b> {compose.to}</div>{#if compose.cc}<div><b>Cc</b> {compose.cc}</div>{/if}{#if compose.bcc}<div><b>Bcc</b> {compose.bcc}</div>{/if}<div><b>Subject</b> {compose.subject}</div>{#if compose.files.length || (compose.mode === 'forward' && compose.attachments)}<div><b>Attachments</b> {[...compose.files.map((f) => f.name), ...(compose.mode === 'forward' && compose.attachments ? ['original attachments'] : [])].join(', ')}</div>{/if}</div>
          <iframe title="Email preview" sandbox="allow-same-origin" srcdoc={frame(pv.html)}></iframe>
        {:else if pv.image}<div class="pvimg"><img src={pv.url} alt={pv.title} /></div>
        {:else}<iframe title={pv.title} src={pv.url}></iframe>{/if}
      </div>
    {/if}
  {/if}

  {#if rulesOpen}
    <div class="panel">
      <h4>Rules <small>Gmail filters for {info?.account} — applied by Gmail to new mail</small><a class="all" href="/settings/rules">All rules →</a></h4>
      <form class="rule" onsubmit={(e) => { e.preventDefault(); addRule(); }}>
        <select bind:value={rule.field} aria-label="Match"><option value="from">From</option><option value="subject">Subject</option></select>
        <input bind:value={rule.text} placeholder="contains…" aria-label="Match text">
        <select bind:value={rule.labelId} aria-label="Label"><option value="">No label</option>{#each rulesData?.labels || [] as l (l.id)}<option value={l.id}>Label: {l.name}</option>{/each}</select>
        <label class="chk"><input type="checkbox" bind:checked={rule.markRead}> Mark read</label>
        <label class="chk"><input type="checkbox" bind:checked={rule.archive}> Skip inbox</label>
        <button disabled={!!busy}>Create</button>
      </form>
      {#if rulesData}<ul>{#each rulesData.filters as f (f.id)}<li><span>{describe(f)}</span><button class="link x" onclick={() => deleteRule(f.id)}>Delete</button></li>{:else}<li class="muted">No Gmail filters yet.</li>{/each}</ul>{/if}
    </div>
  {/if}

</section>

<style>
  .tools{border-bottom:1px solid #e4e9f2;padding:8px 18px;font-size:12px;background:#fff}
  .who{display:flex;gap:14px;flex-wrap:wrap;align-items:center;color:#53607a}.who b{color:#8a95a8;font-weight:700}.cp{border:0;background:none;color:#8a95a8;cursor:pointer;padding:0 0 0 4px;font-size:12px}.cp:hover{color:#3157de}
  .unsub{color:#3157de;font-weight:700;text-decoration:none}
  .top{display:grid;grid-template-columns:auto minmax(0,1fr);gap:6px 10px;align-items:start;margin-bottom:6px}.bar{grid-column:1/-1;display:flex;gap:5px;flex-wrap:wrap;align-items:center;padding-top:6px;border-top:1px solid #eef0f5}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:4px 10px;font-size:11px;font-weight:700;color:#43516c;cursor:pointer}button:hover{border-color:#8da2f0;color:#3157de}button:disabled{opacity:.5;cursor:default}button.on{background:#eef1ff;border-color:#8da2f0;color:#3157de}
  button.primary{background:#3157de;border-color:#3157de;color:#fff;font-size:13px;padding:6px 16px;border-radius:8px}button.primary:hover{background:#2747c0;color:#fff}
  .menuwrap{position:relative}.menu{position:absolute;top:28px;left:0;z-index:5;background:#fff;border:1px solid #e4e9f2;border-radius:10px;box-shadow:0 8px 24px #151c2d22;padding:5px;display:grid;min-width:170px}.menu button{border:0;text-align:left;padding:7px 10px;font-size:12px;border-radius:6px}.menu button:hover{background:#f4f6fb}.menu hr{border:0;border-top:1px solid #eef0f5;margin:4px 0}.foot{grid-column:auto;flex:1;border-top:0;padding-top:0}.foot .menu{top:auto;bottom:28px}.menu button:disabled{color:#a3adbf;cursor:not-allowed;background:none}.aihint{font-size:11px;color:#3157de;padding:2px 10px 6px;text-decoration:none;max-width:220px}
  .busy{color:#8a95a8}.ok{color:#0f7f74}.err{color:#a5414d;margin:6px 0 0}.err a{color:#a5414d;font-weight:700}.muted{color:#8a95a8}
  .link{border:0;background:none;padding:0;color:#3157de}.all{margin-left:auto;color:#3157de;font-weight:700;text-decoration:none}.x{color:#a5414d}
  .find{margin-top:6px}.find input{width:100%;box-sizing:border-box;border:1px solid #e4e9f2;border-radius:8px;padding:6px 9px;font-size:12px}
  /* The reader scrolls as one page; Send/Attach/Discard sit at the form's top (as in Zoho) and stay pinned while scrolling. */
  .compose{margin-top:8px;border:1px solid #e4e9f2;border-radius:10px;padding:10px;display:grid;gap:6px;background:#fbfcff}
  .files{display:flex;flex-wrap:wrap;gap:6px}.file{display:inline-flex;align-items:center;gap:5px;border:1px solid #e4e9f2;border-radius:6px;padding:3px 7px;font-size:12px;background:#fff}.file small{color:#8a95a8}.file .link{font-size:14px;padding:0 2px}.file .fname{border:0;background:none;padding:0;font:inherit;color:#3157de;cursor:pointer;text-align:left}.file .fname:hover{text-decoration:underline}
  .pvx{position:fixed;inset:0;z-index:60;background:#fff;display:flex;flex-direction:column}.pvx .pvbar{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid #e4e9f2;font-size:12px}.pvx .pvbar strong{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.pvx .pvbar a{color:#3157de;font-weight:700;text-decoration:none}.pvx .pvbar button{border:1px solid #d9dfeb;background:#fff;border-radius:6px;padding:3px 9px;cursor:pointer}
  .pvhead{display:grid;gap:2px;padding:8px 14px;border-bottom:1px solid #eef0f5;font-size:12px;color:#43516c}.pvhead b{display:inline-block;width:84px;color:#8a95a8;font-weight:700}
  .pvx iframe{flex:1;width:100%;border:0}.pvimg{flex:1;overflow:auto;display:grid;place-items:center;background:#f4f6fb}.pvimg img{max-width:100%;max-height:100%}
  .compose .actions{position:sticky;top:0;background:#fbfcff;padding:2px 0 8px;border-bottom:1px solid #eef0f5;z-index:1}
  .compose .row{display:grid;grid-template-columns:64px 1fr auto;gap:6px;align-items:center}.compose label{color:#8a95a8;font-weight:700}
  .compose input,.compose textarea,.compose select{border:1px solid #e4e9f2;border-radius:7px;padding:6px 8px;font:inherit;font-size:13px;min-width:0}.compose textarea{resize:vertical}
  .quoted{display:block;width:100%;height:120px;background:#fff;border:1px solid #eef0f5;border-radius:7px;margin:0}
  .actions{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.send{background:#3157de;border-color:#3157de;color:#fff}.send:hover{color:#fff}.sp{flex:1}.chk{display:inline-flex;gap:4px;align-items:center;color:#53607a;font-weight:600}
  .panel{margin-top:8px;border:1px solid #e4e9f2;border-radius:10px;padding:9px 11px;max-height:260px;overflow:auto}.panel h4{margin:0 0 6px;font-size:12px;display:flex;gap:10px;align-items:center;flex-wrap:wrap}.panel h4 small{font-weight:400;color:#8a95a8}
  .rule{display:flex;gap:5px;flex-wrap:wrap;align-items:center;margin-bottom:6px}.rule input,.rule select{border:1px solid #e4e9f2;border-radius:6px;padding:4px 6px;font-size:12px}
  .panel ul{list-style:none;margin:0;padding:0;display:grid;gap:3px}.panel li{display:flex;gap:8px;justify-content:space-between;align-items:center}
</style>
