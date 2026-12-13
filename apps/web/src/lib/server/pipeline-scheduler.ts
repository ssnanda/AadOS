import { failed, status, skip } from './job-monitor.ts';
import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { ensureInboxPipelines, updateState, updateStateDetached } from './aados-store';
import { syncCalendars } from './calendar-sync';
import { syncJob } from './sync-job';
import { hasDatabase } from './aados-store';
import { financeTick } from './finance/refresh';
import { autoAcknowledgeNow } from './asana';
import { digestTick } from './ai/weekly-digest-service';

import { registerClock, timerInfo } from './job-clock';
declare global { var __aadosSyncRunning: boolean | undefined; }

// Tunables (env): interval in minutes, max fraction of available CPU, min free-memory fraction.
const num = (value: string | undefined, fallback: number) => { const n = Number(value); return Number.isFinite(n) && n > 0 ? n : fallback; };
const INTERVAL_MS = num(process.env.AADOS_SYNC_INTERVAL_MIN, 15) * 60 * 1000;
const MAX_CPU_FRACTION = num(process.env.AADOS_SYNC_MAX_LOAD, 0.8);
const MIN_FREE_MEMORY = num(process.env.AADOS_SYNC_MIN_FREE_MEM, 0.1);

// Linux loadavg includes unrelated workloads on the node. Measure CPU time
// against the web container's quota, including its PDF and OCR child processes.
type CpuSample = { at: number; micros: number };
const samples: CpuSample[] = [];
let containerCores = 0;
let sampling = false;

async function startCpuSampling() {
  if (sampling || process.platform !== 'linux') return;
  sampling = true;
  try {
    const [quota, period] = (await readFile('/sys/fs/cgroup/cpu.max', 'utf8')).trim().split(/\s+/).map(Number);
    const cores = quota / period;
    if (!Number.isFinite(cores) || cores <= 0) return;
    containerCores = cores;
  } catch { return; } // No finite cgroup v2 quota: retain the host check.

  async function sample() {
    try {
      const stat = await readFile('/sys/fs/cgroup/cpu.stat', 'utf8');
      const micros = Number(/^usage_usec\s+(\d+)/m.exec(stat)?.[1]);
      if (!Number.isFinite(micros)) return;
      samples.push({ at: performance.now(), micros });
      if (samples.length > 7) samples.shift();
    } catch { samples.length = 0; }
  }
  await sample();
  setInterval(sample, 5000).unref();
}

export function busyReason(): string {
  const first = samples[0], last = samples[samples.length - 1];
  if (first && last && last.at > first.at && performance.now() - last.at < 15000) {
    const used = (last.micros - first.micros) / ((last.at - first.at) * 1000 * containerCores);
    if (used > MAX_CPU_FRACTION) return `CPU usage ${Math.round(used * 100)}% of ${containerCores} cores`;
  } else {
    const cpus = os.availableParallelism?.() || os.cpus().length || 1;
    const load = os.loadavg()[0] / cpus;
    if (load > MAX_CPU_FRACTION) return `CPU load ${load.toFixed(2)} per core`;
  }
  return memoryPressureReason();
}

export function memoryPressureReason(): string {
  // Inside a container prefer the cgroup limit over host memory.
  const limit = process.constrainedMemory?.() || 0;
  if (limit > 0 && limit < os.totalmem()) {
    const used = process.memoryUsage().rss / limit;
    if (used > 1 - MIN_FREE_MEMORY) return `memory ${(used * 100).toFixed(0)}% of container limit`;
  } else if (os.freemem() / os.totalmem() < MIN_FREE_MEMORY) return `free memory ${(os.freemem() / os.totalmem() * 100).toFixed(0)}%`;
  return '';
}

// Mail is no longer synced here: open folders sync themselves (see /sync/live), so a background walk of
// every view only competes with the page. This pass keeps calendars current.
export async function calendarPass() {
  await updateState((state) => { ensureInboxPipelines(state); });
  await updateStateDetached(async (state) => { await syncCalendars(state); });
}
async function pass() {
  if (globalThis.__aadosSyncRunning || syncJob().running) {
    for (const id of ['calendar','finance','asana','digest']) skip(id, 'Sync busy');
    return;
  }
  const busy = busyReason();
  if (busy) { for (const id of ['calendar','finance','asana','digest']) skip(id, busy); console.log(`[aados] scheduled sync skipped: ${busy}`); return; }
  globalThis.__aadosSyncRunning = true;
  try {
    if (!status('calendar').active) await calendarPass();
    // Finance: prices every pass during market hours, otherwise twice a day; snapshots + alerts follow each refresh.
    if (hasDatabase()) await financeTick().catch((e) => console.warn('[aados] finance refresh failed:', e instanceof Error ? e.message : e));
    // Asana: acknowledge new Incoming tasks even when the Asana page isn't open.
    await autoAcknowledgeNow().catch((e) => console.warn('[aados] asana auto-acknowledge failed:', e instanceof Error ? e.message : e));
    // Weekly review views: read new mail with the AI (only when AI + email bodies are allowed).
    // Not awaited: a run can take minutes; runDigest() guards against overlapping runs per view.
    void digestTick().catch((e) => console.warn('[aados] weekly review failed:', e instanceof Error ? e.message : e));
  } finally { globalThis.__aadosSyncRunning = false; }
}

export function startPipelineScheduler() {
  void startCpuSampling();
  registerClock('calendar', INTERVAL_MS / 60000, pass);
}
export const calendarTimer = () => timerInfo('calendar');
