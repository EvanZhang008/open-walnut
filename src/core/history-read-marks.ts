/**
 * Where one history read (session-history.ts readSessionHistoryShared) spent its time before
 * its answer: the ms from the read's entry at each step it passed, and the widest gap between
 * two steps with the step that ended it, so one field of the read's line names the wait.
 * 2026-12-13: after a host's Walnut server restarted, the first reads of open chats waited 14 to
 * 73 s on the host before their window read began (a window read of 109 ms in a read of 14 s),
 * and no line said which step held them.
 *
 * Only numbers and step names: never a path or a message.
 */

let clock: () => number = () => Date.now();

/** Tests: a clock the test moves itself (null puts Date.now back). */
export function _setReadMarksClockForTesting(next: (() => number) | null): void {
  clock = next ?? (() => Date.now());
}

export class ReadMarks {
  private readonly startedAt = clock();
  private readonly steps: Array<[string, number]> = [];
  /** Reads of the same key that joined this one while it ran, and when the first joined (ms from entry). */
  private joins = 0;
  private firstJoinAt: number | undefined;
  /** The on-disk history cache entry: one was there (whether or not it matched the file), or none. */
  diskCache: 'found' | 'none' | undefined;
  /** The find over the transcripts roots, when the stat of the known paths found nothing. */
  findRoots: number | undefined;
  findDirs: number | undefined;

  /** ms since the read's entry. */
  since(): number {
    return clock() - this.startedAt;
  }

  /** `step` is done now. */
  mark(step: string): void {
    this.steps.push([step, this.since()]);
  }

  /** A read of the same key joined this one now (its wait for it ends when this read ends). */
  joined(): void {
    this.joins++;
    if (this.firstJoinAt === undefined) this.firstJoinAt = this.since();
  }

  /**
   * The fields for the read's line: `marks` (each step's ms from entry, in order), `largestGap`
   * (the step that ended the widest gap) and `largestGapMs`; `joinedReads` and `joinWaitMs` (how
   * long the first read that joined has waited so far) when any joined; the cache and find facts.
   */
  fields(): Record<string, unknown> {
    const marks: Record<string, number> = {};
    let prev = 0;
    let largestGap: string | undefined;
    let largestGapMs = -1;
    for (const [step, ms] of this.steps) {
      marks[step] = ms;
      if (ms - prev > largestGapMs) { largestGapMs = ms - prev; largestGap = step; }
      prev = ms;
    }
    return {
      marks,
      ...(largestGap !== undefined ? { largestGap, largestGapMs } : {}),
      ...(this.joins > 0 ? { joinedReads: this.joins, joinWaitMs: this.since() - this.firstJoinAt! } : {}),
      ...(this.diskCache ? { diskCache: this.diskCache } : {}),
      ...(this.findRoots !== undefined ? { findRoots: this.findRoots } : {}),
      ...(this.findDirs !== undefined ? { findDirs: this.findDirs } : {}),
    };
  }
}
