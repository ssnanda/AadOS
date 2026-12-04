<script lang="ts">
  // Settings open inside the normal app frame (left menu + top bar); the settings pages are tabs above the content.
  import { page } from '$app/state';
  import AppShell from '$lib/components/AppShell.svelte';
  import { onMount } from 'svelte';
  import { SETTINGS_PAGES as items, byUsage, bumpUsage } from '$lib/settings-nav';
  let { children } = $props();
  const active = (href: string) => href === '/settings' ? page.url.pathname === href : page.url.pathname.startsWith(href);
  const current = $derived(items.find((i) => active(i.href))?.label || 'General');
  // Most-opened pages first (this browser). Order is set once per visit so tabs don't jump while clicking.
  let tabs = $state(items);
  onMount(() => { tabs = byUsage(items); });
  $effect(() => { const hit = items.find((i) => i.href === page.url.pathname); if (hit) bumpUsage(hit.href); });
</script>
<AppShell title={`Settings · ${current}`}>
<div class="settings">
  <nav class="tabs" aria-label="Settings">{#each tabs as item (item.href)}<a href={item.href} class:active={active(item.href)} aria-current={active(item.href) ? 'page' : undefined}><span>{item.icon}</span>{item.label}</a>{/each}</nav>
  <div class="content">{@render children()}</div>
</div>
</AppShell>
<style>
  .settings{color:#29344c;max-width:1150px}
  .tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid #e3e8f1;padding-bottom:10px;margin-bottom:10px}
  .tabs a{display:flex;gap:8px;align-items:center;padding:8px 14px;border-radius:9px;color:#43516c;text-decoration:none;font-weight:700;font-size:13px}
  .tabs a span{width:18px;text-align:center}.tabs a:hover{background:#eef1f8}.tabs a.active{background:#eef1ff;color:#3157de}
  .content{min-width:0}
  .content :global(main){max-width:none;margin:0;padding:6px 0 30px}
</style>
