/**
 * The task's status words, asked right at its turn end: the state is the task's own phase, and its
 * words must be current as soon as the turn ends, so they do not wait for the debounced summary's
 * quiet period. One short side question asks only the FOR_USER_* lines
 * (session-hooks/builtins.ts FOR_USER_PROMPT); its answer is the task's latest status
 * (task.status_report), moves the phase as the task's own report (report-phase.ts), and is the
 * status part of the turn's summary: the debounced summary self-report no longer asks it.
 *
 * Native Claude Code sessions: a side question there is answered between turns from the
 * session's own context, cheaply and invisibly. An ACP engine answers a hidden request with a turn
 * of its own, so its status rides the debounced summary, except an engine whose registry entry
 * asks for this question (statusQuestion: pi, whose tasks would otherwise read as waiting on their
 * report until the debounced summary runs after every turn).
 *
 * A turn the CLI follows with another within STATUS_SETTLE_MS (a background command coming back)
 * is not the end: the ask waits for that turn's end. One ask per session at a time; its answer
 * covers every turn that ended meanwhile. Until it comes the task reads Waiting on its report
 * (report-pending.ts). A stale answer is asked again by the reconcile loop (status-reconcile.ts).
 */
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import { STATUS_RULE_VERSION, type StatusReport } from '../user-status.js';
import { setReportPending } from './report-pending.js';
import { turnEndOf } from './turn-ends.js';
import { withFileLock } from '../../utils/file-lock.js';
import type { ReplyTurn } from '../org/thread-question.js';
import type { TurnBound } from '../org/reply-card-op.js';
import type { CloseOf } from '../open-ask-kept.js';
import { answersOf } from '../same-ask.js';
import { hostTryLevel, requestNotSent } from '../session-channel/leader-links.js';

/** The turn whose end armed a question, as that end saw it (org/reply-card.ts turnEndedWith): passed by value to the answered check. */
type EndedTurn = Promise<ReplyTurn | undefined>;

/** A turn end this quiet is the end (the CLI's own follow-up turn starts within ~3 s). */
export const STATUS_SETTLE_MS = 5_000;
let settleMs = STATUS_SETTLE_MS;
/** For tests whose CLI is a stand-in: no turn of its own follows, so each turn end need not be waited out whole. No value: as in use. */
export function _setStatusSettleForTesting(ms = STATUS_SETTLE_MS): void { settleMs = ms; }
/** The side question's own deadline: the CLI answers it between turns. */
const STATUS_TIMEOUT_MS = 3 * 60_000;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlight = new Set<string>();
/** The end of the question in flight per session, for a switch that must not stop a session mid-question. */
const flightEnds = new Map<string, Promise<void>>();
/** A turn end that came while an ask was in flight: asked again once that one settles. */
const rerun = new Map<string, { taskId: string; turnEndedMs: number; turn?: EndedTurn }>();
/**
 * Sessions whose status the side question owns for their latest turn: the summary neither asks
 * the status lines nor holds the report pending for them. 'failed' (no answer, or none it could
 * read) hands that turn's status back to the summary, which asks the lines itself.
 */
const owned = new Map<string, 'armed' | 'answered' | 'failed'>();
/**
 * The sessions whose last ask never left this server (no link to their host up: requestNotSent).
 * The session was not asked, so the reconcile loop does not count that try (status-reconcile.ts).
 */
const neverLeft = new Set<string>();

/** Whether this session's last status ask never reached its host (its link was down). */
export function statusAskNeverLeft(sessionId: string): boolean {
  return neverLeft.has(sessionId);
}

/**
 * Whether Walnut keeps this session's threads from its status answer: its
 * engine takes the question (a native Claude Code session always does) and its last one did not
 * fail. Else the `threads-tidy` hint and the Stop hook ask for the writes as before (review round 1).
 */
export async function statusKeepsThreads(sessionId: string): Promise<boolean> {
  if (!sessionId || owned.get(sessionId) === 'failed') return false;
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const engine = (await getSessionByClaudeId(sessionId).catch(() => null))?.engine;
    // A native session is always asked (askableSession); an ACP one only where its engine takes it.
    const { engineCaps } = await import('../agents/engine-registry.js');
    const caps = engineCaps(engine);
    return caps.runtimeKind === 'native' || caps.statusQuestion === true;
  } catch {
    return false;
  }
}

export function statusQuestionOwns(sessionId: string): boolean {
  const s = owned.get(sessionId);
  return s === 'armed' || s === 'answered';
}

/** The ask: only the status lines, in the user's language where the user reads them. */
export function buildStatusPrompt(forUserPrompt: string, title: string, uiLanguageName?: string): string {
  const lines = forUserPrompt.replace(/^Then these lines/, 'Answer with only these lines');
  const lang = uiLanguageName
    ? `\nFOR_USER_ASK, FOR_USER_ASK_OWN, FOR_USER_ASK_OPTIONS, FOR_USER_ASK_MORE, FOR_USER_WAITING_ON, FOR_USER_NOW and FOR_USER_NEXT are shown to the user: write them in ${uiLanguageName}, keeping identifiers and technical terms in their original form; the kind word that starts FOR_USER_WAITING_ON (outside, task, lead, machine, own) and the kind word that starts FOR_USER_ASK_OWN stay in English, followed by ":".`
    : '';
  return `Walnut asks where this task${title ? ` ("${title.replace(/\s+/g, ' ').slice(0, 120)}")` : ''} stands now, for the user's board. Do not use any tool and do not continue the work. ${lines}${lang}`;
}

/**
 * True when `stored` was written after what this answer knew (`basisMs`: the turn end it answers,
 * or the moment a mid-turn question was asked): a person's or a lead's report put after that turn
 * ended, or the answer of a later turn. Such a report is newer and the answer never replaces it
 * (2026-11-23: a person's needs report put 2 s after a fixture turn ended was overwritten 3 s later
 * by that turn's "done" answer, so the ask left the taskbar card). A status answer stores its
 * turn's end as turn_ended_at, so the answer of the same turn asked again is no newer. Pure.
 */
export function storedIsNewer(stored: Pick<StatusReport, 'at' | 'turn_ended_at'> | null | undefined, basisMs: number): boolean {
  if (!stored || !Number.isFinite(basisMs)) return false;
  const about = Date.parse(stored.turn_ended_at ?? stored.at ?? '');
  return Number.isFinite(about) && about > basisMs;
}

/** An answer that names by its id a question the task asked before: the stored report asks that one from now on, and the answer reads against it (org/ask-named-again.ts). */
async function namedAgain<R extends StatusReport>(taskId: string, report: R, basisMs: number): Promise<R> {
  if (report.state !== 'needs' || !report.ask?.trim() || storedIsNewer((await (await import('../task-manager.js')).getTask(taskId).catch(() => null))?.status_report, basisMs)) return report;
  return ((await (await import('../org/ask-named-again.js')).askNamedAgain(taskId, report))?.said as R | undefined) ?? report;
}

/** The task's own words on where it stands: stored, and moving its phase as its report. */
export async function applyStatusAnswer(
  taskId: string, sessionId: string, report: StatusReport, turnEndedMs: number, opts: { midTurn?: boolean; askedAtMs?: number; turn?: EndedTurn; bound?: TurnBound; asked?: string } = {},
): Promise<boolean> {
  report = await namedAgain(taskId, report, opts.midTurn ? (opts.askedAtMs ?? NaN) : turnEndedMs);
  // A pointer binds under the decision-owner lock (report-set.ts), also one the session's own ask
  // brings back over this answer (own-ask-write.ts).
  const { getTask } = await import('../task-manager.js');
  const stored = report.same_as ? null : (await getTask(taskId).catch(() => null))?.status_report;
  if (report.same_as || (stored?.ask_by_self && stored.same_as)) {
    const { WALNUT_HOME } = await import('../../constants.js');
    return withFileLock(`${WALNUT_HOME}/cache/decision-owner.json`, () => saveStatusAnswer(taskId, sessionId, report, turnEndedMs, opts));
  }
  return saveStatusAnswer(taskId, sessionId, report, turnEndedMs, opts);
}

/**
 * The answer as the report a turn end stores, when the session wrote none itself this turn: the ask
 * it wrote itself earlier kept while it still asks it, a handed or thread-carried ask read as such,
 * stamped, its decision kept by the id it says or its very words, and admitted only if this turn asked it. Null: kept out.
 * `o.unbound` is set when the place it named was no pointer: a line for the session, once per ask and place.
 * `o.beside`: it asks another question while the one before still waits on him. `o.close`: which question its close_why ends, or the line that says why none (open-ask-kept.ts closeOf).
 * `o.stays`: the question it left to another place is on a card of its own now, and stays there as it is (open-ask-kept.ts).
 */
async function turnEndReport(
  current: Task, sessionId: string, settled: StatusReport, prev: StatusReport | undefined, rec: SessionRecord | null,
  stamp: (r: StatusReport) => StatusReport, o: { taskId: string; holdsAsk: boolean; midTurn?: boolean; unbound?: string; stays?: true; beside?: true; close?: CloseOf },
): Promise<StatusReport | null> {
  const { taskId } = o;
  let report = settled;
  // An ask it said it handed a node above it (FOR_USER_ASK_SAME: rq-…) is a wait on that node, which
  // has it before the user, never a second ask on his Needs you (handed-asks.ts).
  if (report.same_as_request) {
    const { handedAsksOf, handedReport } = await import('../handed-asks.js');
    report = handedReport(report, await handedAsksOf(taskId));
  }
  // A decision one of its threads already carries in needs (its card line put it up, or it names that card) is that
  // thread's: said again here, it is no second ask (org/thread-report-ask.ts askOnNeedsThread).
  if (o.holdsAsk) report = await (await import('../org/thread-report-ask.js')).askOnNeedsThread(taskId, report);
  // What it asked went to that card or that node, so the place it named is of that question, and one kept below is not asked by it.
  const placed = !!settled.ask && !report.ask;
  // The ask the session wrote itself in an earlier turn (task_report_set) stays its ask (own-ask-write.ts) while the answer asks.
  const { keepOwnAskWrite, cardForOwnAsk } = await import('./own-ask-write.js');
  if (!placed) report = keepOwnAskWrite(report, prev, sessionId, rec?.humanInputAt);
  // A question he has not answered outlives an answer that asks nothing, whoever wrote it (open-ask-kept.ts).
  const { askStamped, closeFor, keepOpenQuestion, leftElsewhere } = await import('../open-ask-kept.js');
  const { sameDecisionId } = await import('../org/ask-id-words.js');
  const { close_why, close_ask } = settled;
  o.close = await closeFor(current, { ...(placed ? settled : report), close_why, close_ask }, prev);
  const open = await keepOpenQuestion(current, settled, { ...report, close_why: o.close.last ? close_why : undefined }, prev, `task:${taskId}`);
  report = open.report;
  // Naming a card of another task, a letter, or a place it was told to leave the decision to, for that very ask by its id, gives way that earlier ask too.
  const other = (await import('./letter-pointer.js')).letterIdOf(settled.same_as) ? 'letter' as const
    : settled.same_as && (await import('./standing-pointer.js')).namesFollowed(current, settled.same_as) ? 'place' as const : undefined;
  const { card, unused } = await cardForOwnAsk(taskId, report, settled, other);
  if (card) report = { ...report, same_as: settled.same_as };
  // Named anew at this turn's end, a task is bound by its ask of now (decision-owner.ts), never by the pointer carried over.
  if (settled.same_as && settled.same_as.toLowerCase() === report.same_as?.toLowerCase() && (report.decision_owner?.apart || (await import('../decision-owner.js')).isTaskPointer(report.decision_owner))) report = { ...report, decision_owner: undefined };
  report = stamp(report);
  // When it began asking, kept across asks in a row: a caller settling the ask reads the user's words since (user-spoke.ts).
  const { needsSinceOf } = await import('./user-spoke.js');
  const needsSince = needsSinceOf(report, prev);
  if (needsSince) report = { ...report, needs_since: needsSince };
  // The decision id its answer said, read before the stamp: one that is not its own last question's gets a new id there.
  const { readDeclared } = await import('../ask-decision.js');
  const saidId = readDeclared(report.ask_id, undefined).id;
  // The decision it asks: the one it names by its id or puts in its very words, one a refused close keeps too (hold-items.ts) or a card that asks it no more, else a new one (ask-decision.ts).
  report = askStamped(report, prev, { ...open, answered: answersOf(current) }, open.kept ? undefined : (await import('./hold-items.js')).idBesideHeld(current, report) ?? await (await import('../org/thread-report-ask.js')).idOnItsCard(taskId, report));
  // ...and when that decision began to be asked: his words for it must follow (user-spoke.ts).
  const { askSinceStamp } = await import('./user-spoke.js');
  const askSince = askSinceStamp(report, prev);
  if (askSince) report = { ...report, ask_since: askSince };
  // It asks only what this turn asked: never an older ask a quiet turn brings back (turn-end-ask.ts).
  const { admitTurnEndAsk } = await import('./turn-end-ask.js');
  const admitted = await admitTurnEndAsk(report, prev, { taskId, sessionId, compactedAt: rec?.lastCompactAt, midTurn: o.midTurn });
  if (!admitted) return null;
  // Another question than the one that waits on him: that one waits beside it (org/ask-beside-ask.ts), once this is stored.
  if (open.beside && !sameDecisionId(admitted.ask_id, prev!.ask_id)) o.beside = true;
  // Kept as it was, with the place it was left to: this answer named none for it, so there is none to bind or to tell it of.
  if (open.kept && leftElsewhere(admitted) && (placed || !settled.same_as)) { o.stays = true; return admitted; }
  // At the place it named already: used all the same.
  return boundReport(current, sessionId, unused && admitted.same_as !== settled.same_as ? notUsed(admitted, prev, settled.same_as!, unused, o) : admitted, prev, o, admitted === report ? saidId : undefined);
}

/** The place a report named that is not where its ask waits, with that ask: kept on it, so the same two are told once. */
const unboundMark = (named: string, report: StatusReport): string => `${named} ${report.ask_id ?? ''}`;

/** `report` kept without the place its session named for it, which is told so (`line`, own-ask-write.ts cardForOwnAsk). */
function notUsed(report: StatusReport, prev: StatusReport | undefined, named: string, line: string, o: { unbound?: string }): StatusReport {
  const same_as_unbound = unboundMark(named, report);
  if (prev?.same_as_unbound !== same_as_unbound) o.unbound = line;
  return { ...report, same_as_unbound };
}

/** `report` bound to the place its same_as names, or to the card that asks the decision whose id its answer said (`saidId`); one that is no pointer leaves the ask on him, with `o.unbound` the line that says why. */
async function boundReport(current: Task, sessionId: string, report: StatusReport, prev: StatusReport | undefined, o: { unbound?: string }, saidId?: string): Promise<StatusReport> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  // A decision it names by its id, which a card of a task above or below asks him already, waits behind that card (decision-twins.ts).
  if (!report.same_as) return (await import('./decision-twins.js')).pointedAtTwin(current, report, saidId, await taskStoreSnapshot());
  const { bindDecisionOwnerNow, ownCardAsks, unboundReason } = await import('../decision-owner.js');
  const all = await taskStoreSnapshot();
  const bound = await bindDecisionOwnerNow(current, report, all);
  if (bound) return bound;
  // An invalid pointer cannot hide an ask. Keep the task's words without the reference.
  const { same_as: named, decision_owner: owner, ...local } = report;
  // A card of its own that asks him: what it said holds, and that card takes the ask when it is the same (org/thread-report-ask.ts).
  if (await ownCardAsks(current.id, named!)) return local;
  const why = await unboundReason(current, named!, all, sessionId);
  // Kept on the report with the ask, so the same ask naming the same place again is not told again.
  const same_as_unbound = unboundMark(named!, local);
  // An end its pointer's own note told already is no news.
  if (!owner?.told_at && !owner?.apart && prev?.same_as_unbound !== same_as_unbound) o.unbound = `- You named ${named!.slice(0, 40)} as the place that already asks the user your decision, and it does not hold: ${why} Your own ask is before him now.`;
  return { ...local, same_as_unbound };
}

async function saveStatusAnswer(
  taskId: string, sessionId: string, report: StatusReport, turnEndedMs: number, opts: { midTurn?: boolean; askedAtMs?: number; turn?: EndedTurn; bound?: TurnBound; asked?: string },
): Promise<boolean> {
  const { getTask, updateTaskRaw } = await import('../task-manager.js');
  const { takenAsksOf, withoutAnswered, withoutTaken, withTakenCarried } = await import('../org/ask-taken-report.js');
  // A finished task reads Done whatever its session said, and a write to a COMPLETE row would
  // announce it as completed again (updateTaskRaw names the event by phase).
  const current = await getTask(taskId).catch(() => null);
  if (!current || current.phase === 'COMPLETE' || current.status === 'done') return false;
  // What the answer knew: its turn's end, or for a mid-turn question when it was asked (none: no check).
  const basisMs = opts.midTurn ? (opts.askedAtMs ?? NaN) : turnEndedMs;
  if (storedIsNewer(current.status_report, basisMs)) {
    log.session.info('status answer kept out: the stored report is newer', { taskId, sessionId, storedAt: current.status_report?.turn_ended_at ?? current.status_report?.at, basis: new Date(basisMs).toISOString() });
    return false;
  }
  // Its thread lines set its state when its own words did not (status-threads.ts), and go to its
  // threads once the report is stored: they are never part of it.
  const { settleStateFromThreads, applyThreadLines, linesAreOwn, placesAskOnThread, takeThreadFields } = await import('./status-threads.js');
  // Whether this turn answered a person's message: such a turn never parks the task (report-phase.ts).
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const { personsAnswer } = await import('./report-phase.js');
  const rec = await getSessionByClaudeId(sessionId).catch(() => null);
  // Asked inside a running turn (a watch, task-watch.ts): no turn ended, so the last turn's end
  // stays the boundary, and that turn's end asks again.
  const prev = current.status_report;
  report = (await import('../open-ask-kept.js')).heardCarried(report, prev);
  // A turn that ended on an emoji alone left him nothing to read; one after it that says something answers what it left owed.
  const { turnLeftAt } = await import('../org/message-reactions.js');
  const { answered, reacted } = opts.midTurn ? { answered: !!prev?.answered_person, reacted: prev?.reacted } : personsAnswer(rec?.humanInputAt, turnEndedMs, prev, turnLeftAt(sessionId, turnEndedMs));
  // answered_person is kept beside a state its threads set: the answer is his to read first.
  // Main and the leads say their own state (their teams run the work) and open no subject from a
  // line: only a task that is no Org node is settled from its lines, or opens threads (review round 1).
  const taskLike = linesAreOwn(current);
  // A thread of its own waiting on him keeps a needs-you his (user-ask-park.ts; a line never moves
  // a needs thread out of needs: status-thread-line.ts).
  const { asksUserFresh } = await import('../user-ask-park.js');
  const asksUser = taskLike && report.state === 'needs' && (await asksUserFresh(current, { ownReport: false }));
  const { lines: threadFields, rest: read } = takeThreadFields(taskLike ? settleStateFromThreads(report, { asksUser }) : report);
  // Asked about one question, its reason with no id is about that one: he may have answered it since, and it ends no other.
  const settled = read.close_why && !read.close_ask && opts.asked ? { ...read, close_ask: opts.asked } : read;
  if (!taskLike) delete threadFields.threads_new;
  // Whether its ask lives on a thread: with ask_threads on, a task with Threads off too (org/ask-threads.ts).
  const holdsAsk = placesAskOnThread(current);
  // Its lines yield to the session's own op of the turn it is about (org/reply-card-op.ts answerBound:
  // the turn ends in memory and on the session record, never the stored report).
  const bound = opts.bound ?? (await import('../org/reply-card-op.js')).answerBound(sessionId, rec, turnEndedMs, !!opts.midTurn);
  const endedAt = opts.midTurn ? prev?.turn_ended_at : new Date(turnEndedMs).toISOString();
  // The writer is the session asked, recorded here; a session_id the parsed answer carried is dropped.
  const stamp = (r: StatusReport): StatusReport => ({ ...r, rule: STATUS_RULE_VERSION, ...(endedAt ? { turn_ended_at: endedAt } : {}), ...(answered ? { answered_person: true } : {}), ...(reacted ? { reacted } : {}), session_id: sessionId });
  const derive: Parameters<typeof turnEndReport>[6] = { taskId, holdsAsk, midTurn: opts.midTurn };
  // What the session wrote itself in this turn (task_report_set) is this turn's report, as written (own-ask-write.ts).
  const { ownWriteOfTurn, keepOwnTurnWrite, cardForOwnAsk } = await import('./own-ask-write.js');
  const { askSnoozeCarried } = await import('../action-needed.js');
  const { closeFor } = await import('../open-ask-kept.js');
  // But one that asks him what he answered on its card since says where the turn stood before his answer: the turn's own words say it now.
  // So it is once that question was taken off it (an older one may wait on beside it): kept, a question the turn asks again would be dropped with it and never shown.
  const askGone = !prev?.ask?.trim() && !!settled.ask?.trim() && (!!settled.ask_heard || (prev?.state === 'needs' && !!prev.last_ask && takenAsksOf(prev).every((t) => t.beside)));
  if (ownWriteOfTurn(prev, sessionId, bound, turnEndedMs) && !askGone && !(prev.state === 'needs' && await (await import('../org/thread-report-ask.js')).reportAskAnswered(taskId, prev))) {
    log.session.info('status answer kept the session\'s own write of this turn', { taskId, sessionId, state: prev.state, answerState: settled.state });
    report = stamp(keepOwnTurnWrite(prev, settled));
    // But for the card it says asks that very ask already: it waits there.
    const { card, unused } = await cardForOwnAsk(taskId, report, settled);
    if (unused) report = notUsed(report, prev, settled.same_as!, unused, derive);
    if (card) report = await boundReport(current, sessionId, { ...report, same_as: card }, prev, derive);
    // Its reason may be for a question that waits beside the one it wrote this turn; that one it asked itself, so it is not over.
    const close = await closeFor(current, { ...settled, ask: undefined }, prev);
    if (!close.last) derive.close = close;
  } else {
    const derived = await turnEndReport(current, sessionId, settled, prev, rec, stamp, derive);
    if (!derived) return false;
    report = derived;
  }
  let newerMeanwhile = false;
  // The ask a card took off the stored report goes on with this one while it asks nothing itself,
  // read against the report as stored at the write; `prev` is what this one was made from, so an ask
  // asked again meanwhile is not lost (org/ask-taken-report.ts withTakenCarried).
  const { cardForBeside, keptBeside } = await import('../org/ask-beside-ask.js');
  const beside = derive.beside ? keptBeside(current, report, prev!) : null, stored = beside ?? report;
  const { endsBeside, heldWith } = await import('./report-set.js');
  const over = endsBeside(settled, derive.close ?? {}, `task:${taskId}`), held = await heldWith(current, prev, over);
  const wrote = await updateTaskRaw(taskId, (cur) => ({ status_report: withoutAnswered(withoutTaken(withTakenCarried(stored, cur.status_report, prev), over?.q.id, over?.over), answersOf(cur)), ...askSnoozeCarried(cur, report), ...held(cur, stored) }), {
    emitEvent: true, source: 'status-report',
    // Checked again inside the write: a report put while the answer was being stored wins too.
    shouldUpdate: (cur) => {
      newerMeanwhile = storedIsNewer(cur.status_report, basisMs);
      return cur.phase !== 'COMPLETE' && cur.status !== 'done' && !newerMeanwhile;
    },
  });
  // Nothing stored: its thread lines and phase move nothing either.
  if (newerMeanwhile) return false;
  if (beside && wrote.changed) await cardForBeside(current, prev!);
  if (derive.close?.line && !derive.close.over) (await import('./status-riding.js')).rideLine(sessionId, `close-why:${taskId}`, `- ${derive.close.line}`);
  const unused = await (await import('../open-ask-kept.js')).idUnused(current, settled, report, prev);
  if (unused) (await import('./status-riding.js')).rideLine(sessionId, `ask-id:${taskId}`, `- ${unused}`);
  if (derive.unbound) (await import('./status-riding.js')).rideLine(sessionId, `same-as:${taskId}`, derive.unbound);
  // A place that holds now: the line about an earlier one that did not is over.
  else if (report.decision_owner) (await import('./status-riding.js')).unrideLine(sessionId, `same-as:${taskId}`);
  // Only a task that is no Org node places its ask on a thread (status-threads.ts placesAskOnThread),
  // with ask_threads on in a thread opened for it when none takes it (org/ask-threads.ts).
  const scope = await (await import('../org/thread-report-ask.js')).askScopeNow(current, report);
  // The turn's own reply on that card is the question's text: the card asks it then, and the place finds it there (org/ask-on-reply.ts).
  if (holdsAsk && !opts.midTurn) await (await import('../org/ask-on-reply.js')).askOnTurnReply({ taskId, sid: sessionId, report, turn: bound.since ? { since: bound.since, endedMs: turnEndOf(sessionId, rec, turnEndedMs) } : undefined, scope, lines: threadFields.threads });
  await applyThreadLines(taskId, threadFields, derive.stays ? null : holdsAsk ? report : null, undefined, sessionId, scope, undefined, bound);
  // A card line that put this decision up after askOnNeedsThread read the threads (a write past the
  // question's wait): read again now that the answer is stored, so the two meet without waiting for
  // the next status answer (org/thread-report-ask.ts askNowOnThread; review 2026-11-25).
  if (holdsAsk) await (await import('../org/thread-report-ask.js')).askNowOnThread(taskId);
  // A question a card asks already: what the answer says under it goes on that card (org/ask-explained.ts).
  if (holdsAsk) await (await import('../org/ask-explained.js')).explainOnCard(taskId, prev, { counted: !!await (await import('../org/thread-report-ask.js')).newCountedNote(taskId, settled, prev) });
  // No model judges here whether the turn's reply answered a question of his, and Walnut merges no
  // thread on such a verdict: that answered check was the experiment threads_each_question, removed
  // 2026-12-19 with its off behaviour for everyone, its module deleted (review 2026-12-20 A1); a quoted
  // hand-off no line spoke for is dropped by the follow pass, moving nothing.
  const { applyReportPhase } = await import('./report-phase.js');
  if (!opts.midTurn) await applyReportPhase(taskId, sessionId, report, turnEndedMs);
  return true;
}

/** Whether a status ask of this session is waiting for its quiet time or on its way (a respawn would cut it). */
export function statusQuestionPending(sessionId: string): boolean {
  return timers.has(sessionId) || inFlight.has(sessionId);
}

/** Whether a status ask of this session is on its way now (its answer comes; a watch need not ask). */
export function statusAskInFlight(sessionId: string): boolean {
  return inFlight.has(sessionId);
}

export async function routerScopedStatus(taskId: string, sessionId: string): Promise<boolean> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const profile = (await getSessionByClaudeId(sessionId))?.profile;
    // Only a router is scoped (2026-11-14): a mark or receiver profile an older build left on routed work is not read.
    if (profile?.areaRole === 'router') return true;
    const { getTask } = await import('../task-manager.js');
    const task = await getTask(taskId);
    if (!task || task.org_role === 'router') return true;
    const { WALNUT_HOME } = await import('../../constants.js');
    const { readRouterAreas } = await import('../router/areas.js');
    const file = await readRouterAreas(WALNUT_HOME);
    return file.routers.some((r) => r.taskId === taskId);
  } catch {
    return true;
  }
}

/** A session Walnut can ask now: a native Claude Code one, or a live ACP one whose engine takes the question. */
async function askableSession(sessionId: string): Promise<boolean> {
  const { sessionRunner } = await import('../../providers/claude-code-session.js');
  if (sessionRunner.findSessionByClaudeId(sessionId)) return true;
  const acp = sessionRunner.findAcpSession(sessionId);
  if (!acp) return false;
  const { engineCaps } = await import('../agents/engine-registry.js');
  return engineCaps(acp.engineId).statusQuestion === true;
}

/** Ask the status now. Never throws; answers whether a status was stored. */
export async function askStatus(taskId: string, sessionId: string, turnEndedMs: number, why: 'turn-end' | 'reconcile' | 'watch' = 'turn-end', turn?: EndedTurn): Promise<boolean> {
  // Only this ask's own outcome says whether its host was reachable (an early return learns nothing).
  neverLeft.delete(sessionId);
  if (await routerScopedStatus(taskId, sessionId)) {
    cancelStatusQuestion(sessionId);
    owned.set(sessionId, 'answered');
    return false;
  }
  if (inFlight.has(sessionId)) {
    // Its answer may describe the turn before this one: ask again when it settles.
    if (why === 'turn-end') rerun.set(sessionId, { taskId, turnEndedMs, ...(turn ? { turn } : {}) });
    return false;
  }
  inFlight.add(sessionId);
  let ended!: () => void;
  flightEnds.set(sessionId, new Promise<void>((r) => { ended = r; }));
  const askedAt = Date.now();
  let stored = false;
  try {
    // A session an engine switch replaced is history: its task's status comes from the new session.
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const { isSupersededSession } = await import('./engine-switch-marker.js');
    const rec = await getSessionByClaudeId(sessionId).catch(() => null);
    if (isSupersededSession(rec)) return false;
    const { getTask } = await import('../task-manager.js');
    let task: Task | null = await getTask(taskId).catch(() => null);
    if (!task || task.phase === 'COMPLETE' || task.status === 'done') return false;
    const { FOR_USER_PROMPT, readStatusReport } = await import('../session-hooks/builtins.js');
    const { configuredUiLanguage, nonEnglishUiLanguage, uiLanguageName } = await import('../ui-language.js');
    const lang = nonEnglishUiLanguage(await configuredUiLanguage().catch(() => undefined));
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    // The user's messages it may still owe an answer: the same question judges them (user-asks.ts).
    const { owedQuestionFor, applyOwedAnswer } = await import('./user-asks.js');
    const owed = await owedQuestionFor(taskId, Date.now(), why === 'watch' ? Date.now() : turnEndedMs);
    // The asks its tree already holds, so it does not ask the user the same again (same-ask.ts).
    const { sameAskQuestionFor } = await import('../same-ask-tree.js');
    const sameAsk = await sameAskQuestionFor(taskId);
    // To a task with a question for him: what he answered on other tasks' cards since it was last listed, once (recent-answers.ts).
    const recent = await (await import('../recent-answers.js')).recentAnswersFor(task);
    // Its open threads, each asked where it stands (status-thread-question.ts).
    const { threadQuestionFor } = await import('./status-thread-question.js');
    const { placesAskOnThread, readThreadLines } = await import('./status-threads.js');
    // The turn it asks about began then (org/reply-card-op.ts answerBound): read once, for the question and its answer.
    const askedMidTurn = why === 'watch' && sessionRunner.isTurnRunning(sessionId);
    const bound = (await import('../org/reply-card-op.js')).answerBound(sessionId, rec, turnEndedMs, askedMidTurn);
    const threads = await threadQuestionFor(task, lang ? uiLanguageName(lang) : undefined, { sessionId, bound });
    // What it handed the nodes above it to put before the user: its ask may be one (handed-asks.ts).
    const { handedAsksOf, handedAskQuestion } = await import('../handed-asks.js');
    const handed = handedAskQuestion(await handedAsksOf(taskId));
    // After a turn its own trigger or clock opened: the wait its lead already knows (org/own-turns.ts).
    const { sameWaitQuestion, withSameWait } = await import('../org/own-turns.js'), sameWait = sameWaitQuestion(taskId);
    const prompt = buildStatusPrompt(FOR_USER_PROMPT, task.title, lang ? uiLanguageName(lang) : undefined) + sameAsk + handed + recent.block + sameWait + owed.block + threads.block;
    // A native session is asked a side question, which never enters its conversation (askSideQuestion).
    const sideOnly = !!sessionRunner.findSessionByClaudeId(sessionId);
    // The answer read: the first, or the second one kept after an ask he answered elsewhere (below).
    let answer = (await sessionRunner.requestTurnCompleteSelfReport(sessionId, prompt, STATUS_TIMEOUT_MS)).trim();
    // Nothing answered: the question may never have reached it, and his answers are listed again.
    if (answer) await recent.listed();
    // The question reached the session: the refusals its rows said are told (status-thread-asked.ts).
    if (threads.toldRows.length) {
      const { toldOnRows } = await import('./status-thread-asked.js');
      // A side question's words stay out of the conversation, so the riding item tells the session too.
      const told = sideOnly ? [] : toldOnRows(taskId, sessionId, threads.toldRows);
      log.session.info('status question: refused card lines told on their rows', { taskId, sessionId, rows: threads.toldRows, riding: sideOnly ? threads.toldRows : threads.toldRows.filter((id) => !told.includes(id)), sideOnly });
    }
    if (owed.listed.length) await applyOwedAnswer(taskId, owed.listed, answer);
    let read = readStatusReport(answer);
    if (read) read = withSameWait(taskId, read, task.status_report);
    // What the session is told once its report is stored (ask-repeat.ts: an ask he answered, left out when asked again).
    let afterStore: (() => Promise<void>) | undefined;
    if (read) {
      read = await namedAgain(taskId, read, askedMidTurn ? askedAt : turnEndedMs);
      const now: Task = task = await getTask(taskId).catch(() => null) ?? task;
      // An ask that repeats a decision he answered on a card elsewhere is asked once more, with
      // where he answered and what he chose (ask-repeat.ts, experiment asks_once_across_org).
      const again = await (await import('../ask-repeat.js')).askAgainIfRepeat({ sessionId, taskId, report: read, answer, prompt, prev: task.status_report, holdsAsk: placesAskOnThread(task),
        ask: (p) => sessionRunner.requestTurnCompleteSelfReport(sessionId, p, STATUS_TIMEOUT_MS), read: readStatusReport,
        midTurn: askedMidTurn, turnRunning: () => sessionRunner.isTurnRunning(sessionId), inConversation: !sideOnly,
        readHis: async () => (await import('./report-phase.js')).turnAnsweredPerson((await getSessionByClaudeId(sessionId).catch(() => null))?.humanInputAt, turnEndedMs, now.status_report) });
      // Given while a turn runs: not stored, that turn's own end is asked and checked.
      if (!again) return false;
      read = again.report;
      // The second answer, kept: its thread lines are the ones true without the ask, when it wrote any.
      if (again.lines && (await import('./status-marker.js')).markerRe('FOR_USER_THREAD(?:_NEW)?', 'm').test(again.lines)) answer = again.lines;
      afterStore = again.after;
    }
    const cuts: import('./status-threads.js').LineCut[] = [];
    const report = read && threads.block ? { ...read, ...readThreadLines(answer, threads.refs, { cuts }) } : read;
    if (!report) {
      log.session.warn('status question: no status in the answer', { sessionId, taskId, why, head: answer.slice(0, 200) });
      return false;
    }
    stored = await applyStatusAnswer(taskId, sessionId, report, turnEndedMs, { midTurn: why === 'watch' && sessionRunner.isTurnRunning(sessionId), askedAtMs: askedAt, bound, ...(turn ? { turn } : {}), asked: (await import('../ask-decision.js')).askedDecisionIn(sameAsk) });
    if (cuts.length) await (await import('../org/reply-card-told.js')).tellLineCuts({ taskId, sessionId, cuts });
    if (stored) await afterStore?.();
    // What it was listed of his answers, once more in its conversation when its question ended on them (recent-answers.ts); not beside the line above, which names the one it was.
    if (stored && sideOnly && !afterStore) await recent.toldAfter(sessionId, report);
    log.session.info('status question answered', { sessionId, taskId, why, state: report.state, elapsedMs: Date.now() - askedAt });
    return stored;
  } catch (err) {
    // A question that never left (no link to the session's host) is the link's outage, which the
    // host's link record tells, and the next turn end or reconcile pass asks again: info. 2026-12-08,
    // the log.spike alarm: the Mac's network dropped several times an hour and every reconcile pass
    // warned once per session on the unreachable host (30 an hour). An ask that left and got no
    // answer may have reached the session: still a warn.
    if (requestNotSent(err)) neverLeft.add(sessionId);
    log.session[hostTryLevel(err)]('status question failed', { sessionId, taskId, why, error: err instanceof Error ? err.message : String(err), elapsedMs: Date.now() - askedAt });
    return false;
  } finally {
    inFlight.delete(sessionId);
    flightEnds.delete(sessionId);
    ended();
    const next = rerun.get(sessionId);
    rerun.delete(sessionId);
    if (next && !timers.has(sessionId)) {
      void askStatus(next.taskId, sessionId, next.turnEndedMs, 'turn-end', next.turn);
    } else if (!timers.has(sessionId)) {
      // A turn-end ask that stored nothing hands the status back to the summary.
      if (why === 'turn-end' && owned.get(sessionId) === 'armed') owned.set(sessionId, stored ? 'answered' : 'failed');
      setReportPending(sessionId, false);
    }
  }
}

/**
 * A turn ended: ask once it stays quiet. Returns false when this session's status is not ours.
 * `turn`: that turn as its end saw it (org/reply-card.ts turnEndedWith), for the answered check.
 */
export async function armStatusQuestion(taskId: string, sessionId: string, turnEndedMs = Date.now(), turn?: EndedTurn): Promise<boolean> {
  if (await routerScopedStatus(taskId, sessionId)) {
    cancelStatusQuestion(sessionId);
    if (owned.size > 2000) owned.clear();
    owned.set(sessionId, 'answered');
    return true;
  }
  if (!(await askableSession(sessionId).catch(() => false))) {
    // Not askable this turn (an ACP engine, or a runner that lost it): the summary asks.
    owned.delete(sessionId);
    return false;
  }
  if (owned.size > 2000) owned.clear();
  owned.set(sessionId, 'armed');
  cancelStatusQuestion(sessionId, false);
  const fire = (): void => {
    timers.delete(sessionId);
    void (async () => {
      // A turn started since (a peer's message, a trigger, the CLI's follow-up): its own end
      // arms the ask again, and this one would read words from the middle of it.
      const { sessionRunner } = await import('../../providers/claude-code-session.js');
      if (sessionRunner.isTurnRunning(sessionId)) {
        if (!timers.has(sessionId) && !inFlight.has(sessionId)) setReportPending(sessionId, false);
        return;
      }
      await askStatus(taskId, sessionId, turnEndedMs, 'turn-end', turn);
    })().catch(() => {});
  };
  const timer = setTimeout(fire, settleMs);
  timer.unref?.();
  timers.set(sessionId, timer);
  setReportPending(sessionId, true);
  return true;
}

/** A new turn started (or a person wrote): this turn end was not the end. */
export function cancelStatusQuestion(sessionId: string, clearPending = true): void {
  const t = timers.get(sessionId);
  if (t) clearTimeout(t);
  timers.delete(sessionId);
  if (clearPending && !inFlight.has(sessionId)) setReportPending(sessionId, false);
}

/**
 * An engine switch is about to stop `sessionId`: no question is asked of it any more, and one in
 * flight is let finish first (bounded). An ACP engine asks in the provider's own thread, so a
 * question cut by the stop stayed there unanswered, and the session resumed on a switch back
 * answered it into the chat (2026-11-05: FOR_USER lines in a Pi reply).
 */
export async function settleStatusQuestion(sessionId: string, maxMs = 20_000): Promise<void> {
  cancelStatusQuestion(sessionId);
  rerun.delete(sessionId);
  const flight = flightEnds.get(sessionId);
  if (!flight) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([flight, new Promise<void>((r) => { timer = setTimeout(r, maxMs); timer.unref?.(); })]);
  if (timer) clearTimeout(timer);
}

/** Test-only. */
export function __resetStatusQuestion(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  inFlight.clear();
  flightEnds.clear();
  rerun.clear();
  owned.clear();
  neverLeft.clear();
}
