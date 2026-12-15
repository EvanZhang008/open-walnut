/**
 * The traced phases (boot steps, heavy renders, merges) that bracket themselves with
 * startPhase()/endPhase() or tracePhase(): a block report (main-thread-tracer.ts) and a budget's
 * over-budget line (frame-cause.ts) name the ones running during it and the ones that ended in it.
 * No imports, so any reader can take it without pulling the tracer in.
 */

const RECENT_PHASE_BUFFER = 8;

interface ActivePhase { name: string; startedAt: number }
interface EndedPhase { name: string; startedAt: number; endedAt: number }

const active: ActivePhase[] = [];
const recentlyEnded: EndedPhase[] = [];

/** Mark the beginning of a traced phase (boot step, heavy render, parse). */
export function startPhase(name: string): void {
  active.push({ name, startedAt: performance.now() });
}

/** Mark the end of a traced phase. Name must match the startPhase call. */
export function endPhase(name: string): void {
  const idx = active.findIndex((p) => p.name === name);
  if (idx < 0) return;
  const [phase] = active.splice(idx, 1);
  recentlyEnded.push({ name: phase.name, startedAt: phase.startedAt, endedAt: performance.now() });
  if (recentlyEnded.length > RECENT_PHASE_BUFFER) recentlyEnded.shift();
}

/** Bracket a synchronous step. The phase shows up in block attribution. */
export function tracePhase<T>(name: string, fn: () => T): T {
  startPhase(name);
  try {
    return fn();
  } finally {
    endPhase(name);
  }
}

/** Bracket an async step (the phase stays active across awaits). */
export async function tracePhaseAsync<T>(name: string, fn: () => Promise<T>): Promise<T> {
  startPhase(name);
  try {
    return await fn();
  } finally {
    endPhase(name);
  }
}

/** The traced phases still running, and the ones that ended since `blockStart`. */
export function describePhases(blockStart: number): { active: string[]; recent: string[] } {
  const activeNames = active.map(
    (p) => `${p.name}(+${Math.round(performance.now() - p.startedAt)}ms)`,
  );
  // A phase that ENDED during/after the block window very likely contains the
  // blocking work (sync work ends before our late wakeup runs).
  const recent = recentlyEnded
    .filter((p) => p.endedAt >= blockStart)
    .map((p) => `${p.name}(${Math.round(p.endedAt - p.startedAt)}ms)`);
  return { active: activeNames, recent };
}
