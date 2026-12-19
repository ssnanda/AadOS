import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { status, failed, recordJob, jobLog, skip } from '$lib/server/job-monitor';
import { hasDatabase, hasAccount, readState, updateState, refreshMirror, updateStateDetached } from '$lib/server/aados-store';
import { calendarPass } from '$lib/server/pipeline-scheduler';
import { enrichmentProgress, invalidateBacklogs, parseUnverifiedShop, runHistory, runEnrichment, syncShared } from '$lib/server/shared-sync';
import { syncRules } from '$lib/server/rules-sync';
import { cancelFullSync, fullSyncCompletion, startFullSync, syncJob } from '$lib/server/sync-job';
import { syncLive } from '$lib/server/pipeline-sync';
import { runRules } from '$lib/server/mail-rules';
import { contactList } from '$lib/server/contacts';
import { refreshPrices } from '$lib/server/finance/refresh';
import { autoAcknowledgeNow } from '$lib/server/asana';
import { digestTick } from '$lib/server/ai/weekly-digest-service';
import { triagePass } from '$lib/server/ai/email-service';
import { extractionPass, storageStatus } from '$lib/server/documents/service';

import { enrichmentYear, clockFor, setFrequency, minimumMinutes, validMinutes } from '$lib/server/job-clock';

const queue: string[] = [];
const retryOnly = new Map<string, 'failed' | 'missing'>();
let current = '', waiting = false, stopped = false, allShop = false;
const triggers: Record<string,string> = {
  labels: 'On new mail or every 30 min during sync', history: 'Daily · resumes after sync',
  finance: 'Cycle 2 · After calendar, if due', asana: 'Cycle 3 · After price check',
  digest: 'Cycle 4 · After Asana, if due', live: 'Folder opens or refreshes',
  invoice: 'Message opened', insurance: 'Message opened', leads: 'Message opened',
  unverifiedReceipts: 'On demand', full: 'On demand', rules: 'New mail arrives', upload: 'File uploaded',
  contacts: 'Contacts opened after 1 h', mirror: 'Storage startup'
};
const order = ['shared','labels','history','live','full','invoice','insurance','leads','purchases','shop','community','unverifiedReceipts','rules','triage','digest','calendar','contacts','asana','finance','docs','upload','github','mirror'];
function jobs() {
  const list: { id: string; name: string; cadence: string; unit: string; run: (() => Promise<unknown> | void) | null; next: number; group: string }[] = [];
  function add(id: string, name: string, cadence: string, unit: string, run: (() => Promise<unknown> | void) | null, group = id) {
    const clock = clockFor(id);
    const next = clock?.next ?? 0;
    if (clock) cadence = 'Every ' + clock.minutes + ' min' + (cadence ? ' · ' + cadence : '');
    list.push({ id, name, cadence, unit, run, next, group });
  }
  add('shop','Set statuses in Zoho by subject words','All years · up to 50 per status · Shop JUNK ' + enrichmentYear + ' · up to 10','tagged', async () => {
    const all = allShop; allShop = false;
    await runEnrichment('shop', true, all);
  }, 'shared');
  add('community','Tag emails with their community by account number or name','All years · up to 50','tagged', () => runEnrichment('community', true), 'shared');
  add('shared','Download new Zoho shared mail','Includes read status','mailboxes', () => syncShared(true), 'shared');
  add('labels','Refresh Zoho tags and assignees','During shared mail sync','labeled', () => syncShared(true), 'shared');
  add('invoice','Invoice · Parse invoice number, balance and due date','Invoice · Z-Invoice','parsed', null);
  add('insurance','Insurance · Identify coverage and insured property','Insurance · Z-Insurance','parsed', null);
  add('leads','Leads · Extract prospect contact details','Shared Leads','parsed', null);
  add('purchases','Shop & Invoice · Extract vendor receipt totals, POs and addresses',enrichmentYear + ', Parsing Logic bills from its chosen year · up to 12','checked', () => runEnrichment('purchases', true, false, retryOnly.get('purchases')), 'shared');
  add('unverifiedReceipts','Recheck all UNVERIFIED Shop receipts','All years · includes previous attempts','processed', parseUnverifiedShop, 'shared');
  add('history','Reconcile stored mail with Zoho history','Shared mailboxes','rows', () => runHistory(true), 'shared');
  add('live','Download new regular inbox mail','Open folder · Run now checks inboxes','', async () => {
    let added = 0;
    await updateStateDetached(async s => { added = (await syncLive(s, { force: true })).added; });
    if (added && !queue.includes('rules')) await runRules();
  }, 'mail');
  add('github','Sync Parsing Logic, Statuses, Email views and Dashboard with GitHub','Also on every save','', () => syncRules());
  add('full','Refresh every connected regular mail view','On demand · all connected views','views', async () => {
    const state = await readState();
    const ids = state.pipelines.filter(p => hasAccount(state,p)).map(p => p.id);
    if (!ids.length) throw new Error('No connected views');
    if (!startFullSync(ids)) throw new Error('Already running');
    await fullSyncCompletion();
  }, 'mail');
  add('rules','Apply inbox rules to new mail','On new mail · may move mail to Trash','rules', runRules);
  add('calendar','Sync calendar events','Also on calendar open','accounts', calendarPass);
  add('finance','Refresh market prices and alerts','Market hours or every 12 h','updated', () => refreshPrices());
  add('asana','Acknowledge incoming Asana tasks','Scheduled & after completion','moved', autoAcknowledgeNow);
  add('digest','Focused AI: read new mail of the chosen folders','Recent mail first, then new mail hourly','emails', () => digestTick(true));
  add('triage','Classify new emails with AI','Recent inbox mail','processed', async () => { status('triage').detail = (await triagePass()).note; });
  add('docs','Extract text from pending documents',enrichmentYear + ' · up to 3 documents','checked', async () => {
    if (!(await storageStatus()).configured) throw new Error('Storage not configured');
    await extractionPass(3, enrichmentYear, retryOnly.has('docs'));
    invalidateBacklogs();
  });
  add('upload','Extract text from new uploads','On upload · retry via Documents','files', null);
  add('contacts','Refresh Google Contacts','On access after 1 h','contacts', () => contactList(true));
  add('mirror','Rebuild the search index and dashboard summaries','On storage startup','', refreshMirror);
  return list.sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id));
}

const lock = (j: { group: string }) => j.group;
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
    const clock = clockFor(job.id);
    const next = off ? 0 : job.next;
    const state = r.paused && (!position || r.active) ? 'Paused' : r.active || (current === job.id && !waiting) ? 'Running' : position ? 'Queued' : off ? 'Off' : r.error ? 'Error' : r.skip ? 'Skipped' : r.ended ? 'Finished' : next ? 'Scheduled' : 'Idle';
    const trigger = triggers[job.id] || (clock ? 'Scheduled' : '');
    return { ...job, ...r, minutes: clock?.minutes, minimum: minimumMinutes(job.id), off, position, trigger, next, log: job.id === logId ? jobLog(job.id) : undefined, state, manual: Boolean(run), blocked: blocked || off,
      error: r.error.replace(/https?:\/\/\S+|(?:bearer|token|password)[ :=]+\S+/gi,'[redacted]').slice(0,240) };
  });
}
export const GET: RequestHandler = async ({locals, url}) => {
  if (!locals.user?.owner) error(403);
  const backlog = await enrichmentProgress().catch(() => null);
  const rows = snapshot(url.searchParams.get("log") || "").map(j => ({ ...j, backlog: backlog?.[j.id], year: enrichmentYear }));
  return json(rows, { headers: { 'cache-control': 'no-store' } });
};
/** The app signs in with a bearer header, which another site cannot send; a browser must come from this origin. */
const trusted = (request: Request, url: URL) => /^bearer /i.test(request.headers.get('authorization') || '') || request.headers.get('origin') === url.origin;

export const POST: RequestHandler = async ({locals, request, url}) => {
  if (!locals.user?.owner || !trusted(request, url)) error(403);
  const body = await request.json().catch(() => null);
  if (body?.frequency) {
    const { id, minutes } = body.frequency;
    if (!validMinutes(id, minutes)) error(400, 'Invalid frequency');
    await updateState(state => { (state.jobMinutes ??= {})[id] = minutes; });
    setFrequency(id, minutes);
    return json({ saved: true });
  }
  if (body?.stop) {
    for (const id of queue.splice(current ? 1 : 0)) { retryOnly.delete(id); recordJob(id, 'Removed from queue'); }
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
  if (body?.retryFailed || body?.retryMissing) {
    if (ids.size !== 1 || !(ids.has('purchases') || ids.has('docs'))) error(400, 'Unsupported retry');
    if (body.retryMissing && !ids.has('purchases')) error(400, 'Only receipts support missing details');
    for (const id of ids) retryOnly.set(id, body.retryMissing ? 'missing' : 'failed');
  }
  const selected = list.filter(j => ids.has(j.id));
  if (ids.has('shop')) allShop = body?.full === true; // the whole backlog instead of one batch

  // A full shared sync includes the label refresh.
  const has = (id: string) => ids.has(id) || queue.includes(id);
  if (has('shared')) ids.delete('labels');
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
      recordJob(id, retryOnly.has(id) ? 'Retry only · ' + retryOnly.get(id) : 'Manual run started');
      if (id === 'shared' || id === 'labels') {
        await syncShared(true, false);
        if (!queue.includes('history')) await runHistory();
      } else await job.run!();
    } catch (e) { failed(id, e); }
    finally { retryOnly.delete(id); queue.shift(); current = ''; waiting = false; }
  }
}
