/** One made-up org and a watch pass driven by a clock of its own (run.ts with every read faked). */
import { watchPass } from '../../../src/core/watch-guard/run.js';
import type { FaultLedger } from '../../../src/core/watch-guard/ledger.js';
import type { WatchReads } from '../../../src/core/watch-guard/sources.js';
import type { TellDeps } from '../../../src/core/watch-guard/tell.js';
import type { CronJob } from '../../../src/core/cron/types.js';
import type { Task } from '../../../src/core/types.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const task = (id: string, over: Partial<Task> = {}): Task => ({ id, title: id, phase: 'IN_PROGRESS', status: 'in_progress', ...over } as Task);

export function trigger(id: string, over: Partial<Omit<CronJob, 'state'>> & { state?: Partial<CronJob['state']> } = {}): CronJob {
  return {
    id, name: `watch ${id}`, enabled: true, createdAtMs: 0, updatedAtMs: 0,
    schedule: { kind: 'every', everyMs: 5 * MIN },
    check: { host: 'devbox', command: 'check.sh' },
    executor: { type: 'session', config: { target: 'owner' } },
    // Its last check is always just now, unless a test says otherwise.
    ...over, state: { lastCheck: { atMs: Date.parse('2027-06-01T00:00:00Z'), outcome: 'quiet' }, ...over.state },
  } as unknown as CronJob;
}

export interface World {
  now: number;
  jobs: CronJob[];
  tasks: Task[];
  reads: Partial<WatchReads>;
  /** Tasks whose session cannot run; the rest are live unless named in `sleeping`. */
  dead: Set<string>;
  sleeping: Set<string>;
  /** Null: the guard never ran. */
  ledger: FaultLedger | null;
  sent: Array<{ at: string; to: string; text: string }>;
  bells: string[];
  /** Run passes every five minutes until `until`, this one included. */
  runTo(until: number): Promise<void>;
  pass(): Promise<number>;
}

/** owner → lead → main. */
export function world(start: number, over: Partial<Pick<World, 'jobs' | 'tasks' | 'reads'>> = {}): World {
  const w: World = {
    now: start, jobs: over.jobs ?? [], tasks: over.tasks ?? [task('owner'), task('lead'), task('main')], reads: over.reads ?? {},
    dead: new Set(), sleeping: new Set(), ledger: {}, sent: [], bells: [],
    async pass() {
      const reads: WatchReads = {
        jobs: async () => w.jobs, tasks: async () => w.tasks, mainTaskId: async () => (w.tasks.some((t) => t.id === 'main') ? 'main' : undefined),
        linkUp: () => true, offPods: async (jobs) => jobs,
        awayClock: { downSince: () => undefined, downIntervals: () => [], awakeBetween: (from, to) => to - from },
        settled: () => true, slept: () => 0, letters: async () => [], sameHost: async () => (a, b) => a === b,
        lateWaits: async () => [], lateReminders: async () => [], loops: () => [], blindMetrics: () => [], mail: async () => [],
        ...w.reads,
      };
      const tell: TellDeps = {
        async chain(id) {
          const open = w.tasks.filter((t) => t.phase !== 'COMPLETE');
          const owner = open.find((t) => t.id === id);
          return { ...(owner ? { owner } : {}), above: open.filter((t) => t.id !== id && (t.id === 'lead' ? id === 'owner' : t.id === 'main')) };
        },
        hears: async (t) => (w.dead.has(t.id) ? 'no' : w.sleeping.has(t.id) ? 'wakes' : 'live'),
        async deliver(to, _host, text) { w.sent.push({ at: new Date(w.now).toISOString(), to, text }); return true; },
      };
      return watchPass({
        on: async () => true, reads, tellDeps: () => tell,
        readLedger: async () => JSON.parse(JSON.stringify(w.ledger)) as FaultLedger | null,
        writeLedger: async (l) => { w.ledger = JSON.parse(JSON.stringify(l)) as FaultLedger; },
        bell: async (f) => { w.bells.push(f.key); }, now: () => w.now,
      });
    },
    async runTo(until) {
      for (; w.now <= until; w.now += 5 * MIN) await w.pass();
    },
  };
  return w;
}
