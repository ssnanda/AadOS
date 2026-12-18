// rules.json: Parsing Logic, Statuses, Email views and the Dashboard as one file, kept in the owner's private GitHub repository (server/rules-sync.ts).
// Pure: text ↔ lists, and the three-way merge. Unit-tested with `node --test`.
import { checkRules, type BoxRule } from './community-accounts.ts';
import { checkStatuses, checkViews, profilesOf, type BoxStatuses, type BoxViews } from './shared-groups.ts';
import { DEFAULT_DASHBOARD, dashboardOf, type DashboardLayout } from './dashboard.ts';

export type Rules = { parsing: BoxRule[]; statuses: BoxStatuses[]; views: BoxViews[]; dashboard: DashboardLayout };
export const RULES_FILE = 'rules.json';
export const noRules = (): Rules => ({ parsing: [], statuses: [], views: [], dashboard: dashboardOf(DEFAULT_DASHBOARD) });

/** The file. Only what the owner can change: a status's key and hint come back from its name. */
export const rulesText = (r: Rules) => JSON.stringify({
  version: 1,
  parsing: r.parsing.map(({ box, list, since }) => ({ box, ...(since ? { since } : {}), list: list.map(({ tag, accounts }) => ({ tag, accounts })) })),
  statuses: r.statuses.map(({ box, statuses }) => ({ box, statuses: statuses.map(({ name, red, auto, except }) => ({ name, red, ...(auto?.length ? { auto } : {}), ...(except?.length ? { except } : {}) })) })),
  views: r.views.map(({ box, views, showEmpty }) => ({ box, views, ...(showEmpty?.length ? { showEmpty } : {}) })),
  dashboard: { order: r.dashboard.order, hidden: r.dashboard.hidden }
}, null, 2) + '\n';

/** The lists in a file, checked like a save in Settings, or what is wrong. A missing list is an error, never "empty"; only
 *  views and dashboard, which files from before them do not have, start empty. */
export function parseRules(text: string): { rules: Rules; error: string } {
  const bad = (error: string) => ({ rules: noRules(), error });
  let raw: any;
  try { raw = JSON.parse(text); } catch { return bad('not valid JSON'); }
  if (raw?.version !== 1) return bad('unknown version');
  for (const [name, inner] of [['parsing', 'list'], ['statuses', 'statuses']]) {
    if (!Array.isArray(raw[name])) return bad(`“${name}” is missing`);
    const odd = raw[name].findIndex((r: any) => typeof r?.box !== 'string' || !r.box.trim() || !Array.isArray(r[inner]));
    if (odd >= 0) return bad(`“${name}” entry ${odd + 1} needs a box and ${inner}`);
  }
  if (raw.views !== undefined && !Array.isArray(raw.views)) return bad('“views” is not a list');
  const { saved, error: first } = checkStatuses(raw.statuses);
  if (first) return bad(first);
  const own = profilesOf(saved);
  const { rules, error } = checkRules(raw.parsing, (box) => own(box).statuses.flatMap((x) => [x.key, x.name.toLowerCase()]));
  return error ? bad(error) : { rules: { parsing: rules, statuses: saved, views: checkViews(raw.views ?? []), dashboard: dashboardOf(raw.dashboard) }, error: '' };
}

const boxOf = (r: { box: string }) => r.box.toLowerCase().replace(/\s+/g, ' ').trim();
type Side = 'mine' | 'theirs';
/** Mailbox by mailbox: the side that changed since `base` counts; when both did, `prefer`. */
function mergeBoxes<T extends { box: string }>(base: T[], mine: T[], theirs: T[], text: (r: T) => string, prefer: Side): T[] {
  const byBox = (list: T[]) => new Map(list.map((r) => [boxOf(r), r]));
  const b = byBox(base), m = byBox(mine), t = byBox(theirs), say = (r?: T) => (r ? text(r) : '');
  const all = (list: T[]) => list.map(text).join('\n');
  const order = all(theirs) === all(base) ? [...m.keys(), ...t.keys()] : [...t.keys(), ...m.keys()];
  return [...new Set(order)].flatMap((k) => {
    const was = say(b.get(k)), here = say(m.get(k)), there = say(t.get(k));
    const pick = here === was ? t.get(k) : there === was || prefer === 'mine' ? m.get(k) : t.get(k);
    return pick ? [pick] : [];
  });
}
const parsingText = (r: BoxRule) => rulesText({ ...noRules(), parsing: [r] }), statusText = (r: BoxStatuses) => rulesText({ ...noRules(), statuses: [r] });
const viewText = (r: BoxViews) => rulesText({ ...noRules(), views: [r] }), dashText = (d: DashboardLayout) => JSON.stringify(d);
export const mergeRules = (base: Rules, mine: Rules, theirs: Rules, prefer: Side): Rules => ({
  parsing: mergeBoxes(base.parsing, mine.parsing, theirs.parsing, parsingText, prefer),
  statuses: mergeBoxes(base.statuses, mine.statuses, theirs.statuses, statusText, prefer),
  views: mergeBoxes(base.views, mine.views, theirs.views, viewText, prefer),
  // One layout: the side that changed it counts; when both did, `prefer`.
  dashboard: dashText(mine.dashboard) === dashText(base.dashboard) ? theirs.dashboard : dashText(theirs.dashboard) === dashText(base.dashboard) || prefer === 'mine' ? mine.dashboard : theirs.dashboard
});

/** What differs, as the commit message: "Parsing Logic: Z-Invoice · Statuses: Shop". */
export function changeNote(from: Rules, to: Rules): string {
  const names = <T extends { box: string }>(a: T[], b: T[], text: (r: T) => string) => {
    const was = new Map(a.map((r) => [boxOf(r), text(r)])), now = new Map(b.map((r) => [boxOf(r), text(r)]));
    return [...b.filter((r) => was.get(boxOf(r)) !== text(r)), ...a.filter((r) => !now.has(boxOf(r)))].map((r) => r.box);
  };
  const p = names(from.parsing, to.parsing, parsingText), s = names(from.statuses, to.statuses, statusText), v = names(from.views, to.views, viewText);
  return [p.length ? `Parsing Logic: ${p.join(', ')}` : '', s.length ? `Statuses: ${s.join(', ')}` : '', v.length ? `Email views: ${v.join(', ')}` : '', dashText(from.dashboard) !== dashText(to.dashboard) ? 'Dashboard' : ''].filter(Boolean).join(' · ') || 'Order changed';
}

/** What was typed or pasted as a repository: owner/name, or its GitHub address ('' = neither). */
export function repoName(text: string): string {
  const m = /^(?:https?:\/\/github\.com\/|git@github\.com:)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(text.trim());
  return m && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : '';
}
