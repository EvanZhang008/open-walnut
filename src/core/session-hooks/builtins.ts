/**
 * Built-in session hooks.
 *
 * These are the default hooks that ship with Walnut.
 * They can be overridden or disabled via config.
 */

import { withoutCredentials } from '../credential-text.js';
import { maskRemembering } from '../credential-originals.js';
import fs from 'node:fs';
import { isSupersededSession } from '../sessions/engine-switch-marker.js';
import path from 'node:path';
import { bus, EventNames } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { hostTryLevel } from '../session-channel/leader-links.js';
import { buildTitleQuestion } from '../session-title-backend.js';
import { cleanTitle, cleanTitleAnswer, screenTitle } from '../title-answer.js';
import { configuredUiLanguage, nonEnglishUiLanguage, uiLanguageName } from '../ui-language.js';
import { cutEnd, cutStart } from '../text-cut.js';
import { NOT_THE_USERS_DECISION, USER_KINDS, USER_KIND_WORDS, userKindFromLine } from '../org/user-kind.js';
import type { SessionRecord, Task } from '../types.js';
import type { StatusReport, TaskBrief, WaitKind } from '../user-status.js';
import { choiceCountHolds } from '../ask-choice-count.js';
import { recommendedFirst } from '../ask-options.js';
import { askedDecisionIn } from '../ask-decision.js';
import type { SubtaskNoticeKind } from '../sessions/subtask-notices.js';
import type {
  SessionHookDefinition,
  OnTurnCompletePayload,
  OnTurnErrorPayload,
  OnMessageSendPayload,
  OnToolUsePayload,
  TaskHookContext,
} from './types.js';
import { engineCaps, isAcpEngine } from '../agents/engine-registry.js';
import { linkMadeHook } from '../link-made-hook.js';
import { realUseHook } from '../usage-watch/session-hook.js';
import { toDisplayedUserText } from '../sessions/reference-cards.js';
import { isEndpointUnreachableError } from '../sessions/endpoint-wait-takes.js';
import { endpointWaitEnabled } from '../sessions/endpoint-unreachable.js';
import { isAwaitingTurnEnd } from '../sessions/self-complete-stop.js';
import { agentMemoryPrompt, applyAgentMemoryAnswer, keepsAgentMemory, readAgentMemoryField, splitAgentMemory } from '../sessions/agent-memory.js';
import { setReportPending, __resetReportPending } from '../sessions/report-pending.js';
import { endSaid, lastTurnEnd, latestEnd, noteTurnEnd, persistTurnEnd, resetTurnEnds, SAME_END_MS, settledEndAt, turnBegan } from '../sessions/turn-ends.js';
import { settleAnnouncer } from '../sessions/turn-end-announcers.js';
import { detachTurnWork } from './detached-turn-work.js';
import { armStatusQuestion, cancelStatusQuestion, statusQuestionOwns, applyStatusAnswer, routerScopedStatus } from '../sessions/status-question.js';
import { wordOnAll } from '../sessions/status-marker.js';
import { sentByPerson } from '../sessions/send-sent-by.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { LETTER_ID_SRC } from '../../lib/letter-id-shape.js';

/** The summary's own hold on the report: a session whose status the turn-end side question asks
 *  (sessions/status-question.ts) has its report pending kept by that ask instead. */
function setSummaryReportPending(sessionId: string, on: boolean): void {
  if (!statusQuestionOwns(sessionId)) setReportPending(sessionId, on);
}

// ── Triage dedup state ──
// Prevents burst triage dispatches when daemon replays old JSONL events after
// server restart (same session:result emitted N times in milliseconds).
// Key: "sessionId:taskId", Value: last dispatch timestamp.
const triageLastDispatch = new Map<string, number>();
const TRIAGE_COOLDOWN_MS = 5_000; // 5 seconds — normal triage cycle takes 10-30s

// ── Summary trailing-debounce state ──
// Asking the session for a self-report on EVERY turn during an interactive
// back-and-forth is pointless churn. Instead we trailing-debounce: each
// turn-complete (re)arms a per-session timer; a user message cancels it (interaction
// is ongoing). The summary work fires ONCE only after the session has been quiet for
// the configured window — which is also the best available approximation of "the
// session finished" on a long-running CLI (the only real end-signal is the 2h idle
// reap). Key: sessionId, Value: pending timer. The map self-bounds: every armed
// timer either fires (and self-deletes) or is cancelled (and deletes).
const triageDebounceTimers = new Map<string, NodeJS.Timeout>();
const DEFAULT_TRIAGE_DEBOUNCE_MS = 4 * 60_000; // 4 minutes
// There is no fast path for the first note (an empty note does not shorten the
// window): it waits the SAME quiet window as every other fire, because an early
// fire mid-burst captures a half-done state. The UI placeholder covers the
// blank-note period instead.

// ── Notify dedup ──
// The self-report's PHASE_SIGNAL drives notification via a deterministic lookup
// (see decideNotify). A stuck session can re-emit the same signal every quiet
// period (verify-fail on every retry) — remember the last notified signal per
// session:task and suppress repeats. A DIFFERENT signal resets the gate.
const lastNotifiedSignal = new Map<string, string>();

/** Test-only: reset per-process triage state so unit tests are order-independent. */
export function __resetTriageRateLimiter(): void {
  triageLastDispatch.clear();
  lastNotifiedSignal.clear();
  selfReportInFlight.clear();
  triageRuns.clear();
  resetTurnEnds();
  finalSummaries.clear();
  finalSummaryWaiters.clear();
  __resetReportPending();
}

/** Test-only: clear ONLY the dispatch cooldown, keeping the in-flight set —
 *  lets tests fire back-to-back runTriage calls to assert single-flight. */
export function __clearTriageCooldown(): void {
  triageLastDispatch.clear();
}

/** Cancel a pending debounced triage for a session — used when the user resumes
 *  interaction (message-send), so a mid-conversation triage never fires. */
function cancelPendingTriage(sessionId: string): void {
  const t = triageDebounceTimers.get(sessionId);
  if (t) {
    clearTimeout(t);
    triageDebounceTimers.delete(sessionId);
    if (!triageRuns.has(sessionId)) setSummaryReportPending(sessionId, false);
  }
}

// ── Session self-report (side_question / "/btw") ──
// The SESSION ITSELF is the sole summarizer: we ask it for a structured self-report
// via the native Claude Code side_question control protocol (askSideQuestion). The
// session has its full context in-cache, so it's the authoritative source and the
// marginal cost is ~zero (rides the session's own prompt cache). The answer is NOT
// added to the session transcript.
//
// There is deliberately NO fallback summarizer agent — the session writes the summary
// and the deterministic PHASE_SIGNAL lookup below decides phase/notify. Full rationale
// + the 4-model eval evidence: docs/decision/summarizer-self-report.md.
// Do not re-introduce a summarizer/notify-deciding model without reading it. If the
// session is dead when the quiet-period fires, we skip; the next turn's report (which
// merges against the fed-back summary) covers the gap. A session stopping because it
// completed its own task has no next turn, so it is asked before the stop
// (awaitFinalSummary).
//
// TIMEOUT IS A LEAK GUARD, NOT A QOS KNOB. Nothing is held while we await the answer
// (no lock, no event-loop time) — the only reason to time out at all is to not leak a
// pending promise on a CLI that died mid-question. Measured answer latency is 6-18s
// with a long tail when the CLI is mid-turn (it answers control requests only between
// turns, and the answer then reflects the LATEST context — strictly better). A tight
// timeout here silently starved sessions of summaries (2026-07: 20s cut off ~60% of
// fires on remote hosts). Keep this in MINUTES.
const SELF_REPORT_TIMEOUT_MS = 10 * 60_000;

// Single-flight: at most ONE pending self-report question per session. If the previous
// ask is still awaiting an answer when a new debounce fires, asking again is pointless —
// the pending one will be answered from the session's newest context anyway (covers the
// new turns), and double-asking just queues duplicate control requests on the FIFO.
const selfReportInFlight = new Set<string>();

// The runTriage in progress per session, so a stop can wait for the ask it holds.
// `final` marks a final summary (below) and the turn generation it was asked for.
const triageRuns = new Map<string, { run: Promise<void>; final?: { gen: number | undefined } }>();

const TRIAGE_TURN_WAIT = {
  /** A turn running when the summary's window ends: look again after this long (never a spin on a 0 window). */
  recheckMs: 30_000,
  /** Past this a turn still read as running is no reason to wait (a stuck ACP activity): ask anyway. */
  maxMs: 30 * 60_000,
};
let triageTurnWait = TRIAGE_TURN_WAIT;

/** Test-only: shorten (or restore, with no argument) the summary's wait on a running turn. */
export function __setTriageTurnWait(limits?: Partial<typeof TRIAGE_TURN_WAIT>): void {
  triageTurnWait = { ...TRIAGE_TURN_WAIT, ...limits };
}

/**
 * The summary's quiet-window timer. A turn running when it ends is never asked mid-turn: a send
 * that is no person's words no longer cancels this timer (messageSendTriageHook), so the turn it
 * started may still run, and an ACP engine answers a hidden request with a turn of its own. That
 * turn's own end re-arms the summary; until then the timer looks again every recheckMs, and the
 * report reads pending no more meanwhile (the status question's rule, status-question.ts), for at
 * most maxMs (TRIAGE_TURN_WAIT).
 */
function armTriageTimer(p: OnTurnCompletePayload, delayMs: number, waitedMs = 0): void {
  const timer = setTimeout(() => {
    triageDebounceTimers.delete(p.sessionId);
    // A leader switch's stop began: this server writes no more task notes (the summary writes one).
    if (homeWritesStopped()) return;
    void (async () => {
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      if (triageDebounceTimers.has(p.sessionId)) return; // a turn end re-armed it meanwhile
      if (sessionRunner.isTurnRunning(p.sessionId) && waitedMs < triageTurnWait.maxMs) {
        armTriageTimer(p, triageTurnWait.recheckMs, waitedMs + triageTurnWait.recheckMs);
        if (!triageRuns.has(p.sessionId)) setSummaryReportPending(p.sessionId, false);
        return;
      }
      await startTriage(p);
    })().catch(() => {});
  }, delayMs);
  timer.unref?.(); // don't keep the process alive for a pending triage
  triageDebounceTimers.set(p.sessionId, timer);
}

function startTriage(p: OnTurnCompletePayload, final?: { gen: number | undefined }): Promise<void> {
  const running = triageRuns.get(p.sessionId);
  // Single-flight: its answer covers this turn too. Not for a final summary,
  // which must be asked after its own turn ended: an ask still out for an
  // earlier turn (or sent mid-turn by the quiet timer) is answered first, and
  // then the last turn is asked about. The same turn's second onTurnComplete
  // (session:result, then session:turn-settled) reuses its run.
  if (running && (!final || (running.final && running.final.gen === final.gen))) return running.run;
  const begin = () => runTriage(p, { final: !!final });
  const run = (running ? running.run.catch(() => {}).then(begin) : begin()).finally(() => {
    if (triageRuns.get(p.sessionId)?.run === run) triageRuns.delete(p.sessionId);
    setSummaryReportPending(p.sessionId, triageDebounceTimers.has(p.sessionId) || triageRuns.has(p.sessionId));
  });
  triageRuns.set(p.sessionId, { run, final });
  setSummaryReportPending(p.sessionId, true);
  return run;
}

async function liveTurnGen(sessionId: string): Promise<number | undefined> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  return sessionRunner.findSessionByClaudeId(sessionId)?.turnGen;
}

// ── Final summary (sessions/self-complete-stop.ts) ──
// A session that completed its own task stops when the turn ends, and nothing
// answers a self-report after that. So that turn's summary skips the debounce,
// and the stop waits for it. Keyed by session; `at` and the runner's turn
// generation `gen` tell the turn that just ended from an earlier one (a
// background command's follow-up turn ends after the turn that completed the task).
const finalSummaries = new Map<string, { run: Promise<void>; at: number; gen: number | undefined }>();
const finalSummaryWaiters = new Map<string, () => void>();
const FINAL_SUMMARY_LIMITS = {
  /** The turn's onTurnComplete is dispatched from the same result as the turn
   *  end, so it has normally started the run already; a turn that never
   *  completes one (an error, a background follow-up) stops after this. */
  startMs: 10_000,
  /** An idle CLI answers in 6-18s; past this the stop goes ahead without it. */
  finishMs: 3 * 60_000,
};
let finalSummaryLimits = FINAL_SUMMARY_LIMITS;

/** Test-only: shorten (or restore, with no argument) the final-summary waits. */
export function __setFinalSummaryLimits(limits?: Partial<typeof FINAL_SUMMARY_LIMITS>): void {
  finalSummaryLimits = { ...FINAL_SUMMARY_LIMITS, ...limits };
}

/**
 * Wait for the summary of the turn that just ended, before its session stops.
 * Resolves 'done' when it finished, 'none' when no summary runs for it (the
 * summary hook is off, or the turn produced no onTurnComplete), 'timeout' when
 * it outlived the finish limit.
 */
/** Will the summary hook summarize a final turn of this session here (it is on, and does not skip such a session)? */
export async function finalSummaryRunsFor(session: SessionRecord | null | undefined): Promise<boolean> {
  const { getSessionHookDispatcher } = await import('./index.js');
  if (!getSessionHookDispatcher()?.getHooks().some((h) => h.id === turnCompleteTriageHook.id)) return false;
  if (!session?.taskId) return false;
  return !isChatLaneSession(session) && session.provider !== 'embedded';
}

export async function awaitFinalSummary(sessionId: string, since: number): Promise<'done' | 'none' | 'timeout'> {
  const { getSessionHookDispatcher } = await import('./index.js');
  if (!getSessionHookDispatcher()?.getHooks().some((h) => h.id === turnCompleteTriageHook.id)) return 'none';
  const gen = await liveTurnGen(sessionId);
  const fresh = () => {
    const entry = finalSummaries.get(sessionId);
    return entry && entry.at >= since && (entry.gen === undefined || gen === undefined || entry.gen === gen)
      ? entry : undefined;
  };
  let entry = fresh();
  if (!entry) {
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); finalSummaryWaiters.delete(sessionId); resolve(); };
      const timer = setTimeout(done, finalSummaryLimits.startMs);
      timer.unref?.();
      finalSummaryWaiters.set(sessionId, done);
    });
    entry = fresh();
    if (!entry) return 'none';
  }
  finalSummaries.delete(sessionId);
  let timer: NodeJS.Timeout | undefined;
  const finished = await Promise.race([
    entry.run.then(() => true, () => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), finalSummaryLimits.finishMs);
      timer.unref?.();
    }),
  ]);
  clearTimeout(timer);
  return finished ? 'done' : 'timeout';
}

/** The stop is over: drop what its turn left (a duplicate onTurnComplete after the wait). */
export function forgetFinalSummary(sessionId: string): void {
  finalSummaries.delete(sessionId);
}

export { NOTE_REORG_CAP, noteShrinkRejected } from '../note-budget.js';
import { NOTE_REORG_CAP, managedNoteLength, noteShrinkRejected, noteSectionSizes, recordReorgOutcome } from '../note-budget.js';

export { NOTE_SECTIONS, parseNoteSections, type NoteSection } from '../note-sections.js';
import { KEPT_ENTRIES_HEADER, NOTE_SECTIONS, RECORD_SECTIONS, joinNote, linesLeftOut, parseNoteSections, splitNote, type NoteSection } from '../note-sections.js';
import { isTaskSyncError } from '../task-sync-error.js';

/** Report label per note section (what the session answers with). */
const NOTE_LABELS: Record<NoteSection, string> = {
  'Executive Summary': 'EXEC_SUMMARY',
  'User Request': 'USER_REQUEST',
  'Context': 'CONTEXT',
  'Progress': 'PROGRESS',
  'References': 'REFERENCES',
  'Work Log': 'WORK_LOG',
};

/** Legacy report label accepted per section: sessions mid-turn when the rename
 *  shipped still answer with the old label. */
const LEGACY_NOTE_LABELS: Partial<Record<NoteSection, string>> = {
  'User Request': 'GOAL',
};

/** A case-insensitive regex FRAGMENT for a label pattern, done by expanding each
 *  letter into a two-letter class instead of turning on the `i` flag: the field
 *  terminator (NEXT_LABEL_LOOKAHEAD) is a list of ALL-CAPS labels and must stay
 *  case-sensitive — with `i` on, an ordinary prose line inside a section's content
 *  ("progress: good") would be read as the next label and cut the field short. */
function caseInsensitiveFragment(pattern: string): string {
  return pattern.replace(/[a-zA-Z]/g, (ch) => `[${ch.toUpperCase()}${ch.toLowerCase()}]`);
}

/** Alternate SPELLINGS accepted for a section's report label, as a regex fragment.
 *
 *  Real reports drift on the summary label specifically: sessions write the prose
 *  name ("EXECUTIVE SUMMARY") instead of the prompt's `EXEC_SUMMARY`, or use the
 *  label as a bare heading with the text on the next line and no colon at all
 *  ("EXEC_SUMMARY\nThe session was asked to…"). Both parsed as NOTHING, and since
 *  the summary is the FIRST label, a whole otherwise-perfect report was logged
 *  UNPARSEABLE and the task note went unwritten.
 *
 *  Deliberately an explicit variant LIST, not a loosened parser: only these
 *  spellings map onto the section, and only for the section that names them. */
const SECTION_LABEL_VARIANTS: Partial<Record<NoteSection, string>> = {
  'Executive Summary': 'EXEC(?:UTIVE)?[ _]?SUMMARY',
};

/** The main agent's NOTE is its tracking note (sessions/session-context.ts 2g): a
 *  ledger of what it handed to whom, not a log. Its Work Log had grown to 11k chars
 *  of request ids (rq-…), because the generic contract says to keep every request
 *  id; for Main those are delivery plumbing, not references. Overrides the generic
 *  rules below where they differ, including the reorganize's keep-every-id rule. */
const MAIN_NOTE_CONTRACT = `
This is the MAIN AGENT's task: its NOTE is the user's tracking note for everything it handed off, and these rules override the generic ones below where they differ. PROGRESS is the ledger, one bullet per item the user asked for: "- [STATUS] <what the user wants> — owner: <task title> (<task id>); waits on: <the user's decision | that task's reply | nothing>; decided: <what the user already decided, or none>". An item the user has the result of, or whose task is COMPLETE, becomes one short [DONE] line (a COMPLETE task is verified by the user: never "waits on: the user's check"); fold old [DONE] lines into EXEC_SUMMARY. Request and message ids (rq-…, qm-…) are NOT external ids here: never write them in any section, and remove the ones already there. WORK_LOG keeps only the user's decisions and their reasons, one compressed line each; no play-by-play. The user's lasting rules and preferences belong in memory, not here.`

/** The report of an ACP session whose task is COMPLETE had to start its worker again
 *  (completing the task stopped it): stop it once the report is in. 2026-11-01: a
 *  completed OpenCode task's worker stayed up idle after its summary. A session that
 *  completed its own task is stopped by its own wait (sessions/self-complete-stop.ts). */
async function stopAcpWorkerOfCompletedTask(sessionId: string, taskId: string): Promise<void> {
  try {
    if (isAwaitingTurnEnd(sessionId)) return;
    const { getSessionByClaudeId, completeTaskSessions } = await import('../session-tracker.js');
    if (!isAcpEngine((await getSessionByClaudeId(sessionId))?.engine)) return;
    const { getTask } = await import('../task-manager.js');
    if ((await getTask(taskId)).phase !== 'COMPLETE') return;
    // Marks the record stopped and stops the worker; a record still reading stopped is skipped there.
    if (await completeTaskSessions([sessionId]) > 0) return;
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    const live = sessionRunner.findAcpSession(sessionId);
    if (live?.workerLive) await live.gracefulStop();
  } catch (err) {
    log.session.warn('turn-complete-summary: stopping a completed task\'s ACP worker failed', {
      sessionId, taskId, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * The note's items only the user can do or decide ("- [WAIT] You: ..."), in the user's language: Walnut
 * puts them on the user's Needs you when a close is held for them (sessions/owed-to-user.ts), so an item
 * such as "[WAIT] You: choose a color for the shed" must not stay in English for a user of another
 * language, even where the rest of the note is English. Only for a task no outside service syncs, whose
 * content rules may ask for English.
 */
export function youItemsLanguage(uiLang: string): string {
  return ` In NOTE's PROGRESS, the words after "You:" (an item only the user can do or decide; Walnut shows it on the user's Needs you) are the user's too: write them in ${uiLanguageName(uiLang)}, and write an existing "You:" item that is in another language again in it; the label before it ("[WAIT] You:") stays as it is.`
}

/**
 * What the summary is told about the note's kept entries: they exist, they are not its to change, and
 * their newest KEPT_ENTRIES_SHOWN characters to read. With none shown, a line added in the Note box would
 * never reach the session; the budget is there so that not all of them are fed again on every fire.
 */
export function keptEntriesLine(entries: string): string {
  // From a line's start where the tail holds one; never from the middle of a character (text-cut.ts cutStart).
  const newest = entries.length > KEPT_ENTRIES_SHOWN
    ? entries.slice(cutStart(entries, entries.length - KEPT_ENTRIES_SHOWN)).replace(/^[^\n]*\n/, '')
    : entries;
  return `The note also holds ${entries.length} characters of entries under "${KEPT_ENTRIES_HEADER}" (added with task_note_write mode append, or by the user). Walnut keeps them word for word: they count in no budget and no answer of yours changes them, so never copy them into a section. ${newest.length < entries.length ? 'The newest of them' : 'They are'}, to read only (a line the user added may change what PROGRESS or EXEC_SUMMARY should say):
<kept_entries>
${newest}
</kept_entries>`;
}

/** How much of the kept entries the summary is shown: the newest, so a line the user just added is read; the rest costs no fire. */
export const KEPT_ENTRIES_SHOWN = 1200;

/** Build the self-report prompt. `existingNote` is injected so the session works
 *  DELTA-FIRST against the task's living NOTE — this is what survives multi-day
 *  sessions and compactions: the prior note is re-fed every time, so the session
 *  never needs to remember the task's beginning. Cheap-by-default protocol: most
 *  sections answer `unchanged`; Work Log appends one entry; Progress is rewritten
 *  only when a workitem's status actually moved. */
export function buildSelfReportPrompt(
  existingNote?: string,
  currentTitle?: string,
  opts?: {
    uiLanguage?: string; mainAgent?: boolean; complete?: boolean;
    /** The task syncs to no outside service (its source is local): the note's "You:" items are written in his language. */
    localNote?: boolean; memory?: { title: string; current?: import('../sessions/agent-memory.js').AgentMemory };
    /** Ask the FOR_USER_* status lines too (default). False when the turn-end status question
     *  asked them already (sessions/status-question.ts). */
    status?: boolean;
    /** The task's link tags now, so LINKS can keep, drop or replace them. */
    links?: readonly { kind: string; target: string; name: string; user: boolean }[];
  },
): string {
  const withStatus = opts?.status !== false;
  const linksNow = opts?.links?.length
    ? `\nThe task's links now:\n${opts.links.map((l) => `- ${l.kind}: ${l.target} (${l.name})${l.user ? ' [added by the user, kept]' : ''}`).join('\n')}`
    : '';
  // Only the summary's part is shown and budgeted: the kept entries are the writers' (note-sections.ts).
  const { managed: existing, entries } = splitNote(existingNote?.trim() ?? '');
  const reorg = existing.length > NOTE_REORG_CAP;
  const keptEntries = entries ? `\n${keptEntriesLine(entries)}` : '';
  const title = currentTitle?.trim() ?? '';
  // OVERVIEW and RECAP are the two fields the user READS (the recap tip above
  // the composer), so they follow config.agent.language like the diff captions
  // do. The note stays English by contract: it is a search surface and a
  // hand-off document for a fresh AI, and plugin content rules validate it.
  const uiLang = nonEnglishUiLanguage(opts?.uiLanguage);
  const tipLanguage = uiLang
    ? `\n${withStatus ? 'OVERVIEW, RECAP, FOR_USER_ASK, FOR_USER_ASK_OWN, FOR_USER_ASK_OPTIONS, FOR_USER_ASK_MORE, FOR_USER_WAITING_ON, FOR_USER_NOW and FOR_USER_NEXT are' : 'OVERVIEW and RECAP are'} shown to the user in the UI: write them in ${uiLanguageName(uiLang)} (the user's display language), keeping identifiers, file names, and technical terms in their original form${withStatus ? '; the kind word that starts FOR_USER_WAITING_ON (outside, task, lead, machine, own) and the kind word that starts FOR_USER_ASK_OWN stay in English, followed by ":"' : ''}.${opts?.localNote ? youItemsLanguage(uiLang) : ''} Every other field stays English.`
    : '';

  let noteBlock: string;
  if (!existing) {
    noteBlock = `The task NOTE ${entries ? 'has no sections yet' : 'is EMPTY'}. Answer ALL sections now (label + content each; REFERENCES may be \`unchanged\` when the task has no external references yet).${keptEntries}`;
  } else {
    noteBlock = `<existing_note>\n${existing}\n</existing_note>
For EACH of the labels answer \`unchanged\` OR the new content. If the note above is NOT yet in this sectioned structure, this is a MIGRATION: answer every section with content (REFERENCES only if the note carries references), preserving EVERY fact from the note above (facts may move between sections; none may be dropped).
NOTE BUDGET: ${existing.length}/${NOTE_REORG_CAP} chars used.${reorg ? `
The note is ${existing.length} chars — OVER the ${NOTE_REORG_CAP}-char budget. This fire is a MANDATORY REORGANIZE. Section sizes now, largest first: ${noteSectionSizes(existing)}. Cut the LARGEST sections first, wherever they are: answer each with new content that folds superseded, duplicated or narrated detail into fewer lines (References: one line per artifact, duplicates merged), and answer WORK_LOG with \`rewrite: <full section>\` that merges the OLDEST entries into consolidated ones (several old entries → one). This turn's own additions count too: cut more than you add. Target: bring the FULL note back under ${NOTE_REORG_CAP} chars — the note must come back SHORTER than it went in. HARD RULE: keep every external ID (tickets, request/approval ids, hosts, URLs), every decision+reason and every acceptance criterion of USER_REQUEST; commit hashes may be dropped; only drop process narration, dead-end play-by-play, and detail already superseded.` : ''}${keptEntries}`;
  }

  return `You just finished a turn. Answer, in this reply and as plain text with the labels below, how this task's NOTE changes: the single living document that lets a human (or a fresh AI with zero context) pick the task up. Walnut stores the note from your answer; never write it to a file and never use a tool for it. You have the full context: be the authoritative source. ${noteBlock}${opts?.mainAgent ? MAIN_NOTE_CONTRACT : ''}${opts?.complete ? `
This task is COMPLETE: the user closed it, so it is verified. Mark every PROGRESS item done, and never list a check, test or install by the user as pending or ask them to verify it.` : ''}

Section contract (plain text under each label, English, self-contained — never "this bug"/"the feature"). Style rules for ALL sections: any name a zero-context reader wouldn't know (project codenames, internal tools, niche libraries, team jargon) gets a FEW-WORDS parenthetical on first use — "walnut (a personal task manager)" — not a sentence of background; well-known public things (React, S3, GitHub) need none. Reference code by file path only, NEVER line numbers (they drift). Terse beats thorough-sounding.
EXEC_SUMMARY: For the HUMAN scanning: 2-4 plain sentences — what this task is + where it stands. No jargon. A task that grew to cover SEVERAL distinct workstreams (long sessions and forks often pivot) must mention EVERY workstream in one short clause each — never only the latest one. This summary is a primary search surface: dropping an earlier workstream makes that work unfindable ("which task removed X?" fails). If an earlier summary listed a workstream, keep it (compressed is fine, deleted is not).
USER_REQUEST: A concise, accurate restatement of what the user asked for — capture the intent faithfully but do NOT quote the user verbatim (raw messages carry typos and thinking-out-loud; distill them). Include the acceptance criteria, detailed enough to be the search entry point. If the user changed direction, rewrite and keep a "(pivoted from: <old> — <why>)" trace inline.
CONTEXT: Background a newcomer needs: where the problem came from, why it matters, constraints, systems involved. Write once, keep frozen; only add when genuinely new background surfaced.
PROGRESS: HIGH-LEVEL status board, one BULLET per workitem/component: "- [STATUS] <workitem> — <detail>". STATUS is one of the plain-text labels wrapped in square brackets — [DONE] (finished), [WIP] (in progress), [TODO] (not started yet), [BLOCKED]/[WAIT] (blocked, or waiting on a human / review / deployment). Use the bracketed label text, NOT emoji. An item only the user can do or decide starts with "You:" (e.g. "- [TODO] You: approve the release"), so Walnut keeps the task open for it. Simple and concise — details belong in WORK_LOG, not here.
REFERENCES: The task's external-artifact index — one BULLET per referenced artifact this task touched or was driven by: tickets, issues, incident reports / postmortem analyses, tracking tasks, pull requests / code reviews, design docs, metrics pages, threads. Format: "- [<id or short name> — <title>](<url>) — <role in this task>" (markdown link when a URL exists; otherwise plain "- <id> — <title> — <role>"). The ID and the TITLE must both appear as plain text (people search by either). This is a curated INDEX, not a log: rewrite freely, dedupe, keep entries current; drop an entry only when it was superseded (keep a "(was: …)" trace). \`unchanged\` when this turn added no new reference AND when the task has no external references at all — never write "none"/"N/A" (it would become literal note content).
WORK_LOG: \`append: <one entry>\` — what you DID, what you FOUND (conclusions, gotchas, dead ends), the RESULT (key decisions + why). ALWAYS carry EXTERNAL ids — ticket ids, request ids, approval ids, PR links, incident ids — a reader can't re-derive those. NEVER include commit hashes (low value; git history has them). No timestamps. \`unchanged\` only if this turn produced nothing worth tracing.
NEVER delete facts: when something is superseded, update it in place and keep an "(was: …)" trace.

Then these status fields (same plain-label format):
${title ? `TITLE: The task's current title is: "${title}". Default answer: \`unchanged\` — a title should almost never change, and when it must, PREFER \`topic:\` over \`rewrite:\`: the original name is usually good, so keep it and add to it. Three exceptions: (a) the work CHANGED DIRECTION or gained a focus the title doesn't cover, or what the task DELIVERS now (your EXEC_SUMMARY, every workstream) is something a person describing it would not find under this title → answer \`topic: <1-3 words>\` naming that deliverable as a whole, never this turn's step (a task that grew from an API inventory into keeping the app up while the main computer sleeps is "· Sleep Failover", not "· Live E2E Isolation") (English Title Case, one word if it's enough). A SECOND deliverable someone handed you (another incident's fix, another review or ticket, another case that only shares a file, a package or a place) is no topic of this task: answer \`unchanged\` and tell its sender it belongs in a task of its own. It lands at the END as "<original title> · New Topic"; a title carries at most ONE such topic, so a newer one REPLACES the previous one, and the original head is NEVER dropped — it is the keyword people find the task by — so brevity is everything; (b) the title is VAGUE and you now know the real subject — it names only an activity or a source ("Handle Slack thread request", "Investigate the issue") because the first message was just a pointer, and this turn revealed what it's actually about → answer \`rewrite: <new title>\` naming the specific subject ("Oven timer Slack thread"), 2-6 words, no filler verbs like Handle/Process/Address. Do this the FIRST turn you know — a vague title is a bug, not something to preserve; (c) the title has grown long/stale/confusing as a whole → answer \`rewrite: <new title>\` (short, plain, still findable by someone searching for the ORIGINAL work). Never rewrite a title the human just set; when in doubt (except case b), \`unchanged\`.
` : ''}OVERVIEW: 1-2 short sentences — what this WHOLE session is about and where it stands overall, for a user re-opening it after a while ("Reworking the composer layout so the scrollbar ends at the last row; fix landed, waiting on review"). Always answer this; never "unchanged".
LINKS: The task's WHOLE list of links as it should read now, at most 3 (the user's own count too), the most important first: a code review or pull request it made or is driving and the ticket or issue behind it come first, then its design doc or thread and the documents the user reviews (an HTML explainer, a design doc, a plan, a report) by ABSOLUTE path, one per line: "- <kind>: <url or /absolute/path> (<name>)", kind says what it is in one lowercase word, two at most joined by a hyphen (issue, pr, cr, commit, ticket, incident, thread, design-doc, report, plan, notes), never a bare "file", "link" or file type; name says which one it is in 1 to 3 words that tell it from the task's other links ("Test matrix r5", "Fix plan r5b", "Retry design"). Never a screenshot or image, a log, a script, a config or a data file. Keep only links that still matter: drop one that no longer helps (a code review merged and deployed, a document a newer one replaced) to make room for one that does. Walnut removes the links it added that your list leaves out (never one the user added). Not every page you read or file you touched along the way. \`unchanged\` when the list stays as it is.${linksNow}
RECAP: ONE line, as simple as possible — what just happened in your latest turn(s), for a user re-opening this session ("Fixed the timeout bug, tests green, awaiting commit approval"). Always answer this; never "unchanged".${tipLanguage}
PHASE_SIGNAL: one of — plan-written | implement-done | reconfirmed | verify-pass | verify-fail | review-done | committed(<hash>) | conversational(user-asked-question).
STATUS: <succeeded|failed|blocked|waiting> — one sentence on what works / what doesn't.
WHAT_I_DID: 1-2 sentences, this turn's concrete change (used verbatim in notifications).
NEXT_STEPS: What you'd do next, or what you need from the human.
BLOCKERS: Anything blocking, or "none".
USER_INTENT: <question-pending | workflow-command | autonomous> — gist of user's last message.
VERIFIED: <ran-and-saw-pass | assumed | not-applicable>.
${withStatus ? FOR_USER_PROMPT : ''}${opts?.memory ? agentMemoryPrompt(opts.memory.current, opts.memory.title) : ''}`;
}

/** The exact labels emitted by buildSelfReportPrompt. Used to anchor extractField's
 *  field terminator so a wrapped value containing an unrelated ALL-CAPS "WORD:"
 *  line (e.g. "API:", "TODO:", "NOTE:") doesn't prematurely cut the field.
 *  TASK_SUMMARY / CHANGES_TRIED / ARTIFACTS are retired from the prompt but kept
 *  here as terminators so old buffered reports still parse.
 *  ⚠️ Adding a NOTE section requires syncing five places: NOTE_SECTIONS,
 *  NOTE_LABELS, the header regex in parseNoteSections, this list, and the prompt
 *  text — missing the regex silently dumps the new section into `preamble`;
 *  missing this list makes the new label bleed into the previous field. */
/** The four lines every task's status is shown from (src/core/user-status.ts). The user reads
 *  them on the Board, the Org page and the phone, so the plain-words rule is the point. */
export const FOR_USER_PROMPT = `Then these lines on how this task stands FOR THE USER, who reads them on their board without opening the session. Plain words a non-engineer understands: no codenames, abbreviations, ticket or test-run labels, commit hashes, file names or internal ids; one short sentence each.
FOR_USER_STATE: one of needs-you | working | waiting | done. First: when this turn answered the user's message or showed them something to read (an answer, a walkthrough, a result they asked for) and the task is not finished, it is needs-you, whatever the task waits on next; say that wait in FOR_USER_NEXT. A turn your wait clock or a trigger woke that only checked and found nothing new for the user (routine progress they did not ask to hear) shows them nothing: it is waiting (on what it still waits for) or working. needs-you also when the next move is the user's: something only they can give (input, a file or text to paste, a review, a decision, an approval, a login, an action on their device), even with no rush; a wait on the user is ALWAYS needs-you, never waiting (waiting takes the task off their list). A question for your lead or another task is waiting, not needs-you; so is a failure of the machine (a full disk, a Walnut restart, a lost connection to a host): that is waiting on machine, which Walnut and your lead retry once it clears. working while the task's own work goes on: you carry on by yourself right now, or a build, test run, CI run, deploy or land of your own change, or a subagent of yours, runs and you act on it when it ends (a background command, a trigger you armed on it or your wait clock brings you back). The work is not finished, so it is working even while your session sits idle; never park the task on it (no wait:true, no phase=WAITING: arm its watch with watches:"own"); say what runs in FOR_USER_NOW. waiting ONLY when nothing of this turn is for the user to read and the task is really blocked outside its own work: on a person (a CR or PR review, an approval, a Slack or mail reply), another team's pipeline, another task or your lead, or a time you were told to wait for; arm a trigger on it. done when what the task asked for is finished.
FOR_USER_ASK: needs-you only: the one thing the user must decide or do, as a question or an instruction ("Approve testing on your real iPhone?"). Never a step for your lead or another task (merge, land, deploy, review it): that is waiting, with FOR_USER_WAITING_ON lead: or task:. Otherwise none. Never a question your lead, a VP or Main already decided for the user (in a message to you, or what you recorded of it): act on that decision instead. Check first that it is still needed: the user may have done it outside Walnut (a sign-in in a terminal, a tap on the phone), and a stale ask is read to them as fact. When a script can tell it is done (a login works, a file appears, a review lands), arm a trigger on it (trigger_create, wait:false) so the ask clears the moment it is; Walnut also asks you to check it again every few hours. Write it to read on its own to someone who never saw this task (at most 120 characters): what the thing is and what you recommend, never "here", "this" or "this plan" alone; so they can answer with one click whenever that can work.
FOR_USER_ASK_OWN: needs-you with an ask only: which of the user's own kinds the ask is, then why in a few words, as "kind: why" ("spending: it buys a paid plan for the team"). The kind is one of ${USER_KINDS.join(' | ')}: ${Object.entries(USER_KIND_WORDS).map(([k, w]) => `${k} is ${w}`).join('; ')}. ${NOT_THE_USERS_DECISION} Never ask the user to look at, open or check something you can check yourself (if you lead, have a read-only subagent check it): do that, then report the result. With no kind of the user's own, Walnut drops the ask and reads the turn as a report to your lead, so write none rather than a weak kind.
FOR_USER_ASK_KIND: needs-you only: how the user answers: single | multi | text. Prefer a choice (single: pick one; multi: pick several) over text; text only when no short list of answers fits. Otherwise none.
FOR_USER_ASK_OPTIONS: single or multi only: 1 to 5 options worth choosing (one alone when it has one answer, as "Ready"), separated by " | ", each a few words naming its result ("Ship it under All devices"); put "(recommended)" after the one you recommend. No filler options: the user can always write their own words. Otherwise none.
FOR_USER_ASK_MORE: needs-you only, optional: the detail behind the ask that the summary leaves out (why it matters, what each option does), a few short sentences, with every code review, ticket, pull request or document it names as its full URL the user can click, and any picture or page by its absolute path. Otherwise none.
FOR_USER_WAITING_ON: waiting only: <outside | task | lead | machine | own>: on what exactly ("outside: the code review", "outside: the release team's pipeline", "task: the Bun migration lead's commit", "machine: 20 GB of free disk"). own: is your own build, test run, CI run, deploy, land or subagent, which the user reads as working ("own: the build of my change"). A wait on the user is needs-you, not here. Walnut parks the task only for one of these; anything else puts it back on the user's list. Otherwise none.
FOR_USER_NOW: where the work stands now.
FOR_USER_NEXT: who does what next ("You decide, then I run the tests", "I deploy once the tests pass").`;

const SELF_REPORT_LABELS = [
  'EXEC_SUMMARY', 'USER_REQUEST', 'GOAL', 'CONTEXT', 'PROGRESS', 'REFERENCES', 'WORK_LOG',
  'TITLE', 'OVERVIEW', 'LINKS', 'RECAP',
  'TASK_SUMMARY', 'WHAT_I_DID', 'STATUS', 'CHANGES_TRIED', 'PHASE_SIGNAL', 'NEXT_STEPS',
  'BLOCKERS', 'USER_INTENT', 'VERIFIED', 'ARTIFACTS',
  'FOR_USER_STATE', 'FOR_USER_ASK', 'FOR_USER_ASK_OWN', 'FOR_USER_ASK_KIND', 'FOR_USER_ASK_OPTIONS', 'FOR_USER_ASK_MORE', 'FOR_USER_WAITING_ON', 'FOR_USER_NOW', 'FOR_USER_NEXT', 'FOR_USER_OWED', 'FOR_USER_ASK_SAME', 'FOR_USER_ASK_ID', 'FOR_USER_ASK_NEW', 'FOR_USER_ASK_CLOSE_WHY', 'FOR_USER_THREAD', 'FOR_USER_THREAD_NEW', 'FOR_USER_THREAD_TITLE', 'FOR_USER_THREAD_SEEN', 'FOR_USER_ASK_THREAD', 'FOR_USER_BRIEF', 'AGENT_MEMORY',
] as const;
const NEXT_LABEL_LOOKAHEAD = `(?:${[
  ...SELF_REPORT_LABELS,
  // The accepted alternate spellings terminate a field too — otherwise the field
  // BEFORE an "EXECUTIVE SUMMARY" line would swallow the summary as its own content.
  ...Object.values(SECTION_LABEL_VARIANTS).map(caseInsensitiveFragment),
].join('|')})`;

/** A label line ends with the colon the prompt asks for — or with nothing at all.
 *  A bare label on its own line ("EXEC_SUMMARY\n<text>") is the other shape real
 *  reports arrive in, and it used to parse as a missing section. Content on the
 *  SAME line still requires the colon, so a prose line that merely starts with a
 *  label word ("STATUS quo unchanged") is never mistaken for a label. */
const LABEL_END = '(?::|(?=\\r?\\n)|$)';
const LABEL_END_IN_LOOKAHEAD = '(?::|\\r?\\n|$)';

/** Pull a single labeled field out of a self-report. Tolerant of leading bold
 *  markers and missing fields. Returns '' if absent. Exported for unit tests. */
export function extractField(report: string, label: string): string {
  // `label` is escaped defensively though all call sites pass constants.
  return extractLabeledField(report, label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/** extractField's engine, over a label PATTERN (an already-escaped literal, or one
 *  of the SECTION_LABEL_VARIANTS fragments).
 *
 *  Match "LABEL:" (or a bare "LABEL" line) at line start, optionally **bold**, and
 *  capture until the next KNOWN self-report label line or end of string. No 'm'
 *  flag — we want `$` to mean end-of-STRING so a multi-line field captures fully;
 *  the label start is anchored with (?:^|\n). Terminating only on the known label
 *  set (not any ALL-CAPS WORD:) preserves wrapped content like "...see API: notes"
 *  inside a field. */
function extractLabeledField(report: string, labelPattern: string): string {
  const re = new RegExp(
    `(?:^|\\n)[^\\S\\n]*\\*{0,2}(?:${labelPattern})\\*{0,2}[^\\S\\n]*${LABEL_END}`
    // A label bolded around its colon ("**LABEL:** value") closes its bold after the colon:
    // those two stars belong to the label, not the value (2026-10-26: every Brief Main wrote
    // that way opened with a stray "**" line). A value's own bold follows a space or newline.
    + `(?:\\*\\*(?=\\s))?`
    // Never past the line here: an empty labelled line would then read the next label line as its value.
    + `[^\\S\\n]*([\\s\\S]*?)`
    + `(?=\\n[^\\S\\n]*\\*{0,2}${NEXT_LABEL_LOOKAHEAD}\\*{0,2}[^\\S\\n]*${LABEL_END_IN_LOOKAHEAD}|$)`,
  );
  const m = report.match(re);
  return m ? m[1].trim() : '';
}

/** Whether a report field says nothing: missing, or exactly a token that means an empty field
 *  (`none`, `n/a`, `unchanged`). A value that only begins with one of them ("None of the tests ran") is a value. */
function saysNothing(text: string): boolean {
  return !text || /^[`"']?(none|n\/a|unchanged)[`"']?\.?$/i.test(text.trim());
}

/** 300-char cap per tip field: the recap tip (web/src/components/sessions/
 *  SessionRecapTip.tsx) renders the FULL text with wrapping — this server-side
 *  cap is what bounds each row to ~5 lines worst case. */
const RECAP_TIP_FIELD_MAX = 300;

/** The session-record patch a self-report's OVERVIEW / RECAP answers produce, or
 *  null when neither field carries new text. Each field is independent: an old
 *  or partial report that answers only RECAP still refreshes the recap, and a
 *  literal `unchanged` (which the prompt forbids) never overwrites stored text.
 *  Timestamps are set per field so the UI can tell a fresh recap from an old
 *  overview. Exported for unit tests. */
export function readRecapTipFields(
  report: string,
  now: Date = new Date(),
): Pick<SessionRecord, 'recap' | 'recapAt' | 'overview' | 'overviewAt'> | null {
  const read = (label: string): string | undefined => {
    const text = extractField(report, label).replace(/\s+/g, ' ').trim();
    if (saysNothing(text)) return undefined;
    // cutEnd keeps a surrogate pair whole.
    return text.slice(0, cutEnd(text, RECAP_TIP_FIELD_MAX));
  };
  const recap = read('RECAP');
  const overview = read('OVERVIEW');
  if (!recap && !overview) return null;
  const at = now.toISOString();
  return {
    ...(recap ? { recap, recapAt: at } : {}),
    ...(overview ? { overview, overviewAt: at } : {}),
  };
}

/** Longest FOR_USER_* line kept: one sentence, as the Board shows it. */
export const STATUS_FIELD_MAX = 240;

/** The FOR_USER_* lines as the task's status report, or null when the session did not
 *  answer FOR_USER_STATE (an older prompt, a malformed report): no state is ever guessed. */
/**
 * The kind word that starts a wait ("lead: the merge"). The colon may be full-width when the words
 * are CJK (2026-11-01: "lead\uff1a..." read as other, then its "waits for your call" words made a
 * wait on its lead Needs you).
 */
const WAIT_KIND_PREFIX_RE = /^(outside|own|task|time|machine|you|user|lead|other)\s*[:\uff1a]\s*(.+)$/i;
const LETTER_NAMED = new RegExp(LETTER_ID_SRC, 'i');
/** The kinds whose next move is another's than the user's: an "ask" naming one is a wait on it. */
const OTHERS_KINDS = new Set(['lead', 'task', 'outside', 'machine', 'own']);

export function readStatusReport(report: string, now: Date = new Date()): StatusReport | null {
  const read = (label: string): string | undefined => {
    const text = extractField(report, label).replace(/\s+/g, ' ').trim();
    if (saysNothing(text)) return undefined;
    return text.slice(0, cutEnd(text, STATUS_FIELD_MAX));
  };
  const stateWord = (read('FOR_USER_STATE') ?? '').toLowerCase();
  const state = stateWord.startsWith('needs') ? 'needs'
    : stateWord.startsWith('working') ? 'working'
    : stateWord.startsWith('waiting') ? 'waiting'
    : stateWord.startsWith('done') ? 'done' : null;
  if (!state) return null;
  const ask = read('FOR_USER_ASK');
  // An "ask" addressed to its lead or another task ("lead: merge and deploy it") is no ask of the
  // user: it is a wait on that task (2026-11-01: two workers' land asks to their lead read Needs you).
  const addressed = state === 'needs' && ask ? WAIT_KIND_PREFIX_RE.exec(ask) : null;
  if (addressed && OTHERS_KINDS.has(addressed[1].toLowerCase())) {
    const waitingOn = read('FOR_USER_WAITING_ON');
    const named = waitingOn ? WAIT_KIND_PREFIX_RE.exec(waitingOn) : null;
    return {
      state: 'waiting', at: now.toISOString(),
      waiting_kind: addressed[1].toLowerCase() as WaitKind,
      waiting_on: named && named[1].toLowerCase() === addressed[1].toLowerCase() ? named[2].trim() : addressed[2].trim(),
      ...(read('FOR_USER_NOW') ? { now: read('FOR_USER_NOW')! } : {}),
      ...(read('FOR_USER_NEXT') ? { next: read('FOR_USER_NEXT')! } : {}),
    };
  }
  // An ask that names no kind of the user's own is no ask of theirs (org/user-kind.ts): it reads as a
  // report to the task's lead, its words kept as what it waits on. A turn that answered the user's
  // message still lands on them (report-phase.ts answered_person), so nothing they asked is lost.
  const own = state === 'needs' && ask ? userKindFromLine(read('FOR_USER_ASK_OWN')) : null;
  if (own && !own.ok) {
    return {
      state: 'waiting', at: now.toISOString(), waiting_kind: 'lead', waiting_on: ask!, kindless_ask: true,
      ...(read('FOR_USER_NOW') ? { now: read('FOR_USER_NOW')! } : {}),
      ...(read('FOR_USER_NEXT') ? { next: read('FOR_USER_NEXT')! } : {}),
    };
  }
  const out: StatusReport = { state, at: now.toISOString() };
  if (state === 'needs' && ask) {
    out.ask = ask;
    if (own?.ok) out.ask_own = { kind: own.kind, why: own.why };
    Object.assign(out, readAskShape(report, read));
    // Its word on the asks its tree already holds (same-ask.ts): the same as one, or a different one.
    const same = (read('FOR_USER_ASK_SAME') ?? '').trim();
    // A task id as Walnut writes them (abcd1234-5678, or a UUID), wherever it stands in the line.
    const id = /\b([a-z0-9]{8}-[a-z0-9]{4}(?:-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{12})?)\b/i.exec(same)?.[1];
    // A request it handed a node above it (handed-asks.ts): `rq-` and 12 hex.
    const request = /\b(rq-[0-9a-f]{12})\b/i.exec(same)?.[1];
    // A card on a Threads list (org/card-pointer.ts), named over the task id beside it.
    const card = /\b(th-[0-9a-f]{6,32})\b/i.exec(same)?.[1];
    // An open letter (sessions/letter-pointer.ts): read first, since its id holds what reads as a task's.
    const letter = LETTER_NAMED.exec(same)?.[0];
    const apart = wordOnAll(same);
    if (apart) { if (apart === 'different') out.ask_distinct = true; }
    else if (request) out.same_as_request = request.toLowerCase();
    else if (letter) out.same_as = letter.toLowerCase();
    else if (card) out.same_as = card.toLowerCase();
    else if (id) out.same_as = id;
    // Its word on its own decision (ask-decision.ts), as said: the store resolves it (stampSaidDecision).
    const decisionId = read('FOR_USER_ASK_ID');
    const newFact = read('FOR_USER_ASK_NEW');
    if (decisionId) out.ask_id = decisionId;
    if (newFact) out.ask_new = newFact;
  }
  // Why the question it was asked about is over (open-ask-kept.ts), also beside another it asks now (sessions/hold-items.ts).
  const over = read('FOR_USER_ASK_CLOSE_WHY');
  if (over) out.close_why = over;
  const waiting = read('FOR_USER_WAITING_ON');
  if (state === 'waiting' && waiting) {
    const m = WAIT_KIND_PREFIX_RE.exec(waiting);
    const kind = m ? m[1].toLowerCase() : 'other';
    out.waiting_kind = (kind === 'user' ? 'you' : kind) as WaitKind;
    out.waiting_on = m ? m[2].trim() : waiting;
  }
  const nowLine = read('FOR_USER_NOW');
  if (nowLine) out.now = nowLine;
  const next = read('FOR_USER_NEXT');
  if (next) out.next = next;
  return out;
}

/** The ask's answer shape (AskForm in user-status.ts) from FOR_USER_ASK_KIND / _OPTIONS / _MORE:
 *  `yes-no`, `single`, `multi`, `text`; options split on `|` (or one per line), "(recommended)" marks one. */
function readAskShape(report: string, read: (label: string) => string | undefined): Pick<StatusReport, 'ask_kind' | 'ask_options' | 'ask_more'> {
  const out: Pick<StatusReport, 'ask_kind' | 'ask_options' | 'ask_more'> = {};
  const kindWord = (read('FOR_USER_ASK_KIND') ?? '').toLowerCase().replace(/[\s_/-]+/g, '');
  const kind0 = kindWord.startsWith('yes') ? 'yes_no'
    : kindWord.startsWith('single') || kindWord.startsWith('one') ? 'single'
    : kindWord.startsWith('multi') || kindWord.startsWith('several') ? 'multi'
    : kindWord.startsWith('text') ? 'text' : undefined;
  const raw = extractField(report, 'FOR_USER_ASK_OPTIONS').trim();
  // A yes-no ask that names its options is a single choice: its options are its keys.
  const kind = kind0 === 'yes_no' && !saysNothing(raw) ? 'single' : kind0;
  if (kind) out.ask_kind = kind;
  if ((kind === 'single' || kind === 'multi') && !saysNothing(raw)) {
    // " | " as the prompt asks; a list written one option per line is read the same way.
    const parts = raw.includes('|') ? raw.split('|') : raw.split(/\r?\n/);
    const options = parts.map((part, i) => {
      let label = part.replace(/\s+/g, ' ').trim().replace(/^(?:[-*]\s+|\d+[.)]\s+)/, '').replace(/^\*\*(.+)\*\*$/, '$1');
      const recommended = /\(recommended\)/i.test(label);
      label = label.replace(/\s*\(recommended\)\s*/ig, ' ').trim();
      return label ? { id: `o${i + 1}`, label: label.slice(0, cutEnd(label, 80)), ...(recommended ? { recommended: true } : {}) } : null;
    }).filter((o): o is NonNullable<typeof o> => !!o).slice(0, 5);
    if (choiceCountHolds(options.length)) out.ask_options = recommendedFirst(options);
    // One option to pick several from is the only button: a single choice.
    if (kind === 'multi' && options.length === 1) out.ask_kind = 'single';
  }
  const more = extractField(report, 'FOR_USER_ASK_MORE').replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (!saysNothing(more)) out.ask_more = more.slice(0, cutEnd(more, 2000));
  return out;
}

/** Per-section answer from a self-report: unchanged | append (Work Log) | new content. */
export type SectionAnswer =
  | { kind: 'unchanged' }
  | { kind: 'append'; text: string }
  | { kind: 'rewrite'; text: string }
  | { kind: 'none' }; // label absent — treat as unchanged, but track for observability

/** Parse one section's answer out of a self-report. Tolerant of markdown wrapping
 *  and casing on the markers; a marker-less non-empty answer is new content
 *  (losing it would be worse than accepting it) — EXCEPT for Work Log, whose
 *  contract is append-only ("carries every ID and decision"): a session that
 *  forgets the `append:` prefix must not wipe the whole log with one turn's
 *  entry, so marker-less Work Log content defaults to append. Exported for unit tests. */
export function parseSectionAnswer(report: string, section: NoteSection): SectionAnswer {
  let raw = extractField(report, NOTE_LABELS[section]).trim();
  const legacy = LEGACY_NOTE_LABELS[section];
  if (!raw && legacy) raw = extractField(report, legacy).trim();
  // Accepted alternate spellings, tried LAST so the canonical label always wins
  // when a report carries both.
  const variants = SECTION_LABEL_VARIANTS[section];
  if (!raw && variants) raw = extractLabeledField(report, caseInsensitiveFragment(variants)).trim();
  if (!raw) return { kind: 'none' };
  raw = raw.replace(/^[`*"']+/, '').replace(/[`*"']+$/, '').trim();
  if (/^unchanged\b[.!]?$/i.test(raw)) return { kind: 'unchanged' };
  const append = raw.match(/^append\s*:\s*([\s\S]+)$/i);
  if (append) return { kind: 'append', text: append[1].trim() };
  const rewrite = raw.match(/^rewrite\s*:\s*([\s\S]+)$/i);
  if (rewrite) return { kind: 'rewrite', text: rewrite[1].trim() };
  return section === 'Work Log' ? { kind: 'append', text: raw } : { kind: 'rewrite', text: raw };
}

/** Keep the lines a rewrite takes out of a task note (node-memory.ts keepNoteLinesLeftOut); false when they could not be kept. */
async function keptLeftOut(taskId: string, lines: readonly string[]): Promise<boolean> {
  try {
    const { keepNoteLinesLeftOut } = await import('../artifacts/node-memory.js');
    await keepNoteLinesLeftOut(taskId, lines);
    return true;
  } catch (err) {
    log.session.info('turn-complete-summary: left-out lines could not be kept: the sections that lose them stay as they were', {
      taskId, lines: lines.length, error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Assemble the new NOTE from the existing one + the report's per-section answers.
 *  Returns null when NOTHING changed (all sections unchanged/none — skip persist).
 *  A pre-structure free-form note is preserved: if the report did not provide
 *  content for all sections (migration incomplete), the old free-form body is kept
 *  as the preamble so no fact is ever dropped by the assembler itself. The kept entries
 *  (note-sections.ts) are never the report's: they come back word for word, whatever it answers.
 *
 *  `leftOut` is every line the new sections no longer hold of: free-form text a migration replaced; a
 *  record section (RECORD_SECTIONS), whatever its new length; a state section (Executive Summary,
 *  Progress) when the note was over its budget, so the prompt ordered it cut. The caller keeps them
 *  before it writes the note (runTriage). With `cannotKeep`, for a caller that has nowhere to keep
 *  them (a follower, a failed write), such a section and such text stay as they were, the rest of the
 *  report lands, and `leftOut` is empty.
 *  Exported for unit tests. */
export function assembleNote(existingNote: string, report: string, opts: { cannotKeep?: boolean } = {}): { note: string; changed: NoteSection[]; leftOut: string[] } | null {
  const { sections: old, preamble, entries } = parseNoteSections(existingNote);
  const overBudget = managedNoteLength(existingNote) > NOTE_REORG_CAP;
  const next: Partial<Record<NoteSection, string>> = { ...old };
  let reportAnsweredAll = true;

  for (const s of NOTE_SECTIONS) {
    const ans = parseSectionAnswer(report, s);
    if (ans.kind === 'unchanged' || ans.kind === 'none') {
      // References is OPTIONAL (many tasks touch no external artifact), so its
      // absence must not block the migration judgment below — otherwise a
      // reference-less migration would keep the free-form preamble forever.
      if (s !== 'References') reportAnsweredAll = false;
      continue;
    }
    // A kept-entries header in an answer would start the kept part early and take the sections after it with it.
    const text = ans.text.split('\n').filter((l) => l.trim() !== KEPT_ENTRIES_HEADER).join('\n').trim();
    if (!text) { if (s !== 'References') reportAnsweredAll = false; continue; }
    next[s] = ans.kind === 'append'
      ? (old[s] ? `${old[s]}\n- ${text.replace(/^-\s*/, '')}` : `- ${text.replace(/^-\s*/, '')}`)
      : text;
  }

  // The preamble (free-form text above the first header) is dropped ONLY when THIS
  // report answered every mandatory section with content (References is optional) —
  // i.e. an actual migration pass that was instructed to fold every preamble fact
  // into the sections. Checking the merged result (`next`) instead would drop a
  // preamble on any single-section append once the note has all headers — silent
  // fact loss.
  const migrated = reportAnsweredAll && !!preamble && !opts.cannotKeep;
  const render = (): string => [
    ...(preamble && !migrated ? [preamble] : []),
    ...NOTE_SECTIONS.filter((s) => next[s]).map((s) => `## ${s}\n${next[s]}`),
  ].join('\n\n');
  /** The lines each rewritten section must keep and no longer holds anywhere in the new sections. */
  const lost = (managed: string): [NoteSection, string[]][] => NOTE_SECTIONS
    .filter((s) => old[s] && next[s] !== old[s] && (RECORD_SECTIONS.has(s) || overBudget))
    .map((s): [NoteSection, string[]] => [s, linesLeftOut(old[s]!, managed)])
    .filter(([, lines]) => lines.length > 0);

  let managed = render();
  if (opts.cannotKeep) {
    // A section put back can hold a line another section moved into it: look again until nothing is lost.
    for (let losing = lost(managed); losing.length; losing = lost(managed)) {
      for (const [s] of losing) next[s] = old[s];
      managed = render();
    }
  }
  const changed = NOTE_SECTIONS.filter((s) => next[s] !== old[s]);
  if (changed.length === 0 && !migrated) return null;
  const leftOut = [...(migrated ? linesLeftOut(preamble, managed) : []), ...lost(managed).flatMap(([, lines]) => lines)];
  // The kept entries go back as they were, after the sections.
  return { note: joinNote(managed, entries), changed, leftOut };
}

// NOTE: the legacy three-way TASK_SUMMARY directive (parseSummaryDirective /
// summaryFromSelfReport) and the milestones log (milestoneFromSelfReport) were
// RETIRED 2026-07-18 — the NOTE is now the single living document (sectioned,
// per-section answers above); task.summary is derived from Executive Summary and
// the Work Log section replaced milestones. See docs/decision/summarizer-self-report.md.

/** Signals that warrant waking the user, and their notification headlines. Everything
 *  else (implement-done / verify-pass / review-done / reconfirmed / conversational)
 *  is progress the user discovers on their own schedule. */
const NOTIFY_SIGNALS: Record<string, string> = {
  'plan-written': 'Plan ready for review',
  'verify-fail': 'Verification failed — needs a decision',
  'committed': 'Committed — ready for review/deploy',
  'blocked': 'Blocked — needs human input',
};

/**
 * Deterministic notify decision from a self-report. Replaces the retired triage
 * subagent's judgment call: a 4-model eval (2026-07) showed models disagree exactly
 * on this gate (false notifies, missed notifies) while the policy is a lookup table.
 *
 *   notify ← plan-written | verify-fail | committed | blocked (STATUS/BLOCKERS)
 *   silent ← everything else
 *
 * An engaged user (USER_INTENT: question-pending) always suppresses — they will see
 * the result themselves. A repeat of the same signal for the same session:task is
 * deduped via lastNotifiedSignal (a stuck session re-emitting verify-fail every
 * quiet period must not re-notify); a different signal resets the gate.
 * Exported for unit tests.
 */
export function decideNotify(report: string, dedupKey: string): string | null {
  const intent = extractField(report, 'USER_INTENT').toLowerCase();
  if (intent.startsWith('question-pending')) return null;

  const signal = extractField(report, 'PHASE_SIGNAL').toLowerCase();
  const status = extractField(report, 'STATUS').toLowerCase();
  const blockers = extractField(report, 'BLOCKERS').trim();
  const isBlocked = /^blocked/.test(status) || !saysNothing(blockers);

  let kind: string | null = null;
  if (signal.startsWith('plan-written')) kind = 'plan-written';
  else if (signal.startsWith('verify-fail')) kind = 'verify-fail';
  else if (signal.startsWith('committed')) kind = 'committed';
  else if (isBlocked) kind = 'blocked';
  if (!kind) return null;

  if (lastNotifiedSignal.get(dedupKey) === kind) return null;
  // Bounded: one entry per session:task; drop oldest past a generous cap.
  if (lastNotifiedSignal.size > 500) {
    const first = lastNotifiedSignal.keys().next().value;
    if (first) lastNotifiedSignal.delete(first);
  }
  lastNotifiedSignal.set(dedupKey, kind);

  const did = extractField(report, 'WHAT_I_DID').replace(/\s+/g, ' ').trim();
  const next = extractField(report, 'NEXT_STEPS').replace(/\s+/g, ' ').trim();
  let msg = did ? `${NOTIFY_SIGNALS[kind]}: ${did}` : NOTIFY_SIGNALS[kind];
  if (kind === 'blocked' && !saysNothing(blockers)) {
    msg += ` Blocker: ${blockers.replace(/\s+/g, ' ').trim()}`;
  }
  if (next) msg += ` Next: ${next}`;
  return msg;
}

/** Hard cap for a `rewrite:` title — same MAX_TITLE_LEN family as elsewhere. */
const TITLE_REWRITE_MAX_LEN = 80;

/**
 * A title is words someone wrote (the user, the lead that made the task). A rename that keeps them
 * all (`Head` to `Head · Topic`) loses nothing. One that drops any of them (a `rewrite:`, a topic
 * that replaces another, a stacked title collapsed) first writes the old title, word for word, as a
 * kept entry of the task's note: dated, searched, shown to the person and to the session, and never
 * changed by a summary (note-sections.ts). False when it could not be kept: the title then stays.
 * 2026-12-15: until then a replaced title was kept nowhere. Exported for tests.
 */
export async function keepTitleBeforeRename(taskId: string, from: string, to: string, note?: string): Promise<boolean> {
  const old = (from ?? '').trim();
  // Whole words kept: "Budget 20" is not the start of "Budget 2026".
  if (!old || to === old || to.startsWith(`${old} `)) return true;
  const kept = `Title before a rename the turn-end summary asked for: "${old}"`;
  // Kept once: a rename tried again after it failed past the keep, or a title that came back.
  if (splitNote(note ?? '').entries.includes(kept)) return true;
  try {
    const { addNote } = await import('../task-manager.js');
    await addNote(taskId, `${kept} (asked for: "${to}").`);
    return true;
  } catch (err) {
    // The entry is stored before the push outward (task-manager.ts addNote): a failed push is no failed keep.
    if (isTaskSyncError(err)) return true;
    log.session.warn('title rename dropped: the old title could not be kept', {
      taskId, error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Title drift, driven by the self-report's TITLE field — the SESSION judges its
 * own title as part of the one batched report. There is no separate cheap-model
 * call, because the session already knows what its work is about. Directives:
 *   `unchanged`            → nothing (the default, by far the common case)
 *   `topic: <1-3 words>`   → append after the stable head, REPLACING any previous
 *                            auto-topic (appendTopicToTitle — never stacks, head
 *                            untouchable). `prefix:` is the same directive under
 *                            its older name, still honoured so a report
 *                            written against the old prompt lands during a deploy.
 *   `rewrite: <new title>` → full replacement, for a title that got long/stale
 * A rename that drops words of the old title keeps it first (keepTitleBeforeRename).
 * `expectedTitle` is the title the prompt showed the session; if the task was
 * renamed while the report was in flight (human wins), the directive is stale
 * and dropped. Best-effort, never throws. Exported for unit tests.
 */
export async function applyTitleDirective(taskId: string, directive: string, expectedTitle: string): Promise<void> {
  try {
    const d = directive.trim();
    if (!d || /^unchanged\b/i.test(d)) return;
    const m = /^(topic|prefix|rewrite)\s*:\s*(.+)$/is.exec(d);
    if (!m) return; // malformed → treat as unchanged (never guess)
    const kind = m[1].toLowerCase() === 'rewrite' ? 'rewrite' : 'topic';
    // A rewrite names what the work turned out to be, so it is not held to the first words;
    // it is still never an error line (title-answer.ts), and its masked words are the ones written.
    const value = screenTitle(m[2].replace(/\s+/g, ' ').trim());
    if (!value) return;

    const { getTask, updateTask, validatePluginContent } = await import('../task-manager.js');
    const fresh = await getTask(taskId);
    if (fresh.org_role === 'main') return;
    // Concurrent rename (human or another fire) wins over an in-flight report.
    if (fresh.title !== expectedTitle) return;

    let next: string | null = null;
    if (kind === 'topic') {
      const { appendTopicToTitle } = await import('../fork-title.js');
      // Belt-and-braces word cap: the prompt says 1-3 words, enforce it here too.
      const label = value.split(' ').slice(0, 3).join(' ');
      next = appendTopicToTitle(fresh.title, label); // null when the title says it already
    } else {
      const rewritten = value.slice(0, TITLE_REWRITE_MAX_LEN).trim();
      if (rewritten && rewritten !== fresh.title) next = rewritten;
    }
    if (!next) return;
    // A title its plugin's rule would refuse is dropped before anything is written (as the auto-title does).
    if (validatePluginContent(fresh, 'title', next)) return;
    // The old title goes into the task's kept entries first; a rename that cannot keep it is dropped.
    if (!(await keepTitleBeforeRename(taskId, fresh.title, next, fresh.note))) return;
    // The keep waits on the store and on a push outward: a rename that landed meanwhile still wins.
    if ((await getTask(taskId)).title !== fresh.title) return;

    const { task: updated } = await updateTask(taskId, { title: next }, { source: 'title-drift' });
    bus.emit(EventNames.TASK_UPDATED, { task: updated }, ['web-ui'], { source: 'title-drift' });
    log.session.info('task title updated from self-report TITLE directive', {
      taskId, kind, from: fresh.title, to: next,
    });
  } catch (err) {
    log.session.debug('title directive skipped', {
      taskId, error: err instanceof Error ? err.message : String(err),
    });
  }
}



/**
 * runTriage: the turn-complete summary work. Invoked from the trailing-debounce
 * timer below, NOT directly on turn completion, so a burst of interactive turns
 * collapses into one run.
 *
 * Single-tier design (the expensive triage subagent was deleted 2026-07): the
 * SESSION writes its own merged NOTE via side_question (it re-receives the
 * existing task.note each time, so multi-day / post-compaction sessions never
 * lose the task's origin), and code deterministically persists the note (deriving
 * task.summary from Executive Summary), decides notify via the PHASE_SIGNAL
 * lookup (decideNotify), and syncs the phase. Session dead / no answer → skip
 * silently; the next turn's merged report covers the gap.
 *
 * The TRIAGE_COOLDOWN_MS guard is checked HERE (fire time), not at arm time: the
 * debounce re-arms on every turn-complete during an interactive burst, and checking
 * the cooldown at arm time would suppress those legitimate re-arms. Checked at fire
 * time it only suppresses the rare case where two fires land within the cooldown
 * (e.g. a replayed event firing right after a real one). Exported for unit tests.
 */
export async function runTriage(p: OnTurnCompletePayload, opts: { final?: boolean } = {}): Promise<void> {
  // Defensive: the arming handler already gated on taskId/task, but runTriage may be
  // called directly (tests) and the timer fires asynchronously — re-narrow taskId so
  // the type flows and a stale/cleared task can't trigger a no-op triage.
  if (!p.taskId) return;
  const taskId = p.taskId;
  // A router's note and status are its own routing log: no generic merged note.
  if (await routerScopedStatus(taskId, p.sessionId)) return;

  // Cooldown: prevent burst dispatches from replayed events after server restart.
  // The daemon may replay N result events in milliseconds — without this guard,
  // each one would fire a redundant side_question + summary persist per replayed event.
  const dedupKey = `${p.sessionId}:${p.taskId}`;
  const now = Date.now();

  // Prune stale entries to prevent unbounded growth
  if (triageLastDispatch.size > 100) {
    for (const [k, ts] of triageLastDispatch) {
      if (now - ts > TRIAGE_COOLDOWN_MS) triageLastDispatch.delete(k);
    }
  }

  const lastAt = triageLastDispatch.get(dedupKey);
  // A final summary is one ask per turn by construction (startTriage), and no
  // replay reaches it: the wait it serves lives only in this process.
  if (!opts.final && lastAt && now - lastAt < TRIAGE_COOLDOWN_MS) {
    log.session.warn('turn-complete-triage: skipped — cooldown', {
      taskId: p.taskId, sessionId: p.sessionId,
      msSinceLast: now - lastAt,
    });
    return;
  }
  triageLastDispatch.set(dedupKey, now);

  try {
    // ── Ask the provider session for a structured self-report ──
    // Native Claude uses side_question; ACP uses its provider-native hidden
    // report request. The merge/phase/notify policy below is provider-neutral.
    const { sessionRunner } = await import('../../providers/claude-code-session.js');

    // Single-flight: a previous ask still awaiting its answer already covers this
    // fire — when it resolves, the session answers from its LATEST context, which
    // includes whatever turns re-armed this debounce. Asking again would only queue
    // a duplicate control request.
    if (selfReportInFlight.has(p.sessionId)) {
      log.session.info('turn-complete-summary: previous ask still in flight — skipped (its answer covers this turn)', {
        sessionId: p.sessionId, taskId: p.taskId,
      });
      return;
    }

    // Claim the single-flight slot BEFORE the async getTask below — checking at
    // line-of-ask leaves a TOCTOU window where two concurrent fires (same session,
    // different tasks — dedupKey differs so the cooldown doesn't gate) both pass
    // the has() check and double-ask.
    selfReportInFlight.add(p.sessionId);

    let existingNote = '';
    let promptedTitle = '';
    let links: { kind: string; target: string; name: string; user: boolean }[] = [];
    let taskPhase = '';
    let reportBefore: Task['status_report'];
    let selfReport = '';
    let uiLanguage: string | undefined;
    let mainAgent = false;
    // The task syncs to no outside service: its note's items for the user may be in his language.
    let localNote = false;
    // When the team's statuses were read for the ask: the Brief is dated then.
    let memory: { title: string; current?: import('../sessions/agent-memory.js').AgentMemory } | undefined;
    const askedAt = Date.now();
    let asked: string | undefined;
    // Its status was asked at the turn end on its own (sessions/status-question.ts): not again here.
    const statusOwned = statusQuestionOwns(p.sessionId);
    try {
      try {
        const { getTask } = await import('../task-manager.js');
        // Trimmed at the source: the prompt (NOTE BUDGET + reorg gate) trims
        // internally, so the accountability/shrink checks below must measure the
        // SAME string or a 6006-raw/5992-trimmed note logs spurious reorg warns.
        const taskRow = await getTask(taskId);
        existingNote = (taskRow.note ?? '').trim();
        promptedTitle = (taskRow.title ?? '').trim();
        const { linkTagViews } = await import('../link-tags.js');
        const auto = new Set(taskRow.auto_links ?? []);
        links = linkTagViews(taskRow.tags, taskRow.link_names).map((v) => ({ kind: v.kind, target: v.target, name: v.name, user: !auto.has(v.target) }));
        taskPhase = taskRow.phase;
        reportBefore = taskRow.status_report;
        mainAgent = taskRow.org_role === 'main';
        // While the user is asked to send a kept task, its note stays in the wording its service takes:
        // a "You:" item written over in their language would leave the task behind when they press.
        localNote = (await import('../task-manager.js')).contentRuleSource(taskRow) === 'local' && !taskRow.sync_hold?.asked_send;
        // Main, every lead and every leader keep their own MEMORY.md (sessions/agent-memory.ts).
        const leads = (await (await import('../task-manager.js')).getChildTasks(taskRow.id).catch(() => [] as Task[]))
          .some((c) => c.phase !== 'COMPLETE');
        if (keepsAgentMemory(taskRow, leads)) {
          const current = await (await import('../artifacts/node-memory.js')).readNodeMemory(taskRow.id);
          memory = { title: taskRow.title, ...(current ? { current } : {}) };
        }
      } catch (err) {
        // Do NOT degrade to an empty note: the prompt would say "NOTE is EMPTY,
        // write ALL sections", the model rewrites from scratch, the shrink
        // guard compares against '' (never rejects), and a transient read failure
        // becomes a full overwrite of the real note. Skip; next fire covers it.
        log.session.warn('turn-complete-summary: task note read failed — skipped (next turn will merge)', {
          sessionId: p.sessionId, taskId: p.taskId,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      // Only config can say which language the tip is in: unlike the diff
      // captions, this runs with no browser locale to fall back on.
      uiLanguage = await configuredUiLanguage();
      // With the status lines, the asks its tree already holds (same-ask.ts) and the wait its lead was told
      // (org/own-turns.ts), as the status question carries.
      const sameAsk = !statusOwned && taskPhase !== 'COMPLETE' && p.taskId
        ? await import('../same-ask-tree.js').then((m) => m.sameAskQuestionFor(p.taskId!)).catch(() => '')
          + (await import('../org/own-turns.js')).sameWaitQuestion(p.taskId) : '';
      asked = askedDecisionIn(sameAsk);
      selfReport = (await sessionRunner.requestTurnCompleteSelfReport(
        p.sessionId,
        buildSelfReportPrompt(existingNote, promptedTitle, { uiLanguage, mainAgent, localNote, complete: taskPhase === 'COMPLETE', status: !statusOwned, ...(memory ? { memory } : {}), ...(links.length ? { links } : {}) }) + sameAsk, SELF_REPORT_TIMEOUT_MS,
      ).catch((err: unknown) => {
        // The model reached for a tool and the question was ended (an ACP engine): the labels
        // it wrote first still parse below, and a text with none is skipped there.
        const partial = (err as { partialText?: unknown })?.partialText;
        if (typeof partial === 'string' && partial.trim()) return partial;
        throw err;
      })).trim();
      // Every summary the report feeds (the note, the task and session summaries, the overview and
      // recap, the notification words) is a summary of the chat: never a code or a password in it.
      // Masked in place, no line dropped (credential-text.ts); each masked line's original is
      // remembered, so the stores it reaches keep it for a better rule (credential-originals.ts).
      selfReport = maskRemembering(selfReport);
    } catch (err) {
      // No link to its host (the request never left): the link's outage, told by its record: info.
      log.session[hostTryLevel(err)]('turn-complete-summary: provider self-report failed — skipped (next turn will merge)', {
        sessionId: p.sessionId, taskId: p.taskId,
        error: err instanceof Error ? err.message : String(err),
        elapsedMs: Date.now() - askedAt,
        host: p.session?.host ?? '__local__',
      });
      return;
    } finally {
      selfReportInFlight.delete(p.sessionId);
      void stopAcpWorkerOfCompletedTask(p.sessionId, taskId);
    }
    if (!selfReport) return;
    // Its own MEMORY.md is the last field and free text: cut it off before any other field is
    // read, so a line in it that looks like a label neither ends it nor feeds that field.
    let memoryField: string | null = null;
    if (memory) ({ head: selfReport, field: memoryField } = splitAgentMemory(selfReport));

    // The ask can take minutes (the CLI answers control requests between turns).
    // The note may have been written meanwhile — by a human in the Note editor, or
    // by another session on the same task (in-flight is keyed per-session, notes
    // are per-task). Re-read and merge against the FRESH copy: answers are
    // per-section, so re-assembly is cheap, and appends replay cleanly. Without
    // this, updateNote() below writes an assembly built on the stale base and
    // silently reverts the concurrent write.
    try {
      const { getTask } = await import('../task-manager.js');
      const freshTask = await getTask(taskId);
      // The phase may have moved during the ask too (the session completed its task).
      taskPhase = freshTask.phase;
      const freshNote = (freshTask.note ?? '').trim();
      if (freshNote !== existingNote) {
        log.session.info('turn-complete-summary: note changed during ask — merging against fresh copy', {
          sessionId: p.sessionId, taskId: p.taskId,
          staleLen: existingNote.length, freshLen: freshNote.length,
        });
        existingNote = freshNote;
      }
    } catch { /* keep the pre-ask copy; better than dropping the report */ }

    log.session.info('turn-complete-summary: got session self-report', {
      sessionId: p.sessionId, taskId: p.taskId, reportLen: selfReport.length,
      elapsedMs: Date.now() - askedAt,
    });

    // (a) Persist the NOTE per the session's per-section answers (unchanged /
    // append / new content per section). updateNote runs plugin content validation
    // and can reject — log and move on; the notify decision below doesn't depend
    // on the persist.
    //
    // Observability contract: parse outcomes are NEVER silent. Every fire logs the
    // changed sections; a report where NO note label parsed at all is a format
    // regression → ERROR with a report head so `walnut-logs.sh errors` surfaces it.
    let assembled = assembleNote(existingNote, selfReport);
    const anyLabelPresent = NOTE_SECTIONS.some((s) => parseSectionAnswer(selfReport, s).kind !== 'none');
    log.session.info('turn-complete-summary: note sections parsed', {
      sessionId: p.sessionId, taskId: p.taskId,
      changed: assembled?.changed ?? [], noteLen: assembled?.note.length ?? existingNote.length,
      leftOut: assembled?.leftOut.length ?? 0,
    });
    // Reorganize accountability: the over-budget prompt DEMANDS a net shrink. One
    // miss is ordinary, so it is info; a task stuck growing across several reorganize
    // fires in a row is the warn (note-budget.ts recordReorgOutcome). A note the shrink
    // guard rejects, or one that was not written, is kept as it was, so it is a miss: counted
    // once the write is known (`kept` is the length of what the task holds after this fire).
    // Lengths of the summary's part: the kept entries are in no budget (note-budget.ts managedNoteLength).
    const oldManaged = managedNoteLength(existingNote);
    const accountReorganize = (kept: number): void => {
      if (oldManaged <= NOTE_REORG_CAP) return;
      const r = recordReorgOutcome(taskId, oldManaged, kept);
      const fields = { sessionId: p.sessionId, taskId: p.taskId, oldLen: oldManaged, newLen: kept, cap: NOTE_REORG_CAP };
      if (r.verdict === 'shrank') log.session.info('turn-complete-summary: reorganize shrank the note', fields);
      else if (r.verdict === 'stuck') log.session.warn('turn-complete-summary: REORGANIZE left the note longer after several fires in a row', { ...fields, misses: r.misses, startLen: r.startLen });
      else log.session.info('turn-complete-summary: reorganize fire did not shrink the note', { ...fields, misses: r.misses });
    };
    if (!assembled) accountReorganize(oldManaged);
    if (!anyLabelPresent) {
      // warn: the task note is simply left as it was. A card with "Ask AI to
      // fix" for a model that answered off-format once gives the user nothing
      // to do; the line stays in the log for spotting a prompt regression.
      log.session.warn('turn-complete-summary: self-report UNPARSEABLE — no note section labels found; prompt/format regression?', {
        sessionId: p.sessionId, taskId: p.taskId,
        reportHead: selfReport.slice(0, 300),
      });
    }
    if (assembled) {
      let notePersisted = false;
      let persistedNote = '';
      for (let attempt = 0; attempt < 3 && assembled; attempt++) {
        if (noteShrinkRejected(existingNote, assembled.note)) {
          // warn: this is the guard WORKING (the existing note is kept), not a
          // failure the user can act on. As an error it opened a card per
          // guarded turn (one session reached count 8).
          log.session.warn('turn-complete-summary: note persist REJECTED — new note dropped too much content (shrink guard)', {
            sessionId: p.sessionId, taskId: p.taskId,
            oldLen: existingNote.length, newLen: assembled.note.length,
          });
          break;
        }
        try {
          // Keep first: every line this rewrite takes out for good (assembleNote's leftOut) is on disk, word
          // for word, before the note that lacks it is. Where they cannot be kept (a follower holds no
          // memory folder, a full disk), those sections stay as they were and the rest of the report lands.
          if (assembled.leftOut.length && !(await keptLeftOut(taskId, assembled.leftOut))) {
            assembled = assembleNote(existingNote, selfReport, { cannotKeep: true });
            if (!assembled) break;
          }
          const { compareAndSetNote } = await import('../task-manager.js');
          const persisted = await compareAndSetNote(taskId, existingNote, assembled.note);
          if (persisted.updated) {
            notePersisted = true;
            persistedNote = assembled.note;
            break;
          }
          existingNote = (persisted.task.note ?? '').trim();
          assembled = assembleNote(existingNote, selfReport);
          log.session.info('turn-complete-summary: note CAS missed — reassembled against concurrent edit', {
            sessionId: p.sessionId,
            taskId: p.taskId,
            attempt: attempt + 1,
            freshLen: existingNote.length,
          });
        } catch (err) {
          log.session.warn('turn-complete-summary: note persist failed', {
            taskId: p.taskId, error: err instanceof Error ? err.message : String(err),
          });
          break;
        }
      }
      accountReorganize(notePersisted ? managedNoteLength(persistedNote) : oldManaged);
      // Derive the short task.summary + SessionRecord.summary only from the
      // exact note version that won the CAS.
      const exec = notePersisted
        ? parseNoteSections(persistedNote).sections['Executive Summary']
        : undefined;
      if (exec) {
        const shortSummary = exec.replace(/\s+/g, ' ').trim();
        try {
          const { updateSummary } = await import('../task-manager.js');
          await updateSummary(taskId, shortSummary, { sessionId: p.sessionId });
        } catch (err) {
          log.session.debug('turn-complete-summary: summary derive skipped', {
            taskId: p.taskId, error: err instanceof Error ? err.message : String(err),
          });
        }
        try {
          const { updateSessionRecord } = await import('../session-tracker.js');
          await updateSessionRecord(p.sessionId, {
            summary: shortSummary,
            summaryGeneratedAt: new Date().toISOString(),
          });
        } catch (err) {
          log.session.debug('turn-complete-summary: session summary backfill skipped', {
            sessionId: p.sessionId, error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }

    // Title directive — the session's own judgment, batched in the same report
    // (no separate model call). `unchanged` (the default) is a no-op; a rename
    // that landed while the report was in flight makes the directive stale.
    const titleDirective = extractField(selfReport, 'TITLE');
    if (titleDirective && promptedTitle) {
      void applyTitleDirective(taskId, titleDirective, promptedTitle);
    }

    // (a1) Link tags: the links the session names, tagged on its task (link-tags-apply.ts).
    const linksField = extractField(selfReport, 'LINKS');
    if (linksField) {
      void import('../link-tags-apply.js').then(({ tagLinksFromReportField }) => tagLinksFromReportField(taskId, linksField));
    }

    // (a1b) The task's status for the user (FOR_USER_*): what the Board, the Org page and the
    // phone show, derived together with live facts in src/core/user-status.ts.
    let statusReport = statusOwned ? null : readStatusReport(selfReport);
    if (statusReport && p.taskId) statusReport = (await import('../org/own-turns.js')).withSameWait(p.taskId, statusReport, reportBefore);
    // (a1d) Its own MEMORY.md: the entry or rewrite it gave, under the row lock, within the limit
    // (sessions/agent-memory.ts). A rewrite of a file that changed since the ask is skipped.
    const memoryAsk = memory ? readAgentMemoryField(memoryField) : null;
    if (memory && memoryField && !memoryAsk && !/^[*_`"']*(unchanged|none|n\/a|no change)/i.test(memoryField)) {
      log.session.warn('turn-complete-summary: own MEMORY.md answer unclear, kept as it was', { sessionId: p.sessionId, taskId, head: memoryField.slice(0, 120) });
    }
    const shownRefusal = memory?.current?.refused;
    const shownDropped = memory?.current?.dropped;
    if (memory && !memoryAsk && (shownRefusal || shownDropped)) {
      // The refusal and what a rewrite left out were said once; an answer that writes nothing lets them go.
      const { changeNodeMemory } = await import('../artifacts/node-memory.js');
      await changeNodeMemory(taskId, (m) => {
        const refusal = !!m?.refused && m.refused.at === shownRefusal?.at;
        const left = !!m?.dropped && m.dropped.at === shownDropped?.at;
        if (!m || (!refusal && !left)) return null;
        const { refused: _r, dropped: _d, ...rest } = m;
        return { ...rest, ...(!refusal && m.refused ? { refused: m.refused } : {}), ...(!left && m.dropped ? { dropped: m.dropped } : {}) };
      }, { shouldWrite: async () => (await (await import('../task-manager.js')).getTask(taskId)).phase !== 'COMPLETE' }).catch(() => {});
    }
    if (memory && memoryAsk) {
      try {
        const [{ changeNodeMemory }, { getTask }] = await Promise.all([import('../artifacts/node-memory.js'), import('../task-manager.js')]);
        const now = new Date().toISOString();
        let outcome = '';
        let trimmed = 0;
        // A completed task's MEMORY.md is kept as it was.
        await changeNodeMemory(taskId, (current) => {
          const next = applyAgentMemoryAnswer(current, memoryAsk, memory!.current?.at, now);
          outcome = next.outcome;
          trimmed = next.memory?.dropped?.at === now ? next.memory.dropped.trimmed?.length ?? 0 : 0;
          return next.memory ?? null;
        }, { shouldWrite: async () => (await getTask(taskId)).phase !== 'COMPLETE' });
        if (outcome && outcome !== 'written') {
          log.session.warn('turn-complete-summary: own MEMORY.md not written', { sessionId: p.sessionId, taskId, mode: memoryAsk.mode, outcome, chars: memoryAsk.content.length });
        } else if (trimmed) {
          // Written past its room, its last own lines moved to left-out.md (agent-memory.ts trimOwnTail): counted, not a failure.
          log.session.info('turn-complete-summary: own MEMORY.md written with its last lines moved out for room', { sessionId: p.sessionId, taskId, trimmed, chars: memoryAsk.content.length });
        }
      } catch (err) {
        log.session.warn('turn-complete-summary: own MEMORY.md write failed', {
          sessionId: p.sessionId, taskId, error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (statusReport) {
      try {
        // When the turn it reports on ended: the report itself may be read minutes later.
        await applyStatusAnswer(taskId, p.sessionId, statusReport, lastTurnEnd(p.sessionId) ?? askedAt, { asked });
      } catch (err) {
        log.session.debug('turn-complete-summary: status report persist skipped', {
          sessionId: p.sessionId, taskId, error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // (a2) Session recap tip — OVERVIEW (the whole session, where it stands) and
    // RECAP (what just happened), shown above the composer in the UI. Independent
    // of the note persist: even an all-unchanged report carries a fresh recap.
    const tipUpdate = readRecapTipFields(selfReport);
    if (tipUpdate) {
      let persisted = false;
      try {
        const { updateSessionRecord } = await import('../session-tracker.js');
        await updateSessionRecord(p.sessionId, tipUpdate);
        persisted = true;
      } catch (err) {
        log.session.debug('turn-complete-summary: recap persist skipped', {
          sessionId: p.sessionId, error: err instanceof Error ? err.message : String(err),
        });
      }
      if (persisted) {
        // The record write emits nothing the browser hears (recap is not search
        // content), and this fires minutes after the turn — without the event an
        // open panel keeps the PREVIOUS turn's recap until something else refetches.
        bus.emit(EventNames.SESSION_RECAP_UPDATED, {
          sessionId: p.sessionId, taskId: p.taskId, ...tipUpdate,
        }, ['web-ui'], { source: 'turn-complete-summary' });
        log.session.info('turn-complete-summary: recap tip written', {
          sessionId: p.sessionId, taskId: p.taskId,
          fields: Object.keys(tipUpdate).filter((k) => !k.endsWith('At')),
          language: uiLanguage ?? 'en',
        });
      }
    }

    // (b) PHASE_SIGNAL drives phase-sync AND notify — a missing field silently
    // degrades both, so warn when it's absent (format drift indicator).
    if (!extractField(selfReport, 'PHASE_SIGNAL')) {
      log.session.warn('turn-complete-summary: report has NO PHASE_SIGNAL field — notify skipped this turn (format drift?)', {
        sessionId: p.sessionId, taskId: p.taskId,
      });
    }

    // (c) Phase sync: RETIRED 2026-08-17 (inc-1786983019552). This used to push
    // NEED_ACTION → WAIT after the debounce, which repainted every normally
    // finished turn as "waiting on a human" minutes later — zero added signal
    // (both states are red+unread) and it diluted WAIT, now reserved for genuine
    // blockage (session:error / idle-timeout kill / all-dead reconcile). The
    // result's own session:result → NEED_ACTION flip is the terminal state.

    // A completed task's last summary only records it: what it did is done,
    // and the inbox is for what still needs the user.
    const notifyMessage = taskPhase === 'COMPLETE' ? null : decideNotify(selfReport, dedupKey);
    if (notifyMessage) {
      // (d) Notify — same event contract the triage subagent's notify_main_agent
      // produced. agentId stays 'turn-complete-triage' so the server's notify_mode
      // gate ('off'/'buffered'/'realtime'), UI rendering, and usage classification
      // all work unchanged. runId carries the session id (there is no subagent run
      // anymore).
      bus.emit('subagent:result', {
        runId: `self-report-${p.sessionId}-${p.turnIndex ?? 0}`,
        agentId: 'turn-complete-triage',
        agentName: 'Session Summary',
        taskId: p.taskId,
        // The full report is a private control response already persisted into
        // task/session fields above. Only the compact decision may enter the
        // main-chat notification path.
        result: notifyMessage,
        notification: notifyMessage,
      }, ['main-ai'], { source: 'turn-complete-summary' });

      log.session.info('turn-complete-summary: notify decided', {
        sessionId: p.sessionId, taskId: p.taskId, message: notifyMessage.slice(0, 200),
      });
    }

  } catch (err) {
    log.session.error('turn-complete-summary hook failed', {
      sessionId: p.sessionId,
      taskId: p.taskId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * A Personal AI chat, which is also an ask (sessions/lane-ask-link.ts). Its task
 * is a second view of the chat, so the task-session hooks below leave it alone:
 * the chat names itself (its own titler, which the ask follows), and the MAIN
 * chat is where summary notices are delivered, so summarizing its turns would
 * feed each notice back in as a new one.
 */
function isChatLaneSession(session: Pick<SessionRecord, 'lane'> | undefined): boolean {
  return !!session?.lane?.startsWith('chat:');
}

/**
 * turn-complete-triage: trailing-debounces the summary work on turn completion.
 * Hook: onTurnComplete. Each turn-complete (re)arms a per-session timer; the work
 * fires ONCE after the session has been quiet for `debounce_minutes`
 * (config.agent.triage.debounce_minutes, default 4). A user message-send cancels the
 * pending timer (see messageSendTriageHook) — interaction resumed, no mid-chat fire.
 *
 * The fired work (see runTriage) is a single free pass: session self-report via
 * side_question → code persists the note (+ derived summary) + PHASE_SIGNAL
 * lookup decides phase/notify. No subagent is dispatched.
 */
export const turnCompleteTriageHook: SessionHookDefinition = {
  id: 'turn-complete-triage',
  name: 'Turn Complete Summary (onTurnComplete)',
  description: 'Collects a session self-report and persists the task note/summary/phase when a turn completes.',
  hooks: ['onTurnComplete'],
  priority: 50,
  source: 'builtin',
  enabled: true,
  // A follow-up end while its runner still holds work open: its card lines, and nothing else (below).
  firesWithheld: true,
  // A turn end heard late (a host's fact read back long after it happened): its reply is filed on its threads, and nothing else (below).
  firesLate: true,
  handler: async (payload) => {
    const p = payload as OnTurnCompletePayload;
    // No real task → no triage. Catches both a taskless session (taskId === '',
    // the sentinel for ad-hoc /sessions chats and on-demand agent conversations)
    // and a dangling taskId (non-empty, but the task no longer exists in
    // tasks.json — deleted/stale/cross-workspace; the payload builder resolves
    // `task` via getTask() and leaves it undefined when that throws). Triaging a
    // nonexistent task burns a side_question updating nothing.
    if (!p.taskId || !p.task) return;
    if (isChatLaneSession(p.session)) return;

    // Skip triage for embedded subagent sessions (provider='embedded').
    if (p.session?.provider === 'embedded') return;
    // A turn end heard late (a host's fact read back long after it happened, BusEvent.late): its reply
    // is filed on its threads, dated when it ended, and nothing else runs (no status question, report,
    // summary or notice: they are for what happens now; 2026-12-08, production: a reply heard 12
    // minutes late was filed nowhere). One older than an end already heard is `outrun`
    // (org/turn-end-late.ts): what was written on its threads since it ended stands.
    if (p.late) {
      const parsed = Date.parse(p.timestamp);
      const at = Number.isFinite(parsed) ? parsed : Date.now();
      const newest = latestEnd(p.sessionId, p.session);
      const outrun = newest !== undefined && newest - at >= SAME_END_MS;
      noteTurnEnd(p.sessionId, at, endSaid(p));
      const prevEnded = turnBegan(p.sessionId, p.session, at);
      // The record keeps the session's newest ends (turn-ends.ts): an outrun end is older than them.
      if (!outrun) void persistTurnEnd(p.sessionId, at, prevEnded);
      // What streamed of the turn is not its record (the link was down): its messages as written, from the transcript (org/turn-lines-durable.ts), handed on in the order the ends happened.
      const [{ lateTurnMessages }, { turnEndedWith }, { inEndOrder }] = await Promise.all([import('../org/turn-lines-durable.js'), import('../org/reply-card.js'), import('../org/turn-end-late.js')]);
      // Handed on, not awaited: the read waits its turn among its host's (LATE_READS_AT_ONCE) and the
      // write in the session's queue, each bounded there; awaiting them held this hook past its own
      // bound whenever a link came back with many ends (detached-turn-work.ts, 2026-12-15).
      detachTurnWork({ what: 'late turn end', sessionId: p.sessionId, taskId: p.taskId, traceId: p.traceId }, () => inEndOrder(p.sessionId, at, lateTurnMessages(p, prevEnded, at), ({ replies, replyIds, window, earlierUnread, replyRow, his }) => turnEndedWith({ task: p.task, sessionId: p.sessionId, reply: p.result, ...(replies ? { replies } : {}), ...(replyIds ? { replyIds } : {}), ...(window ? { window } : {}), ...(p.turnGen !== undefined ? { turnGen: p.turnGen } : {}), ...(p.event !== EventNames.SESSION_RESULT ? { settledBy: p.settledBy ?? 'settle' } : {}), ...(p.wordsHeard ? { wordsHeard: true } : {}), ...(p.reread ? { reread: true } : {}), ...(p.endedOnError ? { endedOnError: true } : {}), endedAt: new Date(at).toISOString(), ...(prevEnded !== undefined ? { prevEndedAt: new Date(prevEnded).toISOString() } : {}), ...(p.withheld ? { withheld: true } : {}), ...(outrun ? { outrun: true } : {}), ...(earlierUnread ? { earlierUnread: true } : {}), ...(replyRow ? { replyRow } : {}), ...(his !== undefined ? { his } : {}), ...(p.session ? { record: p.session } : {}), trace: p.traceId })));
      return;
    }
    // A follow-up end while the runner still holds work open (a helper, a detached command, a team):
    // its card lines are read, and the threads his messages opened are placed (org/thread-for-now.ts), and
    // nothing else runs (no turn-end record, status question, report, closing settle or notice): the turn's
    // own end, with all of them, comes when that work is over (review round 1, S1).
    if (p.withheld) {
      const { turnEndedWith } = await import('../org/reply-card.js');
      // Handed on, not awaited: its write waits in the session's card queue, bounded there (detached-turn-work.ts).
      detachTurnWork({ what: 'withheld turn end', sessionId: p.sessionId, taskId: p.taskId, traceId: p.traceId }, () => turnEndedWith({ task: p.task, sessionId: p.sessionId, reply: p.result, ...(p.replies ? { replies: p.replies } : {}), ...(p.replyIds ? { replyIds: p.replyIds } : {}), ...(p.window ? { window: p.window } : {}), ...(p.turnGen !== undefined ? { turnGen: p.turnGen } : {}), settledBy: p.settledBy ?? 'settle', withheld: true, ...(p.wordsHeard ? { wordsHeard: true } : {}), ...(p.reread ? { reread: true } : {}), ...(p.endedOnError ? { endedOnError: true } : {}), ...(p.session ? { record: p.session } : {}), trace: p.traceId }));
      return;
    }
    // The session's turn before this one ended then: an op it called since was this turn's (org/reply-card-op.ts).
    // (A turn end heard late took the branch above, dated when it happened.)
    const endedAt = Date.now();
    // After a restart the record's turn ends (only a turn's end writes them), never a report written mid-turn.
    // A settle an idle announced is dated when the session went idle, so the same end heard again adds none
    // (turn-ends.ts); a follow-up turn's own settle when it was heard (sessions/turn-end-announcers.ts).
    const settled = p.event !== EventNames.SESSION_RESULT;
    const boundAt = !settled || !settleAnnouncer(p.settledBy).datedAtIdle ? endedAt : settledEndAt(p.session, endedAt);
    noteTurnEnd(p.sessionId, boundAt, endSaid(p));
    const prevEnded = turnBegan(p.sessionId, p.session, boundAt);
    void persistTurnEnd(p.sessionId, boundAt, prevEnded);
    // Whether it left him anything to read, for its lines' write and the question below (org/message-reactions.ts).
    await import('../org/message-reactions.js').then(async (m) => {
      const now = m.noteTurnLeft(p.sessionId, endedAt, boundAt, p);
      // The hand-back reads the turn's last message alone (web/server.ts): words an earlier one gave a card are his to read.
      if (now.words && p.taskId && m.turnLeft({ result: p.result, answerBefore: p.answerBefore }).only) await (await import('../task-manager.js')).updateTaskRaw(p.taskId, (cur) => (cur.phase === 'NEED_ACTION' ? { unread: true } : null), { emitEvent: true, source: 'message-reactions' });
    }).catch((err) => log.task.warn('what the turn left him was not noted', { taskId: p.taskId, sessionId: p.sessionId, error: err instanceof Error ? err.message : String(err) }));
    // The card lines in the turn's last words start being written here, before the question is
    // armed: the question waits for that write before it lists the threads (org/reply-card.ts
    // turnEndedWith). Nothing is done for a task that keeps no Threads.
    // Its promise is the turn as its end saw it, handed to the question for the answered check (never looked up by time).
    // Dated at the end it noted (`boundAt`), as a late end is: the end's mark on a thread it wrote is never newer than the bound
    // the next turn's checks read as this end (review step 2b r2: stamped after its reads, it read as the next turn's write).
    const ended = await import('../org/reply-card.js').then((m) => ({ turn: m.turnEndedWith({ task: p.task, sessionId: p.sessionId, reply: p.result, ...(p.replies ? { replies: p.replies } : {}), ...(p.replyIds ? { replyIds: p.replyIds } : {}), ...(p.window ? { window: p.window } : {}), ...(p.turnGen !== undefined ? { turnGen: p.turnGen } : {}), ...(settled ? { settledBy: p.settledBy ?? 'settle' } : {}), ...(p.wordsHeard ? { wordsHeard: true } : {}), ...(p.reread ? { reread: true } : {}), ...(p.endedOnError ? { endedOnError: true } : {}), endedAt: new Date(boundAt).toISOString(), ...(prevEnded !== undefined ? { prevEndedAt: new Date(prevEnded).toISOString() } : {}), ...(p.session ? { record: p.session } : {}), trace: p.traceId }) })).catch((err) => { log.task.warn('reply card lines: the turn end was not read', { taskId: p.taskId, sessionId: p.sessionId, error: err instanceof Error ? err.message : String(err) }); return undefined; });
    // Then its threads with nothing left for him close, once those lines are written (org/thread-settle-run.ts).
    // The turn's own end time (`timestamp`), so a message he sends while this runs belongs to the next turn.
    void import('../org/thread-settle-run.js').then((m) => m.settleAtTurnEnd(p.task!, p.sessionId, p.timestamp)).catch(() => {});
    // Its status words now, not after the quiet window (sessions/status-question.ts).
    if (p.task.phase !== 'COMPLETE') await armStatusQuestion(p.taskId, p.sessionId, endedAt, ended?.turn).catch(() => false);

    // This turn is the session's last: its task completed, and it stops now
    // (sessions/self-complete-stop.ts), so the summary cannot wait. A session its host runs is
    // stopped by that host, which waits for this summary's end (sessions/host-judged-complete.ts).
    const hostStops = !isAwaitingTurnEnd(p.sessionId)
      && await (await import('../sessions/host-judged-complete.js')).hostAwaitsCompletionStop(p.sessionId).catch(() => false);
    if (isAwaitingTurnEnd(p.sessionId) || hostStops) {
      cancelPendingTriage(p.sessionId);
      const gen = await liveTurnGen(p.sessionId);
      const run = startTriage(p, { gen });
      if (hostStops) {
        void run.catch(() => {}).then(async () => {
          finalSummaries.delete(p.sessionId);
          await (await import('../sessions/host-judged-complete.js')).tellHostSummaryDone(p.sessionId, gen);
        });
      } else {
        finalSummaries.set(p.sessionId, { run, at: Date.now(), gen });
      }
      finalSummaryWaiters.get(p.sessionId)?.();
      log.session.info('turn-complete-summary: final turn before the session stops — summarizing now', {
        sessionId: p.sessionId, taskId: p.taskId,
      });
      return;
    }

    // Trailing debounce: (re)arm the per-session timer. A prior pending run for this
    // session is cancelled — a burst of turn-completes thus collapses into one run
    // that fires only after the configured quiet window. Read the window fresh each
    // time so a settings change takes effect on the next turn.
    const { getConfig } = await import('../config-manager.js');
    const config = await getConfig();
    const debounceMs = config.agent?.triage?.debounce_minutes != null
      ? Math.max(0, config.agent.triage.debounce_minutes * 60_000)
      : DEFAULT_TRIAGE_DEBOUNCE_MS;

    cancelPendingTriage(p.sessionId);
    armTriageTimer(p, debounceMs);
    // Until the report comes, the task's status waits on it (sessions/report-pending.ts).
    setSummaryReportPending(p.sessionId, true);

    log.session.debug('turn-complete-triage: armed debounce', {
      sessionId: p.sessionId, taskId: p.taskId, debounceMs,
    });
  },
};

/**
 * message-send-triage: On user message-send, cancels any pending turn-complete
 * triage so it never fires mid-conversation.
 *
 * NOTE: This hook NO LONGER dispatches a per-message triage subagent. That
 * behaviour (an Opus subagent on EVERY user message just to classify "did the
 * user change direction?") was almost always a no-op CONTINUE yet cost a full
 * Opus round-trip per message — a large share of the runaway "subagent" spend.
 * Turn-complete triage already refreshes summary/phase/note after each turn,
 * which is sufficient. We keep the hook solely for its cancel side-effect: a
 * user message means the user is engaged, so the debounced turn-complete triage
 * must be cancelled (otherwise it could fire while the user is mid-chat — the
 * mid-conversation triage problem). Re-enable per-message triage only behind an
 * explicit opt-in if a real need resurfaces.
 */
export const messageSendTriageHook: SessionHookDefinition = {
  id: 'message-send-triage',
  name: 'Message Send Triage',
  description: 'Cancels the pending turn-complete summary and status question when a person sends a message (no per-message subagent).',
  hooks: ['onMessageSend'],
  priority: 60,
  source: 'builtin',
  enabled: true,
  handler: async (payload) => {
    const p = payload as OnMessageSendPayload;
    // A person wrote: the pending summary and the turn-end status question are this turn's no more
    // (his message starts the next one, whose end asks both again). This is the hook's ENTIRE job:
    // no subagent is dispatched.
    // A person's words only. The dispatcher skips just four automated sources (derive/session.ts),
    // so Walnut's own sends (a nothing-wakes note, a wait-until fire, a thread recheck,
    // walnut-notify and some thirty more) reach this hook too, and cancelling on them dropped the
    // report of the turn that just ended whenever the send started no turn of its own (2026-12-10).
    // An allow-list, so a new automated source needs no entry. A send that does start a turn is
    // still never asked mid-turn: each ask's own fire sees the turn running and waits for its end
    // (status-question.ts armStatusQuestion, armTriageTimer above).
    if (!sentByPerson(p.source)) return;
    cancelPendingTriage(p.sessionId);
    cancelStatusQuestion(p.sessionId);
  },
};

// ── Session auto-title (side_question with our own prompt, CLI titler fallback) ──
// EVERY quick start (text-first and path-first) creates its task with the
// `Session: <basename(cwd)>` placeholder title. The AI title comes from the
// SESSION'S OWN model over the existing stream-json control pipe — no
// Walnut-side LLM credentials required (a running session by definition has
// a working CLI; Walnut-side model config is optional):
//   - PRIMARY channel: side_question — answered by the session's MAIN model
//     with a prompt WE fully author, so plugin content requirements (see
//     contentRequirement in integration-types.ts) ride the FIRST generation
//     and the title is born compliant. Chosen after three incidents where the
//     CLI's fork titler (fixed system prompt, user-prompt-only control)
//     mirrored the message language over our in-prompt instructions.
//   - FALLBACK channel: the CLI's fire-and-forget generate_session_title
//     Haiku titler, for sessions where side_question fails or isn't there.
//   - text-first: triggered at LAUNCH from quick-start.ts (autoTitleFromLaunch
//     below) using the launch message — the hook alone would only see the
//     SECOND send, because the first message rides SESSION_START, which the
//     dispatcher never maps to onMessageSend.
//   - path-first: triggered by this onMessageSend hook when the user's first
//     real message arrives (nothing existed to title from at launch).
// The result replaces the placeholder on the task AND the session record. A
// user rename or agent retitle wins permanently: titling only ever writes
// while the exact placeholder is still in place.

/** Re-asks on later sends while the placeholder survives, but caps total tries
 *  so a session whose CLI never answers doesn't burn a control request forever.
 *  The cap DECAYS: an entry older than the TTL resets, so a burst of failures
 *  (wedged daemon, missing credentials) can never permanently exhaust titling —
 *  once conditions recover, the next trigger (hook or reconciler sweep) gets a
 *  fresh budget. Worst-case spend stays bounded at maxAttempts per TTL window. */
const AUTO_TITLE_MAX_ATTEMPTS = 3;
const AUTO_TITLE_ATTEMPTS_TTL_MS = 60 * 60_000;
const autoTitleAttempts = new Map<string, { count: number; lastAt: number }>();
const autoTitleInFlight = new Set<string>();

function autoTitleAttemptCount(sessionId: string): number {
  const entry = autoTitleAttempts.get(sessionId);
  if (!entry) return 0;
  if (Date.now() - entry.lastAt > AUTO_TITLE_ATTEMPTS_TTL_MS) {
    autoTitleAttempts.delete(sessionId);
    return 0;
  }
  return entry.count;
}

function bumpAutoTitleAttempts(sessionId: string): void {
  autoTitleAttempts.set(sessionId, {
    count: autoTitleAttemptCount(sessionId) + 1,
    lastAt: Date.now(),
  });
  // Bounded: prune the oldest entries past a generous cap (same pattern as
  // lastNotifiedSignal) — sessions title once and leave, so growth means leaks.
  if (autoTitleAttempts.size > 500) {
    const first = autoTitleAttempts.keys().next().value;
    if (first) autoTitleAttempts.delete(first);
  }
}
/** Pause before the in-dispatch retry (cold-resume: the first control write can
 *  fail before the FIFO exists). Mutable so tests don't sleep for real. */
let autoTitleRetryDelayMs = 4_000;

/** Test-only: reset per-process auto-title state (optionally shrink the retry delay). */
export function __resetAutoTitleState(retryDelayMs = 4_000): void {
  autoTitleAttempts.clear();
  autoTitleInFlight.clear();
  autoTitleRetryDelayMs = retryDelayMs;
}

/** A live session's title-generation surface — what askAndApplyTitle needs.
 *  The two readiness members are the REAL ClaudeCodeSession's (see
 *  controlChannelReadiness); test fakes omit them and count as live. */
interface TitleCapableSession {
  askSideQuestion?: (question: string, timeoutMs?: number) => Promise<string>;
  generateSessionTitle?: (description: string, timeoutMs?: number) => Promise<string | null>;
  controlChannelState?: 'live' | 'starting' | 'dead';
  awaitSpawn?: () => Promise<void>;
}

/**
 * Is this session's OWN channel usable, or is the CLI not there?
 *
 * Titling asks the session's own model — that is the whole design, and the
 * Walnut-side fallback exists only for a session that has no CLI at all. The
 * two got confused because a wrapper found by session id was treated as proof
 * of a live CLI: `send()` claims the session id before it builds the
 * transport, so a spawn that failed (local daemon not answering) stays
 * findable while every control_request against it throws 'session not
 * started'. Titling then "failed" in 5s and the fallback answered a session
 * the user could see was alive (2026-09-21, twice).
 *
 * `starting` is the case worth waiting for: a cold spawn's init takes seconds,
 * and the session that answers 20s late answers WITH ITS OWN MODEL.
 */
async function controlChannelReadiness(
  live: TitleCapableSession | undefined,
): Promise<'live' | 'starting' | 'dead' | 'absent'> {
  if (!live) return 'absent';
  // No readiness surface = not a native wrapper (ACP shim, test fake): it
  // answers or it doesn't, and its own call reports that.
  if (live.controlChannelState === undefined) return 'live';
  // Settle an in-flight spawn first — the answer is only meaningful once the
  // daemon has said whether a process exists.
  try { await live.awaitSpawn?.(); } catch { /* a failed spawn reports itself in the state below */ }
  return live.controlChannelState;
}

// buildTitleQuestion lives in ../session-title-backend.ts, cleanTitleAnswer in ../title-answer.ts —
// shared with the backend (Walnut-side fast model) channel, which must not
// import this hooks module.

/**
 * PRIMARY title channel: side_question, answered by the session's MAIN model
 * with a prompt we fully author. The plugin's content requirement (if any)
 * rides the FIRST generation, so the title is born compliant — this replaced
 * the generate-then-reject-then-retry dance after three incidents where the
 * CLI's fork titler (fixed system prompt; we only control the user prompt)
 * mirrored the message language over our appended instructions. Costs one
 * main-model call per new session; rides the session's own CLI credentials,
 * so it works with zero Walnut-side model config. Returns null on any failure
 * (no side-question support, timeout, empty answer).
 */
async function titleViaSideQuestion(
  live: TitleCapableSession, message: string, placeholder: string, requirement: string | null,
): Promise<string | null> {
  if (!live.askSideQuestion) return null;
  try {
    const question = buildTitleQuestion(message, placeholder, requirement);
    // 60s: a side question is answered by the main model and may queue behind
    // the turn the CLI is currently running (same FIFO) — measured 22s+ on a
    // cold remote session; all failure modes resolve to null.
    // Two tries, same reason as the CLI-titler channel: on a cold spawn the
    // first control WRITE can fail before the FIFO is ready ("failed to write
    // side question") — without the retry, every cold launch silently fell
    // through to the fallback channel.
    let answer: string;
    try {
      answer = (await live.askSideQuestion(question, 60_000)).trim();
    } catch (firstErr) {
      log.session.debug('session-auto-title: side-question first try failed — retrying', {
        error: firstErr instanceof Error ? firstErr.message : String(firstErr),
      });
      await new Promise((r) => setTimeout(r, autoTitleRetryDelayMs));
      answer = (await live.askSideQuestion(question, 60_000)).trim();
    }
    return cleanTitleAnswer(answer);
  } catch (err) {
    log.session.warn('session-auto-title: side-question title failed', {
      errorKind: err instanceof Error ? err.name : typeof err,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * ACP (codex engine) title channel — the provider-shaped twin of
 * titleViaSideQuestion. Same authored prompt, same main-model answer, but
 * delivered over the ACP worker's control-tagged self-report frames (the only
 * hidden-prompt mechanism the ACP protocol offers; frames are invisible to the
 * live/history projector). Two constraints native sessions don't have:
 *   - one control prompt at a time, and NEVER during an active user turn —
 *     the worker rejects it. Callers should prefer turn boundaries.
 *   - answered by the session's full main model (no cheap-titler fallback
 *     exists for ACP — its result must satisfy the plugin rule or nothing).
 */
async function titleViaAcpSelfReport(
  acp: { activity?: 'processing' | 'idle'; requestTurnCompleteSelfReport: (prompt: string, timeoutMs: number) => Promise<string> },
  message: string, placeholder: string, requirement: string | null,
): Promise<string | null> {
  if (acp.activity === 'processing') return null; // worker would reject; the turn-complete trigger retries at the boundary
  try {
    const answer = (await acp.requestTurnCompleteSelfReport(
      buildTitleQuestion(message, placeholder, requirement), 60_000)).trim();
    return cleanTitleAnswer(answer);
  } catch (err) {
    log.session[hostTryLevel(err)]('session-auto-title: acp self-report title failed', {
      errorKind: err instanceof Error ? err.name : typeof err,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * FALLBACK title channel: the CLI's fire-and-forget generate_session_title
 * (Haiku, fixed system prompt — fork sessionTitle.ts). Cheap and always
 * present on native sessions, but only the USER prompt is ours: an appended
 * requirement is advisory at best (Haiku mirrors the message language over
 * in-prompt instructions), so the caller MUST validate the result. Two tries:
 * the triggering send may be cold-resuming a dead CLI, in which case the
 * first control write fails before the FIFO exists.
 */
async function titleViaCliTitler(
  live: TitleCapableSession, message: string, placeholder: string, requirement: string | null,
): Promise<string | null> {
  if (!live.generateSessionTitle) return null;
  const description = (requirement
    ? `MANDATORY RULE from the task system: ${requirement}\nObey this rule even if it conflicts with the language of the user's message below (translate, don't mirror).\n\n`
    : '')
    + `Current session title: ${placeholder}\nUser's first message: ${message.slice(0, 2000)}`;
  let title = await live.generateSessionTitle(description, 10_000);
  if (!title) {
    await new Promise((r) => setTimeout(r, autoTitleRetryDelayMs));
    title = await live.generateSessionTitle(description, 10_000);
  }
  // Its answer is the title itself, or an error line when the CLI cannot reach its model.
  return title ? cleanTitle(title) : null;
}

/**
 * Shared titling core — ask the session's own CLI for a title and apply it
 * while the placeholder still holds. Used by the onMessageSend hook
 * (path-first), autoTitleFromLaunch (text-first), the observed-message
 * trigger, and the durable sweep (session-title-reconciler.ts). Returns true
 * when a title was written. Never throws.
 *
 * Options:
 *  - `maxAttempts` bounds how many full channel passes this session may burn
 *    (default AUTO_TITLE_MAX_ATTEMPTS); the sweep passes a larger budget since
 *    it is the last line of defense and paces itself with backoff.
 *  - `noColdAttach`: only use session channels that are ALREADY live — never
 *    cold-attach an ACP worker (a full worker spawn per attempt) and never
 *    dispatch into a stray native wrapper holding a codex sid. Set by the
 *    background sweep, whose whole premise is that the session may be dead;
 *    the backend channel does the work there.
 *  - `preferBackend`: try Walnut's fast model FIRST, live channels only as the
 *    fallback (for zero-Walnut-credential setups). Set by the sweep: a
 *    background pass must spend a bounded 15s fast-model call, not minutes of
 *    main-model side_questions per stuck task.
 */
/** Walnut's own model calls go to a model server the user hosts (Ollama, LM Studio, vLLM). */
async function localMainModel(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    const { resolveMainProviderName } = await import('../../model/providers/default-provider.js');
    const { isLocalModelProvider } = await import('../../model/providers/local-provider.js');
    const config = await getConfig();
    return isLocalModelProvider(config.providers?.[resolveMainProviderName(config)] as Parameters<typeof isLocalModelProvider>[0]);
  } catch {
    return false;
  }
}

async function askAndApplyTitle(
  sessionId: string, taskId: string, message: string, placeholder: string,
  opts: { maxAttempts?: number; noColdAttach?: boolean; preferBackend?: boolean } = {},
): Promise<boolean> {
  const maxAttempts = opts.maxAttempts ?? AUTO_TITLE_MAX_ATTEMPTS;
  // Every trigger funnels here: the title is read off the person's words, never
  // off what Walnut put around them (an Ask agent's profile, a recap, hints).
  const { ownWordsOf } = await import('../sessions/own-words.js');
  // Nor off a code or a password in them: every channel below (the CLI titler too) reads this copy (credential-text.ts).
  message = withoutCredentials(ownWordsOf(message));
  if (!message) return false;
  if (autoTitleInFlight.has(sessionId)) return false;
  if (autoTitleAttemptCount(sessionId) >= maxAttempts) return false;
  autoTitleInFlight.add(sessionId);

  try {
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    // Provider resolution: ACP (codex) FIRST, then native CLI. ACP first for
    // two reasons: findOrAttachAcpSession consults the durable record (engine
    // === 'codex'), so a codex sid can never be misrouted into the native
    // side_question channel even if a stray native wrapper also holds the sid
    // (2026-08-10 incident: startup recovery attached codex records as native
    // sessions and titling dispatched side_questions into them — guaranteed
    // write failures); and it lazily re-attaches after a server restart, when
    // the live map is empty but the worker is still alive. For native sids the
    // ACP lookup is one cheap record read that misses. Both providers expose a
    // hidden main-model prompt — the ONE capability titling actually needs.
    // noColdAttach: peek the live ACP map only (findAcpSession is a pure map
    // lookup) — findOrAttachAcpSession would SPAWN a whole worker for a dead
    // codex session, which a background sweep must never pay for.
    const acp = opts.noColdAttach
      ? sessionRunner.findAcpSession(sessionId)
      : await sessionRunner.findOrAttachAcpSession(sessionId).catch(() => undefined);
    // Native side, same split as the ACP branch above: a foreground trigger
    // ATTACHES on demand (the map holds only what the startup reconciler
    // flagged, so a session that is genuinely alive after a server restart was
    // silently conceded to the backend model), a background sweep only peeks.
    let live = acp
      ? undefined
      : opts.noColdAttach
        ? sessionRunner.findSessionByClaudeId(sessionId)
        : await sessionRunner.getOrAttachLiveSession(sessionId).catch(() => undefined);
    if (opts.noColdAttach && !acp && live) {
      // A native wrapper holding a codex sid is a misroute (2026-08-10
      // incident) — without the durable-record consult that findOrAttach
      // performs, verify the engine ourselves before dispatching into it.
      try {
        const { getSessionByClaudeId } = await import('../session-tracker.js');
        if (isAcpEngine((await getSessionByClaudeId(sessionId))?.engine)) live = undefined;
      } catch { live = undefined; }
    }
    // A wrapper carrying the sid is not a live CLI (controlChannelReadiness):
    // dispatching into one whose spawn never produced a process spends an
    // attempt, logs a failure, and hands the title to the fallback model on a
    // session the user believes is live. Wait out a `starting` spawn instead —
    // the point of this channel is that the SESSION's model answers.
    if (live) {
      const readiness = await controlChannelReadiness(live);
      if (readiness !== 'live') {
        log.session.info('session-auto-title: no usable CLI control channel — backend channel owns this one', {
          sessionId, taskId, readiness,
        });
        live = undefined;
      }
    }
    // No session-delivered channel AND the backend channel is gated off →
    // nothing to ask. When the backend IS available we proceed even with no
    // live session at all: that is exactly the wedged-daemon / dead-wrapper
    // failure mode the backend channel exists for (2026-08-23 repro).
    const { backendTitleAvailable, titleViaBackendModel } = await import('../session-title-backend.js');
    const haveCliChannel = !!acp || !!(live && (live.askSideQuestion || live.generateSessionTitle));
    if (!haveCliChannel && !backendTitleAvailable()) return false;

    // The caller's task snapshot can be stale (hook payload cache is up to
    // 10s old) — re-read before spending a CLI round-trip, so a send that
    // follows a successful titling doesn't re-ask and discard.
    const { getTask, updateTask } = await import('../task-manager.js');
    const freshTitle = (await getTask(taskId)).title ?? '';
    if (freshTitle !== placeholder) {
      // Silent-guard trap (2026-08-31: Ask Walnut tasks sat untitled with ZERO
      // log lines because the caller derived the wrong placeholder) — leave a
      // trace so a mismatch is diagnosable from the log alone. `info`, not
      // `debug`: the default log threshold drops debug, which would keep this
      // exactly as silent as before. Volume is bounded (once per launch kick;
      // the other triggers pre-gate via matchPlaceholderTitle).
      log.session.info('session-auto-title: skipped — task title is not the expected placeholder', {
        sessionId, taskId, expectedPlaceholder: placeholder, title: freshTitle,
      });
      return false;
    }

    bumpAutoTitleAttempts(sessionId);
    const { ContentValidationError, validatePluginContent, pluginContentRequirement } =
      await import('../task-manager.js');
    // The plugin's content requirement (contentRequirement) ships in the FIRST
    // generation prompt — prevention, not correction. Read fresh: auto-organize
    // may have just moved the task under an external sync plugin whose rule
    // (e.g. English-only) the launch-time snapshot wouldn't know about.
    // Falls back to the CLI titler when side_question fails; either way the
    // result is validated against the plugin BEFORE the write, and a rejected
    // title is never written. No rule is hardcoded anywhere — the plugin
    // authors both the requirement and the validator.
    const requirement = pluginContentRequirement(await getTask(taskId), 'title');

    let title: string | null = null;
    let channel = '';
    // An ACP session on a model the user hosts: Walnut's own model call (the first message
    // only) goes first. Asking the session evaluates its whole thread again on the same
    // server, after the turn-end report in the queue, and a small model there answered with
    // tools instead of a title (2026-11-01, an 8B model on OpenCode: no title at all).
    const preferBackend = opts.preferBackend || (!!acp && await localMainModel());
    // preferBackend (the sweep): bounded fast-model call first.
    if (preferBackend) {
      title = await titleViaBackendModel(message, placeholder, requirement);
      channel = 'backend_model';
    }
    if (!title && acp) {
      title = await titleViaAcpSelfReport(acp, message, placeholder, requirement);
      channel = 'acp_self_report';
    } else if (!title && live) {
      title = await titleViaSideQuestion(live, message, placeholder, requirement);
      channel = 'side_question';
      if (!title) {
        title = await titleViaCliTitler(live, message, placeholder, requirement);
        channel = 'cli_titler';
      }
    }
    // Backend fallback: Walnut's own fast model. Fires when the session
    // channels failed (wedged daemon control pipe) or no live session exists
    // (dead wrapper). Result goes through the same plugin validation below.
    if (!title && !preferBackend) {
      title = await titleViaBackendModel(message, placeholder, requirement);
      channel = 'backend_model';
    }
    if (!title) {
      log.session.warn('session-auto-title: no title from any channel — placeholder kept', {
        sessionId, taskId, provider: acp ? 'acp' : 'native',
        hadLiveSession: !!(acp || live), backendAvailable: backendTitleAvailable(),
      });
      return false;
    }
    // A model echoing the placeholder back is a non-answer, not a title: the
    // prompt shows it ("Current placeholder title: …") and only the backend's
    // cleanTitleAnswer screens the `Session: …` shape — the Ask Walnut
    // placeholder (and the CLI-titler channel entirely) would slip through,
    // "succeed", and reset the reconciler's backoff into a 5-min retry loop.
    if (title.trim() === placeholder) {
      log.session.warn('session-auto-title: channel echoed the placeholder — kept, counted as failure', {
        sessionId, taskId, channel,
      });
      return false;
    }

    // Re-read before writing — the user (or the Personal AI) may have renamed the
    // task while the model was thinking; the placeholder check must hold at
    // write time, not just at dispatch time. (Also refreshes `source` for the
    // validation below.)
    const current = await getTask(taskId);
    if ((current.title ?? '') !== placeholder) {
      log.session.info('session-auto-title: skipped — title changed during generation', {
        sessionId, taskId,
      });
      return false;
    }

    // Validate BEFORE writing — a candidate that violates the plugin rule is
    // dropped here (never costs a failed updateTask). With the requirement in
    // the generation prompt this should be rare; when it fires, the fallback
    // titler ignored the rule (known Haiku behavior) or a plugin validates
    // more than its stated requirement — both are the plugin/channel's gap,
    // logged with everything needed to trace which.
    const violation = validatePluginContent(current, 'title', title);
    if (violation) {
      log.session.warn('session-auto-title: generated title violates plugin rule — placeholder kept', {
        sessionId, taskId, channel, rejectedTitle: title, rule: violation,
        requirementShipped: !!requirement,
      });
      return false;
    }
    try {
      // updateTask's central emit covers web-ui
      // (a second manual emit would double-process the task in every frontend).
      // ContentValidationError is still possible (auto-organize can move the
      // task under a plugin between our check and the write) — final, no loop.
      await updateTask(taskId, { title }, { source: 'session-auto-title' });
    } catch (err) {
      if (err instanceof ContentValidationError) {
        log.session.warn('session-auto-title: write rejected by plugin rule — placeholder kept', {
          sessionId, taskId, channel, rejectedTitle: title, rule: err.message,
        });
        return false;
      }
      throw err;
    }
    autoTitleAttempts.delete(sessionId); // done — free the entry

    // Mirror onto the session record so the session panel header and search
    // index pick it up too. Guard: only replace a record title that carries no
    // human signal: empty, the placeholder, or a title the launch minted from
    // the first message ("Untitled session" in the UI is a render-time fallback
    // for empty, never a stored value; a stored "untitled" would be user-typed
    // and must be kept). A record the user (or another writer) titled is never
    // clobbered.
    try {
      const { getSessionByClaudeId, updateSessionRecord } = await import('../session-tracker.js');
      const record = await getSessionByClaudeId(sessionId);
      if (record && isLaunchMintedRecordTitle(record, placeholder)) {
        await updateSessionRecord(sessionId, { title });
      }
    } catch { /* record mirror is best-effort; the task title is the visible one */ }

    log.session.info('session-auto-title: applied generated title', {
      sessionId, taskId, title, channel,
    });
    return true;
  } catch (err) {
    log.session.warn('session-auto-title: failed — placeholder kept', {
      sessionId, taskId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    autoTitleInFlight.delete(sessionId);
  }
}

/**
 * A session record title that carries no human signal: empty, the task's
 * placeholder, or one of the forms the launch mints from the first message,
 * which it also stores as the record's description (naming.slice(0, 500)): an
 * ACP launch's `naming.slice(0, 120)` and a native launch's
 * `${taskTitle} — ${naming.slice(0, 80)}` (claude-code-session.ts). 2026-10-30:
 * every OpenCode session kept its prompt's first 120 characters as its title,
 * because only the placeholder and '' were replaced.
 */
export function isLaunchMintedRecordTitle(
  record: { title?: string; description?: string }, placeholder: string,
): boolean {
  const title = (record.title ?? '').trim();
  if (title === '' || title === placeholder) return true;
  const naming = record.description ?? '';
  if (!naming) return false;
  return title === naming.slice(0, 120).trim() || title === `${placeholder} — ${naming.slice(0, 80)}`.trim();
}

/**
 * Launch-path titling for TEXT-FIRST quick starts. The launch message rides
 * SESSION_START (which the dispatcher never maps to onMessageSend), so without
 * this the task would only get its AI title on the user's SECOND message.
 * Fire-and-forget from quick-start.ts, right after the SESSION_START emit —
 * the CLI spawn is seconds behind that emit, so poll for the live session
 * before asking. If the whole launch attempt fails, the placeholder stays and
 * the onMessageSend hook still covers the next human send (shared attempt cap).
 */
export async function autoTitleFromLaunch(
  sessionId: string, taskId: string, message: string, cwd: string, placeholder?: string,
): Promise<void> {
  const trimmed = (message ?? '').trim();
  if (!trimmed) return; // path-first: nothing to title from — the hook owns it
  if (/^\/[a-z][\w-]*(\s|$)/i.test(trimmed)) return; // command grammar, not a paste path
  // Trust the caller's placeholder when given: quick-start already matched the
  // task title through matchPlaceholderTitle (which knows the Ask Walnut form);
  // re-deriving from cwd here silently killed titling for those tasks.
  if (!placeholder) {
    const { defaultSessionTaskTitle } = await import('../sessions/quick-start.js');
    placeholder = defaultSessionTaskTitle(cwd);
  }

  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  // 60s: a cold spawn's init can take ~27s (2026-08-08 incident: a 30s
  // deadline expired right as init landed and the whole launch kick vanished
  // WITHOUT A TRACE — askAndApplyTitle's no-live-session guard was silent).
  const startedAt = Date.now();
  const deadline = startedAt + 60_000;
  // Wait for the session to be LIVE, not merely present. Presence was the bug:
  // this loop used to break the instant a wrapper carried the sid, which
  // happens before the transport exists (and forever, when the spawn threw) —
  // so the side_question failed with 'session not started' in ~5s and Walnut's
  // own model titled a session whose CLI was still booting or already dead
  // (2026-09-21: 2 of 3 fallback titles). `dead` breaks out at once: the
  // fallback is the right answer there and waiting 60s for it is just latency.
  let readiness: 'live' | 'starting' | 'dead' | 'absent' = 'absent';
  while (Date.now() < deadline) {
    readiness = await controlChannelReadiness(
      sessionRunner.findSessionByClaudeId(sessionId) as TitleCapableSession | undefined);
    if (readiness === 'live' || readiness === 'dead') break;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  if (readiness !== 'live') {
    // Do NOT bail: askAndApplyTitle's backend (Walnut-side model) channel works
    // without a live session — a spawn that is still cold (or failed outright,
    // 2026-08-23 wedged-daemon repro) gets its title anyway. When the backend is
    // gated off too, askAndApplyTitle no-ops and the onMessageSend hook / the
    // title reconciler sweep cover the task later.
    log.session.warn('session-auto-title: launch kick has no live session channel — trying backend channel', {
      sessionId, taskId, readiness, waitedMs: Date.now() - startedAt,
    });
  }
  await askAndApplyTitle(sessionId, taskId, trimmed, placeholder);
}

/**
 * Delivery-path-INDEPENDENT title trigger, called by the session provider when
 * it tails a `walnut-injected` synthetic user event from the session JSONL.
 * This is the architectural fix for the local/cloud asymmetry: the primary
 * onMessageSend trigger rides SESSION_SEND, which only THIS server's send
 * pipeline emits — a phone-through-cloud send writes the FIFO via the bridge/
 * daemon and never surfaces there (2026-08-09 incident: 7-minute first turn →
 * 7 minutes of placeholder, because only the turn-complete safety net was
 * left). The daemon writes a walnut-injected JSONL event for EVERY injected
 * message regardless of who wrote the FIFO, and the provider tails that file
 * for local and remote sessions alike — one source of truth, all paths.
 * Idempotent with the other triggers via askAndApplyTitle's guards.
 */
export async function autoTitleFromObservedMessage(
  sessionId: string, taskId: string, rawMessage: string,
  opts: { maxAttempts?: number; noColdAttach?: boolean; preferBackend?: boolean } = {},
): Promise<boolean> {
  // Strip what the SEND ROUTE wrapped around the user's own words, since none of
  // it carries titling signal: the "[Images attached …]\n- <path>…" prefix (file
  // paths), the output-mode instruction / standing reminder (machine text
  // that, while rich mode holds, rides EVERY send and would otherwise dominate
  // the titling prompt — see core/sessions/output-mode.ts), and the reference
  // card block appended for entity pills (core/sessions/reference-cards.ts), and
  // the notices Walnut put in front of the words (lib/history-walnut-riders.ts).
  // This sees the RAW observed message, so it cannot rely on the history
  // projection's strip. An image-only message leaves nothing.
  const { ownWordsOf } = await import('../sessions/own-words.js');
  const message = toDisplayedUserText(ownWordsOf(rawMessage)).trim();
  if (!message) return false;
  if (/^\/[a-z][\w-]*(\s|$)/i.test(message)) return false; // slash command

  // Cheap placeholder gate before spending anything (same both-cwds logic as
  // the hook — cwd-rename-detector can move cwd after launch).
  const { getTask } = await import('../task-manager.js');
  let task;
  try { task = await getTask(taskId); } catch { return false; }
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId).catch(() => undefined);
  const { matchPlaceholderTitle } = await import('../sessions/quick-start.js');
  const placeholder = matchPlaceholderTitle(task, [record?.cwd, task.cwd]);
  if (!placeholder) return false;

  return askAndApplyTitle(sessionId, taskId, message, placeholder, opts);
}

export const sessionAutoTitleHook: SessionHookDefinition = {
  id: 'session-auto-title',
  name: 'Session Auto Title (onMessageSend)',
  description: 'Replaces a quick-start placeholder title with a CLI-generated one when the first real user message arrives.',
  hooks: ['onMessageSend'],
  priority: 55,
  source: 'builtin',
  enabled: true,
  // Titling legitimately outlives the 30s dispatcher default: the side question
  // window alone is 60s (+4s pause +60s retry on a cold FIFO). The dispatcher
  // timeout doesn't cancel the work — it just logs a spurious "hook failed"
  // while the title still lands afterwards (observed live 2026-08-10).
  timeoutMs: 180_000,
  handler: async (payload) => {
    const p = payload as OnMessageSendPayload;
    if (!p.taskId || !p.task) return;
    if (isChatLaneSession(p.session)) return;
    // Title from the HUMAN's words only — allow-list, not deny-list: automated
    // senders keep appearing ('retry' resends "continue", 'phase-hook' and the
    // plan-execute 'web-api' boilerplate, 'auto-continue' nudges) and any of
    // them would title the session with automation prose.
    if (p.source !== 'ui' && p.source !== 'mobile' && p.source !== 'cli') return;
    const message = (p.message ?? '').trim();
    if (!message) return; // empty sends are spawn-only
    // Slash commands carry no titling signal — but only the command grammar
    // (/compact, /files …), not an absolute path the user pasted first.
    if (/^\/[a-z][\w-]*(\s|$)/i.test(message)) return;

    // Only while the task still wears a quick-start placeholder ("Session: …"
    // from either cwd, or the Ask Walnut launch form). Exact match through the
    // shared gate (not a loose /^Session: /) so a user title that happens to
    // start with "Session: " is never clobbered.
    const { matchPlaceholderTitle } = await import('../sessions/quick-start.js');
    const placeholder = matchPlaceholderTitle(p.task, [p.session?.cwd, p.task.cwd]);
    if (!placeholder) return;

    await askAndApplyTitle(p.sessionId, p.taskId, message, placeholder);
  },
};

/**
 * session-auto-title-turn-complete: SAFETY-NET trigger for the same titling
 * core. The onMessageSend trigger only fires for sends that pass through THIS
 * server's message pipeline (SESSION_SEND emitters: WS session:send, v1
 * routes' sendMessageToSession). A phone-through-cloud send does NOT: the EC2
 * replica's cloudSend writes the FIFO via the bridge/daemon directly, so the
 * Mac never emits SESSION_SEND and the primary trigger never fires (2026-08-08
 * incident: path-first mobile launch + all sends via cloud → zero title
 * attempts, zero logs). Turn completion, by contrast, is observed on the Mac
 * for EVERY delivery path (JSONL tail → SESSION_RESULT), so this hook
 * back-fills the title after the first turn if the task still wears its
 * placeholder — reading the user's words from the session's JSONL history
 * since no message rides the payload. Idempotent with the primary trigger via
 * askAndApplyTitle's own placeholder re-check + in-flight/attempt guards.
 */
export const sessionAutoTitleTurnCompleteHook: SessionHookDefinition = {
  id: 'session-auto-title-turn-complete',
  name: 'Session Auto Title (turn-complete safety net)',
  description: 'Back-fills the AI title after a turn when the send bypassed this server (e.g. phone via cloud bridge).',
  hooks: ['onTurnComplete'],
  priority: 56,
  source: 'builtin',
  enabled: true,
  timeoutMs: 180_000, // same rationale as session-auto-title above

  handler: async (payload) => {
    const p = payload as OnTurnCompletePayload;
    if (!p.taskId || !p.task) return;
    if (isChatLaneSession(p.session)) return;

    // Same placeholder gate as the primary trigger (see there).
    const { matchPlaceholderTitle } = await import('../sessions/quick-start.js');
    const placeholder = matchPlaceholderTitle(p.task, [p.session?.cwd, p.task.cwd]);
    if (!placeholder) return;

    // The turn payload carries the ASSISTANT result, not the user's message —
    // pull the first real user message from the session's history (tail is
    // plenty: this fires on the FIRST turn; walnut-injected synthetic user
    // events are already filtered by the history reader). Provider-shaped
    // read: ACP history lives in the worker journal, native in the JSONL —
    // both return the same SessionHistoryMessage DTO.
    let message = '';
    try {
      // The payload snapshot can be stale/partial (hook cache) — a codex
      // session missing `engine` here fell through to the native JSONL reader
      // and burned the full 30s daemon-read timeout on a file that never
      // exists (2026-08-10 incident). Re-read the record when engine is unset.
      let engineSession = p.session;
      if (engineSession && engineSession.engine === undefined) {
        const { getSessionByClaudeId } = await import('../session-tracker.js');
        engineSession = await getSessionByClaudeId(p.sessionId) ?? engineSession;
      }
      if (engineSession && engineCaps(engineSession.engine).historySource === 'acp-journal') {
        const { readAcpSessionHistory } = await import('../../providers/acp-session-history.js');
        const history = await readAcpSessionHistory(engineSession);
        message = history.find((m) => m.role === 'user' && m.text.trim())?.text.trim() ?? '';
      } else {
        const { readSessionHistoryTail } = await import('../session-history.js');
        const history = await readSessionHistoryTail(
          p.sessionId, p.session?.cwd ?? p.task.cwd, p.session?.host, p.session?.outputFile);
        message = history?.find((m) => m.role === 'user' && m.text.trim())?.text.trim() ?? '';
      }
    } catch { /* no history → nothing to title from */ }
    if (!message) return;
    if (/^\/[a-z][\w-]*(\s|$)/i.test(message)) return; // same slash-command gate

    await askAndApplyTitle(p.sessionId, p.taskId, message, placeholder);
  },
};

/**
 * session-error-notify: Logs session errors.
 */
export const sessionErrorNotifyHook: SessionHookDefinition = {
  id: 'session-error-notify',
  name: 'Session Error Notify',
  description: 'Logs session errors for monitoring.',
  hooks: ['onTurnError'],
  priority: 90,
  source: 'builtin',
  enabled: true,
  handler: async (payload) => {
    const p = payload as OnTurnErrorPayload;
    // An error its endpoint wait owns is waited out and continued (sessions/endpoint-wait.ts), and a
    // machine whose sessions all stop on it is told once (sessions/machine-stop.ts): not one warning per turn.
    if (endpointWaitEnabled() && isEndpointUnreachableError(p.error)) {
      log.session.info('session hook: turn stopped by its machine, waiting', { sessionId: p.sessionId, taskId: p.taskId, error: p.error?.slice(0, 200) });
      return;
    }
    log.session.warn('session hook: turn error detected', {
      sessionId: p.sessionId,
      taskId: p.taskId,
      error: p.error?.slice(0, 200),
      isSessionError: p.isSessionError,
    });
  },
};

// ── CWD rename detector ──
// Escape a string for use inside a RegExp character class / pattern.
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Conservative: absolute `mv` / `git mv` where the first operand equals task.cwd.
// We intentionally don't try to parse relative paths or shell pipelines —
// false positives would be worse than the Layer-2 tail check catching it.
function detectCwdRename(command: string, cwd: string): string | null {
  const escaped = escapeRegExp(cwd.replace(/\/+$/, ''));
  // Match: optional leading whitespace, (git )?mv, optional flags, then <cwd>(/)? <dest>
  const re = new RegExp(
    `^\\s*(?:git\\s+)?mv\\s+(?:-[-\\w]+\\s+)*${escaped}/?\\s+("[^"]+"|'[^']+'|\\S+)`,
  );
  const m = command.match(re);
  if (!m) return null;
  let dst = m[1];
  if ((dst.startsWith('"') && dst.endsWith('"')) || (dst.startsWith("'") && dst.endsWith("'"))) {
    dst = dst.slice(1, -1);
  }
  // Relative dest resolves against the Bash tool's cwd, which is task.cwd — not its parent.
  if (!path.isAbsolute(dst)) {
    dst = path.resolve(cwd, dst);
  }
  return dst;
}

/**
 * Session CWD rename defense — Layers 1 + 2.
 *
 * Why this exists: Claude Code stores session JSONL at
 * `~/.claude/projects/<sanitize(cwd)>/<sid>.jsonl` where
 * `sanitize = replace(/[^a-zA-Z0-9]/g, '-')`. `claude --resume` is strictly
 * cwd-scoped with no fallback search. If a session renames its own cwd
 * mid-work, subsequent resumes silently lose all history.
 *
 *  - Layer 1 (onToolUse, here): regex-match `mv`/`git mv` of task.cwd in Bash
 *    calls → updateTask({cwd: new}) which triggers JSONL migration to the new
 *    encoded dir. Regex is intentionally conservative (absolute paths only).
 *  - Layer 2 (onTurnComplete, here): existsSync tail-check for renames the
 *    regex missed (Node fs.renameSync, IDE drives, rsync, external deletes)
 *    → flag task.cwd_missing + notify once (dedup on transition).
 *  - Layer 3 (providers/cwd-check.ts): pre-spawn existsSync guard — aborts
 *    spawn with SESSION_ERROR instead of "session created and running" when
 *    the spawn would ENOENT.
 */
export const cwdRenameDetectorHook: SessionHookDefinition = {
  id: 'cwd-rename-detector',
  name: 'CWD Rename Detector',
  description: 'Auto-updates task.cwd when a session renames its own working directory, and flags missing cwds at turn end.',
  hooks: ['onToolUse', 'onTurnComplete'],
  priority: 40,
  source: 'builtin',
  enabled: true,
  handler: async (payload) => {
    const ctx = payload as OnToolUsePayload & OnTurnCompletePayload;
    const taskId = ctx.taskId;
    const cwd = ctx.session?.cwd ?? ctx.task?.cwd;
    // Skip remote sessions — migration happens on a different filesystem.
    if (ctx.session?.host) return;
    if (!taskId || !cwd) return;

    // Phase discriminator: `toolName` is a required field on OnToolUsePayload
    // and absent from OnTurnCompletePayload. Gating here ensures the turn-end
    // existsSync check does NOT run on every Edit/Write/Read tool call.
    if ('toolName' in payload) {
      // Branch 1 (Layer 1): onToolUse(Bash) — detect session-initiated renames.
      if ((ctx as OnToolUsePayload).toolName !== 'Bash') return;
      const cmd = ((ctx as OnToolUsePayload).input?.command ?? '') as string;
      if (!cmd) return;
      const newCwd = detectCwdRename(cmd, cwd);
      if (!newCwd) return;
      log.session.info('cwd-rename-detector: matched mv pattern', {
        sessionId: ctx.sessionId, taskId, oldCwd: cwd, newCwd, cmd: cmd.slice(0, 200),
      });
      try {
        const { updateTask } = await import('../task-manager.js');
        // updateTask triggers JSONL migration + session-record cwd sync (see task-manager.ts).
        // Only a session on this machine gets here (a remote one returned above): the folder is here.
        const { folderRecord } = await import('../sessions/folder-record.js');
        await updateTask(taskId, folderRecord(newCwd, '__local__'), { source: 'cwd-rename-detector' });
      } catch (err) {
        log.session.warn('cwd-rename-detector: updateTask failed', {
          sessionId: ctx.sessionId, taskId, error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    // Branch 2 (Layer 2): onTurnComplete — tail check for missed renames / external deletes.
    try {
      if (fs.existsSync(cwd)) return;
      log.session.warn('cwd-rename-detector: cwd missing at turn end', {
        sessionId: ctx.sessionId, taskId, cwd,
      });
      // Dedup notification: only emit when the flag transitions false→true so
      // a persistently-broken cwd doesn't spam the UI on every turn.
      const { getTask, updateTask } = await import('../task-manager.js');
      let wasMissing = false;
      try {
        const existing = await getTask(taskId);
        wasMissing = existing.cwd_missing === true;
      } catch {
        // Task may have been archived/deleted between turns — treat as "not flagged yet".
      }
      await updateTask(taskId, { cwd_missing: true }, { source: 'cwd-rename-detector' });
      if (!wasMissing) {
        bus.emit('notification', {
          taskId,
          message: `Working directory no longer exists: ${cwd}. Open the session to continue it in a new folder.`,
          severity: 'warning',
        }, ['web-ui'], { source: 'cwd-rename-detector' });
      }
    } catch (err) {
      log.session.warn('cwd-rename-detector: turn-end check failed', {
        sessionId: ctx.sessionId, taskId, error: err instanceof Error ? err.message : String(err),
      });
    }
  },
};

/**
 * session-request-watch — the turn-end edge of the expect_reply loop.
 *
 * A pending session-request means the target still owes its asker an answer.
 * Two edges prove it never will on this turn, so tell the asker now instead of
 * making it wait for the deadline sweeper:
 *
 *  - the task lands NEED_ACTION (turn end, error and awaiting-human all project
 *    there);
 *  - the task lands COMPLETE. COMPLETE is terminal, so no later NEED_ACTION edge
 *    will ever speak for it (before 2026-09-28 a child that closed its own task
 *    without replying left its parent waiting the full 1h/6h deadline). A child
 *    sets COMPLETE from INSIDE its turn, and its session is stopped only when
 *    that turn ends (sessions/self-complete-stop.ts). So while the target is
 *    still mid-turn the edge only defers: the turn's end (onTurnComplete /
 *    onTurnError) notifies, quoting the turn's final text or, when it has
 *    none, the transcript's last message and the calls after it; a reply sent
 *    before the turn ends still wins. A turn the user stops fires neither, and
 *    the sweeper remains the guarantee.
 *
 * Exactly-once lives in the request row's atomic settle (notifyRequesterFallback);
 * a reply racing either edge wins the settle and this hook stays silent.
 *
 * The same edges feed the SUBTASK notice (sessions/subtask-notices.ts): a task
 * with a parent tells that parent it stopped, completed, errored, got blocked or
 * parked itself, whether or not anyone held a request to it. One voice per
 * edge: when the parent is among the askers the fallback notice speaks for it
 * and no subtask notice goes out; a child that answered its parent a moment ago
 * is not reported "stopped" (the reply was the update), and its completion then
 * carries no quote. The child's transcript is read ONCE for both notices.
 */
/** A park this recent explains the hand-back edge it caused (the park comes first). */
const UNDELIVERED_EDGE_MS = 2 * 60_000;

export const sessionRequestWatchHook: SessionHookDefinition = {
  id: 'session-request-watch',
  name: 'Session Request Watch',
  description: 'Notifies the asking session when a session that owes a reply ends its turn or closes its task without replying, and a parent task when its subtask stops, completes, errors, gets blocked or parks itself.',
  hooks: ['onTaskPhaseChanged', 'onTurnComplete', 'onTurnError'],
  priority: 60,
  source: 'builtin',
  enabled: true,
  // The turn-end kind: an asker still hears that a host's turn ended while this leader was away.
  firesLate: true,
  // Not a `phases` filter: that dimension also gates the session-domain turn
  // edges (on the task's phase at dispatch), which the handler reads fresh itself.
  filter: {
    predicate: (ctx) => !('domain' in ctx && ctx.domain === 'task')
      || ['NEED_ACTION', 'WAITING', 'COMPLETE'].includes((ctx as TaskHookContext).newPhase ?? '')
      // A reopen restores what the completion withdrew.
      || (ctx as TaskHookContext).oldPhase === 'COMPLETE',
  },
  handler: async (payload) => {
    const isPhaseEdge = 'domain' in payload && (payload as unknown as TaskHookContext).domain === 'task';
    const ctx = payload as unknown as TaskHookContext;
    // When the edge happened, for its transcript read (below): a phase edge now; a turn edge when its
    // turn ended (never later than now: a host's clock may run ahead).
    const endedMs = isPhaseEdge ? NaN : Date.parse((payload as unknown as Partial<OnTurnCompletePayload>).timestamp ?? '');
    const readFloorAt = Number.isFinite(endedMs) ? Math.min(endedMs, Date.now()) : Date.now();
    // The PARENT side of a completion: a task that completes hears nothing
    // more from its own subtasks (they keep running), and a reopen undoes that.
    if (isPhaseEdge && ctx.taskId && ctx.oldPhase !== ctx.newPhase) {
      const quiet = await import('../sessions/subtask-notices.js');
      if (ctx.newPhase === 'COMPLETE') await quiet.quietCompletedParent(ctx.taskId);
      else if (ctx.oldPhase === 'COMPLETE') await quiet.restoreWithdrawnAsks(ctx.taskId);
      if (!['NEED_ACTION', 'WAITING', 'COMPLETE'].includes(ctx.newPhase ?? '')) return;
    }
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const { pendingRequestsForTarget } = await import('../session-requests.js');
    let sessionId = ctx.sessionId ?? ctx.task?.session_id ?? undefined;
    let taskId: string | undefined = ctx.taskId;
    let task: Task | undefined = isPhaseEdge ? ctx.task : undefined;
    let phase: string | undefined = isPhaseEdge ? ctx.newPhase : undefined;
    let lastMessage: import('../session-requests.js').NoticeLastMessage | undefined;
    let record = sessionId ? await getSessionByClaudeId(sessionId).catch(() => undefined) : undefined;

    if (!isPhaseEdge) {
      // A turn edge speaks only for a CLOSED task: a live one gets its
      // NEED_ACTION phase edge, which is what always handled it.
      taskId ??= record?.taskId;
      if (!taskId) return;
      const { listTasksByIds } = await import('../task-manager.js');
      task = (await listTasksByIds([taskId]).catch(() => []))[0];
      phase = task?.phase;
      // The main agent never gets that edge: its turn end keeps it In Progress
      // (org/main-stays-active.ts), so its turn edge speaks for it.
      const { isMainAgentTask } = await import('../org/main-stays-active.js');
      if (phase !== 'COMPLETE' && !isMainAgentTask(task)) return;
      // The turn's whole answer, a reply it had ended on before a Stop hook's note included. A "Prompt is
      // too long" end answered nothing: the notice says so instead of quoting it.
      const { turnAnswerParts } = await import('../sessions/turn-answer.js');
      lastMessage = (await import('../sessions/session-request-notify.js')).noticeOfSaid(turnAnswerParts(payload as unknown as Partial<OnTurnCompletePayload>));
    }
    if (!task && taskId) {
      const { listTasksByIds } = await import('../task-manager.js');
      task = (await listTasksByIds([taskId]).catch(() => []))[0];
    }
    // A phase edge set from outside the session (the board, the API, a parent's
    // task_complete) names no session, and `task.session_id` is not kept for a
    // started task: the tracker holds its sessions. Without this the completed
    // notice quoted nothing (2026-10-01 live run).
    if (!sessionId && task) {
      const { getSessionsForTask } = await import('../session-tracker.js');
      const { bestFirst } = await import('../sessions/reply-routing.js');
      sessionId = (await getSessionsForTask(task.id).catch(() => [])).filter((r) => !isSupersededSession(r)).sort(bestFirst)[0]?.claudeSessionId;
      record = sessionId ? await getSessionByClaudeId(sessionId).catch(() => undefined) : undefined;
    }
    if (isPhaseEdge && phase === 'COMPLETE' && record?.process_status === 'running') {
      return; // mid-turn: its turn end notifies, with the final text
    }

    // The session whose API call made this edge (a leader's task_complete on
    // its worker) is never told about it: the fallback for a request IT holds
    // is settled without a notice, and no subtask notice goes to a parent whose
    // session acted. 2026-10-02: a leader completed 16 workers and was woken 16
    // times to read the summaries it had just read.
    const actorSid = isPhaseEdge ? ctx.actorSid?.trim() || undefined : undefined;
    // A message between two sessions of one host is delivered by that host's
    // daemon, which journals the request it opened and any reply it carried:
    // take that journal in before asking what is owed and who answered. Free
    // when no host has said it journaled anything.
    await (await import('../offline-handover.js')).waitForOfflineHandovers();
    // A request asked after this edge belongs to a later turn: the edge (an earlier turn's
    // end) says nothing of it. Hooks run after the edge, so a slow box let the hand-back of
    // the turn before settle a message still on its way (2026-10-29, CI only).
    const edgeAt = isPhaseEdge ? Date.parse(ctx.timestamp) : NaN;
    const allPending = (await pendingRequestsForTarget({ sessionId, taskId }))
      .filter((r) => !(Date.parse(r.createdAt) > edgeAt));
    const pending = actorSid ? allPending.filter((r) => r.fromSessionId !== actorSid) : allPending;
    const parentTaskId = task?.parent_task_id ?? undefined;
    // A task with no leader reports to the VP or Main that follows it (sessions/org-follow.ts).
    const { reportsToOrgNode } = await import('../sessions/org-follow.js');
    let orgTask = !parentTaskId && task && reportsToOrgNode(task) ? task : undefined;
    if (allPending.length === 0 && !parentTaskId && !orgTask) return;

    // Outcome from the target session's live state — eventSource strings are
    // caller tags, not triggers, so the record is the honest signal.
    let outcome: 'completed' | 'error' | 'awaiting_human' = 'completed';
    if ('error' in payload && !isPhaseEdge) outcome = 'error';
    else if (record?.pendingPermission) outcome = 'awaiting_human';
    // A restart that killed a process whose last turn had finished is no error of the work (restart-loss.ts).
    else if ((await import('../sessions/restart-loss.js')).endedInError(record)) outcome = 'error';

    // A failure under a leader that completed (it hears nothing more from its subtasks) goes to the
    // VP or Main above, as its status says (user-status.ts failureOf, 2026-11-09).
    let leaderClosed = false;
    if (outcome === 'error' && parentTaskId && task && !orgTask && phase !== 'COMPLETE') {
      const { listTasksByIds } = await import('../task-manager.js');
      const parent = (await listTasksByIds([parentTaskId]).catch(() => []))[0];
      leaderClosed = !!parent && (parent.phase === 'COMPLETE' || parent.status === 'done');
      if (leaderClosed && reportsToOrgNode(task, { leaderClosed })) orgTask = task;
    }

    // Walnut continues this turn by itself (sessions/turn-run.ts: the endpoint and usage-limit waits,
    // restart recovery, the auto-continue retry, the safeguard switch, the context recovery): its
    // askers and its lead hear of the turn that ends the work, never of the failure Walnut is undoing
    // (2026-11-03: a proxy that went down failed eight sessions at once; 2026-11-09: a lead was told
    // of an ECONNRESET three minutes before Walnut's own retry, and passed it to the user). Held, not
    // dropped: a retry that never starts its turn lets this edge speak after all (its row keeps it),
    // and a give-up's phase edge speaks for the others. A wait that gave up is the user's.
    if (phase !== 'COMPLETE' && record) {
      const { holdTurnEndNotices } = await import('../sessions/turn-run.js');
      const held = await holdTurnEndNotices(record, { failed: outcome === 'error' }, () => { void sessionRequestWatchHook.handler?.(payload); });
      if (held) {
        log.session.info('turn-end notices held: Walnut continues this turn', { sessionId: record.claudeSessionId, taskId: task?.id, reason: held });
        return;
      }
    }

    // A turn that only made progress leaves the requests it owes open (sessions/request-progress.ts):
    // its own work runs on, it parked itself, or it waits on another task. A plain stop on the phase
    // edge is judged by the turn-end report a few seconds later, which is what moves the phase.
    const targetSid = sessionId ?? record?.claudeSessionId;
    const targetTaskId = task?.id ?? taskId;
    const progress = outcome === 'completed' && phase !== 'COMPLETE' && pending.length > 0
      ? await (await import('../sessions/request-progress.js')).progressReason({ sessionId: targetSid, taskId: targetTaskId, phase })
      : null;
    const deferStop = !progress && outcome === 'completed' && isPhaseEdge && phase === 'NEED_ACTION'
      && pending.length > 0 && !!targetSid && !!targetTaskId;
    // The askers whose fallback speaks, now or after the report; the others hear of this edge as any
    // follower does (the subtask notice, the org node's line).
    const speakers = progress ? [] : pending;

    if (pending.length < allPending.length) {
      const { settleNotified } = await import('../session-requests.js');
      for (const own of allPending) {
        if (own.fromSessionId !== actorSid) continue;
        await settleNotified(own.id, outcome).catch(() => null);
        log.session.info('request settled quietly: the asker made this edge itself', {
          requestId: own.id, fromSessionId: own.fromSessionId, taskId: task?.id, outcome,
        });
      }
    }
    if (pending.length === 0 && !parentTaskId && !orgTask) return;

    // The edge came from a message that never reached the session (the host refused
    // it, or the resumed CLI exited before reading it): its asker was told that when
    // the row was parked, and the transcript's last words are from an older turn, so
    // nothing here quotes them (2026-10-28).
    // Only a hand-back with no live CLI behind it: a process that is idle or running
    // just ran a real turn, whatever an older park says. Never a completion or a park.
    let undelivered: { reason: string; parentAsked?: boolean; held: boolean } | undefined;
    if (isPhaseEdge && (parentTaskId || orgTask) && phase === 'NEED_ACTION'
      && record?.process_status !== 'running' && record?.process_status !== 'idle') {
      const { recentNeverRanPark, peerAskOf, isHeldElsewhereReason } = await import('../sessions/undelivered-requests.js');
      const since = Date.now() - UNDELIVERED_EDGE_MS;
      const row = await recentNeverRanPark(sessionId ?? record?.claudeSessionId, since).catch(() => undefined);
      if (row) {
        const ask = peerAskOf(row);
        undelivered = {
          reason: row.parkedReason ?? '',
          // The parent's own ask: it was answered at the park (a plain send was not).
          parentAsked: !!ask?.requestId && ask.fromTask === parentTaskId,
          held: isHeldElsewhereReason(row.parkedReason),
        };
      } else if (record?.status_reason === 'message_not_delivered' && record.errorMessage
        && Date.parse(record.heldElsewhere?.at ?? '') >= since) {
        // The host refused the start just now: the record says so before the park is written.
        undelivered = { reason: record.errorMessage, held: isHeldElsewhereReason(record.errorMessage) };
      }
    }

    // Whether the parent hears about this edge, decided BEFORE the transcript
    // read (up to LAST_MESSAGE_READ_MS): the parent's own sessions as askers are
    // answered by the fallback notice; a parent that answered lately needs no
    // "stopped"; a COMPLETE parent, or one with no session, hears nothing.
    let subtask: { kind: SubtaskNoticeKind; answeredLately: boolean; repliedAt?: string } | undefined;
    const edgeKind: SubtaskNoticeKind =
      phase === 'COMPLETE' ? 'completed'
        : outcome === 'error' || undelivered ? 'error'
          : outcome === 'awaiting_human' ? 'blocked'
            : phase === 'WAITING' ? 'waiting'
              : 'stopped';
    if (parentTaskId && task) {
      const { getSessionsForTask } = await import('../session-tracker.js');
      const parentSids = new Set((await getSessionsForTask(parentTaskId).catch(() => [])).map((s) => s.claudeSessionId));
      const kind = edgeKind;
      const { lastReplyAt } = await import('../session-requests.js');
      const notices = await import('../sessions/subtask-notices.js');
      const repliedAt = await lastReplyAt(parentSids, task.id, notices.RECENT_REPLY_MS).catch(() => undefined);
      const answeredLately = repliedAt !== undefined;
      const { stoppedByTeam } = await import('../sessions/team-stop.js');
      // Its own work runs on after the turn (a background subagent or command, a team, a wakeup, a
      // /loop: sessions/outliving-work.ts): the turn ending is no stop (2026-11-03, a lead read
      // "stopped" over a worker's 84-minute background subagent and nudged it).
      const childSid = sessionId ?? record?.claudeSessionId;
      const workRunsOn = kind === 'stopped' && !!childSid && record?.process_status !== 'stopped'
        && record?.process_status !== 'error'
        && await import('../../providers/claude-code-session.js')
          .then(({ sessionRunner }) => sessionRunner.outlivingWorkOf(childSid).length > 0).catch(() => false);
      const parentHears = !workRunsOn && !speakers.some((r) => parentSids.has(r.fromSessionId))
        && !(actorSid && parentSids.has(actorSid))
        // A team stop just stopped it: whoever stopped the team knows.
        && !(kind !== 'completed' && kind !== 'error' && stoppedByTeam(task.id))
        && !(kind === 'stopped' && answeredLately)
        // The parent sent the message itself (it heard at the park), or the user has the
        // session open in a terminal: the task is in use, not failed, and the parent has
        // nothing to do about it.
        && !(undelivered && (undelivered.parentAsked || undelivered.held))
        && await notices.parentCanHear(parentTaskId);
      if (parentHears) subtask = { kind, answeredLately, ...(repliedAt ? { repliedAt } : {}) };
    }
    // The VP or Main that follows a task with no leader hears the same edges (org-follow.ts),
    // except a stop a team stop made: whoever stopped the team knows.
    // Nor a message the user's open terminal holds: the task is in use, not failed.
    let orgHears = false;
    if (orgTask && !undelivered?.held
      && !(edgeKind !== 'completed' && edgeKind !== 'error' && (await import('../sessions/team-stop.js')).stoppedByTeam(orgTask.id))) {
      orgHears = await (await import('../sessions/org-follow.js')).orgFollowerCanHear(orgTask, { leaderClosed });
    }
    if (pending.length === 0 && !subtask && !orgHears) return;

    // A request the target handed on (it asked another task while owing this one) waits
    // for that answer: a turn that only parked, waiting for it, is not "no reply". It
    // speaks when the work is back, when the target is blocked, errs or closes its task,
    // and at its deadline (session-requests.ts linkHandoffs).
    const { holdHandedOn } = await import('../sessions/request-handoff.js');
    const speak = await holdHandedOn(pending, { outcome, phase });
    const speakNow = progress || deferStop ? [] : speak;
    if (progress && speak.length > 0) {
      log.session.info('requests kept open: the turn only made progress, the answer comes later', {
        taskId: targetTaskId, reason: progress, phase, requestIds: speak.map((r) => r.id),
      });
    }
    // The plain stop is judged after its report; it reuses this edge's transcript read when there is one.
    const judgeAfterReport = async (lastWords?: Awaited<ReturnType<typeof import('../sessions/session-request-notify.js').readLastWords>>): Promise<void> => {
      if (!deferStop || speak.length === 0 || !targetSid || !targetTaskId) return;
      const { settleAfterReport } = await import('../sessions/request-progress.js');
      void settleAfterReport({ sessionId: targetSid, taskId: targetTaskId, requestIds: speak.map((r) => r.id), lastWords });
    };
    if (speakNow.length === 0 && !subtask && !orgHears) {
      await judgeAfterReport();
      return;
    }

    // One transcript read serves every notice of this edge. It shares no build begun before the edge:
    // a phase edge comes in the middle of a turn (task_update), after the words it quotes, so a build
    // begun earlier in the turn (an approval's asker) lacks them; a turn edge, when its turn ended,
    // whether or not its triage noted that end (a chat lane, an embedded or taskless session).
    const notify = await import('../sessions/session-request-notify.js');
    const lastTurn = lastMessage || (undelivered && speakNow.length === 0) ? undefined
      : await notify.readLastTurn(sessionId ?? record?.claudeSessionId, { notBefore: readFloorAt });
    await judgeAfterReport(lastTurn?.words);
    // One message per asker, however many requests it has open to this task.
    await notify.notifyRequesterGroup(speakNow, outcome, { phase, lastWords: lastMessage ?? lastTurn?.words });
    // The turn's final text when the edge carried it (an agent-ack keeps its mark), else the read's words.
    const edgeWords = undelivered ? undefined : lastMessage ?? lastTurn?.words;
    const wordsUnread = undelivered || lastMessage ? undefined : lastTurn?.unread;
    if (orgHears && orgTask) {
      const { noteOrgEdge } = await import('../sessions/org-follow.js');
      await noteOrgEdge(orgTask, {
        kind: edgeKind,
        sessionId: sessionId ?? record?.claudeSessionId,
        // A message that never reached it: the cause, never an older turn's words.
        lastWords: edgeWords,
        wordsUnread,
        lastRowAt: undelivered ? undefined : lastTurn?.lastRowAt,
        openedBy: undelivered ? undefined : lastTurn?.openedBy,
        error: edgeKind === 'error' ? (undelivered ? undelivered.reason : 'error' in payload && !isPhaseEdge ? String((payload as { error?: unknown }).error ?? '') : record?.errorMessage) : undefined,
        blockedOn: edgeKind === 'blocked' ? record?.pendingPermission?.toolName : undefined,
        waitUntil: edgeKind === 'waiting' ? task?.wait_until ?? undefined : undefined,
        actorSid,
        // The node's own open request to it is answered by the request fallback above.
        askerSids: speakers.map((r) => r.fromSessionId),
      }, { leaderClosed });
    }
    if (!subtask || !parentTaskId || !task) return;

    const { queueSubtaskNotice, coveringReplyAt } = await import('../sessions/subtask-notices.js');
    const errorText = undelivered ? undelivered.reason
      : 'error' in payload && !isPhaseEdge
        ? String((payload as { error?: unknown }).error ?? '')
        : record?.errorMessage;
    await queueSubtaskNotice({
      parentTaskId,
      child: { id: task.id, title: task.title, sessionId: sessionId ?? record?.claudeSessionId },
      kind: subtask.kind,
      lastWords: edgeWords,
      wordsUnread,
      ...(lastTurn?.lastRowAt && !undelivered ? { lastRowAt: lastTurn.lastRowAt } : {}),
      startedBy: undelivered ? undefined : notify.turnStarterOf(lastTurn?.openedBy, parentTaskId),
      error: subtask.kind === 'error' ? errorText : undefined,
      blockedOn: subtask.kind === 'blocked' ? record?.pendingPermission?.toolName : undefined,
      waitUntil: subtask.kind === 'waiting' ? task.wait_until ?? undefined : undefined,
      repliedRecently: subtask.answeredLately,
      ...(subtask.kind === 'completed' && coveringReplyAt(subtask.repliedAt) ? { repliedAt: subtask.repliedAt } : {}),
      ...(subtask.kind === 'completed' && task.completed_at ? { completedAt: task.completed_at } : {}),
    });
  },
};

// NOTE: the former session-summary-gist hook (an LLM pass over the FULL transcript
// on 'onSessionEnd') was removed. It was built before per-turn summaries existed and
// was triggered by a misnamed event: session:ended fires after EVERY turn (it's a UI
// refresh signal), not on real session death — so the "once per session" gist ran
// once per active hour, re-reading an ever-growing transcript with zero cache hits.
// Its only output (SessionRecord.summary, a search-ranking boost) is now backfilled
// for free from task.summary by the cheap tier above; conversation bodies are already
// indexed per-turn by serializer v2, so search recall is unaffected.

/** All built-in hook definitions. */
export const builtinHooks: SessionHookDefinition[] = [
  turnCompleteTriageHook,
  messageSendTriageHook,
  sessionAutoTitleHook,
  sessionAutoTitleTurnCompleteHook,
  sessionErrorNotifyHook,
  cwdRenameDetectorHook,
  sessionRequestWatchHook,
  linkMadeHook,
  realUseHook,
];
