<script lang="ts">
  // Settings → General → Parsing Logic: which shared mailboxes are read for utility bills, and the community tag for each
  // account number on them (lib/community-accounts.ts).
  import { enhance } from '$app/forms';
  import { splitAccounts, type CommunityAccounts } from '$lib/community-accounts';

  let { rules }: { rules: { list: CommunityAccounts[]; chosen: string[]; boxes: string[]; tags: string[] } } = $props();
  const rowsOf = (l: CommunityAccounts[]) => l.map((c) => ({ tag: c.tag, text: c.accounts.join(', ') }));
  const pack = (boxes: string[], list: CommunityAccounts[]) => JSON.stringify({ boxes: [...boxes].sort(), list: list.map((c) => ({ tag: c.tag, accounts: c.accounts })) });
  // svelte-ignore state_referenced_locally
  let rows = $state(rowsOf(rules.list)), chosen = $state([...rules.chosen]), stored = $state(pack(rules.chosen, rules.list));
  let note = $state(''), bad = $state(false), busy = $state(false);
  const value = $derived(pack(chosen, rows.map((r) => ({ tag: r.tag, accounts: splitAccounts(r.text) }))));
  const changed = $derived(value !== stored);
</script>

<section class="pl" aria-labelledby="pl-h">
  <header><h2 id="pl-h">Parsing Logic</h2><a href="/settings/jobs">Background Jobs</a></header>
  <form method="POST" action="?/parsing" use:enhance={({ action }) => {
    const running = action.search.includes('runParsing');
    busy = true; note = '';
    return async ({ result }) => {
      busy = false; bad = result.type !== 'success';
      if (result.type !== 'success') { note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : running ? 'Not started' : 'Not saved'; return; }
      if (!running) {
        const list = (result.data?.list ?? []) as CommunityAccounts[];
        chosen = (result.data?.chosen ?? []) as string[]; rows = rowsOf(list); stored = pack(chosen, list);
      }
      note = running ? 'Started' : 'Saved · run started';
    };
  }}>
    <input type="hidden" name="rules" {value}>
    <h3>Tag bills by account number <small>Duke Energy · Charlotte Water</small></h3>
    <fieldset><legend>Mailboxes</legend>
      {#each rules.boxes as name (name)}<label class:on={chosen.includes(name)}><input type="checkbox" value={name} bind:group={chosen}>{name}</label>{/each}
    </fieldset>
    <datalist id="pl-tags">{#each rules.tags as t (t)}<option value={t}></option>{/each}</datalist>
    {#each rows as row, i (i)}
      <div class="row">
        <input class="tag" bind:value={row.tag} list="pl-tags" maxlength="60" placeholder="Tag" aria-label="Community tag">
        <textarea rows="1" bind:value={row.text} placeholder="Account numbers, comma separated" aria-label={`Account numbers for ${row.tag || 'this community'}`}></textarea>
        <small>{splitAccounts(row.text).length}</small>
        <button type="button" class="x" title="Remove" aria-label={`Remove ${row.tag || 'community'}`} onclick={() => (rows = rows.filter((_, n) => n !== i))}>✕</button>
      </div>
    {/each}
    <div class="end">
      <button type="button" onclick={() => (rows = [...rows, { tag: '', text: '' }])}>+ Community</button>
      <button class="save" disabled={busy || !changed}>Save</button>
      <button formaction="?/runParsing" disabled={busy || changed || !chosen.length || !rows.length} title={changed ? 'Save first' : 'Read and tag bills now'}>Run now</button>
      {#if note}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{/if}
    </div>
  </form>
</section>

<style>
  .pl{background:#fff;border:1px solid #e3e8f1;border-radius:14px;padding:16px 20px}
  header{display:flex;align-items:baseline;justify-content:space-between;gap:14px;margin-bottom:8px}header a{color:#3157de;font-size:12px;text-decoration:none}
  h2{margin:0;font-size:15px}h3{margin:0 0 8px;font-size:13px}small{color:#6f7b90;font-size:12px;font-weight:400}.ok{color:#21833f}.err{color:#a5414d}
  form{margin:0}fieldset{display:flex;flex-wrap:wrap;gap:6px;border:0;padding:0;margin:0 0 10px}legend{font-size:11px;font-weight:700;padding:0;margin-bottom:5px}
  label{display:flex;align-items:center;gap:6px;border:1px solid #dbe1eb;border-radius:7px;padding:4px 10px;font-size:13px;cursor:pointer}label.on{border-color:#3157de;background:#eef1ff}label input{margin:0}
  .row{display:grid;grid-template-columns:110px minmax(0,1fr) 24px auto;gap:6px;align-items:center;margin-bottom:6px}.row small{text-align:right}
  input.tag,textarea{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font:inherit;font-size:13px;background:#fff}input.tag{font-weight:700}
  textarea{resize:vertical;field-sizing:content;min-height:32px;font-variant-numeric:tabular-nums}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .x{padding:4px 8px;color:#b53c50}.save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  .end{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
</style>
