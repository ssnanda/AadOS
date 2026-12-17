<script lang="ts">
  // Settings → Mail & People → Zoho: community tag ← account numbers on its bills (lib/community-accounts.ts).
  import { enhance } from '$app/forms';
  import { splitAccounts, type CommunityAccounts } from '$lib/community-accounts';

  let { list, tags }: { list: CommunityAccounts[]; tags: string[] } = $props();
  const rowsOf = (l: CommunityAccounts[]) => l.map((c) => ({ tag: c.tag, text: c.accounts.join(', ') }));
  // svelte-ignore state_referenced_locally
  let rows = $state(rowsOf(list)), note = $state(''), bad = $state(false), busy = $state(false);
  const value = $derived(JSON.stringify(rows.map((r) => ({ tag: r.tag, accounts: splitAccounts(r.text) }))));
  // svelte-ignore state_referenced_locally
  let stored = $state(JSON.stringify(list.map((c) => ({ tag: c.tag, accounts: c.accounts }))));
</script>

<section class="ca" aria-labelledby="ca-h">
  <header><h3 id="ca-h">Community account numbers</h3><small>z-invoice bills get the tag of their account number</small></header>
  <form method="POST" action="?/communityAccounts" use:enhance={() => {
    busy = true; note = '';
    return async ({ result }) => {
      busy = false; bad = result.type !== 'success';
      if (result.type === 'success') { const saved = (result.data?.communities ?? []) as CommunityAccounts[]; rows = rowsOf(saved); stored = JSON.stringify(saved); note = 'Saved'; }
      else note = result.type === 'failure' ? String(result.data?.error ?? 'Not saved') : 'Not saved';
    };
  }}>
    <input type="hidden" name="list" {value}>
    <datalist id="ca-tags">{#each tags as t (t)}<option value={t}></option>{/each}</datalist>
    {#each rows as row, i (i)}
      <div class="row">
        <input class="tag" bind:value={row.tag} list="ca-tags" maxlength="60" placeholder="Tag" aria-label="Community tag">
        <textarea rows="1" bind:value={row.text} placeholder="Account numbers, comma separated" aria-label={`Account numbers for ${row.tag || 'this community'}`}></textarea>
        <small>{splitAccounts(row.text).length}</small>
        <button type="button" class="x" title="Remove" aria-label={`Remove ${row.tag || 'community'}`} onclick={() => (rows = rows.filter((_, n) => n !== i))}>✕</button>
      </div>
    {/each}
    <div class="end">
      <button type="button" onclick={() => (rows = [...rows, { tag: '', text: '' }])}>+ Community</button>
      <button class="save" disabled={busy || value === stored}>{busy ? 'Saving…' : 'Save'}</button>
      {#if note}<small class:err={bad} class:ok={!bad} role="status">{note}</small>{/if}
    </div>
  </form>
</section>

<style>
  .ca{border:1px solid #e3e8f1;border-radius:10px;padding:12px 14px;margin:12px 0;background:#fbfcfe}
  header{display:flex;align-items:baseline;gap:14px;margin-bottom:8px}h3{margin:0;font-size:14px}small{color:#8a95a8;font-size:12px}.ok{color:#21833f}.err{color:#a5414d}
  .row{display:grid;grid-template-columns:110px minmax(0,1fr) 24px auto;gap:6px;align-items:center;margin-bottom:6px}.row small{text-align:right}
  input.tag,textarea{box-sizing:border-box;width:100%;border:1px solid #dbe1eb;border-radius:7px;padding:6px 9px;font:inherit;font-size:13px;background:#fff}input.tag{font-weight:700}
  textarea{resize:vertical;field-sizing:content;min-height:32px;font-variant-numeric:tabular-nums}
  button{border:1px solid #d9dfeb;background:#fff;border-radius:7px;padding:6px 12px;font-size:13px;cursor:pointer}button:disabled{opacity:.5;cursor:default}
  .x{padding:4px 8px;color:#b53c50}.save{background:#3157de;border-color:#3157de;color:#fff;font-weight:600}
  .end{display:flex;gap:8px;align-items:center}
</style>
