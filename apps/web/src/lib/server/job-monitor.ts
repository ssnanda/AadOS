// In-process, like the workers. One record per job, even for parallel mailbox passes.
type Run = { timer?: number; batch?: number; active: number; started: number; ended: number; detail: string; error: string; done: number; total: number; junk: number; skip: string };
declare global { var __aadosRuns: Map<string, Run> | undefined; }
export const since = Date.now();
const runs = globalThis.__aadosRuns ??= new Map<string, Run>();
const empty = (): Run => ({ active: 0, started: 0, ended: 0, detail: '', error: '', done: 0, total: 0, junk: 0, skip: '' });
export function status(id: string) {
  if (!runs.has(id)) runs.set(id, empty());
  return runs.get(id)!;
}
export function failed(id: string, e: unknown) {
  status(id).error = (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+|(?:bearer|token|password)[ :=]+\S+/gi, '[redacted]').slice(0, 240);
}
export async function track<T>(id: string, work: (run: Run) => Promise<T>): Promise<T> {
  const run = status(id);
  // Consecutive and parallel mailboxes in one shared pass contribute to the same counters.
  const parent = ['shop', 'labels', 'purchases'].includes(id) ? status('shared') : undefined;
  const batch = parent?.active ? parent.started : 0;
  if (!run.active && (!batch || batch !== run.batch)) Object.assign(run, empty(), { started: Date.now(), batch });
  run.ended = 0;
  run.active++;
  try { return await work(run); }
  catch (e) { failed(id, e); throw e; }
  finally { if (!--run.active) run.ended = Date.now(); }
}
export function skip(id: string, reason: string) {
  if (!status(id).active) status(id).skip = reason;
}
