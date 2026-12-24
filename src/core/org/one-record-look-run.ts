/**
 * Runs the look at what one record per message does (one-record-look.ts) over the leader's store, once: some
 * minutes after a server serves, a few milliseconds at a time with the loop free between them, so no
 * request waits on it. It writes nothing of a thread. The counts are kept in
 * `WALNUT_HOME/org/one-record-look.json`; a later start finds them there and does nothing, until RULES
 * says they were made by an older rule. GET /api/v1/org/threads-one-record reads them.
 *
 * A thread it could not read is counted by its id and the error's name: an error's message may quote a
 * word, so none is kept or logged.
 */
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { readJsonFile, updateJsonFile } from '../../utils/fs.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { isFollower } from '../server-role.js';
import { bad, lookAtNode, lookTotals, notable, type LookRow, type LookStage } from './one-record-look.js';
import { loadNumberMarks, numberMarksNow } from './thread-numbers.js';
import { listThreadNodes, readThreads } from './threads-store.js';

/** Raised when the rule changes, so the counts are made again. */
export const LOOK_RULES = 12;
const FIRST_MS = 3 * 60_000;
/** The longest it holds the loop between two steps; it then rests as long. */
const SLICE_MS = 8;

export interface LookReport {
  rules: number;
  at: string;
  /** From start to end, the time it worked in that, and the longest single step. */
  seconds: number; workSeconds: number; longestMs: number;
  /** The longest single step of the reading itself, which a later release does, and of the look's own check and counts. */
  longest: Record<LookStage, number>;
  nodes: number;
  rows: LookRow[];
  failed: Array<{ thread: string; node: string; error: string }>;
}

const reportPath = (): string => path.join(WALNUT_HOME, 'org', 'one-record-look.json');

/** The counts kept, or null. */
export const readLook = (): Promise<LookReport | null> => readJsonFile<LookReport | null>(reportPath(), null);

/** Looks at every thread an older release stored now and keeps the counts; null when the server is stopping. `look`: tests. */
export async function runLook(look: typeof lookAtNode = lookAtNode): Promise<LookReport | null> {
  const from = performance.now();
  const at = new Date().toISOString();
  const report: LookReport = { rules: LOOK_RULES, at, seconds: 0, workSeconds: 0, longestMs: 0, longest: { reading: 0, check: 0 }, nodes: 0, rows: [], failed: [] };
  let work = 0;
  let slice = 0;
  for (const node of await listThreadNodes()) {
    if (homeWritesStopped()) return null;
    await loadNumberMarks(node);
    const file = await readThreads(node);
    report.nodes++;
    const steps = look(file, numberMarksNow(node), at);
    for (let done = false, i = 0; !done;) {
      const began = performance.now();
      let stage: LookStage = 'check';
      try {
        const x = steps.next();
        done = !!x.done;
        const row: LookRow | LookStage | null = x.done ? null : x.value;
        if (typeof row === 'string') stage = row;
        else if (!x.done) { i++; if (row) report.rows.push(row); }
      }
      // The threads after it were not looked at: the node goes no further.
      catch (err) { report.failed.push({ thread: file.threads[i]?.id ?? '', node, error: err instanceof Error ? err.name : 'unknown' }); done = true; }
      const took = performance.now() - began;
      work += took;
      slice += took;
      report.longestMs = Math.max(report.longestMs, Math.round(took));
      report.longest[stage] = Math.max(report.longest[stage], Math.round(took));
      if (slice >= SLICE_MS) { await new Promise<void>((r) => setTimeout(r, slice)); slice = 0; }
    }
  }
  report.seconds = Math.round((performance.now() - from) / 100) / 10;
  report.workSeconds = Math.round(work / 100) / 10;
  if (homeWritesStopped()) return null;
  await updateJsonFile<LookReport>(reportPath(), report, () => report);
  log.task.info('org threads: looked at one record per message', { nodes: report.nodes, threads: report.rows.length, failed: report.failed.length, seconds: report.seconds, workSeconds: report.workSeconds, longestMs: report.longestMs, longest: report.longest });
  return report;
}

/** At a server's start (server.ts): the look, once, when the leader's store has none by this rule. */
export function startLook(opts: { ephemeral?: boolean; afterMs?: number; read?: typeof readLook } = {}): { stop: () => void } {
  if (opts.ephemeral) return { stop: () => {} };
  const timer = setTimeout(() => {
    void (async () => {
      if (isFollower() || homeWritesStopped() || (await (opts.read ?? readLook)())?.rules === LOOK_RULES) return;
      // What he has read depends on the experiments: never counted from a config that could not be read.
      const { getConfig, readsSwitches } = await import('../config-manager.js');
      if (!readsSwitches(await getConfig())) return;
      await runLook();
    })().catch((err: unknown) => log.task.warn('org threads: the look at one record per message did not finish', { error: err instanceof Error ? err.name : 'unknown' }));
  }, opts.afterMs ?? FIRST_MS);
  timer.unref?.();
  return { stop: () => clearTimeout(timer) };
}

/** The report as it is read: its sums, and the threads worth a look (`all`: every one). Pure. */
export function lookAnswer(r: LookReport, all = false): Record<string, unknown> & { rows: LookRow[] } {
  const { rows, ...head } = r;
  return { ...head, threads: rows.length, ready: !rows.some(bad) && !r.failed.length, totals: lookTotals(rows), notable: rows.filter(notable).length, rows: all ? rows : rows.filter(notable) };
}
