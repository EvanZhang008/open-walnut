/** The words of the watch guard (ledger.ts, sources.ts, tell.ts): what a watch is and how it can be broken. */

/** A thing that tells someone later and does not do so now. */
export interface WatchFault {
  /** One fault, one key: the same key again is the same fault. */
  key: string;
  kind: WatchKind;
  /** When it broke. The same for as long as it stays broken: another moment after a gap reads as a new break (ledger.ts). */
  sinceMs: number;
  /** The task that owns the watch; none: the org's Main hears of it. */
  taskId?: string;
  /** The host it runs on: a session there can be told. */
  host?: string;
  /** The host it runs on is out of reach: a task whose session is there cannot read this. */
  awayHost?: string;
  /** What is wrong, one plain sentence that names the watch and its id. */
  problem: string;
  /** Told only once it was seen for this long (a reading that may come right by itself). */
  tellAfterMs?: number;
  /** What to do about it, a sentence or a command. */
  next: string;
}

/**
 * Every kind of watch. A new one gets an entry in sources.ts WATCH_SOURCES (typed: a kind without one
 * does not compile).
 */
export type WatchKind =
  | 'trigger-stopped' | 'trigger-unreadable' | 'trigger-machine-fault' | 'trigger-stalled' | 'host-away'
  | 'routine-missed' | 'routine-failing' | 'clock-late' | 'due-missed' | 'task-watch-unheard'
  | 'health-monitor-down' | 'health-metric-blind' | 'mail-waiting';

export interface WatchSource {
  /** The watches it looks at. */
  watches: string;
  /**
   * The owner hears of it where it happens (trigger-health.ts, missed-runs.ts, ...), and that place
   * says so (run.ts noteWatchTold). The guard tells it itself only when that place reached nobody.
   */
  toldWhereItHappens?: true;
  /** Still broken this long after its owner heard: the task above hears once. Null: never, and why. */
  upAfterMs: number | null;
  whyNeverUp?: string;
  /** Null: nothing can be said now (the server just started, this machine just woke). */
  faults(now: number): Promise<WatchFault[] | null>;
}

/** Who heard of a fault. */
export interface WatchTold {
  to: 'owner' | 'lead';
  taskId: string;
  atMs: number;
  /** Told where it happened, before the guard kept a record: `atMs` is when it broke. */
  before?: true;
}
