<script lang="ts">
  import { page } from '$app/state';
  import AppShell from '$lib/components/AppShell.svelte';
  import Benefits from '$lib/components/finance/Benefits.svelte';
  import type { PageData } from './$types';
  let { data }: { data: PageData } = $props();
</script>
<svelte:head><title>Benefits · AadOS</title></svelte:head>
<AppShell title="Benefits">
<main>
  {#if data.available}<Benefits benefits={data.benefits} initial={page.url.searchParams.get('c') ?? ''} />
  {:else}<section class="card"><h1>Benefits</h1><p>{data.error}</p></section>{/if}
</main>
</AppShell>
<style>main{color:#29344c;font-size:13px}.card{background:#fff;border:1px solid #e4e9f2;border-radius:12px;padding:14px}</style>
