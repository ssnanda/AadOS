<script lang="ts">
  import { onMount } from 'svelte';
  let { html, text, onsave }: { html: string; text: string; onsave: (html: string, text: string) => Promise<void> } = $props();
  let editor: HTMLDivElement, timer: ReturnType<typeof setTimeout> | undefined, saving = false;
  let pending: { html: string; text: string } | null = null;
  let range: Range | null = null;
  let status = $state('');
  const esc = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));
  onMount(() => { editor.innerHTML = html || esc(text).replace(/\n/g, '<br>'); });
  function remember() { const s = getSelection(); if (s?.rangeCount && editor.contains(s.anchorNode)) range = s.getRangeAt(0).cloneRange(); }
  function command(name: string, value?: string) { editor.focus(); if (range) { const s = getSelection(); s?.removeAllRanges(); s?.addRange(range); } document.execCommand(name, false, value); remember(); changed(); }
  function changed() { status = 'Saving…'; clearTimeout(timer); timer = setTimeout(save, 700); }
  async function save() {
    clearTimeout(timer); pending = { html: editor.innerHTML, text: editor.innerText }; if (saving) return; saving = true;
    while (pending) { const next = pending; pending = null; try { await onsave(next.html, next.text); status = 'Saved'; } catch (e) { status = `Save failed${e instanceof Error && e.message ? `: ${e.message.slice(0, 120)}` : ''}`; } }
    saving = false;
  }
  function link() { const url = prompt('Link URL', 'https://'); if (url && /^https?:\/\//i.test(url)) command('createLink', url); }
  // Asana rejects <hr> in html_notes. A box-drawing line is plain text, so it survives both Asana and AadOS unchanged.
  function separator() { command('insertHTML', '<p>────────────────────────────────</p><p><br></p>'); }
  function table() {
    const rows = Math.min(20, Math.max(1, Number(prompt('Rows', '3')) || 0)), cols = Math.min(10, Math.max(1, Number(prompt('Columns', '3')) || 0));
    if (!rows || !cols) return;
    const cells = (r: number) => `<tr>${Array.from({ length: cols }, (_, c) => `<${r ? 'td' : 'th'}>${r || c ? '&nbsp;' : 'Heading'}</${r ? 'td' : 'th'}>`).join('')}</tr>`;
    command('insertHTML', `<table><tbody>${Array.from({ length: rows }, (_, r) => cells(r)).join('')}</tbody></table><p><br></p>`);
  }
</script>

<div class="editor-shell">
  <div class="toolbar" role="toolbar" aria-label="Description formatting">
    <select aria-label="Text style" onchange={(e) => command('formatBlock', e.currentTarget.value)}><option value="p">Normal text</option><option value="h1">Large heading</option><option value="h2">Medium heading</option><option value="h3">Small heading</option></select>
    <button onmousedown={(e) => e.preventDefault()} title="Bold" onclick={() => command('bold')}><b>B</b></button><button onmousedown={(e) => e.preventDefault()} title="Italic" onclick={() => command('italic')}><i>I</i></button><button onmousedown={(e) => e.preventDefault()} title="Underline" onclick={() => command('underline')}><u>U</u></button><button onmousedown={(e) => e.preventDefault()} title="Strikethrough" onclick={() => command('strikeThrough')}><s>S</s></button>
    <button onmousedown={(e) => e.preventDefault()} title="Bulleted list" onclick={() => command('insertUnorderedList')}>☷</button><button onmousedown={(e) => e.preventDefault()} title="Numbered list" onclick={() => command('insertOrderedList')}>1.</button><button onmousedown={(e) => e.preventDefault()} title="Embed link" onclick={link}>🔗</button><button onmousedown={(e) => e.preventDefault()} title="Insert table" onclick={table}>▦</button><button onmousedown={(e) => e.preventDefault()} title="Insert separator" aria-label="Insert separator" onclick={separator}>―</button><button onmousedown={(e) => e.preventDefault()} title="Code block" onclick={() => command('formatBlock', 'pre')}>&lt;/&gt;</button>
    <button onmousedown={(e) => e.preventDefault()} title="Undo" onclick={() => command('undo')}>↶</button><button onmousedown={(e) => e.preventDefault()} title="Redo" onclick={() => command('redo')}>↷</button><small class:bad={status === 'Save failed'}>{status}</small>
  </div>
  <div class="editor" bind:this={editor} contenteditable="true" role="textbox" aria-multiline="true" aria-label="Description" oninput={() => { remember(); changed(); }} onkeyup={remember} onmouseup={remember} onblur={save}></div>
</div>

<style>
  .editor-shell{border:1px solid #d9dfeb;border-radius:8px;overflow:hidden;background:#fff}.toolbar{display:flex;gap:3px;align-items:center;flex-wrap:wrap;padding:5px 7px;border-bottom:1px solid #e4e9f2;background:#f8f9fc}.toolbar button,.toolbar select{border:1px solid transparent;background:transparent;border-radius:5px;padding:4px 7px;color:#43516c;font:12px system-ui;cursor:pointer}.toolbar button:hover,.toolbar select:hover{background:#eef3ff;border-color:#cfdcff}.toolbar small{margin-left:auto;color:#1e7a47;font-weight:700}.toolbar small.bad{color:#b53c50}.editor{min-height:180px;max-height:65vh;overflow:auto;padding:10px;outline:0;line-height:1.45}.editor :global(p),.editor :global(div){margin:5px 0}.editor :global(table){border-collapse:collapse;margin:6px 0}.editor :global(td),.editor :global(th){border:1px solid #d9dfeb;padding:4px 8px;min-width:70px;text-align:left}.editor :global(th){background:#f2f4f9}.editor :global(ul),.editor :global(ol){padding-left:24px}
</style>
