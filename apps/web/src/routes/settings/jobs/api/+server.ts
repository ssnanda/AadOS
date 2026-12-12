import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from '@sveltejs/kit';
import { status, failed, since, recordJob, jobLog } from '$lib/server/job-monitor';
import { hasDatabase, hasAccount, readState, refreshMirror, updateStateDetached } from '$lib/server/aados-store';
import { calendarPass, calendarTimer } from '$lib/server/pipeline-scheduler';
import { runHistory, sharedTimer, syncShared } from '$lib/server/shared-sync';
import { startFullSync, syncJob } from '$lib/server/sync-job';
import { syncLive } from '$lib/server/pipeline-sync';
import { runRules } from '$lib/server/mail-rules';
import { contactList } from '$lib/server/contacts';
import { refreshPrices } from '$lib/server/finance/refresh';
import { autoAcknowledgeNow } from '$lib/server/asana';
import { digestTick } from '$lib/server/ai/weekly-digest-service';
import { triagePass } from '$lib/server/ai/email-service';
import { extractionPass, storageStatus } from '$lib/server/documents/service';

const queued = new Set<string>();
function jobs() {
  const calendar = calendarTimer(), shared = sharedTimer();
  const timer = (minutes: number) => ({ from: status(minutes === 3 ? 'triage' : 'docs').timer || since, every: minutes * 60000 });
  const list: { id: string; name: string; cadence: string; unit: string; run: (() => Promise<unknown> | void) | null; next: number; group: string }[] = [];
  function add(id: string, name: string, cadence: string, unit: string, run: (() => Promise<unknown> | void) | null, clock?: typeof calendar, group = id) {
    const now = Date.now();
    const next = clock === shared && shared.from && now < shared.from + 20000 ? shared.from + 20000 : clock?.from ? clock.from + (Math.floor((now - clock.from) / clock.every) + 1) * clock.every : 0;
    list.push({ id, name, cadence, unit, run, next, group });
  }
  add('shop','Tag Shop emails in Zoho','After label refresh · batch of 12','tagged', () => syncShared('shop'), shared,'shared');
  add('shared','Sync Zoho shared mailboxes','Every 5 min','mailboxes', () => syncShared(true), shared,'shared');
  add('labels','Sync Zoho tags and assignees','New mail or 30 min · runs shared sync','labeled', () => syncShared(true), shared,'shared');
  add('purchases','Extract receipt and invoice details','Shop & invoice sync · batch of 12','parsed', () => syncShared('purchases'), shared,'shared');
  add('history','Reconcile shared mailbox history','Daily · resumes on sync','rows', () => runHistory(true), shared,'shared');
  add('live','Check inboxes for new mail','Open folder · Run now checks inboxes','', async () => {
    let added = 0;
    await updateStateDetached(async s => { added = (await syncLive(s, { force: true })).added; });
    if (added) runRules();
  }, undefined,'mail');
  add('full','Sync all connected mail views','On demand · all connected views','views', async () => {
    const state = await readState();
    const ids = state.pipelines.filter(p => hasAccount(state,p)).map(p => p.id);
    if (!ids.length) throw new Error('No connected views');
    if (!startFullSync(ids)) throw new Error('Already running');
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
  return list;
}

function snapshot(logId = "") {
  const full = syncJob(), list = jobs();
  return list.map(({ run, ...job }) => {
    const r = { ...status(job.id) };
    if (job.id === 'full') Object.assign(r, { started: Date.parse(full.startedAt) || 0, ended: Date.parse(full.finishedAt) || 0,
      active: Number(full.running), done: full.done, total: full.total, detail: full.current + ' · ' + full.scanned + ' scanned · ' + full.added + ' added',
      error: full.error || r.error, skip: full.stopped ? 'Stopped' : '' });
    if (job.id === 'full' && !r.started) r.detail = '';
    const blocked = list.some(j => j.group === job.group && (queued.has(j.id) || status(j.id).active)) || (job.group === 'mail' && full.running);
    const off = !hasDatabase() && (job.group === 'shared' || ['finance','docs','triage','mirror'].includes(job.id));
    const state = r.active || queued.has(job.id) ? 'Running' : off ? 'Off' : r.error ? 'Error' : r.skip ? 'Skipped' : r.ended ? 'Finished' : 'Waiting';
    return { ...job, ...r, log: job.id === logId ? jobLog(job.id) : undefined, state, manual: Boolean(run), blocked: blocked || off,
      error: r.error.replace(/https?:\/\/\S+|(?:bearer|token|password)[ :=]+\S+/gi,'[redacted]').slice(0,240) };
  });
}
export const GET: RequestHandler = ({locals, url}) => {
  if (!locals.user?.owner) error(403);
  return json(snapshot(url.searchParams.get("log") || ""), { headers: { 'cache-control': 'no-store' } });
};
export const POST: RequestHandler = async ({locals, request, url}) => {
  if (!locals.user?.owner || request.headers.get('origin') !== url.origin) error(403);
  const id = (await request.json().catch(() => null))?.id;
  const job = jobs().find(j => j.id === id);
  if (!job?.run) error(400, 'Unknown job');
  if (snapshot().find(j => j.id === id)?.blocked) error(409, 'Worker busy or disabled');
  recordJob(id, 'Run now requested');
  queued.add(id);
  status(id).error = ''; status(id).skip = '';
  void Promise.resolve().then(job.run).catch(e => failed(id,e)).finally(() => queued.delete(id));
  return json({ accepted: true }, {status: 202});
};
