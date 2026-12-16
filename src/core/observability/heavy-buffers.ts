/**
 * At most one job that holds a whole walnut file's bytes in memory at a time, process-wide: the gz
 * of a file beside the running build (host-file.ts gzInMemory) and a Walnut server update's delta plan
 * (walnut-file-delta.ts), each some hundreds of MB of buffers while it runs.
 *
 * 2026-12-16, after a wake on the Mac: three hosts on the same old build reconnected within 15 s,
 * waited on one gz, were let go within 11 ms of each other, and each planned the same delta at the
 * same time (659 blocks, 244 changed, the same 1295 pieces three times, about 0.65 GB of buffers
 * each). The footprint went 4.6 to 10 GB in 30 s, and the memory burst lines named nothing of it.
 * The plans are now shared (delta-plan-share.ts); this gate keeps different jobs (another target's
 * gz, a delta from another old build) from stacking, and the burst line names what runs and waits.
 *
 * A job never starts another heavy job and awaits it: the second would wait on the first for ever.
 */
import { log } from '../../logging/index.js';
import { registerBurstContext } from './memory-ledger.js';

export interface HeavyBufferJob {
  /** What the job is, e.g. `delta plan linux-x64`. */
  readonly name: string;
  /** Bytes it holds now (its input, then what it built): the job updates it as it goes. */
  bytes: number;
  /** When it was asked for (Date.now). */
  readonly askedAt: number;
  /** When it started running, null while it waits. */
  startedAt: number | null;
}

const MB = 1024 * 1024;
/**
 * A job running longer than this lets the next one start (it keeps running, and is logged once): a
 * stuck job must not hold every other host's update. Today's jobs take seconds (a gz 1.7 to 24 s).
 */
export const HEAVY_JOB_MAX_RUN_MS = 120_000;
const jobs: HeavyBufferJob[] = [];
let tail: Promise<void> = Promise.resolve();
let runningNow = 0;
let mostAtOnce = 0;

/** Run `fn` once no other heavy job runs; jobs run in the order they were asked for. */
export async function withHeavyBuffers<T>(name: string, bytes: number, fn: (job: HeavyBufferJob) => Promise<T>, maxRunMs = HEAVY_JOB_MAX_RUN_MS): Promise<T> {
  const job: HeavyBufferJob = { name, bytes, askedAt: Date.now(), startedAt: null };
  jobs.push(job);
  const before = tail;
  let release!: () => void;
  tail = new Promise<void>((resolve) => { release = resolve; });
  try {
    await before;
    job.startedAt = Date.now();
    runningNow++;
    mostAtOnce = Math.max(mostAtOnce, runningNow);
    const overrun = setTimeout(() => {
      log.obs.warn('heavy buffer job ran past its limit; the next one starts beside it', { name, ms: Date.now() - (job.startedAt ?? job.askedAt), mb: Math.round(job.bytes / MB) });
      release();
    }, maxRunMs);
    (overrun as { unref?: () => void }).unref?.();
    try {
      return await fn(job);
    } finally {
      clearTimeout(overrun);
      runningNow--;
    }
  } finally {
    const at = jobs.indexOf(job);
    if (at >= 0) jobs.splice(at, 1);
    release();
  }
}

/** The jobs running and waiting now, for the memory burst line. */
export function heavyBufferJobsNow(now = Date.now()): { running: unknown[]; waiting: unknown[] } {
  const row = (j: HeavyBufferJob) => ({ name: j.name, mb: Math.round(j.bytes / MB), ms: now - (j.startedAt ?? j.askedAt) });
  return { running: jobs.filter((j) => j.startedAt !== null).map(row), waiting: jobs.filter((j) => j.startedAt === null).map(row) };
}

/** Tests only: the most jobs that ever ran at once since the last reset (1 while the gate holds). */
export function _heavyBuffersMostAtOnceForTesting(reset = false): number {
  const most = mostAtOnce;
  if (reset) mostAtOnce = runningNow;
  return most;
}

registerBurstContext('heavyBuffers', () => heavyBufferJobsNow());
