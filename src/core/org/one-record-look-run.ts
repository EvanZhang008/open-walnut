/**
 * Runs the look at the coming conversion (one-record-look.ts) over the leader's store, once: some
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
import { lookAtThread, looksAt, type LookRow } from './one-record-look.js';
import { loadNumberMarks, numberMarksNow } from './thread-numbers.js';
import { listThreadNodes, readThreads } from './threads-store.js';
import { sharedAnswers } from './thread-view.js';

/** Raised when the rule changes, so the counts are made again. */
export const LOOK_RULES = 3;
const FIRST_MS = 3 * 60_000;
/** The longest it holds the loop between two threads; it then rests as long. */
const SLICE_MS = 8;

export interface LookReport {
  rules: number;
  at: string;
  /** From start to end, the time it worked in that, and the longest single thread. */
  seconds: number; workSeconds: number; longestMs: number;
  nodes: number;
  rows: LookRow[];
  failed: Array<{ thread: string; node: string; error: string }>;
}

const reportPath = (): string => path.join(WALNUT_HOME, 'org', 'one-record-look.json');

/** The counts kept, or null. */
export const readLook = (): Promise<LookReport | null> => readJsonFile<LookReport | null>(reportPath(), null);

/** Looks at every thread now and keeps the counts; null when the server is stopping. `look`: tests. */
export async function runLook(look: typeof lookAtThread = lookAtThread): Promise<LookReport | null> {
  const from = performance.now();
  const at = new Date().toISOString();
  const report: LookReport = { rules: LOOK_RULES, at, seconds: 0, workSeconds: 0, longestMs: 0, nodes: 0, rows: [], failed: [] };
  let work = 0;
  let slice = 0;
  for (const node of await listThreadNodes()) {
    if (homeWritesStopped()) return null;
    await loadNumberMarks(node);
    const file = await readThreads(node);
    report.nodes++;
    const shared = sharedAnswers(file.threads);
    for (const t of file.threads.filter(looksAt)) {
      const began = performance.now();
      try { report.rows.push(look(t, { node, marks: numberMarksNow(node), at, shared })); }
      catch (err) { report.failed.push({ thread: t.id, node, error: err instanceof Error ? err.name : 'unknown' }); }
      const took = performance.now() - began;
      work += took;
      slice += took;
      report.longestMs = Math.max(report.longestMs, Math.round(took));
      if (slice >= SLICE_MS) { await new Promise<void>((r) => setTimeout(r, slice)); slice = 0; }
    }
  }
  report.seconds = Math.round((performance.now() - from) / 100) / 10;
  report.workSeconds = Math.round(work / 100) / 10;
  if (homeWritesStopped()) return null;
  await updateJsonFile<LookReport>(reportPath(), report, () => report);
  log.task.info('org threads: looked at one record per message', { nodes: report.nodes, threads: report.rows.length, failed: report.failed.length, seconds: report.seconds, workSeconds: report.workSeconds, longestMs: report.longestMs });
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
export function lookAnswer(r: LookReport, notable: (x: LookRow) => boolean, all = false): Record<string, unknown> {
  const pair = (k: 'messages' | 'unread' | 'decisions' | 'twice' | 'drawn'): [number, number] => [0, 1].map((i) => r.rows.reduce((n, x) => n + x[k][i]!, 0)) as [number, number];
  const sum = (k: 'joined' | 'joinedUnread' | 'added' | 'gone' | 'holding' | 'back' | 'again' | 'lost' | 'extra'): number => r.rows.reduce((n, x) => n + x[k], 0);
  const why: Record<string, number> = {};
  for (const x of r.rows) for (const [k, n] of Object.entries(x.why ?? {})) why[k] = (why[k] ?? 0) + n;
  const { rows, ...head } = r;
  return {
    ...head, threads: rows.length,
    totals: { messages: pair('messages'), unread: pair('unread'), gone: sum('gone'), holding: sum('holding'), back: sum('back'), decisions: pair('decisions'), twice: pair('twice'), drawn: pair('drawn'), threadsDrawn: [rows.filter((x) => x.drawn[0]).length, rows.filter((x) => x.drawn[1]).length], threadsTwice: [rows.filter((x) => x.twice[0]).length, rows.filter((x) => x.twice[1]).length], joined: sum('joined'), joinedUnread: sum('joinedUnread'), added: sum('added'), lost: sum('lost'), again: sum('again'), why: Object.fromEntries(Object.entries(why).sort((a, b) => b[1] - a[1])), extra: sum('extra') },
    notable: rows.filter(notable).length,
    stillDrawnTwice: rows.filter((x) => x.drawn[1]).map((x) => x.thread),
    rows: all ? rows : rows.filter(notable),
  };
}
