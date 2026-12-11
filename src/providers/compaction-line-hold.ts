/**
 * A line waiting in a CLI that is compacting its context (experiment `compaction_hold_note`).
 *
 * The CLI reads a line queued behind its turn at the next tool boundary or the turn's end, and
 * a compaction is one model call with no boundary in it: an auto-compaction of a large session
 * runs 1 to 3 minutes (2026-12-11: 161 s and 164 s), and every line written meanwhile waits for
 * all of it. Walnut cannot shorten that, so it says so: when a compaction starts, each row of a
 * line still in the CLI's queue is held with COMPACTION_HOLD_REASON, and each line the CLI names
 * `queued` while it runs is held the same way. The bubble shows the reason at once
 * (session:delivery-held), and a reloaded panel reads it from the queue (heldRows). The compaction's
 * end, however it ends, lets the rows go: the web drops the note at the compaction's outcome row,
 * and a read line leaves the queue as before.
 */
import { COMPACTION_HOLD_REASON } from '../core/stream/compaction-notice.js'

export interface CompactionLineHoldDeps {
  /** The experiment is on. */
  enabled(): Promise<boolean>;
  /** The queue rows of every line the CLI still holds unread (line-consumption.ts awaitedLines). */
  waitingRows(): string[];
  /** Hold these rows with this reason, and tell the panels. */
  hold(rowIds: string[], reason: string): void;
  /** These rows no longer wait on a compaction. */
  release(rowIds: string[]): void;
}

export class CompactionLineHold {
  private open = false;
  /** Rows told to wait on this compaction: each is told once, and all are let go at its end. */
  private told = new Set<string>();
  /** Bumped at every start and end: a switch read that comes back after the end says nothing. */
  private epoch = 0;

  constructor(private readonly deps: CompactionLineHoldDeps) {}

  get compacting(): boolean { return this.open; }

  /** The CLI began compacting (its first `status: compacting` of this compaction). */
  started(): void {
    if (this.open) return;
    this.open = true;
    this.epoch++;
    void this.tell();
  }

  /** The CLI named a line `queued`: while it compacts, that line waits for all of it. */
  lineQueued(): void {
    if (this.open) void this.tell();
  }

  /** The compaction ended (its boundary, a result, an error, a new process). */
  ended(): void {
    if (!this.open) return;
    this.open = false;
    this.epoch++;
    const ids = [...this.told];
    this.told.clear();
    if (ids.length > 0) this.deps.release(ids);
  }

  private async tell(): Promise<void> {
    const at = this.epoch;
    if (!await this.deps.enabled().catch(() => false)) return;
    if (!this.open || at !== this.epoch) return;
    const fresh = this.deps.waitingRows().filter((id) => !this.told.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) this.told.add(id);
    this.deps.hold(fresh, COMPACTION_HOLD_REASON);
  }
}
