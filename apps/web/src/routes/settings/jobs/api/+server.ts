import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { status, failed, since, recordJob, jobLog, skip } from '$lib/server/job-monitor';
import { hasDatabase, hasAccount, readState, refreshMirror, updateStateDetached } from '$lib/server/aados-store';
import { calendarPass, calendarTimer } from '$lib/server/pipeline-scheduler';
import { parseUnverifiedShop, runHistory, runShop, sharedTimer, syncShared } from '$lib/server/shared-sync';
import { cancelFullSync, fullSyncCompletion, startFullSync, syncJob } from '$lib/server/sync-job';
import { syncLive } from '$lib/server/pipeline-sync';
import { runRules } from '$lib/server/mail-rules';
import { contactList } from '$lib/server/contacts';
import { refreshPrices } from '$lib/server/finance/refresh';
import { autoAcknowledgeNow } from '$lib/server/asana';
import { digestTick } from '$lib/server/ai/weekly-digest-service';
import { triagePass } from '$lib/server/ai/email-service';
import { extractionPass, storageStatus } from '$lib/server/documents/service';

const queue: string[] = [];
let current = '', waiting = false, stopped = false, allShop = false;
const triggers: Record<string,string> = {
  labels: 'Mail 2 · New mail or 30 min elapsed', purchases: 'Mail 3 · Per eligible mailbox',
  shop: 'Mail 4 · After sync', history: 'Mail 5 · After sync, if due',
  finance: 'Cycle 2 · After calendar, if due', asana: 'Cycle 3 · After price check',
  digest: 'Cycle 4 · After Asana, if due', live: 'Folder opens or refreshes',
  unverifiedReceipts: 'On demand', full: 'On demand', rules: 'New mail arrives', upload: 'File uploaded',
  contacts: 'Contacts opened after 1 h', mirror: 'Storage startup'
};
const order = ['shared','labels','purchases','unverifiedReceipts','shop','history','calendar','finance','asana','digest','docs','triage','live','rules','full','upload','contacts','mirror'];
function jobs() {
  const calendar = calendarTimer(), shared = sharedTimer();
  const timer = (minutes: number) => ({ from: status(minutes === 3 ? 'triage' : 'docs').timer || since, every: minutes * 60000 });
  const list: { id: string; name: string; cadence: string; unit: string; run: (() => Promise<unknown> | void) | null; next: number; group: string }[] = [];
  function add(id: string, name: string, cadence: string, unit: string, run: (() => Promise<unknown> | void) | null, clock?: typeof calendar, group = id) {
    const now = Date.now();
    const next = clock === shared && shared.from && now < shared.from + 20000 ? shared.from + 20000 : clock?.from ? clock.from + (Math.floor((now - clock.from) / clock.every) + 1) * clock.every : 0;
    list.push({ id, name, cadence, unit, run, next, group });
  }
  add('shop','Tag Shop JUNK in Zoho','After sync · JUNK only · batch of 100','tagged', async () => {
    const all = allShop; allShop = false;
    await syncShared('shop'); await runShop(all);
  }, shared,'shared');
  add('shared','Sync Zoho shared mailboxes','Every 5 min','mailboxes', () => syncShared(true), shared,'shared');
  add('labels','Sync Zoho tags and assignees','New mail or 30 min · runs shared sync','labeled', () => syncShared(true), shared,'shared');
  add('purchases','Extract receipt and invoice details','Shop & invoice sync · batch of 12','parsed', () => syncShared('purchases'), shared,'shared');
  add('unverifiedReceipts','Parse all UNVERIFIED Shop emails','All years · includes previously parsed mail','processed', parseUnverifiedShop, undefined, 'shared');
  add('history','Reconcile shared mailbox history','Daily · resumes on sync','rows', () => runHistory(true), shared,'shared');
  add('live','Check inboxes for new mail','Open folder · Run now checks inboxes','', async () => {
    let added = 0;
    await updateStateDetached(async s => { added = (await syncLive(s, { force: true })).added; });
    if (added && !queue.includes('rules')) await runRules();
  }, undefined,'mail');
  add('full','Sync all connected mail views','On demand · all connected views','views', async () => {
    const state = await readState();
    const ids = state.pipelines.filter(p => hasAccount(state,p)).map(p => p.id);
    if (!ids.length) throw new Error('No connected views');
    if (!startFullSync(ids)) throw new Error('Already running');
    await fullSyncCompletion();
  }, undefined,'mail');
  add('rules','Apply automatic email rules','On new mail · may move mail to Trash','rules', runRules);
  add('calendar','Sync calendar events','Scheduled & open calendar','accounts', calendarPass, calendar);
  add('finance','Refresh market prices and alerts','Market hours or every 12 h','updated', () => refreshPrices(), calendar);
  add('asana','Acknowledge incoming Asana tasks','Scheduled & after completion','moved', autoAcknowledgeNow, calendar);
  add('digest','Generate AI weekly mail reviews','Enabled views every 12 h','emails', () => digestTick(true), calendar);
  add('triage','Classify new emails with AI','Every 3 min','processed', async () => { status('triage').detail = (await triagePass()).note; }, timer(3));
  add('docs','Extract text from pending documents','Every 2 min · batch of 3','extracted', async () => {
    if (!(await storageStatus()).configured) throw new Error('Storage not configured');
    await extractionPass();
  }, timer(2));
  add('upload','Extract text from new uploads','On upload · retry via Documents','files', null);
  add('contacts','Refresh Google Contacts','On access after 1 h','contacts', () => contactList(true));
  add('mirror','Rebuild search and summary data','On storage startup','', refreshMirror);
  return list.sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id));
}

// Tagging runs beside the mail sync, so neither waits for the other.
const lock = (j: { id: string; group: string }) => j.id === 'shop' ? 'shop' : j.group;
function snapshot(logId = "") {
  const full = syncJob(), list = jobs();
  return list.map(({ run, ...job }) => {
    const r = { ...status(job.id) };
    if (job.id === 'full') Object.assign(r, { started: Date.parse(full.startedAt) || 0, ended: Date.parse(full.finishedAt) || 0,
      active: Number(full.running), done: full.done, total: full.total, detail: full.current + ' · ' + full.scanned + ' scanned · ' + full.added + ' added',
      error: full.error || r.error, skip: full.stopped ? 'Stopped' : '' });
    if (job.id === 'full' && !r.started) r.detail = '';
    const blocked = list.some(j => lock(j) === lock(job) && (queue.includes(j.id) || status(j.id).active)) || (job.group === 'mail' && full.running);
    const off = !hasDatabase() && (job.group === 'shared' || ['finance','docs','triage','mirror'].includes(job.id));
    const position = queue.indexOf(job.id) + 1;
    // Steps inside a parent pass have no clock of their own; only the timer that starts them shows a time.
    const next = off || triggers[job.id] ? 0 : job.next;
    const state = r.active || (current === job.id && !waiting) ? 'Running' : position ? 'Queued' : off ? 'Off' : r.error ? 'Error' : r.skip ? 'Skipped' : r.ended ? 'Finished' : next ? 'Scheduled' : 'Idle';
    const trigger = triggers[job.id] || (job.id === 'shared' ? 'Mail 1' : job.id === 'calendar' ? 'Cycle 1' : '');
    return { ...job, ...r, off, position, trigger, next, log: job.id === logId ? jobLog(job.id) : undefined, state, manual: Boolean(run), blocked: blocked || off,
      error: r.error.replace(/https?:\/\/\S+|(?:bearer|token|password)[ :=]+\S+/gi,'[redacted]').slice(0,240) };
  });
}
export const GET: RequestHandler = ({locals, url}) => {
  if (!locals.user?.owner) error(403);
  return json(snapshot(url.searchParams.get("log") || ""), { headers: { 'cache-control': 'no-store' } });
};
/** The app signs in with a bearer header, which another site cannot send; a browser must come from this origin. */
const trusted = (request: Request, url: URL) => /^bearer /i.test(request.headers.get('authorization') || '') || request.headers.get('origin') === url.origin;

export const POST: RequestHandler = async ({locals, request, url}) => {
  if (!locals.user?.owner || !trusted(request, url)) error(403);
  const body = await request.json().catch(() => null);
  if (body?.stop) {
    for (const id of queue.splice(current ? 1 : 0)) recordJob(id, 'Removed from queue');
    if (waiting) stopped = true;
    else if (current === 'full') cancelFullSync();
    return json({ accepted: true });
  }

  let list = jobs(), ids: Set<string>;
  const rows = snapshot();
  if (body?.all) {
    // Start with the job whose timer fires next, then follow the table order and wrap around.
    const next = rows.filter(j => j.next && j.manual).sort((a,b) => a.next - b.next)[0];
    const first = Math.max(0, list.findIndex(j => j.id === next?.id));
    list = [...list.slice(first), ...list.slice(0, first)];
    ids = new Set(rows.filter(j => j.id !== "unverifiedReceipts" && j.manual && !j.off && !j.position).map(j => j.id));
    if (!ids.size) error(409, 'All jobs are already queued');
  } else {
    ids = new Set<string>(Array.isArray(body?.ids) ? body.ids : [body?.id]);
    if (!ids.size || ids.size !== list.filter(j => ids.has(j.id) && j.run).length) error(400, 'Unknown job');
    if (rows.some(j => ids.has(j.id) && j.blocked)) error(409, 'Worker busy or disabled');
  }
  const selected = list.filter(j => ids.has(j.id));
  if (ids.has('shop')) allShop = body?.full === true; // the whole backlog instead of one batch

  // An all-mailbox label refresh already parses receipts.
  const has = (id: string) => ids.has(id) || queue.includes(id);
  if (has('shared') || has('labels')) {
    ids.delete('purchases');
    if (has('shared')) ids.delete('labels');
  }
  for (const job of selected) {
    if (!ids.has(job.id)) { recordJob(job.id, 'Included in shared mailbox sync'); continue; }
    queue.push(job.id);
    recordJob(job.id, 'Queued #' + queue.length);
  }
  const count = queue.length;
  if (!current) void drain(); // a running queue picks up the additions itself
  return json({ accepted: true, count }, {status: 202});
};

const WAIT_LIMIT = 10 * 60_000;
async function drain() {
  const list = jobs();
  while (queue.length) {
    const id = queue[0];
    const job = list.find(j => j.id === id)!;
    const busy = () => list.some(j => lock(j) === lock(job) && status(j.id).active) || (job.group === 'mail' && syncJob().running);
    current = id;
    try {
      // A scheduled run may hold this worker: wait for it, so the sequence has no holes.
      if (busy()) {
        waiting = true;
        recordJob(id, 'Waiting for the active run to finish');
        const until = Date.now() + WAIT_LIMIT;
        while (busy() && !stopped && Date.now() < until) await new Promise(r => setTimeout(r, 1000));
        waiting = false;
        if (stopped) { stopped = false; recordJob(id, 'Removed from queue'); continue; }
        if (busy()) { skip(id, 'Worker still active'); continue; }
      }
      status(id).error = ''; status(id).skip = '';
      recordJob(id, 'Manual run started');
      if (id === 'shared' || id === 'labels') {
        await syncShared(true, false);
        if (!queue.includes('shop')) void runShop();
        if (!queue.includes('history')) await runHistory();
      } else await job.run!();
    } catch (e) { failed(id, e); }
    finally { queue.shift(); current = ''; waiting = false; }
  }
}
