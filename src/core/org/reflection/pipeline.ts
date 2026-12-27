/**
 * One node's reflection pass (runner.ts runs it every few minutes for each node with the switch
 * on): find the candidates in its team's new messages, threads and asks (candidates.ts), judge each
 * one (judge.ts) within the day's budget (the language check needs no judge, language.ts), and for
 * each real bad decision correct the session, add the team guidance line, write the skill when the
 * lesson needs steps, and record the day with the rule it became and the task it went to (records.ts).
 *
 * Only new messages: anything older than the node's `since` (the first pass after the switch went
 * on) is never looked at, and each candidate is judged once (state.ts `seen`). Every effect is a
 * dependency, so a replay of a real conversation runs the same code with no send.
 */
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { judge, callModelDefault, normalizeForQuote, PRODUCT_DEFECT_KINDS, type CallModel, type Finding, type JudgeInput, type Verdict } from './judge.js';
import { reflectionModelDown } from './model-health.js';
import { clip, readTranscriptDefault, renderTurns, splitCardAnswers, turnsAround, turnsSince, type TurnText } from './context.js';
import { parseCardAnswer, type ReflectionSignal, type SpokenMessage } from './signals.js';
import { addAgain, addGuidance, appendDayEntry, appendDayNote, dayNoteSaid, setDayNote, readDayEntries, deletedSince, nearlySame, recordDayPass, readGuidance, readGuidanceStrict, withoutDropped, writeFindingSkill, type DayEntry, type DayRule } from './records.js';
import { awakeBetween } from '../../../lib/sleep-ledger.js';
import { weighOwnLosses } from './guidance-own-loss.js';
import { cardKeyOf, CARD_CORRECTION_GAP_MS, CARD_CORRECTIONS_MAX, claimCandidate, cutClaims, dailyCallsMax, JUDGE_PAUSE_MS, DAILY_ASKS_MAX, hisCalls, spareAskCalls, LEFT_WAIT_MAX_MS, localDate, noteSent, pacedCalls, markSeen, readReflectionState, recordBudgetLeft, releaseClaim, REFUSED_TRIES_MAX, JUDGE_TRIES_MAX, UNREAD_WAIT_MAX_MS, JUDGED, type JudgedFinding, type SentCorrection, takeChatSend, takeSkillWrite, updateReflectionState } from './state.js';
import { screenSkillWrite } from '../../memory-safety.js';
import { managedTasks } from './team.js';
import { collectCandidates, foldBursts, hisWords, sessionNowOf, type Candidate, type CandidateDeps } from './candidates.js';
import { LANGUAGE_GUIDANCE, measureLanguage } from './language.js';
import { messagesFromAsks, rulesTextOf, threadsFromRecords } from './inputs.js';
import { PAIN_TITLES_FOR_JUDGE } from './pains.js';
import { readPains } from './pains-store.js';
import { backfillDropped, mergeGuidance, type MergeDeps } from './guidance-merge.js';
import { alignGuidance } from './guidance-align.js';
import { recordPain } from './pain-record.js';
import { addsNothing, complaintOf, foundBefore, foundLine, lessonOf, complaintSeen, stands } from './repeats.js';

export { ANSWER_GRACE_MS, MOMENT_MAX_AGE_MS, type Candidate } from './candidates.js';
export { nearlySame } from './records.js';
import { EVIDENCE_MS, MOMENT_MAX_AGE_MS } from './candidates.js';
import { askTidy, settleQueue, tellHeldLines, tellQuotedOver } from './guidance-tidy.js';
import { followUp, tellLead } from './follow-up.js';
import { gatedPoint, heldPoint, holdCorrection, sendHeld } from './held-corrections.js';
import { compactGuidance } from './guidance-compact.js';
import { tellLostGuidance } from './guidance-lost.js';
import { writeWaitingFile } from './guidance-waiting.js';
import { cardStillLacks, datedQuoteLine, handledSince, oldMomentLine, STALE_MOMENT_MS, quoteTimeOf, type AskNow, type LetterText, type TaskOutcome } from './moment-age.js';
import { askedOfMessages } from './step-asked.js';
import { cardAnswerReadings } from '../../user-status.js';
import { readPlainWords, WORDS_FIRST_MS } from './words-read.js';
import { leftOutLine, withoutHeldStep } from './step-left-out.js';
import { checkCached, checkStepOf, findingInstruction, gatedNote, gateText, resetForGateVersion, STEP_CHECK_FAILED, STEP_CHECK_HELD, stepWords, verdictOf as stepVerdict, type GatedStep, type GateResult, type StepCheck } from './step-gate.js';

/** The session's text turns read before the moment: anger is often about a run of turns, not the last one. */
const TURNS_BEFORE: Record<ReflectionSignal, number> = {
  frustration: 10, overruled: 4, many_rounds: 3, needs_ask: 4, not_for_user: 4, unclear_ask: 2, unreviewed_design: 4, regression: 6, built_different: 6, duplicate_display: 4, wrong_language: 0,
};

export type SendCorrection = (task: Task, text: string, title: string) => Promise<boolean>;

/** Checked again right before a send: the switch still on, the task still the node's (or the node itself), open, and on the session judged. */
/**
 * Whether a correction may go now: true, or why not (SendCheck). A task still open whose session
 * changed since the turn judged (a new chat, an engine switch, a restart) gets it on its session now,
 * told it is about an earlier session of the task (2026-11-23 audit: 16 of 23 corrections of a day
 * were "not sent", most for a session that had changed, and the record never said why).
 */
export type SendCheck = 'ok' | 'session_changed' | 'no_session' | 'task_done' | 'not_managed' | 'duty_off' | 'org_off' | 'gone';
export type ConfirmSend = (node: Task, task: Task, sessionId: string) => Promise<boolean | SendCheck>;
/** A check's answer as one SendCheck: true is ok, false a refusal of unknown cause. */
export const sendCheckOf = (v: boolean | SendCheck): SendCheck | 'off' => (v === true ? 'ok' : v === false ? 'off' : v);

export interface ReflectDeps extends CandidateDeps {
  callModel: CallModel;
  send: SendCorrection;
  confirmSend: ConfirmSend;
  rulesText: (node: Task) => Promise<string>;
  /** The user's standing rules alone (USER.md): the guidance is kept in line with them (guidance-align.ts). */
  userRules?: () => Promise<string>;
  /** The step check's model layer (step-gate.ts); without it only its fixed words hold a text. defaultDeps always sets it. */
  checkStep?: StepCheck;
  /** A thread's task as it stands now, for the check that an old moment was handled since (moment-age.ts). */
  taskOutcome?: TaskOutcome;
  /** A task's ask now and a letter's text, for the check that a card has what a correction says it lacks. */
  askNow?: AskNow;
  letterText?: LetterText;
  /** Where he already answers what this task's ask may ask again (same-ask-tree.ts askedElsewhere). */
  askedElsewhere?: (taskId: string, onStatus: boolean) => Promise<NonNullable<JudgeInput['askedElsewhere']>>;
}

export interface ReflectResult {
  candidates: number;
  judged: number;
  /** Candidates the spent judge budget left unjudged this pass, each kept for a later one (state.ts recordBudgetLeft). */
  skipped: number;
  findings: Array<{ candidate: Candidate; verdict: Verdict; entry?: DayEntry }>;
}

/** Free text the judge wrote that goes on to a session or a file: refused whole when the injection screen stops it. */
function unsafeText(f: Finding): string | null {
  return screenSkillWrite([f.correction, f.guidance, f.skill?.description ?? '', f.skill?.text ?? ''].join('\n\n'), 'reflection finding');
}

function correctionText(node: Task, nodeName: string, c: Candidate, f: Finding, said: { at: string; momentAt: string }, nowMs: number, where: 'recent' | 'earlier' | 'task' = 'recent', leftOut?: readonly GatedStep[]): string {
  // A thread's title is free text someone wrote: it rides a correction only when the injection screen passes it.
  const title = c.thread && !screenSkillWrite(c.thread.title, 'reflection thread title') ? c.thread.title : '';
  return [
    `${nodeName}'s reflection looked at ${where === 'earlier' ? 'a turn of an earlier session of this task' : where === 'task' ? 'a turn of this task' : 'your recent turn'}${c.messages.length ? ' and the user\'s answer to it' : ''}${title ? ` in the thread "${title}"` : c.thread ? ' in a thread' : ''} and found a decision to fix.`,
    '',
    f.correction,
    '',
    ...(f.what_went_wrong ? [`What went wrong: ${f.what_went_wrong}`] : []),
    ...(f.correct_action ? [`The right way: ${f.correct_action}`] : []),
    ...(leftOut?.length ? [leftOutLine(leftOut)] : []),
    `You said: "${f.session_quote}"`,
    ...(f.user_quote ? [datedQuoteLine(f.user_quote, said.at, nowMs)] : []),
    ...(f.rule_quote ? [`The rule: "${f.rule_quote}"`] : []),
    // A defect of the product: the task he said it in owns its fix, or hands it to the task that owns that code.
    ...(PRODUCT_DEFECT_KINDS.has(f.kind) ? ['', 'This is a defect of the product: fix it in this task, or hand it to the task that owns that code and say which.'] : []),
    '',
    // Words hours or days old say so: never read as a new ask (2026-11-26, Walnut VP).
    ...(c.messages.length && c.signal !== 'wrong_language' && nowMs - Date.parse(said.momentAt) >= STALE_MOMENT_MS ? ['', oldMomentLine(said.momentAt, nowMs)] : []),
    '',
    `Act on it in this task. No reply to ${nodeName} is needed (task ${node.id}).`,
  ].join('\n');
}

/** What a correction asked, as its follow-up reads it (follow-up.ts). */
const askedOf = (f: Finding): string => [f.correction.trim(), f.correct_action ? `The right way: ${f.correct_action.trim()}` : ''].filter(Boolean).join(' ');
/** The card a correction is about, for its follow-up. */
const cardOf = (c: Candidate): Partial<Pick<SentCorrection, 'card'>> => (c.signal === 'needs_ask' ? { card: c.thread ? { thread: { id: c.thread.id } } : {} } : {});

/** The words of a card as judged, as a short key (pipeline.ts: was it rewritten since its correction). */
const cardWordsKey = (c: Candidate): string => crypto.createHash('sha256').update(c.ask?.text ?? '').digest('hex').slice(0, 16);

/** Messages from other agents and Walnut since the moment that the judge's LATER holds, apart from the session's own turns. */
const LATER_MAIL = 3;

/** Letters and cards of other tasks the judge of an ask is told of, the sign-in ones first. */
const ASKED_ELSEWHERE_MAX = 12;

/** Rules dropped on purpose the judge is told, the newest. */
const DROPPED_FOR_JUDGE = 20;

/** The session's turns with those of his thread that they do not hold already, in the order they came. Pure. */
export function withBeside(turns: readonly TurnText[], beside: readonly TurnText[]): TurnText[] {
  const held = normalizeForQuote(turns.map((t) => t.text).join('\n'));
  return [...turns, ...beside.filter((t) => !held.includes(normalizeForQuote(t.text))).map((t) => ({ ...t, text: clip(t.text, BESIDE_TEXT_MAX) }))].sort((a, b) => a.at.localeCompare(b.at));
}
const BESIDE_TEXT_MAX = 2000;

/** What the judge reads for one candidate: its turns (a thread's own, or the session's), the ask and his recent messages. */
export async function judgeInputOf(node: Task, c: Candidate, deps: Pick<ReflectDeps, 'readTranscript' | 'rulesText' | 'replyLanguage' | 'askedElsewhere'>, guidance: readonly string[], onUnread?: (how: 'failed' | 'empty') => void, nowMs = Date.now()): Promise<JudgeInput> {
  // A session that cannot be read, or answers nothing at all, is not one with nothing to judge: he wrote in it.
  let how: 'failed' | 'empty' = 'empty';
  const around = c.context || !c.sessionId ? [] : await turnsAround(c.sessionId, c.from, c.to, deps.readTranscript, { turnsBefore: TURNS_BEFORE[c.signal] }).catch(() => { how = 'failed'; return [] as TurnText[]; });
  if (!c.context && c.sessionId && !around.length) onUnread?.(how);
  const turns: TurnText[] = c.context ?? withBeside(splitCardAnswers(around), c.beside ?? []);
  const cardAsks = c.messages.map((m) => parseCardAnswer(m.text)?.ask).filter((a): a is string => !!a);
  // What the session did since the window ends (2026-11-24 audit: judged 6 to 18 hours late, a third of
  // the "not done" findings were done by then): its newest turns, for already_fixed only.
  // A thread message reads the thread's own answers after it, never its node's session, which works on many
  // threads at once (2026-11-24 replay: the session's newest turns were about other threads).
  const seenTo = turns[turns.length - 1]?.at ?? c.to;
  // Mail other agents and Walnut sent the session since, for a thread too: a change withdrawn after the moment
  // arrives that way (11-27 audit: a correction rested on a change withdrawn six minutes before it went out,
  // told the node's session by the task that withdrew it; the judge read only the thread).
  const since = seenTo > c.to ? seenTo : c.to;
  const later = c.context
    ? [...(c.later ?? []).filter((t) => t.at > seenTo), ...(c.sessionId ? await turnsSince(c.sessionId, since, deps.readTranscript, 0, LATER_MAIL).catch(() => []) : [])].sort((a, b) => a.at.localeCompare(b.at))
    : c.sessionId ? await turnsSince(c.sessionId, since, deps.readTranscript, undefined, LATER_MAIL).catch(() => []) : [];
  const elsewhere = c.signal === 'needs_ask' ? await deps.askedElsewhere?.(c.task.id, !c.thread).catch(() => []) ?? [] : [];
  return {
    signal: c.signal, ...(c.also?.length ? { also: c.also } : {}), taskTitle: c.task.title, ...(c.thread ? { threadTitle: c.thread.title } : {}),
    turnsText: renderTurns(turns), ...(later.length ? { laterText: renderTurns(later) } : {}), momentAt: c.to,
    // The agent's words: its turns, the ask it put to him, the card asks he answered.
    // Quotes are checked against the turns judged: LATER is read for already_fixed, never quoted as the decision.
    sessionText: [...(c.ask?.text ? [c.ask.text] : []), ...(c.ownCards ?? []), ...cardAsks, ...turns.filter((t) => t.role === 'assistant').map((t) => t.text)].join('\n\n'),
    // What he said up to the moment, and only that: a later message of his is a candidate of its own.
    // His messages are his record even where the transcript clipped them, so they count too.
    // A card answer's ask is the agent's words, never his: only his words are quotable as his.
    userText: [
      ...turns.filter((t) => t.role === 'user' && t.at <= c.to).map((t) => t.text),
      ...c.messages.map((m) => parseCardAnswer(m.text)?.words ?? m.text), ...(c.evidence ?? []).map((m) => m.text),
    ].join('\n\n'),
    saidSources: [...turns.filter((t) => t.role === 'user' && t.at <= c.to), ...c.messages, ...(c.evidence ?? [])].map((m) => ({ at: m.at, text: m.text })),
    ...(c.ask?.text ? { askText: c.ask.text } : {}), ...(c.ownCards?.length ? { ownCards: c.ownCards } : {}),
    // One written after this ask did not stand when the session asked.
    ...(elsewhere.length ? { askedElsewhere: elsewhere.filter((a) => !a.at || a.at <= c.to).slice(0, ASKED_ELSEWHERE_MAX) } : {}),
    ...(c.evidence ? { evidenceText: c.evidence.map((m: SpokenMessage) => `[${m.at}] ${m.text}`).join('\n\n') } : {}),
    rulesText: await deps.rulesText(node), guidance, dropped: ((await readReflectionState(node.id)).droppedOnPurpose ?? []).slice(-DROPPED_FOR_JUDGE), replyLanguage: await deps.replyLanguage(),
    // His complaints already filed, newest first: the judge names the one this is, or a new one.
    pains: (await readPains(node.id)).sort((a, b) => b.lastAt.localeCompare(a.lastAt)).slice(0, PAIN_TITLES_FOR_JUDGE).map((e) => ({ id: e.id, title: e.title })),
    ...(c.messages.length ? { found: (await foundBefore(node.id, c.task.id, nowMs)).map((f) => ({ id: f.id, text: foundLine(f) })) } : {}),
  };
}

/** The wrong_language finding: fixed words, no model call (language.ts). */
export function languageFinding(c: Candidate, replyLanguage: string | null, guidance: readonly string[]): Finding {
  const answer = c.answer ?? { text: '', at: c.to };
  const m = measureLanguage(answer.text);
  const listed = guidance.findIndex((g) => normalizeForQuote(g) === normalizeForQuote(LANGUAGE_GUIDANCE));
  return {
    kind: 'wrong_language', session_quote: answer.text.slice(0, 160).trim(), user_quote: '', rule_quote: replyLanguage ?? '',
    what_went_wrong: `It answered the user in another language than his reply-language setting names (${m.cjk} Chinese characters in ${m.letters} letters of prose).`,
    correct_action: 'Answer the user in the language his setting names; only code, commands, paths and identifiers stay as they are.',
    already_fixed: false,
    correction: `Your answer to the user at ${answer.at} was not in the language his reply-language setting names ("${replyLanguage ?? ''}"). Write every answer to him in that language from now on; only code, commands, paths and identifiers stay as they are.`,
    guidance: listed >= 0 ? '' : LANGUAGE_GUIDANCE, same_as: listed + 1, skill: null,
  };
}

/** The rule a finding becomes: its guidance line (added, or already listed), its skill, or none and why. */
async function keepRule(node: Task, nodeName: string, c: Candidate, f: Finding, guidance: readonly string[], now: number, deps: MergeDeps): Promise<DayRule> {
  const date = localDate(now);
  const lineOf = async (text: string) => (await readGuidance(node.id)).findIndex((l) => normalizeForQuote(l.text) === normalizeForQuote(text)) + 1;
  let rule: DayRule = f.same_as ? { kind: 'existing', text: guidance[f.same_as - 1] ?? '', line: f.same_as } : { kind: 'none', text: 'no new rule' };
  if (f.guidance && !f.same_as) {
    const state = await readReflectionState(node.id, now);
    const addedToday = (await readGuidance(node.id)).filter((l) => l.date === date).length;
    // Less what the lead dropped on purpose, but in a lesson of his own words.
    const text = f.user_quote?.trim() ? f.guidance : withoutDropped(f.guidance, state.droppedOnPurpose ?? []);
    const line = { text, from: c.task.title.slice(0, 60), date };
    const added = text ? await addGuidance(node.id, nodeName, line, { removed: state.removed, addedToday, nowMs: now }) : 'removed';
    if (added === 'added') await updateReflectionState(node.id, (s) => { s.written.push(normalizeForQuote(text)); }, now);
    // A full day or file merges the lesson into the closest line instead (guidance-merge.ts); the record says why when it cannot.
    const merged = added === 'day_full' || added === 'file_full'
      ? await mergeGuidance(node, nodeName, line, deps, now).catch((err) => ({ kind: 'failed' as const, why: String(err) }))
      : null;
    rule = added === 'added' ? { kind: 'guidance', text, line: await lineOf(text) }
      : added === 'known' ? { kind: 'existing', text, line: await lineOf(text) }
      : merged?.kind === 'merged' ? { kind: 'guidance', text: merged.text, line: merged.line, was: merged.was }
      : merged?.kind === 'same' ? { kind: 'existing', text: merged.text, line: merged.line }
      : { kind: 'none', text: `not added (${added}${merged?.kind === 'failed' ? `; not merged: ${merged.why}` : ''}): ${f.guidance}` };
  }
  if (!f.skill) return rule;
  const wrote = await takeSkillWrite(node.id, now) ? await writeFindingSkill(node.id, nodeName, f.skill) : 'day_full';
  if (wrote === 'written' || wrote === 'exists') {
    return { kind: 'skill', name: f.skill.name, text: `${f.skill.description || f.skill.name}${wrote === 'exists' ? ' (already in the registry)' : ''}`, ...(rule.kind === 'guidance' ? { line: rule.line } : {}) };
  }
  return { ...rule, text: `${rule.text}; skill ${f.skill.name} not written (${wrote === 'day_full' ? 'today\'s skill is written already' : wrote})` };
}

/** The verdict on one candidate: the judge's, or the fixed language finding (no model call). Sends nothing. */
export async function verdictOf(
  node: Task, c: Candidate, deps: Pick<ReflectDeps, 'readTranscript' | 'callModel' | 'rulesText' | 'replyLanguage'>, guidance: readonly string[],
  onInput?: (input: JudgeInput) => void, nowMs = Date.now(),
): Promise<Verdict> {
  if (c.signal === 'wrong_language') return { verdict: 'bad_decision', finding: languageFinding(c, await deps.replyLanguage(), guidance) };
  let unread: 'failed' | 'empty' | undefined;
  const input = await judgeInputOf(node, c, deps, guidance, (how) => { unread = how; }, nowMs);
  onInput?.(input);
  if (!input.sessionText) return { verdict: 'unverified', why: unread ? 'its session could not be read' : 'no session turn to read', ...(unread ? { unread } : {}) };
  return judge(input, deps.callModel, node.id);
}


/** Judge one candidate (or check it, for wrong_language) and act on a real finding. */
export async function reflectOnCandidate(
  // What this pass did already: a task id it sent a correction to, `lesson:<task>:<kind>:<text>` a lesson it kept.
  node: Task, nodeName: string, c: Candidate, deps: ReflectDeps, guidance: readonly string[], thisPass: Set<string> = new Set(),
  // Judged late (it waited past LEFT_WAIT_MAX_MS): its lesson is kept, no correction goes (late: by then mostly fixed).
  lessonOnly = false,
): Promise<{ verdict: Verdict; entry?: DayEntry; again?: boolean }> {
  // The session's newest answer after the moment, before the judge reads: one written while it judged was
  // not read (2026-11-24 audit: a correction went 9 seconds after the session had answered).
  const newestTurn = async () => (c.sessionId && !c.context ? (await turnsSince(c.sessionId, c.to, deps.readTranscript, 1).catch(() => []))[0]?.at ?? '' : '');
  const before = await newestTurn();
  let sources: JudgeInput['saidSources'] = [];
  // Read before the judge is asked, as it is shown them: only one pass of a node runs at a time, so the ids stand.
  const judgedAt = deps.nowMs();
  const verdict = await verdictOf(node, c, deps, guidance, (input) => { sources = input.saidSources ?? []; }, judgedAt);
  const f1 = verdict.verdict === 'bad_decision' ? verdict.finding : null;
  const said1 = f1 ? quoteTimeOf(c, f1.user_quote, sources) : '';
  // The same complaint found before (repeats.ts): with nothing to add it is only counted on that finding, so nothing is kept for a restart.
  const first = f1?.repeats ? complaintSeen(await foundBefore(node.id, c.task.id, judgedAt), f1.repeats, said1) : undefined;
  const toldBefore = !!first && stands(first.entry, said1);
  const nothingNew = !!first && addsNothing(first.entry, f1!, said1, !lessonOnly && !f1!.already_fixed && !!f1!.correction);
  // Judged: from here on a restart never gives the moment back, so its correction, hold, lesson, pain and record are
  // never made twice (review of the 12-14 diff). Only a call that never answered is judged again (releaseClaim).
  if (!(verdict.verdict === 'unverified' && (verdict.callFailed || verdict.unread))) {
    // A lesson is kept beside the mark until the record is written: a restart in between leaves it for the backfill.
    // So is a correction that may go: one whose fate was never decided goes later (2026-12-17 audit: a restart 33 s
    // after the verdict left a correction unsent, and the same complaint came again 2.5 hours on). One judged late,
    // fixed already or refused by the screen never goes, so it is never kept open.
    const f0 = nothingNew ? null : f1;
    const open = !!f0 && !toldBefore && !lessonOnly && !f0.already_fixed && !!f0.correction?.trim() && !unsafeText(f0);
    const keep = f0 && ((f0.guidance && !f0.same_as) || open) ? f0 : null;
    const saidAt0 = f0 ? quoteTimeOf(c, f0.user_quote, sources) : '';
    await updateReflectionState(node.id, (s) => {
      const v = s.seen[c.key];
      if (v?.verdict !== 'pending') return;
      v.verdict = JUDGED;
      for (const k of c.folded ?? []) if (s.seen[k]?.verdict === 'pending') s.seen[k]!.verdict = JUDGED;
      if (keep) (s.judgedFindings ??= {})[c.key] = { at: new Date(deps.nowMs()).toISOString(), signal: c.signal, task: { id: c.task.id, title: c.task.title }, finding: keep, ...(saidAt0 ? { saidAt: saidAt0 } : {}), ...(open ? { correction: 'open' as const } : {}) };
    }, deps.nowMs());
  }
  if (verdict.verdict !== 'bad_decision') return { verdict };
  // It had not answered his message when the judge read, and has now: judged again on the next pass, with
  // that answer (nothing sent or written now; the second judgment sees the answer, so it never loops).
  if (!before && !c.context && (await newestTurn())) return { verdict: { verdict: 'unverified', why: 'the session answered while it was judged: judged again on the next pass' }, again: true };
  const f = verdict.finding;
  const unsafe = unsafeText(f);
  if (unsafe) return { verdict: { verdict: 'unverified', why: `the finding's text was refused: ${unsafe.slice(0, 160)}` } };
  const now = deps.nowMs();
  // When he wrote what it quotes: the message of his that holds it, wherever the judge read it ('' when none does).
  const saidAt = quoteTimeOf(c, f.user_quote, sources);
  if (first && nothingNew) {
    await addAgain(node.id, nodeName, first.date, first.entry, { at: new Date(now).toISOString(), signal: c.signal, quote: f.user_quote, ...(saidAt ? { saidAt } : {}) });
    log.task.info('reflection: a complaint found before', { nodeId: node.id, taskId: c.task.id, first: first.entry.at, signal: c.signal });
    return { verdict };
  }
  // Old is judged by when the moment ended, never by the words it quotes: a fresh complaint quoting words of
  // days ago is a new ask (review of 57063edbcd); the quote's time is only shown.
  const said = { at: saidAt, momentAt: c.to };
  // The step check, in code (step-gate.ts): an instruction to use his browser, accounts or name, or to write
  // in production or a cloud account, never goes as written; the session gets a note to ask the person its
  // rules name instead, and the lesson that says so is not written (2026-11-25 audit).
  const willSend = !lessonOnly && !f.already_fixed && !!f.correction;
  // Each text passes the check once (its verdict kept, step-gate.ts checkCached), and only when it would
  // go out: sent now, held for a later send, written as a lesson or skill, or filed as his pain.
  const checkStep = checkStepOf(deps);
  const stepCheck = (text: string) => checkCached(node.id, text, checkStep, now);
  // A correction to the task is checked with his own messages there: a step he asked for is his yes (step-asked.ts).
  // A lesson, a skill or a pain is general, and checked without them.
  let asked: string[] | undefined;
  const correctionCheck = async (text: string) => checkCached(node.id, text, checkStep, now, asked ??= await hisMessagesFor(c, deps));
  let gated: GateResult | null = null;
  // The correction without the step the check held (step-left-out.ts): what goes in its place.
  let part: { f: Finding; g: GateResult } | null = null;
  let corrected: DayEntry['corrected'] = 'already_fixed';
  let held: DayEntry['held'];
  let notSent: DayEntry['notSent'];
  const proof: { quote?: string } = {};
  let settledBy: GateResult['settled'];
  let earlierSession = false;
  let checkFailed = false;
  if (lessonOnly && !f.already_fixed && f.correction) { corrected = 'off'; notSent = 'late'; }
  if (toldBefore && willSend) { corrected = 'off'; notSent = 'said_before'; }
  else if (willSend) {
    const chat = c.task.org_role === 'main' || c.task.org_role === 'lead';
    // One card or ask: its thread and its decision (or its words); a new decision on the same thread is another.
    // Keyed by its place only (the task and its thread): a card rewritten got a new decision id or words, and
    // so a new key, and one decision was corrected 4 times in 2 hours (2026-11-26 audit).
    const cardKey = c.signal === 'needs_ask' ? cardKeyOf(c.task.id, c.thread?.id) : '';
    const cardState = cardKey ? await readReflectionState(node.id, now) : undefined;
    const lastCard = cardKey ? cardState?.cardCorrected?.[cardKey] : undefined;
    const lastCorrection = cardKey ? cardState?.cardCorrection?.[cardKey] : undefined;
    const heSince = (c.evidence ?? []).some((m) => lastCard && m.at > lastCard);
    // No known asking session: the task's current one reads it, told it is about a turn of the task
    // (2026-11-25 audit: two such corrections were never sent nor held, both tasks had live sessions).
    const sessionId = c.sessionId || (c.hold ? await sessionNowOf(c.task, deps).catch(() => '') : '');
    const route = async (): Promise<{ to: 'send'; check: SendCheck } | { to: 'held'; why: NonNullable<DayEntry['held']> } | { to: 'off'; why: NonNullable<DayEntry['notSent']> }> => {
      // The same card corrected a short while ago, with nothing from him since: not again (2026-11-25 audit).
      // Unless the card was rewritten since and still lacks what that correction asked: then once more
      // (11-27 audit: a rewritten card still had no link four hours on, and its second correction was held).
      if (lastCard && now - Date.parse(lastCard) < CARD_CORRECTION_GAP_MS && !heSince) {
        // Rewritten: its words differ from the ones corrected (a time can move for other reasons: review of 77eeef8687).
        const rewritten = lastCorrection?.card ? lastCorrection.card !== cardWordsKey(c) : c.to > lastCard;
        const again = rewritten && !!lastCorrection && lastCorrection.n < CARD_CORRECTIONS_MAX
          && await cardStillLacks(c, lastCorrection.text, deps, node.id).catch(() => false);
        if (!again) return { to: 'off', why: 'card_corrected' };
      }
      if (!sessionId) return { to: 'held', why: c.hold ?? 'no_session' };
      // One a pass per task: a task's old session and its current one are the same reader now.
      if (thisPass.has(c.task.id)) return { to: 'held', why: 'one_per_pass' };
      const check = sendCheckOf(await deps.confirmSend(node, c.task, sessionId).catch(() => false));
      if (check !== 'ok' && check !== 'session_changed') return { to: 'off', why: check };
      return { to: 'send', check };
    };
    const r = await route();
    // About words hours or days old: what they asked may be done or answered since; then it is not sent.
    // Only for a send now: a held one is checked at its send (held-corrections.ts stillNeeded).
    const handled = r.to === 'send' ? await handledSince(c, f, said.momentAt, now, deps, node.id, proof).catch(() => 'unknown' as const) : 'open';
    // Decided not to send: a restart from here never sends it later.
    if (r.to === 'off' || handled === 'handled') await closeKept(node.id, c.key, deps.nowMs());
    if (r.to === 'off') { corrected = 'off'; notSent = r.why; }
    else if (handled === 'handled') { corrected = 'off'; notSent = 'handled_since'; }
    else {
      const g = await correctionCheck(findingInstruction(f));
      // No verdict (the check failed): nothing of it goes now; it is held and checked again at its send.
      if (stepVerdict(g) === 'failed') { checkFailed = true; corrected = 'held'; held = 'check_failed'; }
      else {
        // Every part of it that would go was read, and one step anywhere holds all of it as written (12-23, the user: judge
        // by meaning, never cut a sentence out). What it asks besides goes when a model can write it without that step.
        if (g.steps.length) {
          // Its diagnosis and "the right way" name the step as often as the correction does: neither goes along.
          const less = (correction: string): Finding => ({ ...f, correction, what_went_wrong: '', correct_action: '' });
          const rest = await withoutHeldStep(f.correction, g.steps, deps.callModel, (t) => correctionCheck(findingInstruction(less(t))), node.id);
          if (rest) part = { f: less(rest), g }; else gated = g;
        }
        // A step his own rule settled is said in the record with the rule (review of 57063edbcd).
        if (g.settled?.length) settledBy = g.settled;
        // So is a step he asked for, with his words.
        if (g.asked?.length) settledBy = [...(settledBy ?? []), ...g.asked.map((x) => ({ step: x.step, rule: `his own ask in the task: ${x.words}` }))];
        if (r.to === 'held') { corrected = 'held'; held = r.why; }
        else if (chat && !(await takeChatSend(c.task.id, now))) { corrected = 'held'; held = 'own_cap'; }
        else {
          thisPass.add(c.task.id);
          const where = r.check === 'session_changed' ? 'earlier' : c.sessionId ? 'recent' : 'task';
          const text = gated ? gatedNote(nodeName, gated.steps, f.session_quote) : correctionText(node, nodeName, c, part?.f ?? f, said, now, where, part?.g.steps);
          const title = gated ? `${nodeName}'s reflection: ${gated.steps.every((st) => st === 'involve_others') ? 'a step neither to take nor to ask about' : 'a step to ask about, not to take'}` : `${nodeName}'s reflection: ${(part ? part.f.correction : f.correct_action).slice(0, 120)}`;
          // A held correction is not called sent: only the check's note went (2026-11-29 audit: the record read "sent").
          // Its send begins: from here a restart that cuts the pass never sends it again, as it may have gone.
          await closeKept(node.id, c.key, deps.nowMs());
          corrected = await deps.send(c.task, text, title).then((ok) => (ok ? (gated ? 'gated_note' : 'sent') : 'failed'), () => 'failed' as const);
          if (r.check === 'session_changed') earlierSession = true;
          // The check's note counts for the card's gap too: a card rewritten every pass gets one note, not one a pass.
          if ((corrected === 'sent' || corrected === 'gated_note') && cardKey) {
            const within = !!lastCard && now - Date.parse(lastCard) < CARD_CORRECTION_GAP_MS;
            await updateReflectionState(node.id, (s) => {
              (s.cardCorrected ??= {})[cardKey] = new Date(now).toISOString();
              (s.cardCorrection ??= {})[cardKey] = { text: (part?.f ?? f).correction.slice(0, 1500), n: within ? (s.cardCorrection?.[cardKey]?.n ?? 1) + 1 : 1, card: cardWordsKey(c), ...(gated ? { gated: true as const } : {}), ...(within && s.cardCorrection?.[cardKey]?.told ? { told: true as const } : {}) };
            }, now);
          }
          if (corrected === 'sent') {
            await noteSent(node.id, [{ taskId: c.task.id, title: c.task.title, at: new Date(now).toISOString(), text: askedOf(part?.f ?? f), ...cardOf(c) }], now)
              .catch((err) => log.task.warn('reflection: a sent correction is not kept to look at again', { nodeId: node.id, taskId: c.task.id, error: err instanceof Error ? err.message : String(err) }));
          }
        }
      }
    }
    // Its corrections in the card's gap are spent and it still lacks what they asked: the node hears it, once, instead of
    // nobody (2026-12-25 audit: a card corrected twice stayed in Needs you for ten hours, its third finding only recorded).
    if (notSent === 'card_corrected' && lastCard && lastCorrection && lastCorrection.n >= CARD_CORRECTIONS_MAX && !lastCorrection.gated && c.task.id !== node.id) {
      await tellLead(node, nodeName, { taskId: c.task.id, title: c.task.title, at: lastCard, text: lastCorrection.text, ...cardOf(c) }, now);
    }
  }
  // A lesson this pass already kept for this task and kind, said again in other words, is not written
  // twice: his several messages about one thing are one lesson (2026-11-23 audit: one complaint judged
  // 4 times wrote 4 nearly equal lessons). A different lesson of the same kind is kept as usual.
  const lessonText = f.guidance || f.skill?.name || '';
  const lessonPrefix = `lesson:${c.task.id}:${f.kind}:`;
  const twin = lessonText ? [...thisPass].find((k) => k.startsWith(lessonPrefix) && nearlySame(k.slice(lessonPrefix.length), lessonText)) : undefined;
  // The lesson and the skill are checked before they are written, a skill even when its line is listed already.
  const lessonBody = [f.same_as ? '' : f.guidance, f.skill ? [f.skill.name, f.skill.description, f.skill.text].join('\n') : ''].filter(Boolean).join('\n\n');
  // A correction held only for bringing in others leaves its lesson to its own check: the lesson against it
  // ("never ask a colleague to cover") is what this case should teach (review of gate 24).
  const lessonGate = (gated && gated.steps.some((st) => st !== 'involve_others') ? gated : null) ?? (lessonBody && !twin ? await stepCheck(lessonBody) : null);
  // The lesson's own pass by his rule is recorded too (11-27 audit: settledBy was never written).
  if (lessonGate?.settled?.length && lessonGate !== gated) settledBy = [...(settledBy ?? []), ...lessonGate.settled];
  const lessonVerdict = lessonGate ? stepVerdict(lessonGate) : 'pass';
  const rule: DayRule = lessonVerdict === 'held'
    // Kept as a dropped lesson: the backfill rewrites one with his own words to ask first (guidance-merge.ts).
    // (the backfill reads its words from the finding: the record never repeats the held text).
    ? { kind: 'none', text: f.guidance && !f.same_as ? `not added (${STEP_CHECK_HELD}: it would have sessions ${stepWords(lessonGate!.steps)})` : `not added (the step check held it: it would have sessions ${stepWords(lessonGate!.steps)})` }
    // No verdict now: kept as a dropped lesson, so the backfill takes it up (and checks it) later.
    : lessonVerdict === 'failed' && f.guidance && !f.same_as ? { kind: 'none', text: `not added (${STEP_CHECK_FAILED}): ${f.guidance}` }
    : first && lessonOf(first.entry.finding) ? { kind: 'none', text: 'no new rule: the first finding of this complaint has it' }
    : twin
      ? { kind: 'none', text: `not added (same lesson as an earlier finding on this task this pass): ${lessonText}` }
      : lessonVerdict === 'failed' ? { kind: 'none', text: `no rule written now (${STEP_CHECK_FAILED})` }
      : await keepRule(node, nodeName, c, f, guidance, now, deps);
  if (lessonText && lessonVerdict === 'pass') thisPass.add(lessonPrefix + lessonText);
  const entry: DayEntry = {
    at: new Date(now).toISOString(), signal: c.signal, task: { id: c.task.id, title: c.task.title }, ...(c.thread ? { thread: c.thread } : {}),
    finding: f, ...(saidAt ? { saidAt } : {}), corrected, ...(held ? { held } : {}), ...(notSent ? { notSent } : {}), ...(notSent === 'handled_since' && proof.quote ? { handledQuote: proof.quote } : {}), ...(earlierSession ? { earlierSession } : {}),
    ...(gated ? { gated: { steps: [...gated.steps], why: gated.why, by: gated.by } } : {}),
    ...(part ? { partHeld: { steps: [...part.g.steps], why: part.g.why, by: part.g.by } } : {}),
    ...(settledBy ? { settledBy } : {}),
    ...(c.folded?.length ? { together: c.folded.length + 1 } : {}), ...(first ? { repeats: complaintOf(first.entry) } : {}),
    rule, ...(corrected === 'sent' || corrected === 'gated_note' ? { handedTo: { taskId: c.task.id, title: c.task.title } } : {}),
  };
  // His complaint goes to the pain registry too (pains.ts): never for an ask he has not answered.
  if (f.user_quote && c.messages.length && !first?.entry.pain) {
    // Its cause is filed only when it passes the check: otherwise it says that a step was held back.
    const causeOk = !gated && !part && stepVerdict(await stepCheck(f.what_went_wrong)) === 'pass';
    const painOf = causeOk ? f : { ...f, what_went_wrong: '(not filed here: the step check held back the fix it implied, or could not check it)' };
    const pain = await recordPain(node, nodeName, c, painOf, rule, now).catch((err) => {
      log.task.warn('reflection: pain not recorded', { nodeId: node.id, taskId: c.task.id, error: err instanceof Error ? err.message : String(err) });
      return undefined;
    });
    if (pain) entry.pain = pain;
  } else if (first?.entry.pain) entry.pain = 'id' in first.entry.pain ? { ...first.entry.pain, isNew: false } : first.entry.pain;
  await appendDayEntry(node.id, nodeName, localDate(now), entry);
  // Every hold waits for the task's next send, with the others held for it. A held one keeps only the
  // check's note when the check held its instruction; one not checked yet is checked at its send.
  if (held) {
    const text = gated ? gatedPoint(gated.steps) : heldPoint(part?.f ?? f, saidAt);
    await holdCorrection(node, nodeName, c.task.title, { taskId: c.task.id, at: entry.at, date: localDate(now), entryAt: entry.at, text, saidAt, ...(checkFailed ? {} : { checked: true as const }), ...(checkFailed && asked?.length ? { asked } : {}), ...(gated ? { gated: true as const } : cardOf(c)) }, now)
      .catch((err) => log.task.warn('reflection: a held correction was not kept', { nodeId: node.id, taskId: c.task.id, error: err instanceof Error ? err.message : String(err) }));
  }
  return { verdict, entry };
}

/** When the switch was last turned on: a message before it is never judged, a switch off and on again included. */
export function reflectionSince(node: Task, stateSince: string): string {
  const at = node.org_duties?.reflection?.on ? node.org_duties.reflection.at : undefined;
  return at && at > stateSince ? at : stateSince;
}

/**
 * His own messages in the task a correction goes to, oldest first (step-asked.ts): the moment's, its ask's evidence (his
 * words alone, never a thread's title beside them: review of 1fbbf25668), and the task's from EVIDENCE_MS before the
 * moment on, a later word of his taking one back included.
 */
export async function hisMessagesFor(c: Candidate, deps: ReflectDeps): Promise<string[]> {
  const from = new Date(Date.parse(c.to) - EVIDENCE_MS).toISOString();
  const task = await deps.readMessages(c.task.id).catch(() => [] as SpokenMessage[]);
  const all = [...(c.evidence ?? []).filter((m) => m.said !== undefined).map((m) => ({ id: m.id, at: m.at, text: m.said! })), ...c.messages, ...task.filter((m) => m.at >= from)];
  // A card answer is stored in a frame holding the agent's own question (`Answer to "<ask>": <his words>`): his words
  // alone, the shortest reading (review of 8a6465c260: words of the agent's question passed as his).
  const his = (t: string) => { const r = cardAnswerReadings(t); return r.length ? r[r.length - 1]!.words : t; };
  return askedOfMessages(all.sort((a, b) => a.at.localeCompare(b.at)).filter((m, i, list) => list.findIndex((x) => x.id === m.id) === i).map((m) => his(m.text)));
}

/** The kept verdict's correction is decided (sent, or not to be sent): a restart after this never sends it later. */
const closeKept = (nodeId: string, key: string, nowMs: number) => updateReflectionState(nodeId, (s) => {
  const j = s.judgedFindings?.[key];
  if (j?.correction === 'open') j.correction = 'decided';
}, nowMs);

/** One pass for one node. `all` is every task the org reads. */
/**
 * The moments a restart cut after their verdict, in the day's record: a lesson as not added (`not added
 * (restart_cut)`, the backfill takes it up); a correction whose send never began, held for the task's next send
 * (held-corrections.ts checks it then: its step, whether the session took it up since, its age); one whose send
 * began is not sent again, as it may have gone. A day that has the entry already gets none. Answers the lessons kept
 * and the corrections held, and in `done` those whose record is written (or needs none): the rest stay kept for the next
 * pass, so a record that cannot be written loses no lesson (review of the 2026-12-23 change).
 */
async function keepCut<K extends JudgedFinding>(node: Task, nodeName: string, kept: readonly K[], momentAt: (k: K) => string, now: number): Promise<{ lessons: number; held: number; done: K[] }> {
  const done: K[] = [];
  let lessons = 0;
  let held = 0;
  for (const k of kept) {
    const date = localDate(Date.parse(k.at) || now);
    const lesson = !!k.finding.guidance && !k.finding.same_as;
    // Only a correction kept open (this build's mark): an older build's kept finding may have gone, and is not sent.
    const correction = (k.finding.correction ?? '').trim();
    const hold = k.correction === 'open' && !!correction;
    if (!lesson && !hold) { done.push(k); continue; }
    // Its record written already (the cut came after it): nothing again, its hold included.
    const had = (await readDayEntries(node.id, date).catch(() => null)) ?? [];
    const same = (a: string | undefined, b: string) => !!b && normalizeForQuote(a ?? '') === normalizeForQuote(b);
    if (had.some((e) => e.task.id === k.task.id && (e.at === k.at || same(e.finding?.guidance, lesson ? k.finding.guidance : '') || same(e.finding?.correction, correction)))) { done.push(k); continue; }
    const rule: DayRule = lesson ? { kind: 'none', text: `not added (restart_cut): ${k.finding.guidance}` } : { kind: 'none', text: 'no new rule' };
    const entry: DayEntry = { at: k.at, signal: k.signal, task: k.task, finding: k.finding, ...(hold ? { corrected: 'held' as const, held: 'restart_cut' as const } : { corrected: 'off' as const, notSent: 'restart_cut' as const }), rule };
    if (!(await appendDayEntry(node.id, nodeName, date, entry).then(() => true, () => false))) continue;
    done.push(k);
    if (lesson) lessons++;
    if (hold) {
      const saidAt = k.saidAt || momentAt(k);
      await holdCorrection(node, nodeName, k.task.title, { taskId: k.task.id, at: k.at, date, entryAt: k.at, text: heldPoint(k.finding, saidAt), saidAt }, now)
        .then(() => { held++; }, (err) => log.task.warn('reflection: a correction a restart cut was not held', { nodeId: node.id, taskId: k.task.id, error: err instanceof Error ? err.message : String(err) }));
    }
  }
  return { lessons, held, done };
}

export async function reflectForNode(node: Task, nodeName: string, all: readonly Task[], deps: ReflectDeps): Promise<ReflectResult> {
  const now = deps.nowMs();
  // What the guidance lost since the last pass left it is named to the node, once (guidance-lost.ts).
  await tellLostGuidance(node, deps, now, nodeName).catch((err) => log.task.warn('reflection: what the guidance lost was not named', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // A guidance line the user deleted is remembered first, so it is never written again.
  await rememberDeletedGuidance(node.id, now);
  // The step check's rules changed: what it held is judged again by the new ones.
  await resetForGateVersion(node.id, now);
  // A judge call a restart cut off left its claim pending: given back, so the moment is judged (2026-12-14 audit).
  const before = await readReflectionState(node.id, now);
  // The window reaches back from the last pass that read the team, so it stands still while the server does.
  const cut = await cutClaims(node.id, now, MOMENT_MAX_AGE_MS + Math.max(0, now - (before.readTo ? Date.parse(before.readTo) : now)));
  // Pending since before the judging window: a release would judge nothing, so it is kept unverified and said.
  if (cut.old.length) {
    await updateReflectionState(node.id, (s) => { for (const key of cut.old) if (s.seen[key]?.verdict === 'pending') s.seen[key] = { at: s.seen[key].at, verdict: 'unverified' }; }, now);
    log.task.info('reflection: judge calls a restart cut off long ago, past the judging window', { nodeId: node.id, keys: cut.old, judgedAgain: false });
    await appendDayNote(node.id, nodeName, localDate(now), `Cut by a restart long ago: ${cut.old.length} moment${cut.old.length === 1 ? '' : 's'} whose judge call a restart cut off ${MOMENT_MAX_AGE_MS / 3600_000} hours ago or more ${cut.old.length === 1 ? 'is' : 'are'} past the judging window and not judged again.`, now).catch(() => {});
  }
  for (const key of cut.pending) {
    const back = await releaseClaim(node.id, key, now);
    if (!back) await updateReflectionState(node.id, (s) => { if (s.seen[key]?.verdict === 'pending') s.seen[key] = { at: s.seen[key].at, verdict: 'unverified' }; }, now);
    if (!back) await appendDayNote(node.id, nodeName, localDate(now), `Not judged: a restart cut the judge call of ${key} ${JUDGE_TRIES_MAX} times${before.seen[key]?.momentAt ? ` (written ${before.seen[key]!.momentAt!.slice(0, 16).replace('T', ' ')} UTC)` : ''}. Read it in task ${key.split(':')[1] ?? ''}.`, now).catch(() => {});
    log.task.info('reflection: a judge call a restart cut off', { nodeId: node.id, key, judgedAgain: back });
  }
  // Cut after its verdict: whatever it had done stays, nothing is done twice; the record says so (review of the 12-14 diff).
  if (cut.judged.length) {
    const all = cut.judged.flatMap((key) => {
      const f = before.judgedFindings?.[key];
      const momentAt = before.seen[key]?.momentAt;
      return f ? [{ ...f, key, ...(momentAt ? { momentAt } : {}) }] : [];
    });
    // Its lesson goes to the day's record as one not added, so the backfill takes it up and checks it (2026-12-15
    // audit: two lessons of cut passes were lost for good); a correction whose send never began is held for a later
    // send, and one whose send began is not sent again, as it may have gone.
    const { lessons, held, done: kept } = await keepCut(node, nodeName, all, (k) => k.momentAt ?? k.saidAt ?? k.at, now);
    // Settled only once its record is written: until then the next pass keeps it again (its entry is never made twice).
    const open = new Set(all.filter((k) => !kept.includes(k)).map((k) => k.key));
    const settled = cut.judged.filter((k) => !open.has(k));
    await updateReflectionState(node.id, (s) => {
      for (const key of settled) {
        if (s.seen[key]?.verdict === JUDGED) s.seen[key] = { ...s.seen[key]!, verdict: 'unverified' };
        if (s.judgedFindings?.[key]) delete s.judgedFindings[key];
      }
    }, now);
    const mayHaveGone = kept.filter((k) => k.correction === 'decided').length;
    if (settled.length) await appendDayNote(node.id, nodeName, localDate(now), `Cut by a restart: ${settled.length} moment${settled.length === 1 ? ' was' : 's were'} judged but a restart or an error cut ${settled.length === 1 ? 'its' : 'their'} pass before the record${held ? `; ${held} correction${held === 1 ? '' : 's'} whose send never began ${held === 1 ? 'is' : 'are'} held for the task's next send` : ''}${mayHaveGone ? `; ${mayHaveGone} correction${mayHaveGone === 1 ? '' : 's'} decided before the cut (sent, or found not to be sent) ${mayHaveGone === 1 ? 'is' : 'are'} not sent again` : ''}${lessons ? `; ${lessons} lesson${lessons === 1 ? '' : 's'} kept for the backfill (rule "not added (restart_cut)")` : ''}.`, now).catch(() => {});
    log.task.warn('reflection: judged moments a restart cut before their record', { nodeId: node.id, keys: settled, ...(open.size ? { recordNotWritten: [...open] } : {}) });
  }
  // Read and kept in one write: a node seen for the first time keeps the `since` of this pass, never
  // a new "now" at every pass (2026-11-19 on production: a node with no guidance file saved nothing).
  const state = await updateReflectionState(node.id, (s) => { s.callsFrom ??= new Date(now).toISOString(); s.wordsFrom ??= new Date(now - WORDS_FIRST_MS).toISOString(); return structuredClone(s); }, now);
  const callsMax = dailyCallsMax(state.callsFrom, now);
  // The day's calls open by the hour (pacedCalls). His own words and the asks that wait on him each have their own, so
  // neither takes the other's; his words are judged first (2026-12-23, the user's lead, for the user).
  const hisShare = pacedCalls(callsMax - DAILY_ASKS_MAX, now);
  const askMax = pacedCalls(DAILY_ASKS_MAX, now);
  const since = reflectionSince(node, state.since);
  const lines = await readGuidance(node.id);
  const result: ReflectResult = { candidates: 0, judged: 0, skipped: 0, findings: [] };
  // The moments the budget left on an earlier pass are read however old they are by now: none is lost to its age.
  const waiting = new Set(Object.keys(state.leftAt ?? {}).filter((k) => !state.seen[k]));
  const { candidates: picked, quiet, plain } = await collectCandidates(node, all, since, new Set(Object.keys(state.seen)), deps, waiting, state.readTo, state.wordsRead, state.wordsFrom);
  const read = await readPlainWords(node.id, plain, deps.callModel, now);
  if (read.note) await appendDayNote(node.id, nodeName, localDate(now), read.note, now).catch(() => {});
  const found = [...picked, ...read.moments];
  // To the hour: a write of the whole state every pass for this one time is not worth it.
  if (!(now - Date.parse(state.readTo ?? '') < READ_TO_EVERY_MS)) await updateReflectionState(node.id, (s) => { s.readTo = new Date(now).toISOString(); }, now);
  await markSeen(node.id, quiet, 'no_signal', now);
  // His messages share a call only while calls are short: when they would take over half of those open now.
  const short = found.filter((c) => hisWords(c) && c.signal !== 'wrong_language').length > (hisShare - hisCalls(state.day)) / 2;
  const candidates = short ? foldBursts(found) : found;
  result.candidates = candidates.length;
  const hisMax = hisShare + spareAskCalls(state.day, candidates.filter((c) => !hisWords(c)).length, now);
  // The spent budget's leftovers: each waits, unseen, for a later pass.
  const left: Candidate[] = [];
  // Judged for their lesson only: anger or long talks that waited past LEFT_WAIT_MAX_MS (task titles, for the record).
  const late: string[] = [];
  // Anger and long talks: hours later their turn is mostly fixed, so only the lesson is left to take.
  const general = (signal: string) => signal === 'frustration' || signal === 'many_rounds';
  const today = localDate(now);
  const thisPass = new Set<string>();
  // The model failed a short while ago: what is left waits for it, not for the budget.
  let paused = false;
  // Sessions that could not be read this pass: their other moments wait without another try.
  const unreadSessions = new Set<string>();
  let unreadN = 0;
  // Moments an earlier pass left that are judged now.
  const cleared: Candidate[] = [];
  // Older than two days: judged before newer ones of its kind, every other call.
  const aging = (c: Candidate) => Date.parse(c.to) < now - (MOMENT_MAX_AGE_MS - 24 * 3600_000);
  // His own words before the asks that wait on him. In each, newest first (the most worth correcting), every other call
  // the oldest of those aging, judged for its lesson only (2026-12-14 audit: the budget left the oldest anger waiting
  // for days), so newer anger still gets its corrections in a backlog (review of the 12-14 diff).
  const inTurn = (list: Candidate[]): Candidate[] => {
    const newest = [...list].sort((a, b) => b.to.localeCompare(a.to));
    const soon = newest.filter(aging).reverse();
    const rest = newest.filter((c) => !soon.includes(c));
    return Array.from({ length: Math.max(soon.length, rest.length) }, (_, i) => [soon[i], rest[i]]).flat().filter((c): c is Candidate => !!c);
  };
  const ordered = [...inTurn(candidates.filter(hisWords)), ...inTurn(candidates.filter((c) => !hisWords(c)))];
  for (const c of ordered) {
    // The language check calls no model: it spends nothing of the day's budget.
    // Anger or a long talk the budget left waiting past LEFT_WAIT_MAX_MS of awake time is judged for its lesson only:
    // by then the turn is mostly fixed (2026-12-13 audit: 9 of the 10 judged 8 hours or more late were fixed), so no
    // correction goes, but what his words teach is still kept (the Reflection VP, 12-13: the audit asks every day
    // whether his angry words were learned). The other signals (asks, defects) are judged and sent as usual.
    // Awake time only: a night the machine slept fixes nothing.
    // A judge call failed a short while ago: nothing is judged until the pause is over; every moment waits, unseen.
    const { judgeFailedAt: failedAt, day: dayNow } = await readReflectionState(node.id, now);
    // What his words took of the asks' share is no longer the asks'.
    const max = hisWords(c) ? hisMax : Math.min(askMax, Math.max(0, callsMax - hisCalls(dayNow)));
    if (failedAt && now - Date.parse(failedAt) < JUDGE_PAUSE_MS && c.signal !== 'wrong_language') { paused = true; left.push(c); continue; }
    if (hisWords(c) && !c.context && unreadSessions.has(c.sessionId)) { left.push(c); unreadN++; continue; }
    const keys = [...(c.folded ?? []), c.key];
    const waited = keys.map((k) => state.leftAt?.[k]).filter((x): x is string => !!x).sort()[0];
    const lessonOnly = general(c.signal) && (aging(c) || (!!waited && awakeBetween(Date.parse(waited), now) > LEFT_WAIT_MAX_MS));
    const claim = await claimCandidate(node.id, c.key, now, max, { free: c.signal === 'wrong_language', ask: !hisWords(c), momentAt: c.to, ...(c.folded ? { folded: c.folded } : {}) });
    // Left for a later pass, today or any day after: never dropped (the user's lead, 2026-12-23).
    if (claim === 'budget') { left.push(c); continue; }
    if (claim === 'seen') continue;
    result.judged++;
    let out: { verdict: Verdict; entry?: DayEntry; again?: boolean };
    let stepFailed = false;
    try {
      out = await reflectOnCandidate(node, nodeName, c, deps, lines.map((l) => l.text), thisPass, lessonOnly);
    } catch (err) {
      const why = `the step failed: ${err instanceof Error ? err.message : String(err)}`;
      out = { verdict: { verdict: 'unverified', why } };
      const st = await readReflectionState(node.id, now);
      // Judged, and its lesson or correction not on record yet: the kept finding stays for a later pass (keepCut above),
      // which never judges or sends it again. It was dropped here with the error (review of the 2026-12-23 change).
      if (st.judgedFindings?.[c.key]) {
        log.task.warn('reflection: judged, and its record failed: kept for a later pass', { nodeId: node.id, taskId: c.task.id, key: c.key, error: why });
        result.findings.push({ candidate: c, verdict: out.verdict });
        continue;
      }
      // Not judged yet: nothing was sent or written, so it goes back like a call that failed.
      stepFailed = st.seen[c.key]?.verdict === 'pending';
    }
    // A call that got no verdict (failed, a restart cut it) is judged again on a later pass, a few times at most; no
    // other is asked this pass (the pause), so a model that is down costs one try a pass, never one for every moment (review of the 12-14 diff).
    const failed = out.verdict.verdict === 'unverified' && !!out.verdict.callFailed;
    const unread = out.verdict.verdict === 'unverified' && !!out.verdict.unread;
    // One whose judgment was refused (an answer no one can read, a quote in no record) is judged once more on a later pass, and named in the record when that is refused too: never marked done without a word (2026-12-23).
    const refused = out.verdict.verdict === 'unverified' && !!out.verdict.refused;
    const back = failed ? await releaseClaim(node.id, c.key, now, { failed: true, modelDown: reflectionModelDown() })
      : unread ? await releaseClaim(node.id, c.key, now, { unread: true, ask: !hisWords(c) })
      : refused ? await releaseClaim(node.id, c.key, now, { max: REFUSED_TRIES_MAX })
      : stepFailed ? await releaseClaim(node.id, c.key, now) : false;
    // One empty window holds back its own moment only; a read that failed, every other of that session this pass.
    if (out.verdict.verdict === 'unverified' && out.verdict.unread === 'failed') unreadSessions.add(c.sessionId);
    if (unread && back) unreadN++;
    if ((refused || unread || stepFailed) && back) left.push(c);
    const gaveUp = (failed || unread || refused || stepFailed) && !back;
    const whyNot = out.verdict.verdict === 'unverified' ? out.verdict.why.slice(0, 160) : '';
    const what = `${c.messages.length ? 'the user\'s words' : 'the ask'} of ${c.to.slice(0, 16).replace('T', ' ')} UTC in "${c.task.title.slice(0, 80)}" (${c.task.id})`;
    const words = (c.messages.length ? c.messages.map((m) => m.text).join(' / ') : c.ask?.text ?? '').slice(0, 300);
    if (gaveUp && !refused) await appendDayNote(node.id, nodeName, today, `Not judged: ${unread ? `the session could not be read for ${UNREAD_WAIT_MAX_MS / 3600_000} hours, so ${what} were not judged` : `the judge failed ${JUDGE_TRIES_MAX} times on ${what} (${whyNot})`}. Read them there: "${words}".`, now).catch(() => {});
    if (refused && !back) await appendDayNote(node.id, nodeName, today, `Not judged: the judge answered ${REFUSED_TRIES_MAX} times on ${what} and neither answer held (${whyNot}). Read them there: "${words}".`, now).catch(() => {});
    if (waited && !back && !out.again && !gaveUp) cleared.push(c);
    await updateReflectionState(node.id, (s) => {
      // Given back to a later pass, with the messages folded into it.
      if (back || out.again) for (const k of c.folded ?? []) delete s.seen[k];
      if (back) return;
      for (const k of keys) {
        if (out.again) { delete s.seen[k]; continue; }
        s.seen[k] = { at: new Date(now).toISOString(), verdict: out.verdict.verdict };
        if (s.leftAt?.[k]) delete s.leftAt[k];
      }
      if (s.unreadSince?.[c.key]) delete s.unreadSince[c.key];
      if (s.judgeTries?.[c.key] !== undefined) delete s.judgeTries[c.key];
      if (s.judgedFindings?.[c.key]) delete s.judgedFindings[c.key];
    }, now);
    if (lessonOnly && !back) late.push(c.task.title);
    log.task.info('reflection: judged', { nodeId: node.id, taskId: c.task.id, signal: c.signal, verdict: out.verdict.verdict, ...(out.verdict.verdict !== 'bad_decision' ? { why: out.verdict.why.slice(0, 200) } : {}) });
    result.findings.push({ candidate: c, verdict: out.verdict, ...(out.entry ? { entry: out.entry } : {}) });
    if (failed) {
      // Said in the day's record once a day, which the audit and the nightly note read (2026-12-22 audit: nine hours
      // of failed calls were in the log only). Walnut Health says it too (model-health.ts).
      if (!(await dayNoteSaid(node.id, today, 'Judge down').catch(() => true))) {
        await appendDayNote(node.id, nodeName, today, `Judge down: a judge call failed at ${new Date(now).toISOString().slice(11, 16)} UTC (${out.verdict.verdict === 'unverified' ? out.verdict.why.slice(0, 200) : ''}); ${back ? 'the moment waits and is judged again on a later pass' : 'that moment is named under "Not judged"'}.`, now).catch(() => {});
      }
      // The rest wait: the pause just set keeps every later one of this pass from the model.
      if (back) left.push(c);
      paused = true;
    }
  }
  // Said in the day's record, each pass that judged one: which ones, so the audit finds their lessons.
  if (late.length) {
    const names = [...new Set(late)].map((t) => `"${t.slice(0, 80)}"`).join(', ');
    await appendDayNote(node.id, nodeName, today, `Judge wait: ${late.length} anger or long talk${late.length === 1 ? '' : 's'} waited past ${LEFT_WAIT_MAX_MS / 3600_000} awake hours for a judge call, or was over two days old, and ${late.length === 1 ? 'was' : 'were'} judged for the lesson only, no correction sent (${new Date(now).toISOString().slice(11, 16)} UTC): ${names}. Their entries say "judged late".`, now).catch(() => {});
  }
  // Never left unsaid: the day's record says how many wait now and where, kept current each pass, and says when none
  // does any more (2026-12-22: the record said 4 moments waited while 27 did).
  result.skipped = left.length;
  const day = (await readReflectionState(node.id, now)).day;
  const spent = day.calls;
  const said = left.length ? leftNote(left, { his: hisCalls(day), asks: day.asks ?? 0 }, callsMax, { his: hisMax, asks: askMax }, paused, unreadN) : '';
  const named = !left.length && await dayNoteSaid(node.id, today, 'Not judged').catch(() => false);
  if (await recordBudgetLeft(node.id, left.flatMap((c) => [...(c.folded ?? []), c.key]), said, now, cleared.length > 0)) {
    if (left.length) log.task.info('reflection: the day\'s judge budget is spent', { nodeId: node.id, leftForLater: left.length, calls: spent });
    const at = `${new Date(now).toISOString().slice(11, 16)} UTC`;
    await setDayNote(node.id, nodeName, today, 'Judge budget:', said ? `${said} (as of ${at}).` : `Judge budget: 0 moments wait: every one the budget had left is judged${named ? ', or named under "Not judged" here' : ''}${cleared.length ? ` (the last in ${[...new Set(cleared.map((c) => `"${c.task.title.slice(0, 60)}"`))].slice(0, LEFT_TASKS_NAMED).join(', ')})` : ''}, or its ask is no longer open (as of ${at}).`, now)
      .catch((err) => log.task.warn('reflection: what the budget left was not said', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  }
  // What was held for a later send goes now where it may: one message per task.
  // What went earlier is looked at again first: what it finds goes with the held ones below.
  await followUp(node, nodeName, all, deps, now).catch((err) => log.task.warn('reflection: what was sent earlier was not looked at again', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  await sendHeld(node, nodeName, all, thisPass, deps, now).catch((err) => log.task.warn('reflection: held corrections not sent', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // Every pass is counted in the day's JSON: a node with nothing to judge still shows it ran.
  await recordDayPass(node.id, nodeName, today, { candidates: result.candidates, judged: result.judged, skipped: result.skipped }, now)
    .catch((err) => log.task.warn('reflection: the pass was not counted in the day record', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  await settleQueue(node, deps, now).catch((err) => log.task.warn('reflection: the waiting lessons were not checked against the guidance', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // Lessons a full day dropped are taken up again, a few a pass, after this pass's own findings had their places.
  await backfillDropped(node, nodeName, { ...deps, makeRoom: (n) => compactGuidance(node, nodeName, n, deps, now) }, now).catch((err) => log.task.warn('reflection: dropped lessons not taken up', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // What this pass's own merges and compactions left out of the guidance is kept beside it (named tonight, nightly.ts).
  await weighOwnLosses(node, nodeName, deps, now).catch((err) => log.task.warn('reflection: what its own rewrite dropped was not weighed', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // A full guidance is the node's to tidy: told once a day which lessons wait for room.
  await askTidy(node, nodeName, deps, now, true).catch((err) => log.task.warn('reflection: the node was not asked to tidy its guidance', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // What has no place in the guidance stands beside it, and the sessions read the newest of it from now on.
  await writeWaitingFile(node, nodeName, deps, now).catch((err) => log.task.warn('reflection: the waiting lessons were not written', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // A line already in the guidance that the step check holds is named to the node, once each.
  await tellHeldLines(node, nodeName, deps, now).catch((err) => log.task.warn('reflection: held guidance lines not named', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // A line quoting him that the hint leaves out is named to the node, never cut silently.
  await tellQuotedOver(node, deps, now).catch((err) => log.task.warn('reflection: quoted lines past their room not named', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  // Last: every line, new ones included, agrees with the user's standing rules as they are now.
  await alignGuidance(node, nodeName, deps, now).catch((err) => log.task.warn('reflection: guidance not aligned with the user\'s rules', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) }));
  return result;
}

/** `readTo` moves at most this often. */
const READ_TO_EVERY_MS = 3600_000;

/** Tasks named in the note of what the budget left. */
const LEFT_TASKS_NAMED = 6;

/** What waits for a judge call, for the day's record: how many moments, whose words, in which tasks. Pure. */
export function leftNote(left: readonly Candidate[], spent: { his: number; asks: number }, callsMax: number, open: { his: number; asks: number }, paused = false, unread = 0): string {
  const n = (c: Candidate) => 1 + (c.folded?.length ?? 0);
  const total = left.reduce((s, c) => s + n(c), 0);
  const his = left.filter(hisWords).reduce((s, c) => s + n(c), 0);
  const byTask = new Map<string, { title: string; n: number }>();
  for (const c of left) { const t = byTask.get(c.task.id) ?? { title: c.task.title, n: 0 }; t.n += n(c); byTask.set(c.task.id, t); }
  const tasks = [...byTask.entries()].sort((a, b) => b[1].n - a[1].n);
  const named = tasks.slice(0, LEFT_TASKS_NAMED).map(([id, t]) => `${t.n} in "${t.title.slice(0, 60)}" (${id})`).join(', ');
  const hisMax = Math.max(callsMax - DAILY_ASKS_MAX, open.his);
  // A new node's cap eases down a call a day, so what is spent may pass it.
  const used = `${Math.min(spent.his, hisMax)} of today's ${hisMax} judge calls for his own words and ${spent.asks} of ${DAILY_ASKS_MAX} for asks`;
  const why = paused ? `the judge model gave no answer a short while ago (${used} are spent)`
    : spent.his + spent.asks >= callsMax ? `all ${callsMax} judge calls of today are spent` : `${used} are spent${(his && open.his < hisMax) || (total > his && open.asks < DAILY_ASKS_MAX) ? ', more open each hour' : ''}`;
  return `Judge budget: ${total} moment${total === 1 ? ' is' : 's are'} not judged yet (${his} of his own words, ${total - his} ask${total - his === 1 ? '' : 's'} waiting on him): ${named}${tasks.length > LEFT_TASKS_NAMED ? `, and ${tasks.length - LEFT_TASKS_NAMED} more tasks` : ''}. ${why[0]!.toUpperCase()}${why.slice(1)}${unread ? `; the session of ${unread} could not be read` : ''}; ${total === 1 ? 'it waits' : 'they wait'} for the next calls, his own words first, and none is dropped`;
}

/** Lines the reflection wrote that the file no longer has were deleted by someone: they go to `removed`. */
export async function rememberDeletedGuidance(nodeId: string, nowMs: number): Promise<void> {
  // A file that cannot be read now (gone mid-sync, a lock) says nothing about what the user deleted.
  const lines = await readGuidanceStrict(nodeId);
  if (!lines) return;
  await updateReflectionState(nodeId, (s) => {
    for (const k of deletedSince(s.written, lines)) {
      if (!s.removed.includes(k)) s.removed.push(k);
      // The lessons merged into a deleted line went with it: they are not written again either.
      for (const m of s.mergedLessons ?? []) if (m.line === k && !s.removed.includes(m.lesson)) s.removed.push(m.lesson);
      s.mergedLessons = (s.mergedLessons ?? []).filter((m) => m.line !== k);
    }
    s.written = s.written.filter((k) => !s.removed.includes(k));
  }, nowMs);
}

/** What confirmSend reads, so its rules are tested without a server. */
export interface ConfirmLookups {
  getTask: (id: string) => Promise<Task | null>; orgTasks: () => Promise<readonly Task[]>; orgEnabled: () => Promise<boolean>; dutyOn: (t: Task, id: string) => boolean;
  /** The session a send reaches now (session-send-core.ts currentSessionOfTask). */
  currentSession?: (t: Task) => Promise<string>;
}

/**
 * Right before a send: the node's switch and the org on, the task open, still on the session judged,
 * and the node itself (a correction about its own thread answers) or a task of its team.
 */
export async function confirmSendCheck(node: Task, task: Task, sessionId: string, look: ConfirmLookups): Promise<SendCheck> {
  const [n, t] = await Promise.all([look.getTask(node.id).catch(() => null), look.getTask(task.id).catch(() => null)]);
  if (!n || !t) return 'gone';
  if (!look.dutyOn(n, 'reflection')) return 'duty_off';
  if (t.phase === 'COMPLETE') return 'task_done';
  if (!(await look.orgEnabled())) return 'org_off';
  if (t.id !== n.id && !managedTasks(n, await look.orgTasks()).some((x) => x.id === t.id)) return 'not_managed';
  const current = await sessionNowOf(t, look);
  if (!sessionId || !current) return 'no_session';
  return current === sessionId ? 'ok' : 'session_changed';
}

const currentSessionDefault = async (t: Task): Promise<string> =>
  (await import('../../sessions/session-send-core.js')).currentSessionOfTask(t);

/** The real dependencies. */
export function defaultDeps(): ReflectDeps {
  return {
    readTranscript: readTranscriptDefault,
    callModel: callModelDefault(),
    // His standing rules ride the check: a sign-in they tell agents to do themselves is not held (step-gate.ts).
    checkStep: async (text, nodeId, asked) => {
      const { USER_FILE } = await import('../../../constants.js');
      const { getTask } = await import('../../task-manager.js');
      // The node's projects: its own and those it leads besides (a rule about one settles a text that does not name it).
      const node = await getTask(nodeId).catch(() => null);
      const projects = [node?.project, ...(node?.org_leads ?? [])].filter((p): p is string => !!p);
      return gateText(text, callModelDefault(), nodeId, await fsp.readFile(USER_FILE, 'utf-8').catch(() => ''), projects, asked ?? []);
    },
    send: async (task, text, title) => {
      const { performSessionSend } = await import('../../sessions/session-send-core.js');
      const { getTask } = await import('../../task-manager.js');
      // Read again: a task finished since the pass began is never reopened by a correction.
      if ((await getTask(task.id).catch(() => null))?.phase === 'COMPLETE') return false;
      await performSessionSend({ to: task.id, text, title, source: 'org-reflection', expectReply: false });
      return true;
    },
    confirmSend: async (node, task, sessionId) => {
      const [{ getTask }, { dutyOn }, { orgTasks }, { isOrgEnabled }] = await Promise.all([
        import('../../task-manager.js'), import('../duties/node-duties.js'), import('../org-store.js'), import('../org-enabled.js'),
      ]);
      return confirmSendCheck(node, task, sessionId, { getTask: async (id) => (await getTask(id)) ?? null, orgTasks, orgEnabled: isOrgEnabled, dutyOn, currentSession: currentSessionDefault });
    },
    currentSession: currentSessionDefault,
    askNow: async (id) => {
      const { getTask } = await import('../../task-manager.js');
      const t = await getTask(id);
      return t ? t.user_status ?? null : null;
    },
    letterText: async (id) => {
      const { getLetter } = await import('../../human-inbox/store.js');
      const l = await getLetter(id);
      if (!l) return null;
      const actions = (l.actions ?? []).map((a) => `[${a.label}${a.recommended ? ' (recommended)' : ''}]`).join(' ');
      return [`Subject: ${l.subject}`, l.body ?? l.textPreview, actions ? `Buttons: ${actions}` : ''].filter(Boolean).join('\n');
    },
    askedElsewhere: async (id, onStatus) => (await (await import('../../same-ask-tree.js')).askedElsewhere(id, onStatus)).map((a) => ({
      ...(a.since ? { at: a.since } : {}),
      place: a.where === 'letter' ? `letter ${a.letterId}${a.signIn ? ' (the sign-in on this task\'s machine)' : ` of "${a.title.slice(0, 80)}"`}` : `card ${a.threadId} "${(a.threadTitle ?? '').slice(0, 80)}" on the Threads of "${a.title.slice(0, 80)}"`,
      ask: a.ask.replace(/\s+/g, ' ').slice(0, 300),
    })),
    taskOutcome: async (id) => {
      const { getTask } = await import('../../task-manager.js');
      const t = await getTask(id).catch(() => null);
      return t ? { id: t.id, title: t.title, phase: t.phase, summary: t.summary } : null;
    },
    sessionAt: async (t, at) => (await import('../../sessions/session-send-core.js')).sessionOfTaskAt(t.id, at),
    readThreads: async (taskId) => {
      const { readThreads } = await import('../threads-store.js');
      return threadsFromRecords((await readThreads(taskId)).threads);
    },
    readMessages: async (taskId) => {
      const { readUserAsks } = await import('../../sessions/user-asks.js');
      return messagesFromAsks((await readUserAsks(taskId)).asks);
    },
    rulesText: async (node) => {
      const { USER_FILE } = await import('../../../constants.js');
      const { readNodeMemory } = await import('../../artifacts/node-memory.js');
      return rulesTextOf(await fsp.readFile(USER_FILE, 'utf-8').catch(() => ''), (await readNodeMemory(node.id).catch(() => undefined))?.text ?? '');
    },
    userRules: async () => {
      const { USER_FILE } = await import('../../../constants.js');
      return fsp.readFile(USER_FILE, 'utf-8').catch(() => '');
    },
    replyLanguage: async () => {
      const [{ getConfig }, { replyLanguageText }] = await Promise.all([import('../../config-manager.js'), import('../../sessions/output-mode.js')]);
      return replyLanguageText(await getConfig());
    },
    nowMs: () => Date.now(),
  };
}
