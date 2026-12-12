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
 *
 * After a server restart (the server attaches again to the CLI the session daemon kept alive) both
 * halves are known again: the call the turn waits on, from the tail the attach folds
 * (session-reconcile.ts openCalls, read on to the attach's cursor by person-line-adopt.ts), and a
 * person line written before this server saw the process name its lines, once the CLI names it
 * `queued` (lineBehindTurn, lineQueued). One rule says what a stream line does to the open calls
 * (observeCallLine), for the live stream and for the attach's fold alike. Only a line this server
 * wrote itself is ever counted, so a server that does not deliver into the process asks nothing.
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
/** Ids of returned calls kept so a line read again, or an attach's late fold, never opens one again. */
const MAX_CLOSED = 256;
/** Person lines kept until the CLI says it holds them (lineBehindTurn): a CLI that never says lets them go. */
const MAX_PENDING = 32;

/** Is this tool_use one `background_tasks` can move, and is it running in the foreground? */
export function movableForegroundCall(name: string | undefined, input: unknown): boolean {
  if (!name || !MOVABLE_TOOLS.has(name)) return false;
  const bg = (input as { run_in_background?: unknown } | null | undefined)?.run_in_background;
  return bg !== true && bg !== 'true';
}

/** A main-lane foreground call open in a stream: what a fold of the stream hands the live wait.
 *  `startedAt`: the epoch ms its tool_use line carries (the CLI stamps each line), when it does. */
export interface OpenCall { id: string; tool: string; msgId?: string; startedAt?: number }

/** What a stream line can do to the main lane's open calls (observeCallLine). */
export interface CallSink {
  open(call: OpenCall): void;
  close(id: string): void;
  /** Main-lane message `msgId` is being written: every call of another message returned
   *  (the model writes its next message only once each result of the last one is back). */
  closeOthers(msgId: string): void;
  /** A turn ended (a result), or a query or process began (an init, the daemon's spawn line). */
  clear(): void;
}

/** A line that may open, close or clear calls, by its text alone: only these need parsing. */
export function mayTouchCalls(line: string): boolean {
  return /"(?:tool_use|tool_result|result|init|walnut_process)"/.test(line);
}

/** One stream line's effect on the main lane's open foreground calls. Every rule errs toward
 *  forgetting a call: a call forgotten is only not moved, a call kept too long could be asked about. */
export function observeCallLine(line: unknown, sink: CallSink): void {
  if (!line || typeof line !== 'object') return;
  const l = line as {
    type?: unknown; subtype?: unknown; parent_tool_use_id?: unknown; timestamp?: unknown; message?: { id?: unknown; content?: unknown };
  };
  if (l.type === 'result' || (l.type === 'system' && (l.subtype === 'init' || l.subtype === 'walnut_process'))) {
    sink.clear();
    return;
  }
  if (l.parent_tool_use_id) return;
  const content = l.message?.content;
  if (!Array.isArray(content)) return;
  if (l.type === 'assistant') {
    const msgId = typeof l.message?.id === 'string' && l.message.id ? l.message.id : undefined;
    const stamped = typeof l.timestamp === 'string' ? Date.parse(l.timestamp) : NaN;
    const startedAt = Number.isFinite(stamped) && stamped > 0 ? stamped : undefined;
    if (msgId) sink.closeOthers(msgId);
    for (const b of content as Array<{ type?: unknown; id?: unknown; name?: unknown; input?: unknown } | null>) {
      if (b?.type !== 'tool_use' || typeof b.id !== 'string' || !b.id || typeof b.name !== 'string') continue;
      if (!movableForegroundCall(b.name, b.input)) continue;
      sink.open({ id: b.id, tool: b.name, ...(msgId ? { msgId } : {}), ...(startedAt !== undefined ? { startedAt } : {}) });
    }
  } else if (l.type === 'user') {
    for (const b of content as Array<{ type?: unknown; tool_use_id?: unknown } | null>) {
      if (b?.type === 'tool_result' && typeof b.tool_use_id === 'string') sink.close(b.tool_use_id);
    }
  }
}

/** The calls still open after the lines folded (the attach's fold of the stream's tail). */
export class OpenCallFold implements CallSink {
  private calls = new Map<string, OpenCall>();
  constructor(from: readonly OpenCall[] = []) { for (const c of from) this.calls.set(c.id, c); }
  open(call: OpenCall): void { if (!this.calls.has(call.id)) this.calls.set(call.id, call); }
  close(id: string): void { this.calls.delete(id); }
  closeOthers(msgId: string): void {
    for (const [id, c] of this.calls) if (c.msgId && c.msgId !== msgId) this.calls.delete(id);
  }
  clear(): void { this.calls.clear(); }
  observe(line: unknown): void { observeCallLine(line, this); }
  list(): OpenCall[] { return [...this.calls.values()]; }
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
  /** Person lines written behind the turn, by uuid: since when they wait, and whether the CLI's own
   *  `queued` word is all that holds them (`own`: a line the line registry does not hold). */
  private lines = new Map<string, { at: number; own: boolean }>();
  /** Person lines written behind the turn into a CLI not yet seen naming its lines, with their
   *  write time: counted once the CLI names one `queued` (lineQueued). */
  private pending = new Map<string, number>();
  /** Open main-lane calls the CLI could move, by tool_use id. */
  private calls = new Map<string, { tool: string; at: number; msgId?: string }>();
  /** Calls that returned: never opened again. */
  private closed = new Set<string>();
  /** The main-lane message the CLI wrote last in this turn: an adopted call of an older one returned. */
  private lastMsgId: string | undefined;
  /** Turns seen (turnReset): an adoption read against an older turn is dropped. */
  private turnSeq = 0;
  /** Calls asked about, with how often: moved, refused or failed is final; not started yet is asked again. */
  private asks = new Map<string, number>();
  /** Calls done with: moved, refused, failed, asked MAX_ASKS times, or due while the switch was off. */
  private asked = new Set<string>();
  private timer: unknown;
  private checking = false;
  /** The check the timer started last (for checkEnded). */
  private lastCheck: Promise<void> = Promise.resolve();
  private readonly sink: CallSink = {
    open: (c) => this.openCall(c.id, c.tool, c.msgId, c.startedAt),
    close: (id) => this.toolClosed(id),
    closeOthers: (msgId) => {
      this.lastMsgId = msgId;
      let changed = false;
      for (const [id, c] of this.calls) {
        if (!c.msgId || c.msgId === msgId) continue;
        this.noteClosed(id);
        this.calls.delete(id);
        changed = true;
      }
      if (changed) this.schedule();
    },
    clear: () => this.turnReset(),
  };

  constructor(private readonly deps: PersonLineWaitDeps) {}

  /** A person's line went into the running CLI's queue. */
  lineWritten(uuid: string): void {
    this.pending.delete(uuid);
    if (!this.lines.has(uuid)) this.lines.set(uuid, { at: this.deps.now(), own: false });
    this.schedule();
  }

  /** A person's line went behind the turn into a CLI this server has not yet seen name its lines
   *  (a restarted server before the process's next frame, a process before its init). */
  lineBehindTurn(uuid: string): void {
    if (this.lines.has(uuid) || this.pending.has(uuid)) return;
    this.pending.set(uuid, this.deps.now());
    if (this.pending.size > MAX_PENDING) this.pending.delete(this.pending.keys().next().value!);
  }

  /** The CLI holds the line in its queue (its `queued` word, live or as the daemon recorded it). A
   *  line kept by lineBehindTurn counts from its write; `since` (the daemon's own write time of a line
   *  written before a restart) moves a counted line's start back, never past now. */
  lineQueued(uuid: string, since?: number): void {
    const now = this.deps.now();
    const back = typeof since === 'number' && Number.isFinite(since) && since > 0 ? Math.min(since, now) : undefined;
    const written = this.pending.get(uuid);
    if (written !== undefined) {
      this.pending.delete(uuid);
      this.lines.set(uuid, { at: back !== undefined ? Math.min(written, back) : written, own: !this.deps.lineAwaited(uuid) });
      this.schedule();
      return;
    }
    const line = this.lines.get(uuid);
    if (line && back !== undefined && back < line.at) { line.at = back; this.schedule(); }
  }

  /** The CLI named the line (started, completed or cancelled): it no longer waits. */
  lineSettled(uuid: string): void {
    this.pending.delete(uuid);
    if (this.lines.delete(uuid)) this.schedule();
  }

  /** One line of the live stream (each line but one replayed at or below the consumed watermark). */
  observe(line: unknown): void {
    observeCallLine(line, this.sink);
  }

  /** A main-lane tool call began. */
  toolOpened(id: string | undefined, name: string | undefined, input: unknown, msgId?: string): void {
    if (!id || !movableForegroundCall(name, input)) return;
    this.openCall(id, name!, msgId);
  }

  /** A main-lane tool call returned (by itself, or as moved). */
  toolClosed(id: string | undefined): void {
    if (!id) return;
    this.noteClosed(id);
    if (this.calls.delete(id)) this.schedule();
  }

  /** This turn, for an adoption that reads the stream first (adopt). */
  get turn(): number { return this.turnSeq; }

  /**
   * Calls an attach found open in the stream, read against `turn` (taken before the attach's live
   * lines could arrive): known again, from the time their line carries (now without one), unless a
   * live line meanwhile began another turn, returned the call, or wrote a newer main-lane message.
   * Returns the ids taken.
   */
  adopt(calls: readonly OpenCall[], turn: number): string[] {
    if (turn !== this.turnSeq) return [];
    const taken: string[] = [];
    for (const c of calls) {
      if (!c.id || this.calls.has(c.id) || this.closed.has(c.id) || !MOVABLE_TOOLS.has(c.tool)) continue;
      if (this.lastMsgId && c.msgId && c.msgId !== this.lastMsgId) continue;
      this.calls.set(c.id, { tool: c.tool, at: this.startOf(c.startedAt), ...(c.msgId ? { msgId: c.msgId } : {}) });
      taken.push(c.id);
    }
    if (taken.length) this.schedule();
    return taken;
  }

  /** A new turn, or the process went away: no call of the old turn is open. */
  turnReset(): void {
    this.turnSeq++;
    this.calls.clear();
    this.asks.clear();
    this.asked.clear();
    this.lastMsgId = undefined;
    this.schedule();
  }

  /** Resolves once every check a timer started has ended (a test waits on it instead of a pause). */
  async checkEnded(): Promise<void> {
    let run: Promise<void>;
    do { run = this.lastCheck; await run; } while (run !== this.lastCheck);
  }

  /** The process is gone: nothing waits in it. */
  dispose(): void {
    this.turnSeq++;
    this.lines.clear();
    this.pending.clear();
    this.calls.clear();
    this.closed.clear();
    this.asks.clear();
    this.asked.clear();
    this.lastMsgId = undefined;
    this.clear();
  }

  /** For tests and logs: what waits now. */
  snapshot(): { lines: number; calls: string[] } {
    return { lines: this.lines.size, calls: [...this.calls.keys()] };
  }

  private openCall(id: string, tool: string, msgId: string | undefined, startedAt?: number): void {
    if (this.calls.has(id) || this.closed.has(id)) return;
    this.calls.set(id, { tool, at: this.startOf(startedAt), ...(msgId ? { msgId } : {}) });
    this.schedule();
  }

  /** A call's start: the time its line carries, never later than now (another host's clock may run ahead). */
  private startOf(startedAt: number | undefined): number {
    const now = this.deps.now();
    return startedAt !== undefined ? Math.min(startedAt, now) : now;
  }

  private noteClosed(id: string): void {
    this.closed.add(id);
    if (this.closed.size > MAX_CLOSED) this.closed.delete(this.closed.values().next().value!);
  }

  private clear(): void {
    if (this.timer !== undefined) this.deps.clearTimer(this.timer);
    this.timer = undefined;
  }

  /** The oldest line still waiting, after dropping the ones that no longer wait. */
  private oldestLine(now: number): number | undefined {
    for (const [uuid, line] of this.lines) {
      if (now - line.at > LINE_FORGET_MS || (!line.own && !this.deps.lineAwaited(uuid))) this.lines.delete(uuid);
    }
    for (const [uuid, at] of this.pending) if (now - at > LINE_FORGET_MS) this.pending.delete(uuid);
    let oldest: number | undefined;
    for (const line of this.lines.values()) oldest = oldest === undefined ? line.at : Math.min(oldest, line.at);
    return oldest;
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
    this.timer = this.deps.setTimer(() => { this.timer = undefined; this.lastCheck = this.check(); }, Math.max(0, due - now));
  }

  private async check(): Promise<void> {
    const now = this.deps.now();
    const due = this.nextDue(now);
    if (due === undefined) return;
    if (due > now) { this.schedule(); return; }
    // Not running now: asked nothing and marked nothing. The next edge that can make a move due
    // (a turn's start, a call opened or adopted, a line written or named queued) arms it again.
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
