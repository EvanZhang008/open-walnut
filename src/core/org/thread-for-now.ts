/**
 * The thread Walnut opened for his chat message, still unplaced (experiment threads_one_matter,
 * thread-one-matter.ts), is placed by the turn that answers it, and the SERVER makes sure it is
 * (2026-11-30: the rule in the prompt alone did not hold; a live session gave each follow-up's
 * thread its own answered line and never joined). The judgement stays the session's:
 *
 *   A. Filing marks the new thread `forNow` (threads-model.ts hisMessageThread; an optional field an
 *      older version reads and keeps). The mark lives for the turn that made it only: every turn end
 *      that read his message clears it (a cut-off one too, with no judge; one that ends while a
 *      helper still runs too: 2026-12-09, production, a session with background helpers ended every
 *      turn so, its apart lines were never stored and the same thread was held turn after turn), and
 *      so does a message of his he files into that thread by name (he chose it: that places it).
 *   B. At the Stop check, an unplaced thread of this turn on a node with other threads it could
 *      belong to (joinCandidates) must be placed one of two ways: the join (its merge line), or its
 *      own line saying why it is another subject (apart="<why>", 10+ characters, not the form's own
 *      words or filler). A plain line, or none, holds the turn once with the two lines to choose
 *      from (reply-card-stop.ts calls forNowAtStop; its nudge count says which it named). With
 *      threads_layers on there are three: an ask that serves an open thread's work (merge), a separate
 *      question of it (its line's under="th-...", or thread_update branch_of: thread-under.ts),
 *      another matter (apart); a thread waiting on his decision may take the branch, never the join.
 *   C. What is still unplaced at the turn end (no Stop check ran: an old hook, one that timed out;
 *      or the hold was not answered): off the reply path, the thread check's judge reads it against
 *      the candidates within a deadline. Its verdict is written only if the thread is still unplaced
 *      and as the judge read it (signature): a clear `same` never joins it, it is a proposal (the node
 *      is told on its next message which open thread Walnut read it as, with the merge line and the
 *      apart line that answer it: thread-for-now-propose.ts; his message stays its own card until the
 *      node says, and if it never does), all `different` keeps it apart with the reason, anything else
 *      leaves it its own thread. With threads_layers on the judge has a fourth
 *      word, BRANCH (another question of a candidate's matter): never a merge and never apart, so the
 *      thread is left for Walnut's own grouping (thread-layers-auto.ts reads it once its mark goes).
 *   D. The candidate threads are one function (joinCandidates), so a thread Walnut closed as settled
 *      can join them later.
 *   E. With threads_chat_first on (thread-chat-first.ts), a thread marked `chatOnly` is held at no Stop
 *      check and read by no judge: the turn's lines alone open it, join it to the one thread they write,
 *      or leave his message as chat and remove the thread.
 *
 * A thread placed apart keeps its reason (`apart`), and no duplicate check flags it with the threads
 * it was placed apart from (keptApartPair, thread-audit-rules.ts repeatCandidates). No model call
 * runs inside a store lock: reads, then one locked write each, checked again inside it.
 */
import { log } from '../../logging/index.js';
import { keptApartPair, oneMatterNow, waitsOnHisDecision } from './thread-one-matter.js';
import { chatFirstNow } from './thread-agent-files-switch.js';
export { forNowMark, keptApartPair } from './thread-one-matter.js';
import { AUDIT_JUDGE_SYSTEM, judgeInput, pairKey, readJudgement, type RepeatCandidate } from './thread-audit-rules.js';
import { branchCandidates, underNow } from './thread-under.js';
import { cardReadNow } from './card-read-now.js';
import { auditRead, newMarker } from './thread-audit-call.js';
import { proposalOf, proposeJoin, settleProposals } from './thread-for-now-propose.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { ReplyTurn } from './thread-question.js';
import type { OrgThread, ThreadApart, ThreadsFile } from './threads-model.js';
import { opensForLine, settledByWalnut } from './thread-closed-by.js';

/** The shortest reason a line may give for keeping his message's thread apart. */
export const APART_MIN = 10;
/** Candidate threads named in a hold, and read by the turn end's judge. */
export const CANDIDATES_SHOWN = 4;
export const JUDGE_CANDIDATES = 8;
/** How long the turn end's judge may take (WALNUT_FOR_NOW_JUDGE_MS in tests). */
export const FOR_NOW_JUDGE_MS = 6_000;
/** The reason kept on a thread the check left apart when the judge gave none: a record nodes read (thread_get), never drawn on his card. */
const APART_BY_CHECK = 'Read as another subject by the thread check';
const judgeMs = (): number => { const n = Number(process.env.WALNUT_FOR_NOW_JUDGE_MS); return Number.isFinite(n) && n > 0 ? n : FOR_NOW_JUDGE_MS; };

/**
 * D: the threads `t` could belong to, newest first: open on this node, not `t`, not one waiting on
 * his decision. The one place the list is made: a thread Walnut closed as settled joins it here,
 * within the day of its close (thread-closed-by.ts opensForLine: the judge offers no card from
 * Archived), or at any age when the line names it (`named`: his follow-up a session joins to it,
 * thread-followup-joins.ts; his message on it opens it at any age). Pure.
 */
export function joinCandidates(threads: readonly OrgThread[], t: Pick<OrgThread, 'id'>, now: number = Date.now(), named = false): OrgThread[] {
  return threads
    .filter((x) => x.id !== t.id && (!x.closed || (named ? settledByWalnut(x) : opensForLine(x, now))) && !x.movedTo && !x.mergedInto && !waitsOnHisDecision(x) && !x.foldedUnder)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/**
 * The open thread `t` may be proposed to join (the judge's SAME on `intoId`): `t` is still its own card
 * and no decision of his, and `intoId` is still one of its candidates (open, not waiting on his
 * decision) and not a thread it was kept apart from. Pure but for the clock.
 */
export function proposable(file: Pick<ThreadsFile, 'threads'>, t: OrgThread, intoId: string): OrgThread | undefined {
  if (t.closed || t.mergedInto || t.movedTo || t.apart || t.branchOf || waitsOnHisDecision(t)) return undefined;
  const into = joinCandidates(file.threads, t).find((c) => c.id === intoId);
  return into && !keptApartPair(t, into) ? into : undefined;
}

/**
 * Another read of Walnut's that a thread of his is an open thread's subject (the status side
 * question's FOR_USER_THREAD_MERGE: sessions/status-thread-title.ts settleHeldTitles) is what the
 * judge's SAME is: a proposal to the session, never a merge (2026-12-16, a walk with a real session:
 * that answer merged three new questions of his into one open thread, one after the check had kept
 * the pair apart). Each pair rides the session's next message once: only while still proposable (its
 * own card, no apart of anyone's, the target open and not waiting on his decision), not while this
 * turn's mark is on (the turn end's judge reads it and proposes itself), and not when proposed
 * already. Answers the threads told. Never throws.
 */
export async function proposeRead(taskId: string, sessionId: string, pairs: ReadonlyArray<{ from: string; into: string }>, why: string, source: string): Promise<string[]> {
  try {
    const file = await (await import('./threads-store.js')).readThreads(taskId);
    const told: string[] = [];
    for (const p of pairs) {
      const t = file.threads.find((x) => x.id === p.from);
      const into = t && !t.forNow && !proposalOf(taskId, t.id) ? proposable(file, t, p.into) : undefined;
      const ok = into ? await proposeJoin(taskId, sessionId, t!, into, why) : false;
      log.task.info('one matter: placed', { taskId, provisional: p.from, by: 'walnut', source, how: into ? (ok ? 'proposed' : 'not_told') : 'refused', kept: p.from, ...(into ? { proposed: into.id } : {}) });
      if (ok) told.push(p.from);
    }
    return told;
  } catch (err) {
    log.task.warn('one matter: a read of Walnut\'s was not proposed', { taskId, source, error: err instanceof Error ? err.message : String(err) });
    return [];
  }
}

/** A mark set inside this turn (`after`: the last turn's end, unknown after a restart). Pure. */
const markedInTurn = (t: Pick<OrgThread, 'forNow'>, after?: string): boolean => !!t.forNow && (!after || t.forNow > after);
/** A thread holding a message of his from this session. Pure. */
const hisIn = (t: Pick<OrgThread, 'messages'>, sid: string): boolean => t.messages.some((m) => m.sid === sid);

/** The unplaced threads Walnut opened for his messages in this turn of session `sid` (the mark set inside its bounds). Pure. */
export function forNowOfTurn(threads: readonly OrgThread[], sid: string, after?: string): OrgThread[] {
  return threads.filter((t) => markedInTurn(t, after) && !t.closed && !t.movedTo && !t.mergedInto && !t.apart && !t.branchOf && hisIn(t, sid));
}

/** Words that say only that it is another subject, never which: a reason made of these alone is no reason. */
const FILLER = new Set(['a', 'an', 'another', 'other', 'different', 'separate', 'new', 'own', 'its', 'it', 'is', 'not', 'the', 'same', 'this', 'that', 'one', 'subject', 'topic', 'matter', 'thing', 'question', 'thread', 'unrelated', 'related', 'to', 'of', 'and', 'why']);
/**
 * A line's reason for keeping its thread apart: 10+ characters that say something, never the form's
 * placeholder (apart="<why>") nor only filler ("another subject"). Null otherwise. Pure.
 */
export function apartOf(c: Pick<CardTag, 'apart'> | undefined): string | null {
  const why = c?.apart?.trim() ?? '';
  if (why.length < APART_MIN || /[<>]/.test(why)) return null;
  const words = why.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.some((w) => !FILLER.has(w)) ? why : null;
}

/** One provisional thread the reply did not place, and the threads it could join (`under`: or go under, threads_layers): the Stop check words the hold (reply-card-stop.ts). */
export interface ForNowHold { thread: OrgThread; candidates: OrgThread[]; under?: true }

/**
 * B: the unplaced threads of this turn the reply's lines do not place, each with its candidates, for
 * one hold. Placed, by any line of the turn's messages: a merge line for it, or its own line with a reason (apartOf), or (threads_layers)
 * its line's under="..." (one the store refuses is named by the Stop check itself). No candidate on
 * the node: nothing is asked. With threads_layers on the candidates are those it could join and those
 * it could go under (a thread waiting on his decision is one), newest first. The Stop check holds each
 * once (it skips one it already named), then the turn end's judge decides it (settleForNow). Empty
 * with the switch off. Pure but for the switches.
 */
export function forNowAtStop(file: Pick<ThreadsFile, 'threads'>, cards: readonly CardTag[], sid: string, after?: string): ForNowHold[] {
  if (!oneMatterNow()) return [];
  const layers = underNow();
  const out: ForNowHold[] = [];
  // threads_chat_first: no thread his chat opened is held for. A chat-only one is the node's to open or
  // leave as chat; one a write made a card (thread-chat-only-write.ts) is the node's already (thread-chat-first.ts).
  if (chatFirstNow()) return [];
  for (const t of forNowOfTurn(file.threads, sid, after)) {
    const join = joinCandidates(file.threads, t);
    const candidates = layers ? [...new Map([...join, ...branchCandidates(file.threads, t)].map((x) => [x.id, x] as const)).values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : join;
    if (!candidates.length) continue;
    // Any line of the turn that places it (the Stop check hands every message's: reply-card-stop.ts turnLinesSoFar).
    if (cards.some((c) => c.thread === t.id && (c.merge || (layers && c.under) || apartOf(c)))) continue;
    out.push({ thread: t, candidates: candidates.slice(0, CANDIDATES_SHOWN), ...(layers ? { under: true as const } : {}) });
  }
  return out;
}

/**
 * The judge's word on one provisional thread: a clear `same` (one candidate, nothing unsure), every
 * candidate `different`, (threads_layers) `branch` (another question of a candidate's matter, none
 * read the same and none unsure), or neither.
 */
type JoinVerdict = { kind: 'same'; into: OrgThread; reason: string } | { kind: 'branch'; of: OrgThread; reason: string } | { kind: 'different'; reason: string } | { kind: 'unsure' | 'no_answer' | 'failed' };

/** The thread check's judge on the turn end (C), its own seam (thread-audit-call.ts `join`), within its deadline. */
async function judgeJoin(taskId: string, t: OrgThread, candidates: readonly OrgThread[]): Promise<JoinVerdict> {
  const pairs: RepeatCandidate[] = candidates.map((c) => ({ key: pairKey(c.id, t.id), a: { thread: c, taskId }, b: { thread: t, taskId }, why: 'meaning', score: 0 }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), judgeMs()); timer.unref?.(); });
  // threads_layers: the judge may also read another question of a candidate's matter (BRANCH).
  const branch = underNow();
  const read = await Promise.race([auditRead('join', { system: AUDIT_JUDGE_SYSTEM, input: judgeInput(pairs, newMarker(), { branch }), taskId, maxTokens: 1024 }), late]).finally(() => timer && clearTimeout(timer));
  const answer = read?.text ? readJudgement(read.text, pairs.length, { branch }) : null;
  if (!answer || answer.every((v) => !v)) return { kind: 'no_answer' };
  const same = answer.flatMap((v, i) => (v?.verdict === 'same' ? [{ into: candidates[i]!, reason: v.reason }] : []));
  if (same.length === 1 && !answer.some((v) => v?.verdict === 'unsure')) return { kind: 'same', ...same[0]! };
  const under = answer.flatMap((v, i) => (v?.verdict === 'branch' ? [{ of: candidates[i]!, reason: v.reason }] : []));
  if (under.length && !same.length && !answer.some((v) => v?.verdict === 'unsure')) return { kind: 'branch', ...under[0]! };
  if (answer.every((v) => v?.verdict === 'different')) return { kind: 'different', reason: answer.find((v) => v?.reason)?.reason ?? '' };
  return { kind: 'unsure' };
}

/** What the judge read of a thread: a verdict is written only while the thread still reads so. Pure. */
export const readSignature = (t: Pick<OrgThread, 'updatedAt' | 'state' | 'messages'>): string => `${t.updatedAt}|${t.state}|${t.messages.map((m) => m.id).join(',')}`;

/**
 * `reply`, `replies`: the turn's words, its messages oldest first and the reply last (a Stop check's
 * hold is answered in a message after the one it held: 2026-12-09, production). `turn`: the turn the
 * end read (fenced: his lines still queued named), so a thread of his it never read is left for the
 * turn that does. `held`: the lines the turn's Stop check held, which the end's write took and wrote
 * (reply-card.ts applyReplyCards), read as the turn's oldest: words the end holds may lack them.
 */
export interface ForNowTurn { taskId: string; sessionId: string; reply: string | undefined; replies?: readonly string[]; stopRan: boolean; after?: string; turn: ReplyTurn; judge: boolean; held?: readonly CardTag[] }

/**
 * The line placing `id` apart, the newest of the turn's lines for it that gives a reason: a later
 * plain line never takes back a reason the turn gave. A newer line that joins it or puts it under
 * another (one the store refused, since it is still marked) ends the walk: an older reason never
 * wins over the session's newer word. Pure.
 */
export const apartIn = (lines: readonly CardTag[], id: string): string | null => {
  for (let i = lines.length - 1; i >= 0; i--) {
    const c = lines[i]!;
    if (c.thread !== id) continue;
    if (c.merge || c.under) return null;
    const why = apartOf(c);
    if (why) return why;
  }
  return null;
};

/**
 * The judges still out (C), by task and thread: the end that started one owns its thread until the
 * verdict is written or dropped, so a later end neither clears it nor judges it again (review
 * 2026-12-09: a second end cleared it as stale and the verdict was lost, or two ends judged it).
 * `apart`: a reason a later end of the session gave meanwhile, written in the verdict's place. One
 * older than its deadline and JUDGE_HOLD_SLACK_MS counts as gone, so a write that hung keeps no mark.
 */
const judging = new Map<string, { since: number; apart?: ThreadApart }>();
const JUDGE_HOLD_SLACK_MS = 30_000;
const judgeKey = (taskId: string, id: string): string => `${taskId}\n${id}`;
const judgeOut = (taskId: string, id: string): boolean => { const j = judging.get(judgeKey(taskId, id)); return !!j && Date.now() - j.since < judgeMs() + JUDGE_HOLD_SLACK_MS; };
/** The thread goes to the judge, which owns it from now on. */
const owned = (taskId: string, j: Judged): Judged => { judging.set(judgeKey(taskId, j.t.id), { since: Date.now() }); return j; };

/** Why an end leaves a marked thread as it is (tests/core/org/for-now-settle-guard.test.ts lists each, with what takes the mark off later). */
type KeptHow = 'unread' | 'judging';
/** The end keeps `id`'s mark: `unread` writes its row; `judging` writes none (the judge's row is the thread's one) and hands it the session's reason, if this end gave one. */
function keepMark(input: ForNowTurn, id: string, how: KeptHow, handed?: ThreadApart): void {
  if (how === 'unread') { log.task.info('one matter: placed', { taskId: input.taskId, provisional: id, stopRan: input.stopRan, by: 'none', how, kept: id }); return; }
  const j = judging.get(judgeKey(input.taskId, id));
  if (j && handed) j.apart = handed;
}

/** No message of his there was read by the turn that ended: each one is still in the session's queue, or came after the end. The next turn's to place. Pure. */
export function unreadByTurn(t: Pick<OrgThread, 'messages'>, turn: Pick<ReplyTurn, 'sid' | 'upTo' | 'queued' | 'queuedAll'>): boolean {
  const his = t.messages.filter((m) => m.sid === turn.sid);
  return his.length > 0 && his.every((m) => !!turn.queuedAll || m.at > turn.upTo || !!turn.queued?.includes(m.id));
}

/**
 * At every turn end, after the reply's lines are written (reply-card.ts turnEndedWith: a follow-up
 * or withheld end while a helper still runs too, and a cut-off or failed one with `judge` false;
 * tests/core/org/for-now-settle-guard.test.ts lists every way an end skips it): each unplaced
 * thread of this session is settled, and each decision is one log row `one matter: placed` (the
 * thread, who placed it, how, the thread kept). The session joined it (its merge line), or kept it
 * apart saying why (`apart`, with the threads it was kept from), in any message of the turn: placed,
 * whatever else this end reads of the mark. A thread an earlier end's judge still reads is that
 * end's: kept as it is, a reason given now handed to that judge. A mark from an earlier turn, or of
 * a turn that was cut off, goes with no judge. One whose messages
 * this end never read (still queued, or filed after it) keeps its mark for the turn that reads them.
 * Any other with threads it could belong to keeps its mark while the thread check's judge reads it,
 * outside every lock and within a deadline (joinJudged). Never throws; with the switch off, only the
 * marks left from when it was on go.
 */
export async function settleForNow(input: ForNowTurn): Promise<void> {
  try {
    const [store, { turnLinesNow }, { readCardTurn, turnReplyTexts }, { replyIsCardNow }] = await Promise.all([import('./threads-store.js'), import('./reply-card-decision.js'), import('../../lib/card-turn.js'), import('./reply-is-card-switch.js')]);
    const file = await store.readThreads(input.taskId);
    // Switched off with marks still on: they go, so the line under his message is drawn again (web hidden-card-lines-model.ts filedRow).
    if (!oneMatterNow()) {
      const left = file.threads.filter((t) => t.forNow).map((t) => t.id);
      if (left.length) await writeMarks(input.taskId, left, new Map());
      return;
    }
    // Every message of the turn, oldest first: the reply a Stop check held, then its answer. Each message's
    // lines name their threads as they are now (a merged id names the thread it is under), message by
    // message: one list over the whole turn would keep only the last line per thread and lose an earlier reason.
    // Read as the turn end's write reads them (reply-card.ts applyReplyCards: with threads_reply_is_card a line counts
    // wherever it stands, by pairs), and the Stop check's lines that write took (`held`) first: never fewer lines than
    // the store wrote (2026-12-17 QA: a line with words after it was written, read here by the tail rule as none, and his follow-up was kept as chat).
    const reads = [...(input.held?.length ? [{ cards: [...input.held] }] : []), ...readCardTurn(turnReplyTexts(input, true), cardReadNow(replyIsCardNow()))];
    const now = turnLinesNow(file, reads).flatMap((r) => r.cards);
    const row = (provisional: string, more: Record<string, unknown>) => log.task.info('one matter: placed', { taskId: input.taskId, provisional, stopRan: input.stopRan, ...more });
    // The node's apart on a thread Walnut placed under a parent once its mark had gone takes that placement off too,
    // and its apart on a thread Walnut proposed joining another is recorded; a line that places a proposed thread answers it.
    await apartOverWalnut(input.taskId, file, now, `task:${input.taskId}`);
    await settleProposals(input.taskId, now, file.threads, (c) => !!(c.merge || c.under || apartOf(c)));
    // The session's own joins and branches are logged by the store's write that makes them (threads-store.ts mergeThread, patchThread).
    const marked = file.threads.filter((t) => t.forNow && (hisIn(t, input.sessionId) || !t.messages.some((m) => m.sid)));
    if (!marked.length) return;
    const at = new Date().toISOString();
    const clear: string[] = [];
    const apart = new Map<string, ThreadApart>();
    const judged: Judged[] = [];
    // threads_chat_first: the chat-only threads, settled by the turn's lines alone after the marks below are written (thread-chat-first.ts).
    const chatFirst = chatFirstNow();
    const chatTurn: OrgThread[] = [];
    // One branch per line, each taking the mark off with its row, handing the thread to the judge, or keeping the mark (keepMark).
    for (const t of marked) {
      const candidates = joinCandidates(file.threads, t).slice(0, JUDGE_CANDIDATES);
      const why = apartIn(now, t.id);
      const placedHere = !t.closed && !t.movedTo && !t.mergedInto;
      const apartFor = (reason: string): ThreadApart => ({ reason: reason.slice(0, 300), at, by: `task:${input.taskId}`, from: candidates.map((c) => c.id) });
      // A judge an earlier end started is still out: that end owns the thread until its verdict is written or dropped.
      if (judgeOut(input.taskId, t.id)) keepMark(input, t.id, 'judging', why ? apartFor(why) : undefined);
      else if (!placedHere) { clear.push(t.id); row(t.id, { by: 'none', how: 'stale', kept: t.id }); }
      // The session's own word places it, whatever else this end reads of the mark (an earlier turn's, a message still counted as queued).
      else if (why) { clear.push(t.id); apart.set(t.id, apartFor(why)); row(t.id, { by: 'session', how: 'apart', kept: t.id }); }
      else if (chatFirst && t.chatOnly) chatTurn.push(t);
      else if (!markedInTurn(t, input.after)) { clear.push(t.id); row(t.id, { by: 'none', how: 'stale', kept: t.id }); }
      else if (unreadByTurn(t, input.turn)) keepMark(input, t.id, 'unread');
      // threads_chat_first: no judge; a thread a write of the node's made a card (thread-chat-only-write.ts), or one filed before the switch, is a card: its mark goes.
      else if (chatFirst) { clear.push(t.id); row(t.id, { by: 'none', how: 'card', kept: t.id }); }
      else if (!candidates.length) { clear.push(t.id); row(t.id, { by: 'none', how: 'no_candidates', kept: t.id }); }
      else if (!input.judge) { clear.push(t.id); row(t.id, { by: 'none', how: 'interrupted', kept: t.id }); }
      else judged.push(owned(input.taskId, { t, candidates, sig: readSignature(t) }));
    }
    try {
      if (clear.length) await writeMarks(input.taskId, clear, apart);
      // Its placement reads the turn's lines with the merges the store already made in them (thread-chat-first.ts placementLines).
      if (chatTurn.length) await (await import('./thread-chat-first.js')).settleChatFirst(input, file.threads, reads, chatTurn, (ids) => writeMarks(input.taskId, ids, new Map()));
    } finally {
      // The judge's reads go on beside the next writes: the card queue never waits for a model.
      if (judged.length) void joinJudged(input, judged);
    }
  } catch (err) {
    log.task.warn('one matter: threads Walnut opened for his messages were not settled', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * One locked write: the marks of `ids` go, and a reason to keep one apart stays on it. `when`: only a
 * thread that still reads so (else its mark alone goes). Answers the ids written as asked. The node's
 * word on a thread outranks Walnut's own placing (experiment threads_layers_auto): one kept apart
 * loses a parent Walnut gave it, in the same write (which records the no: thread-layers.ts hisNo),
 * and one whose mark went with no reason is read for a parent only now (thread-layers-auto.ts
 * noteTurnPlaced), after the turn that answered it. `read`: called with the store as the write found
 * it, inside the lock, before anything changes.
 */
async function writeMarks(taskId: string, ids: readonly string[], apart: ReadonlyMap<string, ThreadApart>, when?: (t: OrgThread) => boolean, read?: (cur: ThreadsFile) => void): Promise<string[]> {
  const store = await import('./threads-store.js');
  const { withBranch, branchViaOf, walnutPlacementsUndone, WALNUT_UNDONE_LOG } = await import('./thread-layers.js');
  const placed: string[] = [];
  const undone: Array<ReturnType<typeof walnutPlacementsUndone>[number] & { by: string }> = [];
  const written = await store.writeThreadsFor(taskId, (cur) => {
    // What the write found, before it changes anything, for a caller deciding inside the lock (the SAME proposal).
    read?.(cur);
    const asked: string[] = [];
    const wrote: string[] = [];
    const threads = cur.threads.map((t) => {
      if (!ids.includes(t.id) || (!t.forNow && !apart.has(t.id))) return t;
      // threads_chat_first's mark goes with it: a placed thread is a card (thread-chat-first.ts).
      const { forNow: _f, chatOnly: _c, ...rest } = t;
      if (!apart.has(t.id) || (when && !when(t))) {
        if (t.forNow) wrote.push(t.id);
        return rest;
      }
      wrote.push(t.id);
      asked.push(t.id);
      return { ...rest, apart: apart.get(t.id)! };
    });
    let file: ThreadsFile = { ...cur, threads };
    for (const id of asked) {
      const t = file.threads.find((x) => x.id === id);
      if (t?.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut') file = withBranch(file, id, null, { by: apart.get(id)!.by, at: apart.get(id)!.at });
    }
    undone.push(...walnutPlacementsUndone(cur.threads, file.threads).map((u) => ({ ...u, by: apart.get(u.threadId)?.by ?? 'agent' })));
    placed.push(...wrote.filter((id) => !asked.includes(id)));
    // The pages hear it (org-threads:changed): a thread placed leaves Pending triage at once, not at their next read (2026-12-01).
    const changed = wrote.length === 1 ? { kind: 'updated' as const, threadId: wrote[0]! } : wrote.length ? { kind: 'swept' as const } : undefined;
    return { file, out: asked, ...(changed ? { changed } : {}) };
  });
  for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, why: 'kept apart by the node' });
  if (placed.length) void import('./thread-layers-auto.js').then((m) => m.noteTurnPlaced(taskId, placed)).catch(() => {});
  return written;
}

/** An open thread Walnut placed under a parent by its own read (`via` walnut), its mark gone. Pure. */
const walnutPlacedUnmarked = (t: OrgThread | undefined, branchViaOf: (via: unknown, by?: unknown) => string | undefined): t is OrgThread =>
  !!t && !t.forNow && !t.closed && !t.mergedInto && !t.movedTo && !!t.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut';
/** An open thread of its own, its mark gone, no reason kept yet, that Walnut proposed joining an open thread (thread-for-now-propose.ts): that thread. */
const proposedUnmarked = (taskId: string, t: OrgThread | undefined): string | undefined =>
  t && !t.forNow && !t.closed && !t.mergedInto && !t.movedTo && !t.apart && !t.branchOf ? proposalOf(taskId, t.id) : undefined;

/**
 * The node's word wins over Walnut's placing at any turn, not only the one his message was filed in:
 * a line of this turn keeping a thread apart (apartIn: its newest line for it gives a reason, no
 * under= or merge= after it) that Walnut put under a parent after the turn that answered it (the
 * BRANCH verdict, Walnut's file or group read) takes that placement off and keeps the reason, with
 * the no recorded, as writeMarks does for a thread still marked (2026-12-15: the node's later apart
 * left Walnut's placement standing). The same line on a thread Walnut proposed joining another (the
 * judge's SAME) keeps its reason, from that thread: the node's answer to the proposal. One locked
 * write, checked again inside it. Never throws.
 */
async function apartOverWalnut(taskId: string, file: ThreadsFile, lines: readonly CardTag[], by: `task:${string}`): Promise<void> {
  try {
    const { withBranch, branchViaOf, walnutPlacementsUndone, WALNUT_UNDONE_LOG } = await import('./thread-layers.js');
    const why = new Map(file.threads.filter((t) => walnutPlacedUnmarked(t, branchViaOf) || proposedUnmarked(taskId, t)).flatMap((t) => { const w = apartIn(lines, t.id); return w ? [[t.id, w] as const] : []; }));
    if (!why.size) return;
    const store = await import('./threads-store.js');
    const at = new Date().toISOString();
    const undone: ReturnType<typeof walnutPlacementsUndone> = [];
    await store.writeThreadsFor(taskId, (cur) => {
      let next: ThreadsFile = cur;
      const wrote: string[] = [];
      for (const [id, reason] of why) {
        const t = next.threads.find((x) => x.id === id);
        const into = proposedUnmarked(taskId, t);
        if (into) {
          next = { ...next, threads: next.threads.map((x) => (x.id === id ? { ...x, apart: { reason: reason.slice(0, 300), at, by, from: [into] } } : x)) };
          wrote.push(id);
          continue;
        }
        if (!walnutPlacedUnmarked(t, branchViaOf)) continue;
        const parent = t.branchOf!.id;
        next = withBranch(next, id, null, { by, at });
        next = { ...next, threads: next.threads.map((x) => (x.id === id ? { ...x, apart: { reason: reason.slice(0, 300), at, by, from: [parent] } } : x)) };
        wrote.push(id);
      }
      undone.push(...walnutPlacementsUndone(cur.threads, next.threads));
      const changed = wrote.length === 1 ? { kind: 'updated' as const, threadId: wrote[0]! } : wrote.length ? { kind: 'swept' as const } : undefined;
      return { file: next, out: null, ...(changed ? { changed } : {}) };
    });
    for (const u of undone) log.task.info(WALNUT_UNDONE_LOG, { taskId, ...u, by, why: 'kept apart by the node' });
  } catch (err) {
    log.task.warn('one matter: the node\'s apart was not read over Walnut\'s placement', { taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

interface Judged { t: OrgThread; candidates: OrgThread[]; sig: string }

/**
 * C: each judged thread is proposed to the node on a clear `same` (never merged: how "proposed"),
 * stays apart on `different`, stays its own otherwise, each written only while the thread is still
 * unplaced and reads as the judge read it (else the verdict is dropped: how "changed"); its mark goes
 * in that same write. One log row each.
 * Never throws.
 */
async function joinJudged(input: ForNowTurn, judged: readonly Judged[]): Promise<void> {
  try { await judgeEach(input, judged); } finally { for (const { t } of judged) judging.delete(judgeKey(input.taskId, t.id)); }
}

async function judgeEach(input: ForNowTurn, judged: readonly Judged[]): Promise<void> {
  for (const { t, candidates, sig } of judged) {
    const base = { taskId: input.taskId, provisional: t.id, by: 'walnut' };
    const asRead = (x: OrgThread | undefined) => !!x?.forNow && readSignature(x) === sig;
    const key = judgeKey(input.taskId, t.id);
    try {
      const v = await judgeJoin(input.taskId, t, candidates).catch(() => ({ kind: 'failed' as const }));
      // A reason a later end of the session gave while the judge read it: the session's word, written in the verdict's place.
      const handed = judging.get(key)?.apart;
      // BRANCH is never a merge, with threads_followup_joins on too: Walnut's read is no word of the node's
      // (thread-followup-joins.ts; 2026-12-15, a BRANCH join put his question into an unrelated thread before the node's apart).
      if (handed) {
        const wrote = await writeMarks(input.taskId, [t.id], new Map([[t.id, handed]]), (x) => !!x.forNow);
        log.task.info('one matter: placed', { ...base, by: 'session', verdict: v.kind, how: wrote.length ? 'apart' : 'changed', kept: t.id });
      } else if (v.kind === 'same') {
        // A clear SAME is Walnut's read, never the node's word: no merge (2026-12-16, a wrong SAME put his new
        // question into another open thread). The mark goes and the node is told what Walnut read, with the two
        // lines that answer it; his message stays its own card meanwhile. Checked inside the write: still as the
        // judge read it, and still a join the node could make (never a thread waiting on his decision, never one
        // kept apart from it).
        const found: { seen?: OrgThread; into?: OrgThread } = {};
        await writeMarks(input.taskId, [t.id], new Map(), undefined, (cur) => {
          found.seen = cur.threads.find((x) => x.id === t.id);
          found.into = found.seen && asRead(found.seen) ? proposable(cur, found.seen, v.into.id) : undefined;
        });
        const { seen, into } = found;
        const told = seen && into ? await proposeJoin(input.taskId, input.sessionId, seen, into, v.reason) : false;
        log.task.info('one matter: placed', { ...base, verdict: v.kind, how: into ? (told ? 'proposed' : 'not_told') : asRead(seen) ? 'refused' : 'changed', kept: t.id, ...(into ? { proposed: into.id } : {}) });
      } else if (v.kind === 'branch') {
        // Another question of that thread's matter: never merged, never kept apart; its mark goes, and Walnut's own grouping reads it (thread-layers-auto.ts noteTurnPlaced).
        await writeMarks(input.taskId, [t.id], new Map());
        log.task.info('one matter: placed', { ...base, verdict: 'branch', how: 'own', kept: t.id, of: v.of.id });
      } else if (v.kind === 'different') {
        const reason = { reason: (v.reason || APART_BY_CHECK).slice(0, 300), at: new Date().toISOString(), by: 'agent' as const, from: candidates.map((c) => c.id) };
        const wrote = await writeMarks(input.taskId, [t.id], new Map([[t.id, reason]]), asRead);
        log.task.info('one matter: placed', { ...base, verdict: 'different', how: wrote.length ? 'apart' : 'changed', kept: t.id });
      } else {
        await writeMarks(input.taskId, [t.id], new Map());
        log.task.info('one matter: placed', { ...base, verdict: v.kind, how: 'own', kept: t.id });
      }
    } catch (err) {
      // Its mark never outlives this end: left on, every later Stop check would read it as that turn's.
      const cleared = await writeMarks(input.taskId, [t.id], new Map()).then(() => true, () => false);
      log.task.warn('one matter: a thread Walnut opened for his message was not judged', { ...base, cleared, error: err instanceof Error ? err.message : String(err) });
    } finally {
      // Its verdict written or dropped: the next end may settle it again.
      judging.delete(key);
    }
  }
}
