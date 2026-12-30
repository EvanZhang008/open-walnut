/**
 * One way to wait for a session's turn to end before acting on it: an engine switch or a
 * move, a team stop with `when: 'turn_end'`, the stop of a session that completed its own
 * task, the close of a lead after its handover (lifecycle-waits.ts lists them).
 *
 * Each of them used to listen for the session's status leaving `running` and nothing else
 * (2026-11-03: a task's move to the Mac stayed pending 1 h 50 min, because the turn that
 * asked for it had started a test run in the background, the session read `running` all
 * along, and only a status event could start the move). So a wait here always ends:
 *  - a status change of the session looks at once (after a short settle: a background
 *    command's follow-up turn starts about 0.1 s after the turn ends), and a poll every
 *    TURN_END_POLL_MS looks again, so a missed event costs one poll;
 *  - what holds it is read each time (turnHold): a queued message, a turn the model runs,
 *    or only work the finished turn left running (a detached command, an armed wakeup);
 *  - each wait names its limits: background work holds it `backgroundGraceMs` from when it
 *    was first seen holding it, anything else at most `maxMs` from the ask; then the wait's
 *    own `act` runs with the verdict (run over the background work, or the deadline's
 *    result: run anyway, or fail with a reason), never pending for good.
 * In memory; a wait whose ask is on disk is watched again at startup by its owner, with
 * the ask's own time, so a restart keeps its deadline.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import type { SessionRecord } from '../types.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { inFlightSettled, trackInFlight } from '../../utils/in-flight.js';
import { armKept, keepRunning, keptWork } from '../../lib/kept-work.js';

export const TURN_END_POLL_MS = 30_000;

// One import each, shared: two looks importing a module for the first time at once must not
// get two answers (bun's test runner has handed one of them a hang).
let trackerMod: Promise<typeof import('../session-tracker.js')> | null = null;
let queueMod: Promise<typeof import('../session-queue-store.js')> | null = null;
let runnerMod: Promise<typeof import('../../providers/claude-code-session.js')> | null = null;
const tracker = () => (trackerMod ??= import('../session-tracker.js'));
const queueStore = () => (queueMod ??= import('../session-queue-store.js'));
const runner = () => (runnerMod ??= import('../../providers/claude-code-session.js'));
export const TURN_END_SETTLE_MS = 3_000;
const QUEUE_POLL_MS = 5_000;

/**
 * What holds a wait back now; `free` lets it act. Only a reader that asks for detail (a move) is told
 * `person`, a turn that waits for a person's answer and so never ends by itself (else it reads `turn`),
 * and `wakeup`, a finished turn with nothing running but an armed wakeup (else it reads `background`).
 */
export type TurnHold = 'free' | 'queue' | 'turn' | 'background' | 'person' | 'wakeup';
/** `run-over-turn`: act although a turn or a queued message still holds it, which the act then stops or takes along. */
export type TurnEndVerdict = 'wait' | 'run' | 'run-over-background' | 'run-over-turn' | 'expire';

export interface TurnEndLimits {
  /** How long work the finished turn left running may hold the wait. */
  backgroundGraceMs: number;
  /** How long anything may hold it, from the ask. */
  maxMs: number;
  /** A wait that carries over what it stops (a move): a turn that waits for a person holds it this long, an armed
   *  wakeup not at all, and at `maxMs` it runs over the turn instead of failing. Unset: none of these. */
  personGraceMs?: number;
}

/** What a wait does now, from what holds it and for how long. */
export function turnEndVerdict(input: { hold: TurnHold; askedAt: number; backgroundSince?: number; personSince?: number; now: number; limits: TurnEndLimits }): TurnEndVerdict {
  const { hold, askedAt, now, limits } = input;
  if (hold === 'free' || hold === 'wakeup') return 'run';
  const overdue = !(now - askedAt < limits.maxMs); // an unreadable time counts as overdue
  if (hold === 'background') {
    const since = input.backgroundSince ?? now;
    return overdue || now - since >= limits.backgroundGraceMs ? 'run-over-background' : 'wait';
  }
  if (limits.personGraceMs === undefined) return overdue ? 'expire' : 'wait';
  if (hold === 'person' && now - (input.personSince ?? now) >= limits.personGraceMs) return 'run-over-turn';
  return overdue ? 'run-over-turn' : 'wait';
}

/**
 * What holds a session: `queue` counts only when the wait asks for it (a message about to start a turn).
 * `owner`: the session's daemon is asked whenever the record says no turn runs, or says one runs
 * and the daemon has no live CLI of it (replaced-session.ts: a record can say `stopped` over a CLI
 * that is mid-turn). A switch or a move asks so; no answer keeps the record's word.
 * `detail`: tell `person` and `wakeup` apart (TurnHold).
 */
export async function turnHold(
  rec: Pick<SessionRecord, 'claudeSessionId' | 'process_status'> & Partial<Pick<SessionRecord, 'host' | 'engine'>>,
  opts: { queue: boolean; owner?: boolean; detail?: boolean },
): Promise<TurnHold> {
  // A session a retrier works on is mid-work even between turns (sessions/turn-run.ts midWork): the
  // context recovery compacts and resends after "Prompt is too long" (2026-11-06), the safeguard
  // switch moves a refused session to another model. Its last turn answered nothing.
  const { turnMidWork } = await import('./turn-run.js');
  if (await turnMidWork(rec)) return 'turn';
  if (opts.queue) {
    const { getStore } = await queueStore();
    const rows = (await getStore().catch(() => null))?.queues[rec.claudeSessionId] ?? [];
    if (rows.some((r) => r.status === 'pending' || r.status === 'processing')) return 'queue';
  }
  let nothingOfItsOwn = false;
  if (opts.owner) {
    const { ownerView } = await import('./replaced-session.js');
    const view = await ownerView(rec);
    if (view && !view.alive) return 'free';
    if (opts.detail && view?.asks) return 'person';
    if (opts.detail && view?.hold !== 'turn' && (view?.wakeupOnly || view?.hold === 'idle')) {
      // Its host's snapshot knows no agent team; only the runner does.
      // One it does not hold yet (after a restart) is attached first; still not seen, it may have a team: unknown is never none.
      const { liveNow } = await import('./left-running.js');
      const team = await runner().then(async ({ sessionRunner: r }) => {
        if (!r.seesOutlivingWorkOf(rec.claudeSessionId)) await liveNow(rec, { attach: true });
        return !r.seesOutlivingWorkOf(rec.claudeSessionId) || r.outlivingWorkOf(rec.claudeSessionId).includes('team');
      }).catch(() => true);
      if (view.wakeupOnly && !team) return 'wakeup';
      nothingOfItsOwn = !team;
    }
    if (view && rec.process_status !== 'running') return view.hold === 'idle' ? 'free' : view.hold;
  }
  if (rec.process_status !== 'running') return 'free';
  try {
    const { sessionRunner } = await runner();
    if (opts.detail && sessionRunner.findAcpSession(rec.claudeSessionId)?.hasPendingPermission) return 'person';
    // Background work counts only once the model's turn is over: a turn that started a
    // background command and keeps working is still a turn.
    if (sessionRunner.isInTurn(rec.claudeSessionId) !== false) return 'turn';
    if (!sessionRunner.hasWorkOutlivingTurn(rec.claudeSessionId)) return 'turn';
    // Its Walnut subagents run in sessions of their own and go on without it: they hold no move.
    return opts.detail && nothingOfItsOwn ? 'free' : 'background';
  } catch {
    return 'turn';
  }
}

export interface TurnEndWaitSpec<T> {
  /** The bus subscriber's name and the log's word for it. */
  name: string;
  limits: TurnEndLimits;
  /** Whether a queued message holds it as a turn does. */
  queue: boolean;
  /** Ask the session's daemon too, never the record alone (turnHold `owner`). */
  owner?: boolean;
  settleMs?: number;
  /** The first look without an event: at once by default. A wait whose turn is still to start
   *  (a notice just queued) looks first after this long, so an idle moment before that turn
   *  is never read as its end. */
  firstLookMs?: number;
  /** Still wanted? Its ask time when so (and limits of its own), null to drop the wait. Read before every look. */
  asked(sessionId: string, data: T): Promise<{ askedAt: number; limits?: TurnEndLimits } | null>;
  /** Extra reasons to hold (a notice not read yet): read after turnHold says free. */
  holdsToo?(sessionId: string, data: T): Promise<boolean>;
  /** The wait is over: act on the verdict. Errors are logged; the wait is gone either way. */
  act(sessionId: string, data: T, verdict: Exclude<TurnEndVerdict, 'wait'>, hold: TurnHold): Promise<void>;
}

interface Entry<T> {
  data: T;
  backgroundSince?: number;
  personSince?: number;
  /** Cancels the look due next; unset while none is. */
  cancelLook?: () => void;
  /** Ends the promise `settled()` holds for a look due within a settle (set with `cancelLook`). */
  release?: () => void;
  checking?: boolean;
  /** A status change came while a look was reading: that look's answer is older than it. */
  changedDuringLook?: boolean;
}

/** The looks of every wait, due and running (src/lib/kept-work.ts): none outlives the test that set it off. */
const lookWork = keptWork('turnEndLooks');

/** Every waiter made, by name: the ratchet reads it (lifecycle-waits.ts). */
export const TURN_END_WAITERS = new Map<string, TurnEndLimits>();

export class TurnEndWait<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private subscribed = false;

  private pollMs = TURN_END_POLL_MS;

  constructor(private readonly spec: TurnEndWaitSpec<T>) {
    TURN_END_WAITERS.set(spec.name, spec.limits);
  }

  /** Tests: shorter limits and poll (no argument restores them). */
  setClockForTest(clock?: { limits: TurnEndLimits; pollMs: number }): void {
    this.limitsOverride = clock?.limits;
    this.pollMs = clock?.pollMs ?? TURN_END_POLL_MS;
  }
  private limitsOverride?: TurnEndLimits;

  /** Wait for `sessionId`'s turn to end (a new wait for the same session replaces the old one). */
  watch(sessionId: string, data: T): void {
    const prev = this.entries.get(sessionId);
    if (prev) this.disarm(prev);
    this.entries.set(sessionId, { data });
    this.trackKept(this.subscribe().then(() => this.look(sessionId, this.spec.firstLookMs ?? 0)).catch((err: unknown) => log.session.warn(`${this.spec.name}: watching the turn failed`, {
      sessionId, error: err instanceof Error ? err.message : String(err),
    })));
  }

  /** Looks under way and looks due within a settle: what `settled()` waits for. */
  private readonly work = new Set<Promise<unknown>>();
  private track(run: Promise<unknown>): void {
    trackInFlight(this.work, run);
  }
  /** A look reads the task and session stores: a test's end waits it out before they go. */
  private trackKept<R>(run: Promise<R>): Promise<R> {
    this.track(run);
    return keepRunning(lookWork, run);
  }

  /** Tests only: every look started or due within a settle has ended (a wait still held by its turn stays; its poll is not waited for). */
  async settled(): Promise<void> {
    await inFlightSettled(this.work);
  }

  private disarm(e: Entry<T>): void {
    const cancel = e.cancelLook;
    e.cancelLook = undefined;
    cancel?.();
    e.release?.();
    e.release = undefined;
  }

  has(sessionId: string): boolean { return this.entries.has(sessionId); }
  get(sessionId: string): T | undefined { return this.entries.get(sessionId)?.data; }
  keys(): string[] { return [...this.entries.keys()]; }
  values(): Array<[string, T]> { return [...this.entries].map(([sid, e]) => [sid, e.data]); }

  cancel(sessionId: string): boolean {
    const e = this.entries.get(sessionId);
    if (!e) return false;
    this.disarm(e);
    this.entries.delete(sessionId);
    return true;
  }

  clear(): void {
    for (const sid of this.keys()) this.cancel(sid);
  }

  private async subscribe(): Promise<void> {
    if (this.subscribed) return;
    this.subscribed = true;
    bus.subscribe(this.spec.name, (event) => {
      const data = event.data as { sessionId?: string; process_status?: string } | undefined;
      const sid = data?.sessionId;
      if (!sid || !this.entries.has(sid) || !data?.process_status || data.process_status === 'running') return;
      const e = this.entries.get(sid)!;
      // A look reading now read the record before this change, and its 'wait' would replace a
      // timer set here with the poll (30 s late): it looks again after the settle when it is done.
      if (e.checking) { e.changedDuringLook = true; return; }
      this.schedule(sid, e, this.spec.settleMs ?? TURN_END_SETTLE_MS, true);
    }, { global: true, interest: [EventNames.SESSION_STATUS_CHANGED] });
  }

  /** `settled`: the look comes a settle after the session was seen free, so a free reading may act. */
  private schedule(sessionId: string, e: Entry<T>, ms: number, settled = false): void {
    this.disarm(e);
    // A look due within a settle is part of the work a test waits on (settled()); a poll is not.
    if (ms <= (this.spec.settleMs ?? TURN_END_SETTLE_MS)) this.track(new Promise<void>((r) => { e.release = r }));
    e.cancelLook = armKept(lookWork, ms, async () => {
      e.cancelLook = undefined;
      const release = e.release;
      e.release = undefined;
      const look = homeWritesStopped() ? undefined : this.trackKept(this.look(sessionId, 0, settled));
      release?.();
      await look;
    }, () => {
      // Its own disarm did this already; a test's end did not. Only the look goes: the wait stays, and
      // the session's next status change looks again, so tests that follow one wait through several
      // steps still find it (org-v1.test.ts, a handover asked in one test and withdrawn in the next).
      e.cancelLook = undefined;
      e.release?.();
      e.release = undefined;
    });
  }

  /** Look (after `delayMs`) and act, or keep waiting. Never throws. */
  private async look(sessionId: string, delayMs: number, settled = false): Promise<void> {
    const e = this.entries.get(sessionId);
    if (!e) return;
    if (delayMs) { this.schedule(sessionId, e, delayMs); return; }
    if (e.checking) { if (settled) e.changedDuringLook = true; return; }
    e.checking = true;
    e.changedDuringLook = false;
    try {
      const asked = await this.spec.asked(sessionId, e.data);
      if (!asked) { this.drop(sessionId, e); return; }
      const { getSessionByClaudeId } = await tracker();
      const rec = await getSessionByClaudeId(sessionId).catch(() => null);
      const limits = this.limitsOverride ?? asked.limits ?? this.spec.limits;
      const detail = limits.personGraceMs !== undefined;
      let hold: TurnHold = rec ? await turnHold(rec, { queue: this.spec.queue, ...(this.spec.owner ? { owner: true } : {}), ...(detail ? { detail } : {}) }) : 'free';
      if (hold === 'free' && this.spec.holdsToo && await this.spec.holdsToo(sessionId, e.data)) hold = 'queue';
      const now = Date.now();
      if (hold === 'background') e.backgroundSince ??= now; else e.backgroundSince = undefined;
      if (hold === 'person') e.personSince ??= now; else e.personSince = undefined;
      const verdict = turnEndVerdict({ hold, askedAt: asked.askedAt, backgroundSince: e.backgroundSince, personSince: e.personSince, now, limits });
      // Cancelled or replaced while this look read: the newer wait decides.
      if (this.entries.get(sessionId) !== e) return;
      // A queued message turns into a turn within seconds: look again sooner.
      if (verdict === 'wait') { this.schedule(sessionId, e, hold === 'queue' ? Math.min(QUEUE_POLL_MS, this.pollMs) : this.pollMs); return; }
      // Free on a poll: a background command's follow-up turn may start a moment later, so
      // look once more after the settle before acting.
      if (verdict === 'run' && !settled) { this.schedule(sessionId, e, this.spec.settleMs ?? TURN_END_SETTLE_MS, true); return; }
      this.drop(sessionId, e);
      if (verdict !== 'run') {
        log.session.warn(`${this.spec.name}: the wait for the turn's end ran out`, {
          sessionId, verdict, hold, waitedMs: now - asked.askedAt,
        });
      }
      await this.spec.act(sessionId, e.data, verdict, hold);
    } catch (err) {
      log.session.warn(`${this.spec.name}: acting at the turn's end failed`, { sessionId, error: err instanceof Error ? err.message : String(err) });
      // A look that failed before it acted looks again; one that acted is over.
      if (this.entries.get(sessionId) === e) this.schedule(sessionId, e, this.pollMs);
    } finally {
      e.checking = false;
      // Still waiting, and the session changed while this look read: look again after the settle.
      if (e.changedDuringLook && this.entries.get(sessionId) === e) {
        e.changedDuringLook = false;
        this.schedule(sessionId, e, this.spec.settleMs ?? TURN_END_SETTLE_MS, true);
      }
    }
  }

  private drop(sessionId: string, e: Entry<T>): void {
    this.disarm(e);
    if (this.entries.get(sessionId) === e) this.entries.delete(sessionId);
  }
}
