/**
 * Side-thread lifecycle owner.
 *
 * Side threads are hidden fork sessions (side-thread-fork.ts) with no task row,
 * so no existing reaper will ever act on them: the idle reapers treat them as
 * lane sessions, and a fork inherits its parent's background-task state, which
 * makes the health monitor skip it. This manager is therefore the ONLY thing
 * that retires them, and it owns four jobs:
 *
 *   1. STANDBY prewarm — one init-only fork per parent, parked on its FIFO so
 *      the user's first ask pays zero spawn latency. TTL 120s unconsumed.
 *   2. CONSUME — re-point the standby's lane at the real thread id and deliver
 *      the question through the ordinary send path.
 *   3. CAP — at most 3 threads per parent may hold a live CLI process.
 *   4. IDLE — a thread process idle >30min is terminated.
 *
 * (3) and (4) TERMINATE, they do not archive: the record survives, and the next
 * send cold-`--resume`s the CLI automatically (processNext → resolveResumeArgs).
 * Only an explicit retire (or an orphaned standby) archives the record.
 */

import { log } from '../../logging/index.js';
import { withSendSteps } from './send-steps.js';
import { awakeBetween } from '../../lib/sleep-ledger.js';
import type { SessionEffort, SessionMode, SessionOutputMode, SessionRecord } from '../types.js';
import {
  STANDBY_THREAD_ID, forkSideThreadSession, mintSideThreadId,
  parseSideLaneKey, sideThreadLaneKey,
} from './side-thread-fork.js';
import { SessionControlError } from './session-controls.js';
import { inheritedMode } from './imported-mode.js';
import { hostServiceKeyOf, judgeOfRecord, judgeOfStart } from './judge-of.js';
import { hostBindsSessions, bindSession, handOverLookup, startOnItsWay } from './session-binding.js';
import type { SideQuestion } from '../side-questions.js';
import { armKept, keepRunning, keptWork } from '../../lib/kept-work.js';

const STANDBY_TTL_MS = 120_000;
/** A standby's expiry reads its record and retires it: kept work (src/lib/kept-work.ts), so a test's end cancels one still waiting and waits out one running. */
const standbyTtlWork = keptWork('sideThreadStandbyTtl');
/** The boot sweep and each idle sweep: nobody awaits them, and they read the thread store from
 *  disk, so a test's end waits them out by their own promise (lib/kept-work.ts). */
const sweepWork = keptWork('sideThreadSweep');
const MAX_LIVE_THREADS = 3;
const IDLE_SWEEP_INTERVAL_MS = 5 * 60_000;
const THREAD_IDLE_MS = 30 * 60_000;
/** The most taken copies remembered (SideThreadManager.taken): past it only the newest stays. */
const TAKEN_MEMO_MAX = 2000;

/**
 * Could a copy of `parent` started now be taken for a question later? One this server would
 * judge: yes. One the service of its host would judge: only when that service renames a lane
 * of its own when asked (session-binding.ts). A parent whose host cannot be asked now gets none.
 */
function standbyTakeable(parent: SessionRecord): boolean {
  const hostKey = hostServiceKeyOf(parent.host);
  if (hostKey !== null) return hostBindsSessions(hostKey);
  return judgeOfRecord(parent) === 'here';
}

/** Would the service of a host run `r`, now or once its start is handed over? Then only that host can rename or stop it. */
function runsOnAHost(r: Pick<SessionRecord, 'judge' | 'host'>): boolean {
  return judgeOfRecord(r) === 'host' || judgeOfStart(r.host) === 'host';
}

/** Record-level liveness: a process the daemon may still own. */
function isLive(r: SessionRecord): boolean {
  return r.process_status === 'running' || r.process_status === 'idle';
}

/** A thread whose CLI never ran a turn cannot be cold-resumed, so terminating it
 *  would strand it. Only sessions that reached a CLI are candidates. */
function isRevivable(r: SessionRecord): boolean {
  return !!r.outputFile || r.consumedOffset !== undefined;
}

export interface SideThread {
  id: string;
  threadSessionId: string;
  title?: string;
  createdAt: string;
}

/** A question the person did not ask, as the session reads it: from the asking task, or named by its source. */
async function framedAsk(text: string, source: string, callerSid: string | undefined): Promise<string> {
  const [{ frameStartText, framingCallerOf }, { getSessionByClaudeId }] = await Promise.all([import('./send-frame.js'), import('../session-tracker.js')]);
  const caller = callerSid ? await getSessionByClaudeId(callerSid).catch(() => null) : null;
  return frameStartText(text, { source, ...(callerSid ? { callerSid } : {}), ...(caller ? { caller: await framingCallerOf(caller) } : {}) });
}

class SideThreadManager {
  /** parentSid → TTL timer for its unconsumed standby. */
  /** Each standby's expiry, by what cancels it while it waits. */
  private standbyTimers = new Map<string, { sid: string; cancel: () => void }>();
  /** parentSid → the parent's consumedOffset when its standby was forked.
   *  In-memory only: a server restart loses it, but the boot sweep archives
   *  every standby anyway, so a record can never outlive its map entry. */
  private standbyParentOffsets = new Map<string, number | undefined>();
  /** One in-flight standby/create op per parent — two concurrent asks must not
   *  both consume the same standby (they would collide on its lane rename). */
  private inFlight = new Map<string, Promise<unknown>>();
  /** Copies known to be a thread's (heldByThread). None is a standby again, whatever lane this
   *  server's copy of its row reads: a row record its host sent before the rename can arrive
   *  after it. A memo: the thread store is what says so for good. */
  private taken = new Set<string>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private started = false;

  start(): void {
    if (this.started) return;
    this.started = true;
    // Boot sweep: a standby is in-memory bookkeeping (its TTL timer died with
    // the previous process), so any standby record found at boot is an orphan.
    void keepRunning(sweepWork, this.sweepOrphanStandbys().catch((err) => log.session.warn('side thread: boot sweep failed', {
      error: err instanceof Error ? err.message : String(err),
    })));
    this.sweepTimer = setInterval(() => {
      // Reentrancy guard: a sweep awaits daemon terminates serially, so a wedged
      // host could push one tick past the interval — never stack a second sweep.
      if (this.sweeping) return;
      this.sweeping = true;
      void keepRunning(sweepWork, this.sweepIdleThreads()
        .catch((err) => log.session.warn('side thread: idle sweep failed', {
          error: err instanceof Error ? err.message : String(err),
        }))
        .finally(() => { this.sweeping = false; }));
    }, IDLE_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
    log.session.info('side-thread manager started');
  }

  stop(): void {
    this.started = false;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = null;
    for (const timer of [...this.standbyTimers.values()]) timer.cancel();
    this.standbyTimers.clear();
    this.standbyParentOffsets.clear();
    this.taken.clear();
    // NOTE: clears without draining — an op chained before stop() and one issued
    // after can overlap. Acceptable: stop() only runs at shutdown/test teardown,
    // and surviving standbys self-heal via the next start()'s boot sweep.
    this.inFlight.clear();
  }

  // ── Standby ────────────────────────────────────────────────────────────────

  /**
   * Make sure a usable standby fork exists for `parentSid`. Fire-and-forget from
   * the route: the caller never waits on a spawn.
   */
  async ensureStandby(parentSid: string): Promise<string | null> {
    return this.serialize(parentSid, async () => {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const parent = await getSessionByClaudeId(parentSid);
      if (!parent) return null;
      // No standby that could not be taken for a question (standbyState says why): the ask forks fresh.
      if (!standbyTakeable(parent)) return null;
      const existing = await this.findStandby(parentSid);
      if (existing) {
        // One still on its way to its host is kept too: nothing can stop it yet, and a second
        // copy beside it would be one more process for the same question.
        if (await this.standbyState(parentSid, existing) !== 'gone') {
          this.armStandbyTtl(parentSid, existing.claudeSessionId);
          return existing.claudeSessionId;
        }
        // Stale (the parent kept working after the fork was taken) or dead —
        // either way its transcript is not what the user would be asking about.
        // Fire-and-forget: nothing downstream needs the retire to finish.
        void this.retireSession(existing.claudeSessionId, 'side_thread_standby_stale');
      }
      const parentOffset = parent.consumedOffset;
      const { sessionId } = await forkSideThreadSession(parentSid, STANDBY_THREAD_ID);
      this.standbyParentOffsets.set(parentSid, parentOffset);
      this.armStandbyTtl(parentSid, sessionId);
      return sessionId;
    });
  }

  private async findStandby(parentSid: string): Promise<SessionRecord | null> {
    const { getSessionByLane } = await import('../session-tracker.js');
    const found = await getSessionByLane(sideThreadLaneKey(parentSid, STANDBY_THREAD_ID));
    return found && !(await this.heldByThread(parentSid, found.claudeSessionId)) ? found : null;
  }

  /**
   * Does a thread of `parentSid` hold `sid`? Then it is no standby, whatever its lane reads. A
   * copy taken on a host before that host renamed lanes kept "standby" on its rows, and one of
   * those made a task later was stopped and archived as a stale standby the next time its
   * parent's drawer opened (2026-12-25).
   */
  private async heldByThread(parentSid: string, sid: string): Promise<boolean> {
    if (this.taken.has(sid)) return true;
    try {
      const { listSideQuestions } = await import('../side-questions.js');
      if (!(await listSideQuestions(parentSid)).some((q) => q.threadSessionId === sid)) return false;
    } catch (err) {
      // Nothing is retired on a guess, and nothing is remembered from a read that failed.
      log.session.warn('side thread: the thread store could not be read, the session counts as a thread\'s for now', {
        parentSid, sessionId: sid, error: err instanceof Error ? err.message : String(err),
      });
      return true;
    }
    this.noteTaken(sid);
    return true;
  }

  private noteTaken(sid: string): void {
    this.taken.add(sid);
    if (this.taken.size > TAKEN_MEMO_MAX) this.taken = new Set([sid]);
  }

  /**
   * What a standby is for the next question.
   *
   *   'take'  its CLI is (still) parked AND the parent's TRANSCRIPT has not grown since the
   *           fork. Staleness keys off `consumedOffset` (advances only when stream events
   *           land), NOT `lastActiveAt` — the latter is stamped by every bookkeeping write
   *           (~2/min on a busy parent), which judged nearly every standby stale and turned
   *           the prewarm into pure overhead.
   *   'wait'  its start is still on its way to the host that will run it (startOnItsWay). Not
   *           this question's, and not retired either: retired now, its row was archived
   *           while the start went on, and the CLI it left parked on the host was skipped by
   *           every reaper. It is a good copy a moment from now, and its TTL retires it then.
   *   'gone'  dead, stale, or on a host that cannot rename it: to be retired.
   */
  private async standbyState(parentSid: string, standby: SessionRecord): Promise<'take' | 'wait' | 'gone'> {
    // A never-turned fork has no transcript of its own, so a dead standby is
    // unresumable — it must be replaced, never consumed.
    if (!isLive(standby)) return 'gone';
    if (startOnItsWay(standby, await handOverLookup())) return 'wait';
    // A standby is taken by renaming its lane, and on a row its host's own service judges the lane
    // is that host's field (session-row-owner.ts): a rename written here is left out, the session
    // stays "the standby", and the next prewarm retires it under the question it is answering
    // (2026-12-25: 5 of 5 on a host; the follow-up read "side thread is archived"). So that host
    // is asked to rename it (session-binding.ts), which an older one cannot: its parent gets no
    // standby (ensureStandby), and one found is not taken.
    if (judgeOfRecord(standby) === 'host' && !hostBindsSessions(standby.host)) return 'gone';
    // No offset captured (map lost, e.g. standby minted by an older code path)
    // → can't prove freshness → stale. Safe direction: worst case a fresh fork.
    if (!this.standbyParentOffsets.has(parentSid)) return 'gone';
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const parent = await getSessionByClaudeId(parentSid);
    if (!parent) return 'gone';
    // The mode is a spawn argument too: a standby forked before the parent's mode changed would
    // answer in the old one (a parent set to Default after the prewarm, its aside not asking).
    if ((standby.modeChosen === true ? standby.mode : undefined) !== inheritedMode(parent)) return 'gone';
    return parent.consumedOffset === this.standbyParentOffsets.get(parentSid) ? 'take' : 'gone';
  }

  private armStandbyTtl(parentSid: string, sessionId: string, ttlMs = STANDBY_TTL_MS): void {
    this.standbyTimers.get(parentSid)?.cancel();
    this.standbyTimers.set(parentSid, { sid: sessionId, cancel: armKept(standbyTtlWork, ttlMs, () => {
      this.standbyTimers.delete(parentSid);
      return this.retireStandby(parentSid, sessionId, 'side_thread_standby_ttl').catch(() => {});
    }, () => this.standbyTimers.delete(parentSid)) });
  }

  /**
   * Retire `sessionId` if it is still its parent's unconsumed standby.
   *
   * Through serialize + a lane re-read: `clearTimeout` cannot cancel a callback that already
   * FIRED, and a sweep runs beside the asks, so a consume landing inside this async window would
   * otherwise send the question into a session that is being terminated + archived. The rename
   * is the commit point — once a thread holds it, there is nothing here to retire.
   */
  private retireStandby(parentSid: string, sessionId: string, reason: string): Promise<void> {
    return this.serialize(parentSid, async () => {
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const record = await getSessionByClaudeId(sessionId).catch(() => null);
      if (!record || record.archived || parseSideLaneKey(record.lane)?.threadId !== STANDBY_THREAD_ID) return;
      if (await this.heldByThread(parentSid, sessionId)) return;
      if (this.standbyTimers.get(parentSid)?.sid === sessionId) this.standbyTimers.get(parentSid)!.cancel();
      this.standbyParentOffsets.delete(parentSid);
      await this.retireSession(sessionId, reason);
    });
  }

  /**
   * RETIRED (2026-09-22): the typing-triggered cache warm-up turn is gone.
   * It existed for a world where a fork's first API call paid a full prefix
   * rewrite (the launch-argv model/effort bug — see spawn-prefix.ts); with that
   * fixed a fork is born warm (measured: first call read 95K, wrote 13K), so
   * the warm-up bought sub-second prefill at the price of reading the whole
   * prefix TWICE, one extra model reply per thread (which sometimes ran tools
   * despite being told not to), and two junk lines in every thread transcript.
   * The route stays for older clients; it just no-ops now.
   */
  async warmStandby(_parentSid: string): Promise<{ warmed: boolean; reason?: string }> {
    return { warmed: false, reason: 'warmup_retired' };
  }

  // ── Threads ────────────────────────────────────────────────────────────────

  /**
   * Open a side thread on `parentSid` and ask `question` in it.
   *
   * Two delivery shapes, deliberately different: a CONSUMED standby is already
   * live on its FIFO, so the question goes through the ordinary send path
   * (streaming + optimistic bubble + incremental cache). A FRESH fork carries the
   * question as its spawn's first turn instead — a send issued right after
   * SESSION_START can lose that race and cold-`--resume` an id the CLI has never
   * seen (see personal-ai-lane.ts LaneSession.created).
   *
   * `imageContext` (attachment paths for the CLI to Read) rides the MESSAGE only.
   * The stored entry keeps the plain question, so the chip label, the injected
   * transcript and a promoted task never carry the machine preamble. The
   * output-mode wrapper is the same deal: machine text on the wire only.
   *
   * `model`/`effort`/`outputMode`/`mode` are the drawer's control row picking something
   * other than the parent's settings for a thread that does not exist yet (a live
   * thread is steered through the ordinary session controls instead). `mode` is the
   * caller's to cap before it gets here (the create route: modeChangeRefusal).
   *
   * `source` is who asked, as the route judged it (send-sent-by.ts routeSource): `side-thread` for
   * the person, anything else an agent. An agent's question goes in framed, as its task's note when
   * `callerSid` names one, in both delivery shapes and before anything leaves this server, so a
   * thread on another host records the same sender (2026-12-25: the manager named every asker the
   * person, and a check's script asked 27 questions as him).
   */
  async createThread(
    parentSid: string,
    input: {
      question: string;
      title?: string;
      imageContext?: string;
      model?: string;
      effort?: SessionEffort;
      outputMode?: SessionOutputMode;
      mode?: SessionMode;
      source: string;
      callerSid?: string;
    },
  ): Promise<SideThread> {
    const { sendSourceOf, sentByPerson } = await import('./send-sent-by.js');
    const source = sendSourceOf(input.source);
    const sentBy = sentByPerson(source) ? 'person' as const : 'agent' as const;
    const question = input.question?.trim();
    if (!question) throw new SessionControlError('question (non-empty string) is required', 400);
    // Where this ask's time went, logged when it ends, failed or not (send-steps.ts).
    let askedSid: string | undefined;
    return this.serialize(parentSid, () => withSendSteps('side-thread:ask', async (clock) => {
      const threadId = mintSideThreadId();
      const title = input.title?.trim() || undefined;
      const asked = input.imageContext ? `${input.imageContext}\n\n${question}` : question;
      // Hints join the question first and the envelope goes around both: a hint left outside it makes
      // the line read as the person's, and the send would then frame the envelope a second time.
      const framed = async (text: string) => (sentBy === 'person' ? text : framedAsk(text, source, input.callerSid));
      const model = input.model?.trim() || undefined;
      const effort = input.effort || undefined;
      const outputMode = input.outputMode;
      const pickedMode = input.mode;

      const consumed = await this.consumeStandby(parentSid, threadId, title, { model, effort, mode: pickedMode });
      clock.mark('standby');
      let threadSessionId: string;
      if (consumed) {
        threadSessionId = consumed;
      } else {
        // No record exists yet and the question rides the SPAWN. The hint
        // pipeline runs against the mode the new record is about to get and an
        // empty hint state, the literal truth for a process nobody has spoken to,
        // so the first turn carries the full rich instruction and the reply
        // language. A person's slash command is left byte-exact by the pipeline itself; an agent's
        // question is framed, so one that starts with `/` is words, and takes its hints.
        const [{ prepareHintedSend }, tracker] = await Promise.all([
          import('../hints/hint-send.js'),
          import('../session-tracker.js'),
        ]);
        const parent = await tracker.getSessionByClaudeId(parentSid).catch(() => null);
        const mode = outputMode ?? parent?.output_mode;
        const prepared = await prepareHintedSend(threadId, mode ? { output_mode: mode } : {}, asked, { sentBy, framedAfter: sentBy === 'agent', threads: false, clock });
        clock.mark('hints');
        const forked = await forkSideThreadSession(parentSid, threadId, {
          message: await framed(prepared.enqueueText),
          source: sentBy === 'agent' && input.callerSid ? `caller:${input.callerSid}` : source,
          ...(title ? { title } : {}),
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          ...(outputMode ? { outputMode } : {}),
          ...(pickedMode ? { mode: pickedMode } : {}),
        });
        threadSessionId = forked.sessionId;
        clock.mark('fork');
        // The spawn owns the text now; never let this bookkeeping fail the ask.
        await prepared.commit(threadSessionId);
        clock.mark('commit');
      }
      askedSid = threadSessionId;

      // The fork is committed before the store row — if anything below throws,
      // retire the orphan fork so no hidden CLI survives with no row to find it.
      let entry;
      try {
        const { addSideThread } = await import('../side-questions.js');
        entry = await addSideThread(parentSid, {
          id: threadId, question, threadSessionId, ...(title ? { title } : {}),
        });
        if (consumed) {
          // A consumed standby HAS a record, so the ordinary send choreography
          // applies: persist the requested mode first (the directive is resolved
          // from the record), wrap, enqueue, then advance the edge marker.
          const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
          // Absent a pick, re-seed from the parent's CURRENT mode: the standby was
          // forked earlier and froze whatever the parent had then, so a parent that
          // switched style in between would otherwise answer this thread's first
          // question in the OLD style while the drawer's pill shows the new one.
          const parentNow = outputMode
            ? null
            : await getSessionByClaudeId(parentSid).catch(() => null);
          const desiredMode = outputMode ?? parentNow?.output_mode;
          if (desiredMode) await updateSessionRecord(threadSessionId, { output_mode: desiredMode });
          const record = await getSessionByClaudeId(threadSessionId).catch(() => null);
          const { prepareHintedSend } = await import('../hints/hint-send.js');
          const prepared = await prepareHintedSend(threadSessionId, record, asked, { sentBy, framedAfter: sentBy === 'agent', threads: false, clock });
          clock.mark('hints');
          // The standby's first message: held for the drawer as one a fork starts with is
          // (launch-prompts.ts), since nothing of it is in the history until its CLI writes it.
          const { noteLaunchPrompt } = await import('./launch-prompts.js');
          noteLaunchPrompt(threadSessionId, await framed(asked), Date.now(), true);
          const { sendMessageToSession } = await import('../session-message-queue.js');
          await sendMessageToSession(threadSessionId, await framed(prepared.enqueueText), { source, hinted: true, words: asked, clock });
          clock.mark('enqueue');
          await prepared.commit();
          clock.mark('commit');
        }
      } catch (err) {
        void this.retireSession(threadSessionId, 'side_thread_create_failed');
        if (entry) {
          const { removeSideThread } = await import('../side-questions.js');
          void removeSideThread(parentSid, threadId).catch(() => {});
        }
        throw err;
      }

      // Cap enforcement is best-effort background work (each eviction is a
      // daemon RPC that can block 30s on a wedged host) — never in the path
      // between the user's ask and the answer starting to stream.
      void this.enforceLiveCap(parentSid, threadSessionId).catch(() => {});

      // Same for the real title: the chip shows the truncated question until the
      // fast model answers (a second or two), and a failed title is a cosmetic
      // non-event. Never awaited — the answer is what the user is waiting for.
      void import('./side-thread-title.js')
        .then(({ refineSideThreadTitle }) => refineSideThreadTitle(
          parentSid, threadId, question, entry.title ?? question,
        ))
        .catch(() => {});

      log.session.info('side thread: created', {
        parentSid, threadId, threadSessionId, fromStandby: !!consumed,
      });
      return {
        id: entry.id, threadSessionId, ...(title ? { title } : {}), createdAt: entry.createdAt,
      };
    }, () => ({ parentSid, ...(askedSid ? { sessionId: askedSid } : {}) }), { log: 'session' }));
  }

  /** Re-point a usable standby's lane at the real thread id. Returns its id, or
   *  null when there was nothing usable to consume.
   *
   *  `overrides` is the ask's requested model/effort/mode: all three are SPAWN
   *  arguments, so a standby prewarmed with the inherited ones simply cannot serve a
   *  question that asked for a different one. A mismatch therefore declines the standby
   *  WITHOUT retiring it (it is still perfectly good for the next, override-free
   *  ask) and the caller forks fresh. A picked mode is met only by a standby whose
   *  start NAMED that mode: one that named none runs in whatever its host's settings
   *  say, which nothing here knows. Output mode is deliberately not part of this:
   *  it lives on the record and is applied per send, so any session can serve it. */
  private async consumeStandby(
    parentSid: string,
    threadId: string,
    title?: string,
    overrides?: { model?: string; effort?: SessionEffort; mode?: SessionMode },
  ): Promise<string | null> {
    const standby = await this.findStandby(parentSid);
    if (!standby) return null;
    const state = await this.standbyState(parentSid, standby);
    if (state === 'wait') {
      log.session.info('side thread: standby declined (its start is still on its way to its host)', {
        parentSid, standbySid: standby.claudeSessionId, host: standby.host,
      });
      return null;
    }
    if (state === 'gone') {
      // Fire-and-forget: the caller is about to fork fresh; the stale standby's
      // teardown (a daemon RPC) must not sit in the user's ask path.
      void this.retireSession(standby.claudeSessionId, 'side_thread_standby_stale');
      this.standbyParentOffsets.delete(parentSid);
      return null;
    }
    const standbyMode = standby.modeChosen === true ? standby.mode : undefined;
    if ((overrides?.model && overrides.model !== standby.cliModel)
        || (overrides?.effort && overrides.effort !== standby.effort)
        || (overrides?.mode && overrides.mode !== standbyMode)) {
      log.session.info('side thread: standby declined (spawn args differ)', {
        parentSid, standbySid: standby.claudeSessionId,
        standbyModel: standby.cliModel, wantModel: overrides?.model,
        standbyEffort: standby.effort, wantEffort: overrides?.effort,
        standbyMode: standbyMode ?? '(none named)', wantMode: overrides?.mode,
      });
      return null;
    }
    this.standbyTimers.get(parentSid)?.cancel();
    this.standbyParentOffsets.delete(parentSid);
    // The rename is the commit point, made where the session's row is written: here, or on the
    // host that runs it, with its live session (session-binding.ts).
    try {
      await bindSession(standby.claudeSessionId, { lane: sideThreadLaneKey(parentSid, threadId) });
    } catch (err) {
      // Not renamed, or not known to be (its host did not answer): it is not this question's.
      // Retired by its id, so a rename that did land there is no thread left running unseen.
      log.session.warn('side thread: the standby could not be taken, the ask forks', {
        parentSid, standbySid: standby.claudeSessionId, host: standby.host,
        error: err instanceof Error ? err.message : String(err),
      });
      void this.retireSession(standby.claudeSessionId, 'side_thread_standby_stale');
      return null;
    }
    this.noteTaken(standby.claudeSessionId);
    if (title) {
      // The copy is this question's already: a title that could not be written never fails the ask.
      const { updateSessionRecord } = await import('../session-tracker.js');
      await updateSessionRecord(standby.claudeSessionId, { title }).catch((err: unknown) => {
        log.session.warn('side thread: the taken copy kept its old title', {
          sessionId: standby.claudeSessionId, error: err instanceof Error ? err.message : String(err),
        });
      });
    }
    return standby.claudeSessionId;
  }

  /**
   * Ask a thread to summarize ITSELF, for the "inject summary" action.
   *
   * Enqueue-and-return: the reply arrives as an ordinary turn on that session, so
   * the caller watches the stream it is already subscribed to instead of holding
   * an HTTP connection open for the model's thinking time (one pinned response
   * costs a browser 1 of its 6 sockets).
   *
   * Every precondition is enforced HERE, not in the button's `disabled` prop. The
   * drawer's gating is UX; this method is the contract, and the route is reachable
   * by anything (a second tab holding a stale status, a script, a future phone
   * surface). Each 409 below is a case where the summary would either cost far more
   * than it is worth or damage something the user did not ask us to touch.
   */
  async requestDigest(parentSid: string, threadId: string): Promise<{ threadSessionId: string }> {
    const { getSideQuestion } = await import('../side-questions.js');
    const entry = await getSideQuestion(parentSid, threadId);
    if (!entry?.threadSessionId) throw new SessionControlError('Side thread not found', 404);
    // A PROMOTED thread is a real task session now: it has a taskId and no side-thread
    // lane, so a turn on it runs the full task machinery (phase → NEED_ACTION, session
    // hooks, the turn-complete triage's own extra model call, which would overwrite the
    // task's note with an account of this plumbing turn). retireThread guards the same
    // case; so does this.
    if (entry.promotedTaskId) {
      throw new SessionControlError(
        'This thread was promoted to a task — inject the full aside instead', 409,
      );
    }
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(entry.threadSessionId);
    if (!record || record.archived) {
      throw new SessionControlError('This side thread is archived — inject the full aside instead', 409);
    }
    // A live process is required. THIS class is what produces dead-but-unarchived
    // threads (the live-cap eviction and the 30-minute idle sweep both terminate
    // without archiving), so an hour-old aside — exactly the kind worth summarizing —
    // would otherwise cold `--resume` here: a whole prefix re-write (measured 195K
    // tokens / 47s on a large parent) for one paragraph, against a 90s client budget.
    if (!isLive(record)) {
      throw new SessionControlError(
        'This side thread\'s process has been reaped — inject the full aside instead', 409,
      );
    }
    // An open permission prompt holds every delivery but a person's: the summary
    // request would wait behind a question the user was still looking at.
    if (record.pendingPermission) {
      throw new SessionControlError(
        'This side thread is waiting on a permission prompt — answer it first', 409,
      );
    }
    // Mid-turn: the reply would be queued behind the running turn, and the caller's
    // "which message is the summary" reasoning assumes an idle session.
    if (record.process_status === 'running') {
      throw new SessionControlError('This side thread is still answering — try again in a moment', 409);
    }
    const { SIDE_THREAD_DIGEST_MESSAGE } = await import('./side-thread-digest.js');
    const { sendMessageToSession } = await import('../session-message-queue.js');
    // Sent RAW: a machine turn must not carry the output-mode instruction (the
    // digest asks for plain text on purpose — its destination is a composer), and
    // it must not consume the one-time edge either.
    await sendMessageToSession(entry.threadSessionId, SIDE_THREAD_DIGEST_MESSAGE, {
      source: 'side-thread-digest',
    });
    // No activity bookkeeping here: the turn this send starts stamps lastActiveAt
    // itself, which is exactly what the idle sweep reads.
    log.session.info('side thread: digest requested', {
      parentSid, threadId, threadSessionId: entry.threadSessionId,
    });
    return { threadSessionId: entry.threadSessionId };
  }

  /** Terminate + archive a thread and drop its store entry. A PROMOTED thread's
   *  session belongs to its task now — only the drawer row is removed, the
   *  session stays alive under the normal session controls. */
  async retireThread(parentSid: string, threadId: string): Promise<void> {
    const { getSideQuestion, removeSideThread } = await import('../side-questions.js');
    const entry = await getSideQuestion(parentSid, threadId);
    if (!entry?.threadSessionId) throw new SessionControlError('Side thread not found', 404);
    if (!entry.promotedTaskId) {
      await this.retireSession(entry.threadSessionId, 'side_thread_retired');
    }
    await removeSideThread(parentSid, threadId);
    // A promoted thread's session is its task's: it stays known as taken, never a standby again.
    if (!entry.promotedTaskId) this.taken.delete(entry.threadSessionId);
  }

  /**
   * File a thread away (the chip's ×) — the row STAYS, the process does not.
   *
   * This is the default "I am done with this aside" action, and the reason delete
   * is no longer it: an aside is often the only place a decision was reasoned out,
   * and a drawer that can only forget punishes the user for tidying up. So the
   * entry keeps its question, its thread session id and its transcript (readable
   * for as long as the JSONL lives), while the CLI process is retired to free one
   * of the parent's live-thread slots.
   *
   * A PROMOTED thread's session belongs to its task now, so only the row is filed;
   * the same asymmetry retireThread has.
   */
  async archiveThread(parentSid: string, threadId: string): Promise<{ archivedAt: string }> {
    // Only the STAMP is serialized. The retire below is a daemon RPC bounded at 8s,
    // and `createThread`/`ensureStandby` share this same per-parent queue — holding it
    // for the terminate makes "file this aside, then ask a new one" wait out the kill
    // on a slow host. Cap enforcement is kept off the ask path for exactly this
    // reason; the promote race is closed by re-reading the row afterwards, not by the
    // lock, so the retire does not need it.
    const plan = await this.serialize(parentSid, async () => {
      const { setSideThreadArchived } = await import('../side-questions.js');
      // Stamp FIRST, and decide from the row the stamp just returned. The old order
      // (kill, then stamp) read `promotedTaskId` from a snapshot taken before an
      // ~8s terminate, so a promote landing inside that window was overwritten by
      // `archived: true` — handing the new task a session it can never work.
      const updated = await setSideThreadArchived(parentSid, threadId, true);
      if (!updated?.archivedAt || !updated.threadSessionId) {
        throw new SessionControlError('Side thread not found', 404);
      }
      // A promoted thread's session belongs to its task now (same asymmetry
      // retireThread has). And a thread whose CLI never wrote a transcript cannot be
      // cold-resumed, so killing it would strand it — exactly what the idle sweep
      // refuses to do; leave the process to that sweep and file only the row, so
      // filing a fresh aside by mistake stays undoable.
      const { getSessionByClaudeId } = await import('../session-tracker.js');
      const record = await getSessionByClaudeId(updated.threadSessionId);
      const strandable = !!record && isLive(record) && !isRevivable(record);
      return {
        archivedAt: updated.archivedAt,
        threadSessionId: updated.threadSessionId,
        retire: !updated.promotedTaskId && !strandable,
        strandable,
      };
    });

    if (plan.retire) {
      await this.retireSession(plan.threadSessionId, 'side_thread_archived');
      // The terminate is bounded at 8s, and promote does not run through this
      // manager's queue, so a promote can still land INSIDE it — after which our
      // `archived: true` has overwritten the promote's `archived: false` and the
      // new task owns a session it can never work. Re-read and undo rather than
      // narrow the window: the row is the authority on which one won.
      const { getSideQuestion } = await import('../side-questions.js');
      const after = await getSideQuestion(parentSid, threadId);
      if (after?.promotedTaskId) {
        const { updateSessionRecord } = await import('../session-tracker.js');
        await updateSessionRecord(plan.threadSessionId, {
          archived: false, archive_reason: '',
        }).catch(() => {});
        log.session.info('side thread: archive un-archived a session promoted mid-retire', {
          parentSid, threadId, taskId: after.promotedTaskId,
        });
      }
    }
    log.session.info('side thread: archived', {
      parentSid, threadId, retiredProcess: plan.retire, strandable: plan.strandable,
    });
    return { archivedAt: plan.archivedAt };
  }

  /**
   * Bring a filed thread back. Clears the stamp AND un-archives the session record,
   * so the drawer's composer unlocks and the next follow-up cold-resumes the fork:
   * "restore" has to mean the aside is usable again, not merely visible. The cold
   * resume is the price of picking it back up, and the user chose it by restoring.
   */
  async restoreThread(parentSid: string, threadId: string): Promise<{ recordArchived: boolean }> {
    return this.serialize(parentSid, async () => {
      const { setSideThreadArchived } = await import('../side-questions.js');
      const updated = await setSideThreadArchived(parentSid, threadId, false);
      if (!updated?.threadSessionId) throw new SessionControlError('Side thread not found', 404);
      let recordArchived = false;
      try {
        const { updateSessionRecord, getSessionByClaudeId } = await import('../session-tracker.js');
        if (!updated.promotedTaskId) {
          await updateSessionRecord(updated.threadSessionId, { archived: false, archive_reason: '' });
        }
        recordArchived = !!(await getSessionByClaudeId(updated.threadSessionId))?.archived;
      } catch (err) {
        // The row is back either way; a record that refuses to un-archive leaves the
        // thread readable but history-only, which is still better than losing it.
        // Reported honestly so the drawer keeps the composer locked instead of
        // offering a follow-up that the send path would refuse as target_archived.
        recordArchived = true;
        log.session.warn('side thread: restore could not un-archive the record', {
          parentSid, threadId, error: err instanceof Error ? err.message : String(err),
        });
      }
      log.session.info('side thread: restored', { parentSid, threadId, recordArchived });
      return { recordArchived };
    });
  }

  /** Store entries for a parent, enriched with the record's archived flag. */
  async listThreads(parentSid: string): Promise<{
    threads: Array<SideQuestion & { archived: boolean }>;
    legacy: SideQuestion[];
  }> {
    const { listSideQuestions, isSideThreadEntry } = await import('../side-questions.js');
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const all = await listSideQuestions(parentSid);
    const threads: Array<SideQuestion & { archived: boolean }> = [];
    const legacy: SideQuestion[] = [];
    for (const entry of all) {
      if (!isSideThreadEntry(entry)) {
        legacy.push(entry);
        continue;
      }
      const record = await getSessionByClaudeId(entry.threadSessionId!).catch(() => null);
      // A stamped promote whose session never joined its task is listed as not promoted, so
      // Promote is offered again and finishes it (side-thread-promote.ts promoteOwedTo).
      const owed = entry.promotedTaskId
        ? await (await import('./side-thread-promote.js')).promoteOwedTo(entry.promotedTaskId, record).catch(() => undefined)
        : undefined;
      threads.push({ ...entry, ...(owed ? { promotedTaskId: undefined } : {}), archived: !record || !!record.archived });
    }
    return { threads, legacy };
  }

  // ── Reapers ────────────────────────────────────────────────────────────────

  /** Keep at most MAX_LIVE_THREADS live thread processes per parent, evicting the
   *  least-recently-active. Terminate only — the record stays resumable.
   *  Runs in the background AFTER a create, so `keepSessionId` (the brand-new
   *  thread, whose record may not look revivable yet) is never a victim. */
  private async enforceLiveCap(parentSid: string, keepSessionId?: string): Promise<void> {
    const live = (await this.threadRecords(parentSid))
      .filter((r) => r.claudeSessionId !== keepSessionId && isLive(r) && isRevivable(r))
      .sort((a, b) => a.lastActiveAt.localeCompare(b.lastActiveAt));
    let overBy = live.length - (MAX_LIVE_THREADS - 1);
    for (const victim of live) {
      if (overBy <= 0) break;
      overBy -= 1;
      log.session.info('side thread: evicting for live cap', {
        parentSid, sessionId: victim.claudeSessionId, lastActiveAt: victim.lastActiveAt,
      });
      await this.terminateProcess(victim.claudeSessionId, 'side_thread_live_cap');
    }
  }

  private async sweepIdleThreads(): Promise<void> {
    const now = Date.now();
    const watched = new Set([...this.standbyTimers.values()].map((t) => t.sid));
    for (const r of await this.threadRecords()) {
      const ids = parseSideLaneKey(r.lane);
      if (!ids) continue;
      // A copy a thread holds follows the thread rules below, whatever its lane reads (heldByThread).
      if (ids.threadId === STANDBY_THREAD_ID && !(await this.heldByThread(ids.parentSid, r.claudeSessionId))) {
        // A standby no timer watches: its retire was not answered by its host (retireSession), or
        // this server restarted while that host was away. Tried again here, once it is past its TTL.
        const started = Date.parse(r.startedAt);
        if (watched.has(r.claudeSessionId)) continue;
        if (Number.isFinite(started) && now - started < STANDBY_TTL_MS) continue;
        await this.retireStandby(ids.parentSid, r.claudeSessionId, 'side_thread_standby_orphan');
        continue;
      }
      // Awake time: the hours this machine slept are no idle thread (session-health-monitor.ts quietMsOf).
      const lastActive = Date.parse(r.lastActiveAt);
      // A record with no readable time is past any cutoff, as it was when the cutoff compared strings.
      if (Number.isFinite(lastActive) && awakeBetween(lastActive, now) < THREAD_IDLE_MS) continue;
      if (isLive(r) && isRevivable(r)) {
        log.session.info('side thread: retiring idle process', {
          sessionId: r.claudeSessionId, lastActiveAt: r.lastActiveAt,
        });
        await this.terminateProcess(r.claudeSessionId, 'side_thread_idle');
        continue;
      }
      // A thread whose spawn never produced a CLI (bad host, `claude` missing)
      // is not revivable and would otherwise sit as a non-archived record and a
      // dead drawer chip forever — this manager is its only reaper. The idle
      // cutoff doubles as the grace period, far past any legitimate spawn.
      if (!isRevivable(r)) {
        log.session.info('side thread: archiving never-initialized record', {
          sessionId: r.claudeSessionId, lastActiveAt: r.lastActiveAt,
        });
        await this.retireSession(r.claudeSessionId, 'side_thread_spawn_orphan');
      }
    }
  }

  private async sweepOrphanStandbys(): Promise<void> {
    for (const r of await this.threadRecords()) {
      const ids = parseSideLaneKey(r.lane);
      if (!ids || ids.threadId !== STANDBY_THREAD_ID) continue;
      if (await this.heldByThread(ids.parentSid, r.claudeSessionId)) continue;
      log.session.info('side thread: archiving orphaned standby', { sessionId: r.claudeSessionId });
      await this.retireStandby(ids.parentSid, r.claudeSessionId, 'side_thread_standby_orphan');
    }
  }

  /** Non-archived side-thread records. Global form (no parent) includes standby
   *  lanes (the sweeps handle them); the per-parent form excludes them (cap math
   *  counts real threads only — the standby is parked, not conversing). */
  private async threadRecords(parentSid?: string): Promise<SessionRecord[]> {
    const { listSessionsWhere } = await import('../session-tracker.js');
    const out: SessionRecord[] = [];
    // Only side-thread rows are copied: a few dozen of the store's thousands.
    for (const s of await listSessionsWhere((r) => !r.archived && !!parseSideLaneKey(r.lane))) {
      if (s.archived) continue;
      const ids = parseSideLaneKey(s.lane);
      if (!ids) continue;
      if (parentSid && ids.parentSid !== parentSid) continue;
      if (parentSid && ids.threadId === STANDBY_THREAD_ID) continue;
      out.push(s);
    }
    return out;
  }

  // ── Primitives ─────────────────────────────────────────────────────────────

  /** Stop the CLI, keep the record (the next send revives it). True: the stop was answered as done. */
  private async terminateProcess(sessionId: string, reason: string): Promise<boolean> {
    try {
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      // Mark first — an unmarked kill surfaces as a spurious error toast.
      sessionRunner.markExpectedTeardown(sessionId, reason);
    } catch { /* runner unavailable — the terminate below is still correct */ }
    try {
      const { terminateSession } = await import('./session-lifecycle.js');
      // force: a thread inherits the parent's cron-armed state, and the guard
      // would 409 an internal reap.
      // Bounded: the kill can be a daemon RPC over SSH (30s command timeout) and
      // every caller here is best-effort — a wedged host must not pin a route or
      // a sweep. The RPC keeps running past the deadline; only the wait ends.
      const kill = terminateSession(sessionId, { force: true, by: 'walnut', why: 'side_thread_ended' });
      // A post-deadline rejection must not become an unhandledRejection.
      kill.catch((err) => log.session.warn('side thread: terminate failed (late)', {
        sessionId, reason, error: err instanceof Error ? err.message : String(err),
      }));
      const result = await Promise.race([
        kill,
        new Promise<null>((resolve) => { setTimeout(() => resolve(null), 8_000).unref?.(); }),
      ]);
      return result?.status === 'terminated';
    } catch (err) {
      log.session.warn('side thread: terminate failed', {
        sessionId, reason, error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * Stop the CLI and archive the record — for good.
   *
   * A session a host runs is archived only once that host answered the stop. Every reaper here
   * skips an archived row, so one archived while its CLI still ran there (the host away when this
   * server restarted, a start still on its way) left a process nothing ever stopped. Left
   * unarchived, the sweeps try again: a standby at the next idle sweep, a thread once it is idle.
   */
  private async retireSession(sessionId: string, reason: string): Promise<void> {
    const pending = await handOverLookup();
    const { getSessionByClaudeId, updateSessionRecordConditionally } = await import('../session-tracker.js');
    const before = await getSessionByClaudeId(sessionId).catch(() => null);
    if (before && startOnItsWay(before, pending)) {
      log.session.info('side thread: its start is still on its way to its host, the record stays for the next sweep', {
        sessionId, reason, host: before.host,
      });
      return;
    }
    const stopped = await this.terminateProcess(sessionId, reason);
    if (!before) return;
    if (!stopped && runsOnAHost(before)) {
      log.session.warn('side thread: its host did not confirm the stop, the record stays for the next sweep', {
        sessionId, reason, host: before.host,
      });
      return;
    }
    try {
      // Not patchSession: it 400s when archiving a live session, which would turn a failed
      // terminate into a failed retire. Judged in the write's own section: a start handed to a
      // host while the stop above ran is that host's to stop first, so the row must still be
      // whose it was when it was read.
      const archived = await updateSessionRecordConditionally(sessionId, { archived: true, archive_reason: reason },
        (row) => row.judge === before.judge && row.host === before.host);
      if (!archived) {
        log.session.warn('side thread: the session changed hands while it was stopped, the record stays for the next sweep', {
          sessionId, reason, host: before.host,
        });
      }
    } catch (err) {
      log.session.warn('side thread: archive failed', {
        sessionId, reason, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** One op at a time per parent (see `inFlight`). */
  private serialize<T>(parentSid: string, fn: () => Promise<T>): Promise<T> {
    const prev = (this.inFlight.get(parentSid) ?? Promise.resolve()).catch(() => {});
    const run = prev.then(fn);
    const tail = run.catch(() => {}).finally(() => {
      // Tail-identity check, not an unconditional delete (see side-questions.ts).
      if (this.inFlight.get(parentSid) === tail) this.inFlight.delete(parentSid);
    });
    this.inFlight.set(parentSid, tail);
    return run;
  }
}

export const sideThreadManager = new SideThreadManager();
