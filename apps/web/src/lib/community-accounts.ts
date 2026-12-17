// Settings → General → Parsing Logic: which community tag a bill gets in Zoho, by its account number, and in which shared
// mailboxes. The owner's list is kept in AadOSState.communityAccounts (mailboxes: communityBoxes), never in code (this
// repository is public). Pure, so it is unit-tested with `node --test`.
export type CommunityAccounts = { tag: string; accounts: string[] };

const boxKey = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
/** Names of the mailboxes the rule applies to; z-invoice until the owner chooses. An empty choice turns the rule off. */
export function billBoxes(saved?: unknown): string[] {
  if (!Array.isArray(saved)) return ['z-invoice'];
  const seen = new Set<string>();
  return saved.map((n) => String(n).trim().slice(0, 120)).filter((n) => n && !seen.has(boxKey(n)) && seen.add(boxKey(n))).slice(0, 200);
}
export const labelsBills = (boxName: string, saved?: unknown) => billBoxes(saved).some((n) => boxKey(n) === boxKey(boxName));

export const digitsOf = (v: string) => v.replace(/\D/g, '');

/** Typed or pasted numbers: commas, semicolons or new lines between them, or spaces between long ones ("9100 1234 5678" is one). */
export function splitAccounts(text: string): string[] {
  const parts = text.split(/[,;\n]+/).flatMap((p) => { const words = p.trim().split(/\s+/); return words.length > 1 && words.every((w) => digitsOf(w).length >= 8) ? words : [p.trim()]; });
  const seen = new Set<string>();
  return parts.filter((p) => p && !seen.has(digitsOf(p) || p) && seen.add(digitsOf(p) || p));
}

/** The list made safe to store, or what is wrong with it. */
export function checkCommunities(raw: unknown, reserved: string[] = []): { list: CommunityAccounts[]; error: string } {
  const list: CommunityAccounts[] = [], owner = new Map<string, string>();
  const bad = (error: string) => ({ list: [], error });
  for (const row of Array.isArray(raw) ? raw.slice(0, 200) : []) {
    const tag = String(row?.tag ?? '').trim().slice(0, 60), accounts = splitAccounts((Array.isArray(row?.accounts) ? row.accounts : []).map(String).join(','));
    if (!tag && !accounts.length) continue;
    if (!tag) return bad('Name the tag for every list of account numbers.');
    if (reserved.includes(tag.toLowerCase())) return bad(`${tag} is an invoice status, not a community.`);
    if (list.some((x) => x.tag.toLowerCase() === tag.toLowerCase())) return bad(`${tag} is listed twice.`);
    for (const a of accounts) {
      const d = digitsOf(a);
      if (!/^[\d\s-]+$/.test(a) || d.length < 6 || d.length > 20) return bad(`“${a.slice(0, 40)}” is not an account number (6 to 20 digits).`);
      if (owner.has(d)) return bad(`${a} is under both ${owner.get(d)} and ${tag}.`);
      owner.set(d, tag);
    }
    list.push({ tag, accounts });
  }
  return { list, error: '' };
}

/** The community tag for a bill's account number ('' = none). A bill may show only the last digits ("…5678"): those count
 *  when they fit one community only. */
export function communityFor(account: string, list: CommunityAccounts[]): string {
  const d = digitsOf(account);
  if (d.length < 4) return '';
  const hits = list.filter((c) => c.accounts.some((a) => (account.startsWith('…') ? digitsOf(a).endsWith(d) : digitsOf(a) === d)));
  return hits.length === 1 ? hits[0].tag : '';
}
