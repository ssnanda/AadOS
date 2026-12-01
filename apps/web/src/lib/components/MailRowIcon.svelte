<script lang="ts">
  // Wide row-action icons for email lists (Emails and Shared mailboxes). Same height as before (~22px), about 1.6× wider
  // than the old square emoji so they are easier to hit and read.
  let { kind }: { kind: 'unread' | 'read' | 'trash' } = $props();
</script>

<svg class="mri" viewBox="0 0 36 22" width="36" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  {#if kind === 'unread'}
    <!-- Closed envelope: the message is unread; clicking marks it read. -->
    <rect x="2" y="3" width="32" height="16" rx="2.5" />
    <path d="M3 4.5 18 13 33 4.5" />
  {:else if kind === 'read'}
    <!-- Open envelope: the message is read; clicking marks it unread. -->
    <path d="M2 10v8.5a1.5 1.5 0 0 0 1.5 1.5h29a1.5 1.5 0 0 0 1.5-1.5V10L18 1.5Z" />
    <path d="M2.5 10.5 18 17l15.5-6.5" />
  {:else}
    <!-- Wide trash can. -->
    <path d="M3 5h30" />
    <path d="M13 5V2.5h10V5" />
    <path d="M6 5l1.5 14.5a1.5 1.5 0 0 0 1.5 1.5h18a1.5 1.5 0 0 0 1.5-1.5L30 5" />
    <path d="M13.5 9v8M18 9v8M22.5 9v8" />
  {/if}
</svg>

<style>
  .mri{display:block}
</style>
