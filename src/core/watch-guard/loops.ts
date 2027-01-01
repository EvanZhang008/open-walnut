/**
 * The heartbeat of every clock that tells someone something later: a sweep for missed runs, the
 * health monitor's minute, the re-check of an ask. One that hangs, dies or throws every time goes
 * quiet, and quiet reads as "nothing to tell": a health monitor stuck inside one tick raises no alarm
 * about itself.
 *
 * A loop joins with one line where it starts and one around its pass:
 *
 *   beat = watchLoop('held-notices', SWEEP_MS)
 *   timer = setInterval(() => beat.tick(() => sweepHeldNotices()), SWEEP_MS)
 *   ...on stop: beat.stop()
 *
 * A pass that catches its own errors says each one with `loopFailed(id, err)`.
 *
 * A clock that something else may also run, and that sets its timer anew after each run, beats inside
 * the run (`beat.pass` in its check), never in the timer: when other triggers run the check more often
 * than its period, the timer they keep moving never rings, and a check that works reads as stopped.
 *
 * `loopFaults` says which are down. Walnut Health reads it every minute (the `watch.loop_down`
 * alarm, one per loop); the health monitor's own is read by the watch pass (sources.ts), so each of
 * the two is watched by the other. A new clock in the server either joins here or is listed with the
 * reason it tells nobody anything: tests/core/watch-guard/watch-loops-guard.test.ts.
 *
 * A leaf module: any clock may import it.
 */
import { sleptBetween } from '../../lib/sleep-ledger.js';
import { log } from '../../logging/index.js';

/** Every loop that joins, and what goes unsaid while it is down. */
export const WATCH_LOOPS = {
  'health-monitor': 'Walnut Health: no alarm is judged',
  'health-custom-metrics': 'the user\'s own health metrics are not read',
  'routine-sweeps': 'missed runs, stalled triggers, hosts out of reach and watches that stopped are not told',
  'status-reconcile': 'task_watch asks nothing, and a missed status is not asked again',
  'needs-recheck': 'open asks and letters of the user are not checked again',
  'thread-recheck': 'overdue threads are not brought back',
  'real-use': 'real-use watches are not judged and their notes are not sent',
  'held-notices': 'notes held for a session are not delivered or given up',
  'delivery-retry': 'messages and trigger fires that failed to deliver are not tried again',
  'undelivered-tell': 'senders are not told that a message did not arrive',
  'lead-waits': 'leads are not woken for work that waits on them',
  'report-clock': 'scheduled reports are not sent',
  'reflection': 'the nightly record of the org is not made',
  'machine-stop': 'a machine whose sessions all fail is not told',
  'status-check': 'tasks parked on nothing are not told',
  'host-down': 'a host that stays down does not ring',
  'held-asks': 'approvals held for the user are not brought up',
  'cold-hold': 'notes held for a sleeping session are not delivered',
  'queue-after-turn': 'messages held for the end of a turn are not delivered',
  'subtask-notices': 'leads do not hear that their subtasks finished',
  'start-queue': 'queued task starts do not run',
  'resume-pace': 'messages held for an overloaded machine are not delivered',
  'user-asks': 'an ask of the user left unanswered is not brought back',
  'thread-follow': 'threads do not follow the work they wait on',
  'health-errors': 'errors that keep happening are not counted',
  'topic-mail': 'people outside Walnut do not get a topic\'s messages by mail',
  'battery': 'the user is not told that this machine\'s battery runs out',
  'private-holds': 'work tasks held back by mistake stay out of their project\'s service',
  'ssh-login-expiry': 'the user is not told that the SSH sign-in for remote hosts runs out',
} as const;

/** Walnut Health's gauge of it, one per loop (health-monitor/engine.ts). */
export const LOOP_DOWN_METRIC = 'watch.loop_down';

export type WatchLoopId = keyof typeof WATCH_LOOPS;

/** A loop's pass that runs longer than this, or than three of its periods, hangs (`hungMs` for one that asks models). */
export const LOOP_HUNG_MIN_MS = 15 * 60_000;
/** Passes that threw in a row before the loop counts as failing. */
export const LOOP_FAILS = 3;

interface Beat {
  /** Awake time after which a pass hangs, or a loop with no new pass has stopped. */
  limitMs: number;
  /** When it joined, or its last pass began. */
  lastMs: number;
  /** The passes running now, by when each began. */
  running: Set<{ at: number }>;
  fails: number;
  failingSinceMs?: number;
  error?: string;
}

const beats = new Map<WatchLoopId, Beat>();

export interface WatchLoop {
  /** Run one pass. What it throws is counted and thrown on. */
  pass<T>(fn: () => T | Promise<T>): Promise<T>;
  /** One pass from a timer: nothing is thrown on, only counted. */
  tick(fn: () => unknown): void;
  /** Stopped on purpose (the server stops, a switch): not watched any more. */
  stop(): void;
}

function noteFail(beat: Beat, err: unknown, now: number): void {
  beat.fails++;
  beat.failingSinceMs ??= now;
  beat.error = (err instanceof Error ? err.message : String(err)).slice(0, 300);
}

/** A pass that caught its own error says it here; nothing when the loop is not running. */
export function loopFailed(id: WatchLoopId, err: unknown, now = Date.now()): void {
  const beat = beats.get(id);
  if (beat) noteFail(beat, err, now);
}

export function watchLoop(id: WatchLoopId, everyMs: number, opts: { hungMs?: number; now?: () => number } = {}): WatchLoop {
  const now = opts.now ?? Date.now;
  const beat: Beat = { limitMs: Math.max(LOOP_HUNG_MIN_MS, 3 * everyMs, opts.hungMs ?? 0), lastMs: now(), running: new Set(), fails: 0 };
  beats.set(id, beat);
  const pass: WatchLoop['pass'] = async (fn) => {
    const run = { at: now() };
    beat.lastMs = run.at;
    beat.running.add(run);
    const failsBefore = beat.fails;
    try {
      const out = await fn();
      // A pass beside one that still runs only saw that it is busy: it proves nothing.
      if (beat.fails === failsBefore && beat.running.size === 1) { beat.fails = 0; beat.failingSinceMs = undefined; beat.error = undefined; }
      return out;
    } catch (err) {
      noteFail(beat, err, now());
      throw err;
    } finally {
      beat.running.delete(run);
    }
  };
  return {
    pass,
    tick(fn) { void pass(fn).catch((err) => log.obs.warn('a watch loop\'s pass failed', { loop: id, error: err instanceof Error ? err.message : String(err) })); },
    stop() { if (beats.get(id) === beat) beats.delete(id); },
  };
}

export interface LoopFault {
  id: WatchLoopId;
  kind: 'hung' | 'stopped' | 'failing';
  sinceMs: number;
  words: string;
}

/** The loops that are down at `now`, time this machine slept left out. */
export function loopFaults(now = Date.now(), slept: (from: number, to: number) => number = sleptBetween): LoopFault[] {
  const out: LoopFault[] = [];
  const awake = (from: number): number => now - from - slept(from, now);
  const at = (ms: number): string => new Date(ms).toISOString();
  for (const [id, b] of beats) {
    const limit = b.limitMs;
    const oldest = Math.min(...[...b.running].map((r) => r.at));
    if (Number.isFinite(oldest) && awake(oldest) > limit) {
      out.push({ id, kind: 'hung', sinceMs: oldest, words: `one pass has been running since ${at(oldest)}` });
    } else if (awake(b.lastMs) > limit) {
      out.push({ id, kind: 'stopped', sinceMs: b.lastMs, words: `no pass has begun since ${at(b.lastMs)}` });
    } else if (b.fails >= LOOP_FAILS && b.failingSinceMs !== undefined && awake(b.failingSinceMs) > LOOP_HUNG_MIN_MS) {
      out.push({ id, kind: 'failing', sinceMs: b.failingSinceMs, words: `its last ${b.fails} passes failed since ${at(b.failingSinceMs)}: ${b.error ?? 'unknown error'}` });
    }
  }
  return out;
}

/** The loops that joined (the Health gauge reads 0 for each one that is well). */
export function joinedLoops(): WatchLoopId[] { return [...beats.keys()]; }

/** Tests. */
export function resetWatchLoopsForTest(): void { beats.clear(); }
