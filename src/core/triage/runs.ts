/**
 * What happens around one triage run: the bookkeeping nobody inside the session
 * can be trusted to do.
 *
 * Each run is a NEW task and a NEW session (decision D2), so a run has three
 * moments and only the first is visible to the cron engine:
 *
 *   task:created    the batch reached a session → ACKNOWLEDGE the claim, so the
 *                   items it carried are finally dropped from the buffer. Before
 *                   this point a crash re-delivers them (at-least-once).
 *                   A run filed while every host was full (`deferredStart` on the
 *                   event) has NOT reached a session: its claim is bound to its
 *                   task instead, and the routine's verdict that its session came
 *                   up (`routine_start` started, on task:updated or session:started)
 *                   acknowledges it, keyed by that task. A cancelled, deleted or
 *                   failed wait never starts, so the claim's items stay for the
 *                   next run; the batch action settles a bound claim whose events
 *                   were missed from the task itself (state.ts triageRunHold).
 *   session:result  the run finished → mark its task COMPLETE, append the run's
 *                   line to the journal note, record the outcome on the routine's
 *                   card, and CHECK that State.md was rewritten.
 *   session:error   the same, recorded as a failure.
 *
 * WHY THE TASK GOES COMPLETE. A triage run's task is a run record, not work the
 * human owes anything on. Left at NEED_ACTION every run would add a row to the
 * board that means "read your letters", which the letters already say. The thing
 * a human reads is the letters; the thing they audit is this journal.
 *
 * THE STATE.MD CHECK IS SOFT, AND NEVER RETRIES. The automatic-learning contract
 * is an instruction in the envelope, and an instruction to a model is never the
 * guarantee (the same rule the hook system encodes: inject is advice, deny is the
 * rule). So a run that did not rewrite State.md gets a WARN and a line at the top
 * of the NEXT envelope, and that is all: re-running a session that already sent
 * letters and edited notes would duplicate every one of those side effects.
 *
 * IDENTIFYING A TRIAGE RUN needs no side record: quickStartSession stamps
 * `agent_id` from the launch and the executor files the task under
 * TRIAGE_PROJECT, so the task itself says whose run it is. A side table keyed on
 * task ids would be a second truth that goes stale the moment a task is deleted.
 */

import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { withUserFileLock } from '../../utils/user-file-lock.js';
import { generateNoteId, parseFrontmatter, readId, stampId } from '../parse-frontmatter.js';
import type { Task } from '../types.js';
import { TRIAGE_RUNS_NOTE_DIR, TRIAGE_STATE_NOTE } from './batch.js';
import { TRIAGE_PROJECT } from './bootstrap.js';
import { ackTriageClaimForTask, bindTriageClaim, loadTriageState, markTriageStateStale, recordTriageJournalLine, triageRunHold, type TriageClaim } from './state.js';
import { TRIAGE_AGENT_ID } from './types.js';
import { isQuietTurn } from '../sessions/quiet-turn.js';
import { addContextRecoveryFailListener } from '../sessions/context-full-recovery.js';
import { loadTurnRetriers, turnEndAnsweredNothing, turnMidWorkNow } from '../sessions/turn-run.js';
import { noteAbsIn } from '../notes/note-paths.js';
import { looksProtectedNoteText } from '../notes/locked-note.js';

/** The ONE subscriber name. Re-subscribing overwrites it. */
export const TRIAGE_RUNS_SUBSCRIBER = 'triage-runs';

/** How many run task ids stay in the hot-path filter. Insertion-ordered FIFO. */
const MAX_TRACKED_RUN_TASKS = 2_000;

// ── Injectable seams ──

export type TriageRunsDeps = {
  getTask?: (id: string) => Promise<Task | undefined>;
  /** The run tasks that already exist, for the one-time seed. */
  listRunTaskIds?: () => Promise<string[]>;
  completeTask?: (id: string) => Promise<void>;
  /** Append one line to the journal note. Defaults to the vault writer below. */
  appendJournal?: (line: string, nowMs: number) => Promise<string>;
  /** Record the run's verdict on the routine's card. */
  recordOutcome?: (entry: JournalOutcome) => Promise<void>;
  /** Withdraw earlier runs' unanswered decision letters. Defaults to the human-inbox helper. */
  withdrawSuperseded?: () => Promise<{ withdrawn: string[]; kept: number; failed: number }>;
  home?: string;
};

async function defaultGetTask(id: string): Promise<Task | undefined> {
  const { getTask } = await import('../task-manager.js');
  try {
    return await getTask(id);
  } catch {
    // Deleted mid-run, or an id from another box's event: not this module's
    // problem, and certainly not a reason to log an error every turn.
    return undefined;
  }
}

async function defaultCompleteTask(id: string): Promise<void> {
  const { updateTask } = await import('../task-manager.js');
  await updateTask(id, { phase: 'COMPLETE' }, { source: 'triage' });
}

/**
 * Take back the decision letters earlier runs left unanswered.
 *
 * WHY AT THE START OF A RUN. A decision letter asks about one item of one batch, and the next batch has
 * looked at that item again: whatever it decided, the old letter's buttons now act on a stale reading, and
 * three per run pile up into a feed rather than a decision list. The withdrawal is announced, so a human
 * mid-read sees it go rather than tapping something that has moved.
 *
 * WHY NO `keepSessionId` IS NEEDED HERE. This runs the instant the NEW run's task appears, before its
 * session has had a turn, so it cannot have sent a letter yet and there is nothing of its own to protect.
 * Anywhere later in a run that would stop being true. The helper only ever touches unanswered
 * `action_required` letters whose sender is a task stamped as a triage run, so an answered decision, a
 * human's own letter and every other agent's letters are left alone.
 */
async function defaultWithdrawSuperseded(): Promise<{ withdrawn: string[]; kept: number; failed: number }> {
  const { withdrawSupersededTriageLetters } = await import('../human-inbox/triage-quota.js');
  return await withdrawSupersededTriageLetters();
}

/**
 * The run tasks that exist right now, by one indexed query on the project.
 *
 * `listTasksSlim` and not `listTasks`: the latter goes through readStore, which
 * CLONES the whole task store on every call. This runs once per process.
 */
async function defaultListRunTaskIds(): Promise<string[]> {
  const { listTasksSlim } = await import('../task-manager.js');
  const rows = await listTasksSlim({ project: TRIAGE_PROJECT });
  return rows.filter((t) => t.agent_id === TRIAGE_AGENT_ID).map((t) => t.id);
}

// ── The journal note ──

/** `Walnut/Triage/Runs/2026-09.md`, vault-relative. */
export function triageRunsNotePath(nowMs: number): string {
  const d = new Date(nowMs);
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return `${TRIAGE_RUNS_NOTE_DIR}/${month}.md`;
}

function runsNoteSkeleton(nowMs: number): string {
  const d = new Date(nowMs);
  const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return [
    '---',
    `id: ${generateNoteId()}`,
    'kind: triage-runs',
    `month: ${month}`,
    '---',
    `# Inbox Triage runs — ${month}`,
    '',
    'One line per run, oldest first. Walnut appends the run itself (when it started,',
    'how many items it carried, which task it ran as, how it ended); the run\'s own',
    'session appends what it decided. Both are kept: a session that dies writes',
    'nothing, and the run still has to be auditable.',
    '',
  ].join('\n');
}

export interface JournalOutcome {
  atMs: number;
  taskId: string;
  taskTitle: string;
  status: 'ok' | 'error';
  durationMs?: number;
  error?: string;
}

/** The one line a run contributes. Pure, so its shape is gradable. */
export function triageJournalLine(outcome: JournalOutcome): string {
  const d = new Date(outcome.atMs);
  const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    + ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const bits = [`- ${stamp} run`, outcome.taskTitle.replace(/\s+/g, ' ').trim() || 'untitled'];
  bits.push(`task ${outcome.taskId.slice(0, 8)}`);
  if (typeof outcome.durationMs === 'number' && outcome.durationMs > 0) {
    bits.push(`${Math.round(outcome.durationMs / 1000)}s`);
  }
  bits.push(outcome.status === 'ok' ? 'ended ok' : `failed: ${(outcome.error ?? 'unknown').replace(/\s+/g, ' ').slice(0, 160)}`);
  return bits.join(' · ');
}

/**
 * Append one line to this month's journal note, creating it with its skeleton.
 *
 * Writes the file directly (under the same cross-process lock the notes routes
 * and Lock take, withUserFileLock: with another lock, Lock could seal the note
 * between this read and this write, and the plain text would land over the
 * ciphertext) and then emits the vault's own NOTES_UPDATED contract, which is what the
 * index reconciler and every open window listen to. Not the HTTP note ops: this
 * runs INSIDE the server, on a bus handler, and an HTTP round trip to itself would
 * queue behind the very request pool the note write is supposed to stay out of.
 */
async function appendToRunsNote(line: string, nowMs: number, home: string): Promise<string> {
  const notePath = triageRunsNotePath(nowMs);
  const file = noteAbsIn(home, notePath);
  await mkdir(path.dirname(file), { recursive: true });
  const wrote = await withUserFileLock(file, async () => {
    let current = '';
    try {
      current = await readFile(file, 'utf-8');
    } catch {
      current = '';
    }
    // A note the person locked or hid (docs/reference/locked-notes.md) takes no line from triage.
    if (looksProtectedNoteText(current)) return false;
    if (!current.trim()) current = runsNoteSkeleton(nowMs);
    // A note a human created at this path keeps its own frontmatter; only the id
    // is added, exactly as every other note write in the vault does.
    const { data } = parseFrontmatter(current);
    if (!readId(data)) current = stampId(current, generateNoteId());
    const next = `${current.replace(/\s*$/, '')}\n${line}\n`;
    await writeFile(file, next, 'utf-8');
    return true;
  });
  if (!wrote) return notePath;
  // `notes/{path-without-.md}` is the shared source contract (api-v1's writeNote,
  // notes-v2's reconcile subscriber, the files tool).
  bus.emit(EventNames.NOTES_UPDATED, { source: `notes/${notePath.replace(/\.md$/, '')}` }, ['web-ui']);
  return notePath;
}

// ── The State.md check ──

/** `updated` from State.md's frontmatter, in ms, or undefined when unreadable. */
export async function readStateUpdatedMs(home: string): Promise<number | undefined> {
  const file = noteAbsIn(home, TRIAGE_STATE_NOTE);
  let bytes: string;
  try {
    bytes = await readFile(file, 'utf-8');
  } catch {
    return undefined;
  }
  const { data } = parseFrontmatter(bytes);
  const raw = data.updated;
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') {
    const ms = Date.parse(raw.trim());
    return Number.isFinite(ms) ? ms : undefined;
  }
  return undefined;
}

// ── Recognising a run ──

/** Is this task one triage run's task? Read off the task, never a side table. */
export function isTriageRunTask(task: Task | undefined | null): boolean {
  if (!task) return false;
  return task.agent_id === TRIAGE_AGENT_ID && task.project === TRIAGE_PROJECT;
}

function createdAtMs(task: Task): number {
  const ms = Date.parse(task.created_at ?? '');
  return Number.isFinite(ms) ? ms : Date.now();
}

// ── The subscriber ──

export type TriageRunsHandle = {
  stop(): void;
  /** A run whose turn ended with nothing asked, seen by its status (routines/run-close.ts), when
   *  no session:result reached this subscriber (a turn that ended out of band). */
  settleIdle(task: Task): Promise<void>;
  /** Diagnostics + tests. */
  stats(): { handled: number; acked: number; settled: number; known: number };
};

let active: TriageRunsHandle | null = null;

/**
 * A run's journal line and the state's copy of it (the line the NEXT envelope shows) are written
 * as one step, one run after another. Two runs settling together otherwise interleaved the two
 * writes: run 1 appended, run 2 appended and recorded, then run 1 recorded, so the state carried
 * run 1 while the newest run line was run 2's. Only this subscriber writes run lines (the
 * primary's); the triage agent appends its own notes to the same Runs note (batch.ts), so the
 * state equals the newest line THIS subscriber wrote, not the note's last line. Module level, so a
 * subscriber started again (startTriageRuns stops the last one) queues behind a write the one
 * before it had under way.
 */
let journalTail: Promise<unknown> = Promise.resolve();

export function startTriageRuns(deps: TriageRunsDeps = {}): TriageRunsHandle {
  active?.stop();
  // Its handler reads the session's turn before anything awaits (turnMidWorkNow): the rows must be there.
  void loadTurnRetriers();

  const home = deps.home ?? WALNUT_HOME;
  const getTask = deps.getTask ?? defaultGetTask;
  const listRunTaskIds = deps.listRunTaskIds ?? defaultListRunTaskIds;
  const completeTask = deps.completeTask ?? defaultCompleteTask;
  const withdrawSuperseded = deps.withdrawSuperseded ?? defaultWithdrawSuperseded;
  const appendJournal = deps.appendJournal
    ?? ((line: string, nowMs: number) => appendToRunsNote(line, nowMs, home));
  const recordOutcome = deps.recordOutcome ?? defaultRecordOutcome;

  let handled = 0;
  let acked = 0;
  let settled = 0;
  let stopped = false;
  /** Tasks already settled in this process — one result per run, not per turn. */
  const settledTasks = new Set<string>();
  /**
   * Known run tasks, so the hot path is a Set lookup.
   *
   * `session:result` fires at the end of EVERY turn of EVERY session on the box,
   * and loading a task goes through readStore, which clones the whole task store.
   * Paying that per turn to discover that a session has nothing to do with triage
   * is exactly the kind of per-event work that starves the one event loop every
   * route shares. So: seed ONCE from the project index, keep it current from
   * `task:created`, and only read a task when its id is in here.
   */
  const runTasks = new Set<string>();
  let seeding: Promise<void> | null = null;
  const writeJournal = (line: string, nowMs: number): Promise<string> => {
    const next = journalTail.then(async () => {
      const notePath = await appendJournal(line, nowMs);
      await recordTriageJournalLine(line, home);
      return notePath;
    });
    journalTail = next.catch(() => undefined);
    return next;
  };

  /** One-time seed. Lazy, so a box that never runs triage never pays for it. */
  function seedRunTasks(): Promise<void> {
    if (!seeding) {
      seeding = listRunTaskIds()
        .then((ids) => { for (const id of ids) runTasks.add(id); })
        .catch((err) => {
          log.cron.warn('triage: could not list existing run tasks — a run started before this process may not be closed out', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }
    return seeding;
  }

  /** Bound the set: a run settles in minutes, so evicting the oldest is safe. */
  function rememberRunTask(id: string): void {
    runTasks.add(id);
    while (runTasks.size > MAX_TRACKED_RUN_TASKS) {
      const oldest = runTasks.values().next();
      if (oldest.done) break;
      runTasks.delete(oldest.value);
    }
  }

  /**
   * The batch reached a session. Acknowledging when the session is asked to start
   * rather than on session:result is deliberate: that start IS the delivery, and
   * waiting minutes for a result would let the next fire re-deliver a batch that
   * was never lost. A run started at once acknowledges on its task:created (its
   * session:start follows in the same call); a run that waits for a slot binds the
   * claim there and acknowledges only on the routine's own verdict that its session
   * came up (`routine_start.state === 'started'`, seen on task:updated or
   * session:started). Neither the dispatch nor session:started alone is that proof
   * (the provider emits session:started before its spawn is confirmed); until the
   * verdict the run holds its batch, and a failed start gives the items back.
   */
  async function onRunTaskCreated(task: Task, deferred: boolean): Promise<void> {
    if (deferred) {
      const bound = await bindTriageClaim(task.id, Date.now(), home);
      if (bound) {
        log.cron.info('triage: batch waits with its run for a free slot', {
          taskId: task.id, claimedAtMs: bound.atMs, slack: bound.slack,
        });
      }
      return;
    }
    await acknowledge(task.id, { bindIfUnbound: true });
  }

  /**
   * Evidence the bound run's session came up: acknowledge the claim it carries, once,
   * and only on the routine's verdict (`triageRunHold` 'delivered'), never on an event alone.
   */
  async function onRunStartEvidence(taskId: string, seen?: Task): Promise<void> {
    const claim = (await loadTriageState(home)).claim;
    if (claim?.taskId !== taskId) return;
    const task = seen ?? await getTask(taskId);
    if (!isTriageRunTask(task) || triageRunHold(task, claim, Date.now()) !== 'delivered') return;
    await acknowledge(taskId, {});
  }

  async function acknowledge(taskId: string, opts: { bindIfUnbound?: boolean }): Promise<void> {
    const { acked: ok, claim } = await ackTriageClaimForTask(taskId, opts, home);
    if (!ok) return;
    acked += 1;
    logAck(taskId, claim!);
    // Last, and never allowed to undo the ack: a letter this fails to take back is one stale question in
    // an inbox, while a lost ack is a batch delivered twice.
    try {
      const taken = await withdrawSuperseded();
      if (taken.withdrawn.length || taken.failed) {
        log.cron.info('triage: took back the decisions an earlier run left open', {
          taskId, withdrawn: taken.withdrawn.length, kept: taken.kept, failed: taken.failed,
        });
      }
    } catch (err) {
      log.cron.warn('triage: could not take back an earlier run\'s decisions', {
        taskId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function logAck(taskId: string, claim: TriageClaim): void {
    log.cron.info('triage: batch acknowledged — the run has a session', {
      taskId, claimedAtMs: claim.atMs, slack: claim.slack,
    });
  }

  /**
   * Claim bookkeeping in the order the events came: a waiting run's bind must be
   * written before its own session:started reads it.
   */
  let claimOps: Promise<void> = Promise.resolve();
  function serialClaimOp(op: () => Promise<void>): Promise<void> {
    const next = claimOps.then(op);
    claimOps = next.catch(() => undefined);
    return next;
  }

  /** The run ended. Everything a human or a later run needs, recorded once. */
  async function onRunSettled(
    task: Task,
    outcome: { status: 'ok' | 'error'; error?: string },
    /** When the run ended: a host's result read back late (a leader that was away) keeps its own time. */
    endedAtMs: number = Date.now(),
  ): Promise<void> {
    if (settledTasks.has(task.id)) return;
    // COMPLETE is terminal, so a task already there was settled by an earlier
    // process (a restart mid-run) and re-doing the journal would duplicate a line.
    if (task.phase === 'COMPLETE') { settledTasks.add(task.id); return; }
    settledTasks.add(task.id);
    settled += 1;

    const startedAtMs = createdAtMs(task);
    const nowMs = endedAtMs;

    try {
      await completeTask(task.id);
    } catch (err) {
      log.cron.warn('triage: could not complete the run task', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }

    const journal: JournalOutcome = {
      atMs: startedAtMs,
      taskId: task.id,
      taskTitle: task.title ?? '',
      status: outcome.status,
      durationMs: Math.max(0, nowMs - startedAtMs),
      ...(outcome.error ? { error: outcome.error } : {}),
    };
    const line = triageJournalLine(journal);
    try {
      const notePath = await writeJournal(line, nowMs);
      log.cron.info('triage: run recorded in the journal', { taskId: task.id, notePath });
    } catch (err) {
      log.cron.warn('triage: journal append failed', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      await recordOutcome(journal);
    } catch (err) {
      log.cron.debug('triage: could not record the run outcome on the routine', {
        taskId: task.id, error: err instanceof Error ? err.message : String(err),
      });
    }

    // SOFT check, never a retry. A run that did not rewrite State.md still did
    // everything else it did, and re-running it would send its letters twice.
    const updatedMs = await readStateUpdatedMs(home);
    if (updatedMs === undefined || updatedMs < startedAtMs) {
      log.cron.warn('triage: the run did not update State.md — the next envelope will say so', {
        taskId: task.id, startedAtMs, stateUpdatedMs: updatedMs,
      });
      await markTriageStateStale(home);
    }
  }

  function handler(event: BusEvent): void {
    if (stopped) return;
    handled += 1;
    // Read at the event, before anything awaits: the recovery lets go of a session on this same event.
    const eventSid = (event.data as { sessionId?: string } | undefined)?.sessionId;
    const recoveryHeld = event.name !== EventNames.TASK_CREATED && !!turnMidWorkNow(eventSid);
    // The interest is a prefix list: `session:started` must not stand for another name.
    if (event.name !== EventNames.TASK_CREATED && event.name !== EventNames.SESSION_STARTED
      && event.name !== EventNames.TASK_UPDATED
      && event.name !== EventNames.SESSION_RESULT && event.name !== EventNames.SESSION_ERROR) return;
    // Taken in emit order, before anything awaits (serialClaimOp).
    const claimOp = event.name === EventNames.TASK_CREATED
      ? (() => {
        const data = event.data as { task?: Task; deferredStart?: boolean } | undefined;
        const task = data?.task;
        if (!isTriageRunTask(task)) return null;
        rememberRunTask(task!.id);
        return serialClaimOp(() => onRunTaskCreated(task!, data?.deferredStart === true));
      })()
      : event.name === EventNames.SESSION_STARTED
        ? (() => {
          const taskId = (event.data as { taskId?: string } | undefined)?.taskId;
          return taskId ? serialClaimOp(() => onRunStartEvidence(taskId)) : null;
        })()
        : event.name === EventNames.TASK_UPDATED
          ? (() => {
            // Cheap in-memory test first: task:updated is frequent, and only a triage run
            // whose routine says started can settle a claim.
            const task = (event.data as { task?: Task | null } | undefined)?.task;
            if (!task || !isTriageRunTask(task) || task.routine_start?.state !== 'started') return null;
            return serialClaimOp(() => onRunStartEvidence(task.id, task));
          })()
          : undefined;
    if (claimOp === null) return;
    void (async () => {
      try {
        if (claimOp !== undefined) {
          await claimOp;
          return;
        }
        const data = event.data as {
          taskId?: string; isError?: boolean; result?: string; error?: string;
          teamActive?: boolean; backgroundActive?: boolean; detachedBgActive?: boolean;
        } | undefined;
        const taskId = data?.taskId;
        if (!taskId) return;
        // A quiet turn (Walnut's idle compaction) neither finishes nor fails the run.
        if (isQuietTurn((event.data as { sessionId?: string } | undefined)?.sessionId, (event.data as { turnGen?: number } | undefined)?.turnGen)) return;
        // An intermediate result: a team or a background set is still working, so
        // the turn is not over and calling the run finished would be a lie.
        if (data?.teamActive || data?.backgroundActive || data?.detachedBgActive) return;
        if (settledTasks.has(taskId)) return;
        await seedRunTasks();
        if (!runTasks.has(taskId)) return;
        const task = await getTask(taskId);
        if (!isTriageRunTask(task)) return;
        const endedAtMs = event.timestamp || Date.now();
        if (event.name === EventNames.SESSION_ERROR) {
          await onRunSettled(task!, { status: 'error', error: data?.error }, endedAtMs);
          return;
        }
        // A turn that ended on "Prompt is too long" answered nothing: the context recovery compacts and
        // resends, and the turn that answers settles the run (2026-11-06; a run it gives up on stays
        // open as the error it is).
        if (recoveryHeld || await turnEndAnsweredNothing(eventSid, { event: 'result', isError: !!data?.isError, result: data?.isError ? data.result : undefined })) return;
        await onRunSettled(task!, data?.isError
          ? { status: 'error', error: data?.result }
          : { status: 'ok' }, endedAtMs);
      } catch (err) {
        log.cron.warn('triage: run bookkeeping failed', {
          event: event.name, error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  }

  bus.subscribe(TRIAGE_RUNS_SUBSCRIBER, handler, {
    global: true,
    interest: [EventNames.TASK_CREATED, EventNames.TASK_UPDATED, EventNames.SESSION_STARTED, EventNames.SESSION_RESULT, EventNames.SESSION_ERROR],
    // A boot subscriber: a session that ends during the boot still closes out its run (event-bus-boot-window.ts).
    bootReplay: true,
  });
  // A run held for the context recovery (above) whose recovery failed: it settles as that error.
  const removeRecoveryFail = addContextRecoveryFailListener(({ taskId, reason }) => {
    if (stopped || !taskId || settledTasks.has(taskId)) return;
    void (async () => {
      await seedRunTasks();
      if (!runTasks.has(taskId)) return;
      const task = await getTask(taskId);
      if (isTriageRunTask(task)) await onRunSettled(task!, { status: 'error', error: `Prompt is too long. ${reason}` });
    })().catch((err) => log.cron.warn('triage: run not settled after a failed context recovery', {
      taskId, error: err instanceof Error ? err.message : String(err),
    }));
  });

  const handle: TriageRunsHandle = {
    async settleIdle(task: Task) {
      if (stopped || !isTriageRunTask(task)) return;
      await onRunSettled(task, { status: 'ok' });
    },
    stop() {
      stopped = true;
      settledTasks.clear();
      runTasks.clear();
      seeding = null;
      bus.unsubscribe(TRIAGE_RUNS_SUBSCRIBER);
      removeRecoveryFail();
      if (active === handle) active = null;
    },
    stats() {
      return { handled, acked, settled, known: runTasks.size };
    },
  };
  active = handle;
  log.cron.debug('triage: run bookkeeping armed');
  return handle;
}

/**
 * Put the run's verdict on the routine's card.
 *
 * Best effort by design: the routine may have been deleted while the run was
 * still going, and the journal note is the durable record either way.
 */
async function defaultRecordOutcome(outcome: JournalOutcome): Promise<void> {
  const { getCronService } = await import('../../web/routes/cron.js');
  const service = getCronService();
  if (!service) return;
  const { findTriageRoutine } = await import('./bootstrap.js');
  const job = findTriageRoutine(await service.list({ includeDisabled: true }));
  if (!job) return;
  const { auditDelivery } = await import('../cron/trigger-audit.js');
  await service.recordRunOutcome(job.id, {
    atMs: outcome.atMs,
    outcome: 'fired',
    durationMs: outcome.durationMs,
    ...(outcome.error ? { error: outcome.error.slice(0, 300) } : {}),
    delivery: auditDelivery({
      status: outcome.status,
      retry: false,
      // The FULL task id stays in the summary the merge replaces, so this row is
      // still findable by `ref` afterwards (a second outcome, a human grepping).
      summary: `${outcome.taskTitle} (task ${outcome.taskId}) ${outcome.status === 'ok' ? 'ended ok' : 'failed'}`,
      ...(outcome.error ? { error: outcome.error } : {}),
    }),
    // No `injected` on purpose: the dispatch row already holds the batch preview,
    // which is the answer to "what did this run read". Setting it here would
    // replace that with the task title.
    // The task id is how the right row is found: the claude-code executor puts it
    // in the dispatch summary, and two runs a minute apart make "the newest row"
    // the wrong answer.
  }, outcome.taskId);
}

/** The live handle, when the subscriber runs (it runs on the primary only). */
export function activeTriageRuns(): TriageRunsHandle | null {
  return active;
}

/** Tests only: the live handle. */
export function getTriageRunsHandleForTesting(): TriageRunsHandle | null {
  return active;
}
