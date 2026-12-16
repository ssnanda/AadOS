<script lang="ts">
  // Wide row-action icons for email lists (Emails and Shared mailboxes), 36×22. Colour says the state at a glance:
  // unread = red closed envelope (click marks read), read = green open envelope (click marks unread), trash = pink.
  // `plain` is the small single-colour version for dense tables; it takes the button's text colour.
  let { kind, plain = false }: { kind: 'unread' | 'read' | 'trash'; plain?: boolean } = $props();
  const COLORS = { unread: ['#d83a3a', '#fde6e6'], read: ['#2a9d5c', '#e3f5ea'], trash: ['#d4628c', '#fdebf2'] } as const;
  const [stroke, fill] = $derived(COLORS[kind]);
</script>

{#if plain}
  <svg class="mri" viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    {#if kind === 'unread'}<rect x="2" y="4" width="14" height="10.5" rx="1.5" /><path d="m2.5 5 6.5 5 6.5-5" />
    {:else if kind === 'read'}<path d="M2 7.5V14a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 16 14V7.5L9 3Z" /><path d="m2.3 7.8 6.7 4 6.7-4" />
    {:else}<path d="M3 5h12M7 5V3h4v2M4.5 5l.7 10h7.6l.7-10M7.5 8v4.5M10.5 8v4.5" />{/if}
  </svg>
{:else}
<svg class="mri" viewBox="0 0 36 22" width="36" height="22" fill="none" stroke={stroke} stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {#if kind === 'unread'}
    <rect x="2" y="3" width="32" height="16" rx="2.5" fill={fill} />
    <path d="M3 4.5 18 13 33 4.5" />
  {:else if kind === 'read'}
    <path d="M2 10v8.5a1.5 1.5 0 0 0 1.5 1.5h29a1.5 1.5 0 0 0 1.5-1.5V10L18 1.5Z" fill={fill} />
    <path d="M2.5 10.5 18 17l15.5-6.5" />
  {:else}
    <path d="M6 5l1.5 14.5a1.5 1.5 0 0 0 1.5 1.5h18a1.5 1.5 0 0 0 1.5-1.5L30 5Z" fill={fill} />
    <path d="M3 5h30" />
    <path d="M13 5V2.5h10V5" />
    <path d="M13.5 9v8M18 9v8M22.5 9v8" />
  {/if}
</svg>
{/if}

<style>
  .mri{display:block}
</style>
