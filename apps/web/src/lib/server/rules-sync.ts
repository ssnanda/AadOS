// Parsing Logic, Statuses, Email views and the Dashboard ↔ rules.json in the owner's GitHub repository (Settings → GitHub). A save in Settings is
// committed right away; the job picks up what another copy of AadOS, or an edit of the file, put there.
// The lists hold account numbers, so a repository that is not private is refused, at every sync.
import { defaultGithub, readState, updateState, type AadOSState } from './aados-store';
import { registerClock } from './job-clock';
import { recordJob, skip, status, track } from './job-monitor';
import { communitiesChanged, runEnrichment } from './shared-sync';
import { boxRules } from '$lib/community-accounts';
import { dashboardOf, isDefaultDashboard } from '$lib/dashboard';
import { changeNote, mergeRules, noRules, parseRules, repoName, RULES_FILE, rulesText, type Rules } from '$lib/rules-file';

type Access = { repo: string; token: string };
class GitHubError extends Error { constructor(message: string, readonly status: number) { super(message); } }

async function github(a: Access, path: string, put?: unknown): Promise<any> {
  let r: Response;
  try {
    r = await fetch(`https://api.github.com/repos/${a.repo}${path}`, {
      method: put ? 'PUT' : 'GET', body: put ? JSON.stringify(put) : undefined, signal: AbortSignal.timeout(10_000), cache: 'no-store',
      headers: { authorization: `Bearer ${a.token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'settings-sync', ...(put ? { 'content-type': 'application/json' } : {}) }
    });
  } catch { throw new GitHubError('GitHub did not answer.', 0); }
  if (r.ok) return r.json();
  const why = r.status === 401 ? 'GitHub refused the sign-in. Paste a new token.'
    : r.status === 403 || r.status === 429 ? (r.headers.get('x-ratelimit-remaining') === '0' || r.status === 429 ? 'GitHub limit reached. Retrying later.' : 'GitHub denied access. Give the token Contents: Read and write.')
    : r.status === 404 ? 'Repository not found, or not selected for this token.' : `GitHub answered ${r.status}.`;
  throw new GitHubError(why, r.status);
}
async function checkPrivate(a: Access) {
  if ((await github(a, '')).private !== true) throw new Error(`${a.repo} is not private. Nothing was sent.`);
}
/** rules.json, at a commit if given; null = not there yet. */
async function readFile(a: Access, ref = ''): Promise<{ sha: string; text: string } | null> {
  try {
    const f = await github(a, `/contents/${RULES_FILE}${ref ? `?ref=${ref}` : ''}`);
    if (f.encoding !== 'base64') throw new Error(`${RULES_FILE} is too large.`);
    return { sha: String(f.sha), text: Buffer.from(String(f.content), 'base64').toString('utf8') };
  } catch (e) { if (e instanceof GitHubError && e.status === 404) return null; throw e; }
}
const parsed = (text: string) => { const { rules, error } = parseRules(text); if (error) throw new Error(`${RULES_FILE} in GitHub: ${error}`); return rules; };
const rulesOf = (state: AadOSState): Rules => ({ parsing: boxRules(state), statuses: state.statusRules ?? [], views: state.viewRules ?? [], dashboard: dashboardOf(state.dashboard) });
const untouched = (state: AadOSState) => !state.parsingRules && !state.communityAccounts?.length && !state.statusRules && !state.viewRules && !state.dashboard;

/** Takes lists in, unless Settings changed them meanwhile, and starts what a save would start. */
async function take(next: Rules, expected?: string): Promise<boolean> {
  let was = noRules(), ok = false;
  await updateState((s) => {
    was = rulesOf(s); ok = !expected || rulesText(was) === expected;
    if (ok) { s.parsingRules = next.parsing; s.statusRules = next.statuses; s.viewRules = next.views; s.dashboard = isDefaultDashboard(next.dashboard) ? undefined : next.dashboard; }
  });
  if (!ok) return false;
  const differs = (part: (r: Rules) => Rules) => rulesText(part(was)) !== rulesText(part(next));
  const tags = differs((r) => ({ ...noRules(), parsing: r.parsing })), statuses = differs((r) => ({ ...noRules(), statuses: r.statuses }));
  void (async () => { if (tags) await communitiesChanged(); if (statuses) await runEnrichment('shop', true); })().catch((e) => console.warn('[aados] after GitHub rules:', e instanceof Error ? e.message : e));
  return true;
}

/** One sync. `exact`: GitHub gets this copy's lists as they are (Restore). */
async function pass(exact: boolean): Promise<string> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const state = await readState(), g = state.integrations.github, sends = g.mode === 'both';
    if (!g.repo || !g.token) return '';
    await checkPrivate(g);
    const file = await readFile(g), mine = rulesOf(state), base = g.base ? parseRules(g.base).rules : noRules();
    if (!file && !sends) throw new Error(`${RULES_FILE} is not in ${g.repo} yet.`);
    const broken = exact && file ? Boolean(parseRules(file.text).error) : false;
    let theirs = !file || broken ? noRules() : file.sha === g.sha ? base : parsed(file.text);
    const merged = exact || !file ? mine : mergeRules(base, mine, theirs, sends ? 'mine' : 'theirs');
    const text = rulesText(merged), pulls = text !== rulesText(mine), pushes = sends && (!file || broken || text !== rulesText(theirs));
    // Halves from both sides must also fit together (a tag cannot be a status and a community).
    if (pulls || pushes) { const { error } = parseRules(text); if (error) throw new Error(`Lists do not fit together: ${error}`); }
    if (pulls && !(await take(merged, rulesText(mine)))) continue;
    let sha = file?.sha ?? '';
    const note = changeNote(theirs, merged);
    if (pushes) {
      try {
        const done = await github(g, `/contents/${RULES_FILE}`, { message: file ? note : 'First copy', content: Buffer.from(text).toString('base64'), ...(sha ? { sha } : {}) });
        sha = String(done.content.sha); theirs = merged;
      } catch (e) {
        if (e instanceof GitHubError && (e.status === 409 || e.status === 422)) continue; // another copy was faster: read again
        throw e;
      }
    }
    const now = rulesText(theirs);
    if (sha !== g.sha || now !== g.base) await updateState((s) => {
      const c = s.integrations.github;
      if (c.repo === g.repo) { c.sha = sha; c.base = now; c.changedAt = new Date().toISOString(); }
    });
    const what = [pulls ? 'received' : '', pushes ? 'sent' : ''].filter(Boolean).join(' and ');
    if (what) recordJob('github', `Rules ${what}`);
    return what || 'no change';
  }
  throw new Error('GitHub kept changing. Retrying next sync.');
}
let chain: Promise<unknown> = Promise.resolve();
const inTurn = <T>(work: () => Promise<T>): Promise<T> => { const next = chain.then(work, work); chain = next.catch(() => undefined); return next; };
export const syncRules = (exact = false) => inTurn(() => track('github', (run) => pass(exact).then((what) => (run.detail = what))));

/** After a save in Settings: how it went with GitHub, for the note beside Save ('' = not connected). Never throws. */
export async function rulesSaved(): Promise<string> {
  try {
    const g = (await readState()).integrations.github;
    if (!g.repo || !g.token) return '';
    if (g.mode !== 'both') return 'not sent to GitHub (receive only)';
    const slow = new Promise<string>((done) => setTimeout(() => done('GitHub is slow, still sending'), 12_000).unref());
    return await Promise.race([syncRules().then(() => 'in GitHub'), slow]);
  } catch (e) { return `GitHub: ${e instanceof Error ? e.message : 'not sent'}`; }
}

/** Connects, or changes the connection. `choose`: both sides have lists and they differ, so the owner picks. */
export async function connectRules(input: { repo: string; token: string; mode: 'both' | 'receive'; start: string }): Promise<{ choose?: boolean }> {
  const repo = repoName(input.repo), state = await readState(), old = state.integrations.github;
  if (!repo) throw new Error('Repository must look like owner/name.');
  const token = input.token || old.token, g = { repo, token };
  if (!token) throw new Error('Paste a token.');
  await checkPrivate(g);
  const file = await readFile(g);
  if (!file && input.mode === 'receive') throw new Error(`${RULES_FILE} is not in ${repo} yet. Connect the live AadOS first.`);
  let { base, sha } = old;
  if (repo !== old.repo || !base) {
    base = ''; sha = '';
    if (file) {
      const mine = rulesText(rulesOf(state)), theirs = rulesText(parsed(file.text));
      const start = mine === theirs || untouched(state) ? 'github' : input.start;
      if (start !== 'github' && start !== 'here') return { choose: true };
      base = start === 'github' ? mine : theirs; // the side that equals the base is the one that gives way
    }
  }
  await updateState((s) => { s.integrations.github = { repo, token, mode: input.mode, base, sha, changedAt: repo === old.repo ? old.changedAt : '' }; });
  await syncRules();
  return {};
}
export const disconnectRules = () => inTurn(() => updateState((s) => { s.integrations.github = defaultGithub(); }));

export async function rulesHistory(): Promise<{ sha: string; at: string; note: string }[]> {
  const g = (await readState()).integrations.github;
  if (!g.repo || !g.token) return [];
  const list = await github(g, `/commits?path=${RULES_FILE}&per_page=30`);
  return (Array.isArray(list) ? list : []).map((c: any) => ({ sha: String(c.sha), at: String(c.commit?.committer?.date ?? ''), note: String(c.commit?.message ?? '').split('\n')[0].slice(0, 200) }));
}
/** Puts an older version back, here and in GitHub (as a new commit, so nothing is lost). */
export async function restoreRules(commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Unknown version.');
  const g = (await readState()).integrations.github;
  if (g.mode !== 'both') throw new Error('Receive only: restore on the live AadOS.');
  const file = await readFile(g, commit);
  if (!file) throw new Error('That version has no rules.');
  await inTurn(() => take(parsed(file.text)));
  await syncRules(true);
}
export const rulesSyncStatus = () => { const { ended, error } = status('github'); return { checkedAt: ended ? new Date(ended).toISOString() : '', error }; };

export function startRulesSync() {
  registerClock('github', 5, async () => {
    const g = (await readState()).integrations.github;
    if (g.repo && g.token) await syncRules(); else skip('github', 'Not connected');
  }, 45_000);
}
