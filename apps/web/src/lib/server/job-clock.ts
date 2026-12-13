import { failed } from './job-monitor.ts';

export const enrichmentYear = 2026;
type Clock = { minutes: number; next: number; timer?: ReturnType<typeof setTimeout>; active: boolean; work: () => unknown };
declare global { var __aadosJobClocks: Map<string, Clock> | undefined; }
const clocks = globalThis.__aadosJobClocks ??= new Map<string, Clock>();
export const clockFor = (id: string) => clocks.get(id);
export function timerInfo(id: string) {
  const clock = clocks.get(id);
  const every = (clock?.minutes ?? 0) * 60000;
  return { from: clock ? clock.next - every : 0, every };
}
export const minimumMinutes = (id: string) => id === 'docs' ? 2 : id === 'triage' ? 3 : 5;
export function validMinutes(id: string, n: number) {
  return clocks.has(id) && Number.isInteger(n) && n >= minimumMinutes(id) && n <= 1440;
}
function schedule(id: string, c: Clock, delay: number) {
  clearTimeout(c.timer);
  c.next = Date.now() + delay;
  c.timer = setTimeout(async () => {
    schedule(id, c, c.minutes * 60000);
    if (c.active) return;
    c.active = true;
    try { await c.work(); } catch (e) { failed(id, e); } finally { c.active = false; }
  }, delay);
  c.timer.unref?.();
}
export function registerClock(id: string, minutes: number, work: Clock['work'], firstMs?: number) {
  if (clocks.has(id)) return;
  const c = { minutes, next: 0, active: false, work };
  clocks.set(id, c);
  schedule(id, c, firstMs ?? minutes * 60000);
}
export function setFrequency(id: string, minutes: number, startup = false) {
  const c = clocks.get(id);
  if (!c || !validMinutes(id, minutes)) return;
  c.minutes = minutes;
  if (!startup || !['shared','shop','purchases'].includes(id)) schedule(id, c, minutes * 60000);
}
