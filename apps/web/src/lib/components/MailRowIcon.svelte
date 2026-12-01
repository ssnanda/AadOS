<script lang="ts">
  // Wide row-action icons for email lists (Emails and Shared mailboxes), 36×22. Colour says the state at a glance:
  // unread = red closed envelope (click marks read), read = green open envelope (click marks unread), trash = pink.
  let { kind }: { kind: 'unread' | 'read' | 'trash' } = $props();
  const COLORS = { unread: ['#d83a3a', '#fde6e6'], read: ['#2a9d5c', '#e3f5ea'], trash: ['#d4628c', '#fdebf2'] } as const;
  const [stroke, fill] = $derived(COLORS[kind]);
</script>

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

<style>
  .mri{display:block}
</style>
