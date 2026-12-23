/**
 * The record of who heard about each broken watch (ledger.ts), on disk. A leaf: the places that tell
 * a fault where it happens write here, and the pass that reads it (run.ts) imports them.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, writeJsonFile } from '../../utils/fs.js';
import { experimentCache } from '../experimental-cache.js';
import { noteTold, type FaultLedger } from './ledger.js';
import type { WatchKind, WatchTold } from './types.js';

export const guardOn = experimentCache('watch_guard');

export const watchFaultsPath = (home = WALNUT_HOME): string => path.join(home, 'routine-state', 'watch-faults.json');

/** Every read and write of the record goes through here, one at a time. */
let chain: Promise<unknown> = Promise.resolve();
export function serialLedger<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

/**
 * The place a fault happened told someone (trigger-health.ts, missed-runs.ts, check-stalls.ts,
 * host-away.ts), or could not: only the first is written, so the guard tells the other itself.
 */
export async function noteWatchTold(kind: WatchKind, jobId: string, sinceMs: number, told: { to: 'owner' | 'lead' | null; taskId?: string }): Promise<void> {
  if (!told.to || !told.taskId) return;
  const row: WatchTold = { to: told.to, taskId: told.taskId, atMs: Date.now() };
  try {
    if (!(await guardOn.on())) return;
    await serialLedger(async () => {
      // With no record yet the first pass makes it, and takes this notice as given before it.
      const ledger = await readFaultLedger();
      if (!ledger) return;
      noteTold(ledger, { to: 'owner', key: `${kind}:${jobId}`, kind, sinceMs }, row, row.atMs);
      await writeFaultLedger(ledger);
    });
  } catch (err) {
    log.cron.warn('watch guard: who heard was not written', { kind, jobId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Null: no record yet. One that cannot be read now throws; a broken one starts over, each open fault told once more. */
export async function readFaultLedger(): Promise<FaultLedger | null> {
  try {
    const raw = await readJsonFile<FaultLedger | null>(watchFaultsPath(), null, { readErrors: 'throw' });
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) throw err;
    log.cron.warn('watch guard: its record is broken and starts over', { error: err instanceof Error ? err.message : String(err) });
    return {};
  }
}

export const writeFaultLedger = (ledger: FaultLedger): Promise<void> => writeJsonFile(watchFaultsPath(), ledger);
