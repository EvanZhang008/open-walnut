/**
 * A person's line waiting behind a foreground tool call (experiment `person_line_backgrounds_tool`).
 *
 * A line written into a running CLI waits in its command queue until the next tool boundary
 * (the CLI attaches it to the next tool result) or the turn's end. One foreground call that runs
 * for minutes (a Bash command, a subagent the model waits for) therefore holds the person's words
 * unread for minutes: 2026-12-05, a message waited 131.7 s behind a 127 s foreground subagent, and
 * 32 of the 65 waits over 30 s in 13 days were behind one foreground Bash or Agent call.
 *
 * The CLI's own protocol has the way out: the `background_tasks` control request (the request
 * form of Ctrl+B) returns the named call at once with a "running in the background" result, the
 * turn goes on, the queued line is attached at that boundary, and the call keeps running and
 * reports through a task_notification when it ends. This class decides WHEN to ask: a person's
 * line has waited PERSON_LINE_GRACE_MS unread and a main-lane Bash or Agent call that is not
 * already in the background has run TOOL_MIN_AGE_MS. Each call is asked about once.
 *
 * What it does not touch: an agent's line (a note from another task waits as before), a call of a
 * subagent (only the main lane's call holds the line), a line of a CLI that does not report its
 * queue (no way to tell it was read), and a long model call with no tool in it (nothing to move).
 */

/** How long a person's line waits unread before its blocking call is moved. */
export const PERSON_LINE_GRACE_MS = 8_000;
/** A call younger than this may end by itself: it is left alone a moment. */
export const TOOL_MIN_AGE_MS = 3_000;
/** A line the CLI never names (lost, or its report missed) stops counting after this. */
export const LINE_FORGET_MS = 15 * 60_000;
/** A call the CLI had not started yet (it answers backgrounded false) is asked again, at most this often. */
export const MAX_ASKS = 3;
/** The main-lane tools the CLI can move to the background. */
const MOVABLE_TOOLS: ReadonlySet<string> = new Set(['Bash', 'Agent', 'Task']);

/** Is this tool_use one `background_tasks` can move, and is it running in the foreground? */
export function movableForegroundCall(name: string | undefined, input: unknown): boolean {
  if (!name || !MOVABLE_TOOLS.has(name)) return false;
  const bg = (input as { run_in_background?: unknown } | null | undefined)?.run_in_background;
  return bg !== true && bg !== 'true';
}

export interface PersonLineWaitDeps {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  /** The experiment is on (read only when a move is due). */
  enabled(): Promise<boolean>;
  /** The turn is still running in this process (a move after its end is moot). */
  turnRunning(): boolean;
  /** The line is still in the CLI's queue (line-consumption.ts isLineAwaited): one that left it by
   *  another path (read past and parked, evicted, its frame lost) stops counting. */
  lineAwaited(uuid: string): boolean;
  /** Ask the CLI to move one call; resolves to the CLI's `backgrounded`. Throws on refusal. */
  background(toolUseId: string): Promise<boolean>;
  log(level: 'info' | 'warn', msg: string, fields: Record<string, unknown>): void;
}

export class PersonLineWait {
  /** Person lines written behind the turn, by uuid: when they were written. */
  private lines = new Map<string, number>();
  /** Open main-lane calls the CLI could move, by tool_use id. */
  private calls = new Map<string, { tool: string; at: number }>();
  /** Calls asked about, with how often: moved, refused or failed is final; not started yet is asked again. */
  private asks = new Map<string, number>();
  /** Calls done with: moved, refused, failed, asked MAX_ASKS times, or due while the switch was off. */
  private asked = new Set<string>();
  private timer: unknown;
  private checking = false;

  constructor(private readonly deps: PersonLineWaitDeps) {}

  /** A person's line went into the running CLI's queue. */
  lineWritten(uuid: string): void {
    if (!this.lines.has(uuid)) this.lines.set(uuid, this.deps.now());
    this.schedule();
  }

  /** The CLI named the line (started, completed or cancelled): it no longer waits. */
  lineSettled(uuid: string): void {
    if (this.lines.delete(uuid)) this.schedule();
  }

  /** A main-lane tool call began. */
  toolOpened(id: string | undefined, name: string | undefined, input: unknown): void {
    if (!id || this.calls.has(id) || !movableForegroundCall(name, input)) return;
    this.calls.set(id, { tool: name!, at: this.deps.now() });
    this.schedule();
  }

  /** A main-lane tool call returned (by itself, or as moved). */
  toolClosed(id: string | undefined): void {
    if (id && this.calls.delete(id)) this.schedule();
  }

  /** A new turn, or the process went away: no call of the old turn is open. */
  turnReset(): void {
    this.calls.clear();
    this.asks.clear();
    this.asked.clear();
    this.schedule();
  }

  /** The process is gone: nothing waits in it. */
  dispose(): void {
    this.lines.clear();
    this.calls.clear();
    this.asks.clear();
    this.asked.clear();
    this.clear();
  }

  /** For tests and logs: what waits now. */
  snapshot(): { lines: number; calls: string[] } {
    return { lines: this.lines.size, calls: [...this.calls.keys()] };
  }

  private clear(): void {
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** The oldest line still waiting, after dropping the ones that no longer wait. */
  private oldestLine(now: number): number | undefined {
    for (const [uuid, at] of this.lines) {
      if (now - at > LINE_FORGET_MS || !this.deps.lineAwaited(uuid)) this.lines.delete(uuid);
    }
    return this.lines.size ? Math.min(...this.lines.values()) : undefined;
  }

  /** When a call may be moved for a line waiting since `oldest`: the one rule both the timer and the check read. */
  private static dueAt(call: { at: number }, oldest: number): number {
    return Math.max(oldest + PERSON_LINE_GRACE_MS, call.at + TOOL_MIN_AGE_MS);
  }

  /** When the next move can be due, or undefined when none can. */
  private nextDue(now: number): number | undefined {
    const oldest = this.oldestLine(now);
    if (oldest === undefined) return undefined;
    let due: number | undefined;
    for (const [id, call] of this.calls) {
      if (this.asked.has(id)) continue;
      const at = PersonLineWait.dueAt(call, oldest);
      due = due === undefined ? at : Math.min(due, at);
    }
    return due;
  }

  private schedule(): void {
    this.clear();
    if (this.checking) return;
    const now = this.deps.now();
    const due = this.nextDue(now);
    if (due === undefined) return;
    this.timer = this.deps.setTimer(() => { this.timer = undefined; void this.check(); }, Math.max(0, due - now));
  }

  private async check(): Promise<void> {
    const now = this.deps.now();
    const due = this.nextDue(now);
    if (due === undefined) return;
    if (due > now) { this.schedule(); return; }
    if (!this.deps.turnRunning()) return;
    const oldest = this.oldestLine(now)!;
    const moving = [...this.calls].filter(([id, c]) => !this.asked.has(id) && PersonLineWait.dueAt(c, oldest) <= now);
    // Marked before any await (the switch off included): a due call never re-arms the timer by itself.
    for (const [id] of moving) this.asked.add(id);
    this.checking = true;
    try {
      if (!await this.deps.enabled().catch(() => false)) return;
      for (const [id, call] of moving) {
        // Still open and the line still waits: either may have changed while the switch was read.
        if (!this.calls.has(id) || this.oldestLine(this.deps.now()) === undefined) continue;
        const tries = (this.asks.get(id) ?? 0) + 1;
        this.asks.set(id, tries);
        const fields = { toolUseId: id, tool: call.tool, ranMs: now - call.at, lineWaitedMs: now - oldest, tries };
        try {
          const moved = await this.deps.background(id);
          this.deps.log('info', moved ? 'moved a foreground call to the background so a waiting person line is read'
            : 'the CLI had no running foreground call to move for a waiting person line', { ...fields, moved });
          // Not started yet (a call queued behind another of its message, or held on a prompt):
          // asked again once it may run, a few times at most.
          if (!moved && tries < MAX_ASKS && this.calls.has(id)) {
            this.asked.delete(id);
            this.calls.set(id, { ...call, at: this.deps.now() });
          }
        } catch (err) {
          this.deps.log('warn', 'the CLI refused to move a foreground call for a waiting person line', {
            ...fields, error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      this.checking = false;
      this.schedule();
    }
  }
}
