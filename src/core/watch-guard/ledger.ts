/**
 * The record of broken watches: each is told once to its owner, once to the task above when it stays
 * broken, and is forgotten once it works again. Pure; run.ts reads and writes it.
 *
 * 2026-12-20 12:36Z: a trigger stopped after five failed checks. Its owner heard it in the same second,
 * ended the turn on an acknowledgement, and nobody looked again until its VP read the trigger list 64
 * hours later. "Told" was the end of it. Here told is a state the fault is in, not its end.
 */
import type { WatchFault, WatchKind, WatchTold } from './types.js';

/** A fault that is told where it happens has this long to say who heard before the guard tells it. */
export const SITE_TELLS_MS = 10 * 60_000;
/** A fault that cleared and came back within this is the same one: nobody hears it again. */
export const SAME_FAULT_MS = 24 * 60 * 60_000;
/** Nobody could be told: tried again at every pass, and the log says so once an hour. */
export const NOBODY_LOG_MS = 60 * 60_000;

export interface FaultRow {
  kind: WatchKind;
  sinceMs: number;
  /** When it broke this time, as a pass or the place it happened first saw it. */
  seenMs: number;
  owner?: WatchTold;
  up?: WatchTold;
  clearedMs?: number;
  nobodyLogMs?: number;
}

export type FaultLedger = Record<string, FaultRow>;

export interface KindRule { toldWhereItHappens?: true; upAfterMs: number | null }

export interface FaultStep {
  fault: WatchFault;
  /** `owner`: tell the owner (or, when it cannot hear, the task above). `up`: the owner heard and it is still broken. */
  to: 'owner' | 'up';
  told?: WatchTold;
}

/**
 * A fault that was not named for a while is named again. Since the same moment as before: it never
 * worked in between, only nothing could be said of it (a restart, a check that failed another way),
 * so it goes on. Since another moment: it broke anew, the time above it starts over, and who heard of
 * the last break is kept (`counts`).
 */
function reopen(row: FaultRow, sinceMs: number, now: number): void {
  if (row.clearedMs !== undefined && sinceMs !== row.sinceMs) row.seenMs = now;
  row.clearedMs = undefined;
  row.sinceMs = sinceMs;
}

/** Whether a notice still counts: it was about this break, or about one less than a day ago. */
const counts = (told: WatchTold | undefined, row: FaultRow, now: number): told is WatchTold =>
  !!told && (told.atMs >= row.seenMs || now - told.atMs < SAME_FAULT_MS);

/**
 * One pass over what is broken now. `read` are the kinds whose source answered: a source that failed
 * says nothing about its faults, so they stay as they are. `firstPass`: there was no record yet, so a
 * fault told where it happens was told before the guard was there, and the time above it counts from
 * then. Changes `ledger`; returns what to tell.
 */
export function stepFaults(
  ledger: FaultLedger, faults: readonly WatchFault[], read: ReadonlySet<WatchKind>, rules: Record<WatchKind, KindRule>, now: number, firstPass = false,
): FaultStep[] {
  const steps: FaultStep[] = [];
  const open = new Set(faults.map((f) => f.key));
  for (const [key, row] of Object.entries(ledger)) {
    if (open.has(key) || !read.has(row.kind)) continue;
    row.clearedMs ??= now;
    if (now - row.clearedMs >= SAME_FAULT_MS) delete ledger[key];
  }
  for (const fault of faults) {
    const rule = rules[fault.kind];
    const row = (ledger[fault.key] ??= {
      kind: fault.kind, sinceMs: fault.sinceMs, seenMs: now,
      ...(firstPass && rule.toldWhereItHappens && fault.taskId ? { owner: { to: 'owner' as const, taskId: fault.taskId, atMs: fault.sinceMs, before: true as const }, seenMs: fault.sinceMs } : {}),
    });
    reopen(row, fault.sinceMs, now);
    if (counts(row.up, row, now)) continue;
    if (!counts(row.owner, row, now)) {
      if (now - row.seenMs < (fault.tellAfterMs ?? 0)) continue;
      if (rule.toldWhereItHappens && now - row.seenMs < SITE_TELLS_MS) continue;
      steps.push({ fault, to: 'owner' });
    } else if (row.owner.to === 'owner' && rule.upAfterMs !== null && now - Math.max(row.owner.atMs, row.seenMs) >= rule.upAfterMs) {
      steps.push({ fault, to: 'up', told: row.owner });
    }
  }
  return steps;
}

/**
 * Someone heard a step. While a fault stays open its owner's first notice stands: the place it
 * happens may say it again (each missed run, after a restart), and the task above is due by the first.
 */
export function noteTold(ledger: FaultLedger, step: Pick<FaultStep, 'to'> & { key: string; kind: WatchKind; sinceMs: number }, told: WatchTold, now: number): void {
  const row = (ledger[step.key] ??= { kind: step.kind, sinceMs: step.sinceMs, seenMs: now });
  reopen(row, step.sinceMs, now);
  if (step.to === 'up') row.up = told;
  else if (!row.owner || row.owner.atMs < row.seenMs) row.owner = told;
}
