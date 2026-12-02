/**
 * What the standby runner knows of its copy, for a reader that shows it (Settings > Remote Hosts, through
 * core/leader/switch/hosts-view.ts): the batch the copy was last seen to hold, the batch under way and how far it got,
 * and the last batch that did not land, with its reason. Kept in memory by the runner as its batches go (runner.ts);
 * nothing here reads the copy or the link.
 */

/** How far a batch under way got, in bytes (a copy on another host; a folder here says nothing). */
export interface CopyProgressBytes {
  /** Bytes of new chunks staged for this batch so far, and how many of them reached the host. */
  stagedBytes: number
  sentBytes: number
  /** The batch is being applied there (its chunks are all there). */
  applying?: boolean
}

export interface CopyState {
  /** The host the copy is on (null: a folder on this machine) and its folder there. */
  host: string | null
  dir: string
  /** The batch the copy was last seen to hold (null: none yet; undefined: not read yet). */
  held?: { batch: number; takenAt: string } | null
  /** A batch under way: when it began (ms) and how far it got. */
  underWay?: { since: number } & Partial<CopyProgressBytes>
  /** The last batch that ended without landing: when (ms) and why. Cleared by the next one that lands. */
  lastFailure?: { at: number; reason: string }
  /** The copy's host stayed out of reach through the last call. */
  unreachable?: boolean
  /** When the last batch landed (ms, this server's clock), absent before one did since this server started. */
  landedAt?: number
}

/** The runner's keeper of its copy's state: told at each batch's start and end. */
export class CopyStateKeeper {
  private state: CopyState
  private since: number | null = null

  constructor(host: string | null, dir: string, private readonly progress?: () => CopyProgressBytes | null) {
    this.state = { host, dir }
  }

  started(at = Date.now()): void {
    this.since = at
  }

  /** A batch ended: `landed` with the batch the copy holds now, or not, with its reason. */
  ended(o: { landed: boolean; reason?: string; held?: { batch: number; takenAt: string } | null; unreachable?: boolean }, at = Date.now()): void {
    this.since = null
    if (o.held !== undefined) this.state.held = o.held
    this.state.unreachable = !!o.unreachable
    if (o.landed) {
      this.state.landedAt = at
      delete this.state.lastFailure
    } else if (o.reason) {
      this.state.lastFailure = { at, reason: o.reason }
    }
  }

  /** What the copy was last seen to hold, read between batches (a folder here, or the host's last answer). */
  seen(held: { batch: number; takenAt: string } | null | undefined): void {
    if (held !== undefined) this.state.held = held
  }

  read(): CopyState {
    const out: CopyState = { ...this.state, ...(this.state.held ? { held: { ...this.state.held } } : {}), ...(this.state.lastFailure ? { lastFailure: { ...this.state.lastFailure } } : {}) }
    if (this.since !== null) out.underWay = { since: this.since, ...(this.progress?.() ?? {}) }
    return out
  }
}
