// Settings → Parsing Logic: in which shared mailboxes an email gets a community tag in Zoho, by the account number on a bill
// or by the community's name. Each mailbox has its own list. The owner's lists are kept in AadOSState.parsingRules, never in code (this repository is public). Pure, so
// it is unit-tested with `node --test`.
/** `accounts` holds both kinds of entry: account numbers, and names (anything with a letter). */
export type CommunityAccounts = { tag: string; accounts: string[] };
/** `since`: the first year whose emails it applies to; unset = all. */
export type BoxRule = { box: string; list: CommunityAccounts[]; since?: number };

const boxKey = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();
/** What is saved. Up to v0.2.49 one list (communityAccounts) served every chosen mailbox (communityBoxes, unset = z-invoice):
 *  each of those starts with that list. */
export function boxRules(state: { parsingRules?: BoxRule[]; communityAccounts?: CommunityAccounts[]; communityBoxes?: string[] }): BoxRule[] {
  return state.parsingRules ?? (state.communityBoxes ?? ['z-invoice']).map((box) => ({ box, list: state.communityAccounts ?? [] }));
}
/** The rule of a mailbox, by its name. */
export const ruleOf = (boxName: string, rules: BoxRule[]) => rules.find((r) => boxKey(r.box) === boxKey(boxName));

export const digitsOf = (v: string) => v.replace(/\D/g, '');
export const isName = (v: string) => /[a-z]/i.test(v);
const wordsOf = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const entryKey = (v: string) => (isName(v) ? wordsOf(v) : digitsOf(v) || v);

/** Typed or pasted entries: commas, semicolons or new lines between them, or spaces between long ones ("9100 1234 5678" is one). */
export function splitAccounts(text: string): string[] {
  const parts = text.split(/[,;\n]+/).flatMap((p) => { const words = p.trim().split(/\s+/); return words.length > 1 && words.every((w) => digitsOf(w).length >= 8) ? words : [p.trim()]; });
  const seen = new Set<string>();
  return parts.filter((p) => p && !seen.has(entryKey(p)) && seen.add(entryKey(p)));
}

/** The list made safe to store, or what is wrong with it. */
export function checkCommunities(raw: unknown, reserved: string[] = []): { list: CommunityAccounts[]; error: string } {
  const list: CommunityAccounts[] = [], owner = new Map<string, string>();
  const bad = (error: string) => ({ list: [], error });
  for (const row of Array.isArray(raw) ? raw.slice(0, 200) : []) {
    const tag = String(row?.tag ?? '').trim().slice(0, 60), accounts = splitAccounts((Array.isArray(row?.accounts) ? row.accounts : []).map(String).join(','));
    if (!tag && !accounts.length) continue;
    if (!tag) return bad('Name the tag for every list.');
    if (reserved.includes(tag.toLowerCase())) return bad(`${tag} is a status, not a community.`);
    if (list.some((x) => x.tag.toLowerCase() === tag.toLowerCase())) return bad(`${tag} is listed twice.`);
    for (const a of accounts) {
      const d = entryKey(a);
      if (isName(a)) { if (d.replace(/ /g, '').length < 3 || a.length > 60) return bad(`“${a.slice(0, 40)}” is not a usable name (3 to 60 characters).`); }
      else if (!/^[\d\s-]+$/.test(a) || d.length < 6 || d.length > 20) return bad(`“${a.slice(0, 40)}” is not an account number (6 to 20 digits).`);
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
    const since = Number(row.since);
    rules.push({ box, list, ...(Number.isInteger(since) && since >= 2000 && since <= 2100 ? { since } : {}) });
  }
  return { rules, error: '' };
}

/** The community tag for a bill's account number ('' = none). A bill may show only the last digits ("…5678"): those count
 *  when they fit one community only. */
export function communityFor(account: string, list: CommunityAccounts[]): string {
  const d = digitsOf(account);
  if (d.length < 4) return '';
  const hits = list.filter((c) => c.accounts.some((a) => !isName(a) && (account.startsWith('…') ? digitsOf(a).endsWith(d) : digitsOf(a) === d)));
  return hits.length === 1 ? hits[0].tag : '';
}

// A name matches from the start of a word, with or without its spaces: "Fountain Grove" finds "FOUNTAINGROVE HOA". From five
// letters on, the last word may go on ("Grenelefe" finds "Grenelefes"); a short one must be the whole word.
const namePattern = (name: string) => `(?:^| )${wordsOf(name).split(' ').join(' ?')}${wordsOf(name).length < 5 ? '(?= |$)' : ''}`;
/** The tags of every community whose name is in the text. A name inside another match's name does not count ("Mallard" in
 *  "Mallard Forest"). */
export function communitiesNamed(text: string, list: CommunityAccounts[]): string[] {
  const t = wordsOf(text), hits: { tag: string; name: string }[] = [];
  for (const c of list) for (const a of c.accounts) if (isName(a) && new RegExp(namePattern(a)).test(t)) hits.push({ tag: c.tag, name: wordsOf(a) });
  return [...new Set(hits.filter((h) => !hits.some((x) => x.tag !== h.tag && x.name !== h.name && x.name.includes(h.name))).map((h) => h.tag))];
}
/** The one community an email is certainly about, for tagging without review: by account number, else the only one named in
 *  its subject or customer name ('' = none, or several). A name seen only in the text is offered as a suggestion instead. */
export const certainCommunity = (mail: { account: string; subject: string; customer: string }, list: CommunityAccounts[]) => {
  const named = communitiesNamed(`${mail.subject} ${mail.customer}`, list);
  return communityFor(mail.account, list) || (named.length === 1 ? named[0] : '');
};
/** PostgreSQL pattern (~*) finding every email communitiesNamed could match; '' when the list has no names. */
export function namesSql(list: CommunityAccounts[]): string {
  const names = list.flatMap((c) => c.accounts.filter(isName).map((a) => wordsOf(a).split(' ').join('[^a-z0-9]*')));
  return names.length ? `\\m(${names.join('|')})` : '';
}
