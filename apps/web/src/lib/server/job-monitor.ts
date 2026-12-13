// In-process, like the workers. One record per job, even for parallel mailbox passes.
type Run = { paused?: boolean; timer?: number; batch?: number; active: number; started: number; ended: number; detail: string; error: string; done: number; total: number; junk: number; skip: string };
declare global { var __aadosRuns: Map<string, Run> | undefined; }
export const since = Date.now();
const runs = globalThis.__aadosRuns ??= new Map<string, Run>();
const empty = (): Run => ({ paused: false, active: 0, started: 0, ended: 0, detail: '', error: '', done: 0, total: 0, junk: 0, skip: '' });
export function status(id: string) {
  if (!runs.has(id)) runs.set(id, empty());
  return runs.get(id)!;
}
declare global { var __aadosJobLogs: Map<string, string[]> | undefined; }
const logs = globalThis.__aadosJobLogs ??= new Map<string, string[]>();
export const jobLog = (id: string) => logs.get(id) ?? [];
const cleanMessage = (message: string) => message.replace(/https?:\/\/\S+|(?:bearer|token|password|api[_-]?key|secret)["' :=]+[^,\s]+|[\w.+-]+@[\w.-]+/gi, '[redacted]').replace(/[\r\n]+/g, ' ');
export function recordJob(id: string, message: string) {
  const lines = jobLog(id);
  const clean = cleanMessage(message);
  lines.push(new Date().toISOString() + '  ' + clean.slice(0, 500));
  if (lines.length > 100) lines.shift();
  logs.set(id, lines);
}
export function failed(id: string, e: unknown) {
  const previous = status(id).error;
  status(id).error = cleanMessage(e instanceof Error ? e.message : String(e)).slice(0, 240);
  if (previous !== status(id).error) recordJob(id, "Error · " + status(id).error);
}
export async function track<T>(id: string, work: (run: Run) => Promise<T>): Promise<T> {
  const run = status(id);
  // Consecutive and parallel mailboxes in one shared pass contribute to the same counters.
  const parent = ['labels', 'purchases'].includes(id) ? status('shared') : undefined;
  const batch = parent?.active ? parent.started : 0;
  if (!run.active && (!batch || batch !== run.batch)) Object.assign(run, empty(), { started: Date.now(), batch });
  run.ended = 0;
  if (!run.active) recordJob(id, 'Started');
  run.active++;
  try { return await work(run); }
  catch (e) { failed(id, e); throw e; }
  finally {
    if (!--run.active) {
      run.ended = Date.now();
      const result = run.paused ? 'Paused' : run.error ? 'Failed · ' + run.error : run.skip ? 'Skipped · ' + run.skip : 'Finished';
      const counts = run.total || run.done || id === 'shop' ? ' · ' + run.done + (run.total ? '/' + run.total : '') + (id === 'shop' ? ' tagged · ' + run.junk + ' JUNK' : ' processed') : '';
      recordJob(id, result + counts + (run.detail ? ' · ' + run.detail : '') + ' · ' + (run.ended - run.started) + ' ms');
    }
  }
}
export function skip(id: string, reason: string) {
  const run = status(id);
  if (run.active) return;
  // A repeated reason is logged once, so idle checks don't push real runs out of the log.
  if (run.skip !== reason) recordJob(id, 'Skipped · ' + reason);
  run.skip = reason;
}
