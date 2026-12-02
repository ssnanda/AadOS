import { json } from '@sveltejs/kit';
import { readState, updateStateDetached, type AadOSState, type MailAccount } from '$lib/server/aados-store';
import { scopeState } from '$lib/server/scope';
import { assignShared, createSharedTag, searchShared, setSharedRead, sharedBody, sharedBoxes, sharedDirectory, sharedMessages, forgetFacets, sharedFacets, sharedMembers, sharedMeta, sharedTags, tagShared, trashShared } from '$lib/server/zoho-shared';
import { sendZoho } from '$lib/server/zoho';

// Zoho shared mailboxes: list boxes, list/search messages, read a body, mark read/unread, move to Trash. Live from Zoho.
const s = (v: unknown, max = 300) => String(v ?? '').slice(0, max);

export const POST = async ({ request, locals }) => {
  const b = await request.json().catch(() => ({}));
  const op = s(b.op, 20), accountId = s(b.accountId), address = s(b.address).toLowerCase(), id = s(b.id);
  const visible = scopeState(await readState(), locals.user).accounts.filter((a) => a.provider === 'zoho' && !a.paused);
  // Run with a private snapshot so a refreshed token is saved without blocking other writes.
  const withAccount = async <T>(acct: string, fn: (st: AadOSState, a: MailAccount) => Promise<T>): Promise<T> => {
    if (!visible.some((a) => a.id === acct)) throw new Error('Account not found.');
    let out: T | undefined;
    await updateStateDetached(async (st) => { const a = st.accounts.find((x) => x.id === acct); if (!a) throw new Error('Account not found.'); out = await fn(st, a); });
    return out as T;
  };
  try {
    switch (op) {
      case 'boxes': {
        const out: { accountId: string; email: string; boxes: Awaited<ReturnType<typeof sharedBoxes>>; error: string }[] = [];
        for (const a of visible) {
          try { out.push({ accountId: a.id, email: a.email, boxes: await withAccount(a.id, (st, x) => sharedBoxes(st, x, b.fresh === true)), error: '' }); }
          catch (e) { out.push({ accountId: a.id, email: a.email, boxes: [], error: e instanceof Error ? e.message : 'failed' }); }
        }
        return json({ accounts: out });
      }
      case 'list': return json(await withAccount(accountId, (st, a) => sharedMessages(st, a, address, b.unreadOnly === true, Number(b.start) || 0, Math.min(200, Math.max(1, Number(b.limit) || 50)))));
      case 'search': { const q = s(b.q, 200).trim(); if (q.length < 2) throw new Error('Type at least 2 characters.'); return json(await withAccount(accountId, (st, a) => searchShared(st, a, address, q, b.unreadOnly === true))); }
      case 'body': return json(await withAccount(accountId, (st, a) => sharedBody(st, a, address, id)));
      case 'read': await withAccount(accountId, (st, a) => setSharedRead(st, a, address, id, b.read !== false)); return json({ ok: true });
      case 'trash': await withAccount(accountId, (st, a) => trashShared(st, a, address, id)); return json({ ok: true });
      // Tags and assignment. `people` = everyone Zoho names in this box's assigned/all views (Zoho has no member list).
      case 'tags': return json(await withAccount(accountId, async (st, a) => { const [tags, members] = await Promise.all([sharedTags(st, a, address), sharedMembers(st, a, address)]); const people = await sharedDirectory(st, a, address); return { tags, people, members }; }));
      // Newest messages of the view (up to 1000), for the member/tag filter rows and their counts.
      case 'facets': return json(await withAccount(accountId, (st, a) => sharedFacets(st, a, address, b.fresh === true)));
      case 'meta': return json(await withAccount(accountId, (st, a) => sharedMeta(st, a, address, id)));
      case 'tag': {
        const tagIds = (Array.isArray(b.tagIds) ? b.tagIds : []).map((x: unknown) => s(x, 20)).filter((x: string) => /^\d+$/.test(x)).slice(0, 50);
        if (!tagIds.length) throw new Error('Pick a tag.');
        await withAccount(accountId, (st, a) => tagShared(st, a, address, id, tagIds, b.add !== false)); return json({ ok: true });
      }
      case 'newTag': {
        const name = s(b.name, 200).trim(), color = /^#[0-9a-f]{6}$/i.test(s(b.color, 7)) ? s(b.color, 7) : '#3157de';
        if (!name) throw new Error('Name the tag.');
        return json({ tag: await withAccount(accountId, (st, a) => createSharedTag(st, a, address, name, color)) });
      }
      case 'assign': {
        const assigneeId = /^\d{1,19}$/.test(s(b.assigneeId, 19)) ? s(b.assigneeId, 19) : undefined;
        const email = s(b.assigneeEmail, 320).trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
        await withAccount(accountId, (st, a) => assignShared(st, a, address, id, { assigneeId, assigneeEmail: assigneeId ? undefined : email || undefined })); return json({ ok: true });
      }
      case 'send': {
        if (!visible.find((a) => a.id === accountId)?.canSend) throw new Error('Allow changes for this Zoho account in Settings → Emails.');
        const to = s(b.to, 2000).split(/[,;]/).map((x) => x.trim()).filter(Boolean);
        if (!to.length || to.some((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.replace(/^.*<([^>]+)>$/, '$1')))) throw new Error('Add a valid recipient.');
        await withAccount(accountId, async (st, a) => {
          if (!(await sharedBoxes(st, a)).some((box) => box.address === address)) throw new Error('Shared mailbox not found.');
          // From: the shared mailbox itself (default) or the member's own Zoho address.
          const from = s(b.from, 320).trim().toLowerCase() || address;
          if (from !== address && from !== a.email.toLowerCase()) throw new Error('Send from the mailbox or your own address.');
          await sendZoho(st, a, { from, to, cc: [], bcc: [], subject: s(b.subject, 500), text: s(b.text, 100_000) });
        });
        return json({ ok: true });
      }
    }
    return json({ error: 'Unknown action.' }, { status: 400 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Zoho request failed.';
    return json({ error: /scope|INVALID_OAUTH|permission/i.test(msg) ? `${msg} — Zoho may need an extra permission for shared mailboxes; reconnect the account with “Allow changes”.` : msg }, { status: 400 });
  }
};
