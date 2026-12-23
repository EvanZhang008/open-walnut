/**
 * The watch pass: what is broken in every watch now (sources.ts), who still has to hear it
 * (ledger.ts), and telling them (tell.ts). Runs at the end of the routine sweeps, every five minutes,
 * on the primary (routines/missed-runs.ts), behind the `watch_guard` experiment.
 */
import { log } from '../../logging/index.js';
import { NOBODY_LOG_MS, noteTold, stepFaults, type FaultLedger } from './ledger.js';
import { watchSources, type WatchReads } from './sources.js';
import { liveTellDeps, tellSteps, type TellDeps } from './tell.js';
import { guardOn, readFaultLedger, serialLedger, writeFaultLedger } from './told.js';
import type { WatchFault, WatchKind } from './types.js';

export interface WatchPassDeps {
  on(): Promise<boolean>;
  reads: WatchReads;
  tellDeps(): TellDeps;
  /** Null: no record yet. */
  readLedger(): Promise<FaultLedger | null>;
  writeLedger(ledger: FaultLedger): Promise<void>;
  /** No task at all can hear it: the user's notifications (a Walnut with no org). */
  bell(fault: WatchFault): Promise<void>;
  now(): number;
}

/** One pass. Returns how many faults someone heard about. */
export function watchPass(deps: WatchPassDeps): Promise<number> {
  return serialLedger(async () => {
    if (!(await deps.on())) return 0;
    const now = deps.now();
    const sources = watchSources(deps.reads);
    const faults: WatchFault[] = [];
    const read = new Set<WatchKind>();
    let unsettled = false;
    const unread: Record<string, string> = {};
    for (const [kind, source] of Object.entries(sources) as Array<[WatchKind, (typeof sources)[WatchKind]]>) {
      try {
        const broken = await source.faults(now);
        if (!broken) { unsettled ||= !!source.toldWhereItHappens; continue; }
        faults.push(...broken);
        read.add(kind);
      } catch (err) {
        unsettled ||= !!source.toldWhereItHappens;
        unread[kind] = err instanceof Error ? err.message : String(err);
      }
    }
    if (Object.keys(unread).length) log.cron.warn('watch guard: some watches could not be looked at', { unread });
    const kept = await deps.readLedger();
    // The first record takes what is broken then as told where it happened: it waits until all of those kinds can be judged.
    if (!kept && unsettled) return 0;
    const ledger = kept ?? {};
    const before = JSON.stringify(kept);
    const steps = stepFaults(ledger, faults, read, sources, now, !kept);
    let heard = 0;
    // Written before and after anyone is told: a fault seen is dated even when the telling is cut short.
    if (JSON.stringify(ledger) !== before) await deps.writeLedger(ledger);
    if (!steps.length) return 0;
    for (const { step, told } of await tellSteps(steps, deps.tellDeps(), now)) {
      const { fault, to } = step;
      if (told) {
        noteTold(ledger, { to, key: fault.key, kind: fault.kind, sinceMs: fault.sinceMs }, told, now);
        heard++;
        log.cron.warn('watch guard: a broken watch was told', {
          fault: fault.key, kind: fault.kind, since: new Date(fault.sinceMs).toISOString(), step: to, told: told.to, toldTask: told.taskId,
        });
        continue;
      }
      const row = ledger[fault.key]!;
      if (row.nobodyLogMs !== undefined && now - row.nobodyLogMs < NOBODY_LOG_MS) continue;
      row.nobodyLogMs = now;
      log.cron.warn('watch guard: nobody could be told of a broken watch, tried again at the next pass', { fault: fault.key, kind: fault.kind });
      if (!(await deps.reads.mainTaskId())) await deps.bell(fault);
    }
    await deps.writeLedger(ledger);
    return heard;
  });
}

export async function runWatchPassNow(): Promise<number> {
  const { isFollower } = await import('../server-role.js');
  if (isFollower()) return 0;
  const { liveWatchReads } = await import('./live-reads.js');
  return watchPass({
    on: () => guardOn.on(),
    reads: liveWatchReads(),
    tellDeps: liveTellDeps,
    readLedger: readFaultLedger,
    writeLedger: writeFaultLedger,
    async bell(fault) {
      const { addNotification } = await import('../notifications/store.js');
      await addNotification({ kind: 'cron', severity: 'warning', title: 'A watch is not working', body: `${fault.problem} Next: ${fault.next}`, dedupKey: `watch-guard:${fault.key}` });
    },
    now: () => Date.now(),
  });
}
