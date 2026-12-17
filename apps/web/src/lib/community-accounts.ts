// Settings → Parsing Logic: in which shared mailboxes a bill gets a community tag in Zoho, by its account number. Each mailbox
// has its own list. The owner's lists are kept in AadOSState.parsingRules, never in code (this repository is public). Pure, so
// it is unit-tested with `node --test`.
export type CommunityAccounts = { tag: string; accounts: string[] };
export type BoxRule = { box: string; list: CommunityAccounts[] };

const boxKey = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
/** What is saved. Up to v0.2.49 one list (communityAccounts) served every chosen mailbox (communityBoxes, unset = z-invoice):
 *  each of those starts with that list. */
export function boxRules(state: { parsingRules?: BoxRule[]; communityAccounts?: CommunityAccounts[]; communityBoxes?: string[] }): BoxRule[] {
  return state.parsingRules ?? (state.communityBoxes ?? ['z-invoice']).map((box) => ({ box, list: state.communityAccounts ?? [] }));
}
/** The rule of a mailbox, by its name. */
export const ruleOf = (boxName: string, rules: BoxRule[]) => rules.find((r) => boxKey(r.box) === boxKey(boxName));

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
    if (reserved.includes(tag.toLowerCase())) return bad(`${tag} is a status, not a community.`);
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

/** Every mailbox's list made safe to store, or what is wrong and where. `reserved`: a mailbox's status tags, lower case. */
export function checkRules(raw: unknown, reserved: (box: string) => string[] = () => []): { rules: BoxRule[]; error: string } {
  const rules: BoxRule[] = [];
  for (const row of Array.isArray(raw) ? raw.slice(0, 200) : []) {
    const box = String(row?.box ?? '').trim().slice(0, 120);
    if (!box || ruleOf(box, rules)) continue;
    const { list, error } = checkCommunities(row.list, reserved(box));
    if (error) return { rules: [], error: `${box}: ${error}` };
    rules.push({ box, list });
  }
  return { rules, error: '' };
}

/** The community tag for a bill's account number ('' = none). A bill may show only the last digits ("…5678"): those count
 *  when they fit one community only. */
export function communityFor(account: string, list: CommunityAccounts[]): string {
  const d = digitsOf(account);
  if (d.length < 4) return '';
  const hits = list.filter((c) => c.accounts.some((a) => (account.startsWith('…') ? digitsOf(a).endsWith(d) : digitsOf(a) === d)));
  return hits.length === 1 ? hits[0].tag : '';
}
