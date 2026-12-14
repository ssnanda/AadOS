<script lang="ts">
  import { onDestroy } from 'svelte';
  let { load, summary, onclick }: {
    load: () => Promise<{ text: string; html: string }>;
    summary: string;
    onclick: () => void;
  } = $props();
  const id = $props.id();
  let anchor: HTMLButtonElement;
  let snippet = $state('');
  let left = $state(0), top = $state(0), above = $state(false);
  let timer: ReturnType<typeof setTimeout>;
  let generation = 0;

  let cleanup: (() => void) | undefined;
  function close() {
    cleanup?.();
    cleanup = undefined;
    clearTimeout(timer);
    generation++;
    snippet = '';
  }
  function schedule() {
    close();
    const current = generation;
    const dismiss = () => close();
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('keydown', escape);
    cleanup = () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('keydown', escape);
    };
    timer = setTimeout(async () => {
      const rect = anchor.getBoundingClientRect();
      above = rect.top > window.innerHeight / 2;
      top = above ? rect.top - 6 : rect.bottom + 6;
      left = Math.max(8, Math.min(rect.left, window.innerWidth - 408));
      snippet = summary || 'Loading…';
      try {
        const body = await load();
        if (current !== generation) return;
        // Render escaped text only. Never load remote images on hover.
        const text = body.text?.trim() || body.html?.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>|<[^>]+>/gi, ' ')
          .replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&').replace(/&#39;/g, "'").replace(/&quot;/gi, '"');
        snippet = text?.replace(/\s+/g, ' ').trim().slice(0, 800) || summary || 'No preview available';
      } catch {
        if (current === generation) snippet = summary || 'Preview unavailable';
      }
    }, 250);
  }
  onDestroy(close);
</script>

<button type="button" bind:this={anchor} aria-describedby={snippet ? id : undefined}
  onmouseenter={schedule} onmouseleave={close} onfocus={() => anchor.matches(':focus-visible') && schedule()}
  onblur={close} onclick={() => { close(); onclick(); }}>View email</button>
{#if snippet}
  <div {id} role="tooltip" class:above style:left="{left}px" style:top="{top}px">{snippet}</div>
{/if}

<style>
  button{border:1px solid #d9dfeb;background:white;border-radius:7px;padding:3px 9px;font:700 11px system-ui;color:#43516c;cursor:pointer}
  button:hover,button:focus-visible{border-color:#8da2f0;color:#3157de}
  div{position:fixed;z-index:1000;pointer-events:none;box-sizing:border-box;width:min(400px,100vw - 16px);max-height:40vh;overflow:hidden;background:white;color:#24324c;border:1px solid #d9dfeb;border-radius:10px;padding:12px;box-shadow:0 6px 24px #14234829;font:400 13px/1.5 system-ui;text-align:left;white-space:normal;overflow-wrap:anywhere}
  .above{transform:translateY(-100%)}
</style>
