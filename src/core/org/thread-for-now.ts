/**
 * A thread his chat message opened "for now" (experiment threads_one_matter, thread-one-matter.ts)
 * is placed by the reply that answers it, and the SERVER makes sure it is (2026-11-30: the rule in
 * the prompt alone did not hold; a live session gave each follow-up's thread its own answered line
 * and never joined). The judgement stays the session's:
 *
 *   A. Filing marks the new thread `forNow` (threads-model.ts fileMessage; an optional field an older
 *      version reads and keeps). The mark goes once the thread is placed.
 *   B. At the Stop check, a provisional thread of this turn on a node with other threads it could
 *      belong to (joinCandidates) must be placed one of two ways: the join (its merge line), or its
 *      own line saying why it is another subject (apart="...", 10+ characters). A plain line, or
 *      none, holds the turn with the two lines to choose from (reply-card-stop.ts calls forNowAtStop).
 *   C. What is still unplaced (no Stop check ran: an old hook, one that timed out; or the hold was
 *      not answered): at the turn end, off the reply
 *      path, the thread check's judge reads it against the candidates within a deadline, and a clear
 *      `same` joins it (the node is told on its next message, with the thread_split that undoes it);
 *      anything else leaves it its own thread.
 *   D. The candidate threads are one function (joinCandidates), so a thread Walnut closed as settled
 *      can join them later.
 *
 * A thread placed apart keeps its reason (`apart`), and no duplicate check flags it with the threads
 * it was placed apart from (keptApartPair, thread-audit-rules.ts repeatCandidates). Nothing here runs inside a store lock:
 * reads, then one locked write each.
 */
import { log } from '../../logging/index.js';
import { oneMatterNow, waitsOnHisDecision } from './thread-one-matter.js';
export { forNowMark, keptApartPair } from './thread-one-matter.js';
import { AUDIT_JUDGE_SYSTEM, judgeInput, pairKey, readJudgement, type RepeatCandidate } from './thread-audit-rules.js';
import { auditRead, newMarker } from './thread-audit-call.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { ReplyTurn } from './thread-question.js';
import type { OrgThread, ThreadApart, ThreadsFile } from './threads-model.js';

/** The shortest reason a line may give for keeping his message's thread apart. */
export const APART_MIN = 10;
/** Candidate threads named in a hold, and read by the turn end's judge. */
export const CANDIDATES_SHOWN = 4;
export const JUDGE_CANDIDATES = 8;
/** How long the turn end's judge may take (WALNUT_FOR_NOW_JUDGE_MS in tests). */
export const FOR_NOW_JUDGE_MS = 6_000;
const judgeMs = (): number => { const n = Number(process.env.WALNUT_FOR_NOW_JUDGE_MS); return Number.isFinite(n) && n > 0 ? n : FOR_NOW_JUDGE_MS; };

/**
 * D: the threads `t` could belong to, newest first: open on this node, not `t`, not one waiting on
 * his decision. The one place the list is made: a thread Walnut closed as settled joins it here.
 * Pure.
 */
export function joinCandidates(threads: readonly OrgThread[], t: Pick<OrgThread, 'id'>): OrgThread[] {
  return threads
    .filter((x) => x.id !== t.id && !x.closed && !x.movedTo && !x.mergedInto && !waitsOnHisDecision(x))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** The provisional threads his messages of this turn opened (`after`: the last turn's end; `sid`: the session). Pure. */
export function forNowOfTurn(threads: readonly OrgThread[], sid: string, after?: string): OrgThread[] {
  return threads.filter((t) => !!t.forNow && !t.closed && !t.movedTo && !t.apart
    && t.messages.some((m) => m.sid === sid && (!after || m.at > after)));
}

/** A line's reason for keeping its thread apart, when long enough. Pure. */
export const apartOf = (c: Pick<CardTag, 'apart'> | undefined): string | null => (c?.apart && c.apart.trim().length >= APART_MIN ? c.apart.trim() : null);

/** One provisional thread the reply did not place, and the threads it could join: the Stop check words the hold (reply-card-stop.ts). */
export interface ForNowHold { thread: OrgThread; candidates: OrgThread[] }

/** The provisional threads a Stop check already held a turn for: one hold each, then the turn end's judge decides. */
const heldOnce = new Set<string>();
const HELD_ONCE_MAX = 500;

/**
 * B: the provisional threads of this turn the reply's lines do not place, each with its candidates,
 * all in one hold. Placed: a merge line for it, or its own line with apart="..." (10+ characters).
 * No candidate on the node: nothing is asked. A thread held once is never held again: the turn
 * end's judge decides it (settleForNow). Empty with the switch off.
 */
export function forNowAtStop(file: Pick<ThreadsFile, 'threads'>, cards: readonly CardTag[], sid: string, after?: string): ForNowHold[] {
  if (!oneMatterNow()) return [];
  const out: ForNowHold[] = [];
  for (const t of forNowOfTurn(file.threads, sid, after)) {
    const candidates = joinCandidates(file.threads, t);
    if (!candidates.length || heldOnce.has(`${sid}:${t.id}`)) continue;
    const line = cards.find((c) => c.thread === t.id);
    if (line?.merge || apartOf(line)) continue;
    out.push({ thread: t, candidates: candidates.slice(0, CANDIDATES_SHOWN) });
  }
  for (const h of out) heldOnce.add(`${sid}:${h.thread.id}`);
  while (heldOnce.size > HELD_ONCE_MAX) heldOnce.delete(heldOnce.values().next().value as string);
  return out;
}

/** Tests only. */
export function resetForNowForTests(): void { heldOnce.clear(); }

/** The judge's word on one provisional thread: a clear `same` (one candidate, nothing unsure), every candidate `different`, or neither. */
type JoinVerdict = { kind: 'same'; into: OrgThread; reason: string } | { kind: 'different'; reason: string } | { kind: 'unsure' | 'no_answer' | 'failed' };

/** The thread check's judge on the turn end (C), its own seam (thread-audit-call.ts `join`), within its deadline. */
async function judgeJoin(taskId: string, t: OrgThread, candidates: readonly OrgThread[]): Promise<JoinVerdict> {
  const pairs: RepeatCandidate[] = candidates.map((c) => ({ key: pairKey(c.id, t.id), a: { thread: c, taskId }, b: { thread: t, taskId }, why: 'meaning', score: 0 }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => { timer = setTimeout(() => r(null), judgeMs()); timer.unref?.(); });
  const read = await Promise.race([auditRead('join', { system: AUDIT_JUDGE_SYSTEM, input: judgeInput(pairs, newMarker()), taskId, maxTokens: 1024 }), late]).finally(() => timer && clearTimeout(timer));
  const answer = read?.text ? readJudgement(read.text, pairs.length) : null;
  if (!answer || answer.every((v) => !v)) return { kind: 'no_answer' };
  const same = answer.flatMap((v, i) => (v?.verdict === 'same' ? [{ into: candidates[i]!, reason: v.reason }] : []));
  if (same.length === 1 && !answer.some((v) => v?.verdict === 'unsure')) return { kind: 'same', ...same[0]! };
  if (answer.every((v) => v?.verdict === 'different')) return { kind: 'different', reason: answer.find((v) => v?.reason)?.reason ?? '' };
  return { kind: 'unsure' };
}

/** His messages of this turn that a thread opened for now, wherever it is now (a merged record keeps its mark). Pure. */
function marksOfTurn(threads: readonly OrgThread[], sid: string, after?: string): OrgThread[] {
  return threads.filter((t) => !!t.forNow && t.messages.some((m) => m.sid === sid && (!after || m.at > after)));
}

/**
 * At the turn end, after the reply's lines are written (reply-card.ts turnEndedWith): each
 * provisional thread of this turn is settled, and each decision is one log row (who placed it, how,
 * the kept thread). The session joined it (a merged record), or kept it apart saying why (its line's
 * apart="...", kept as `apart` with the threads it was kept from): placed. Any other with threads
 * it could belong to: the thread check's judge reads it, outside every lock and within a deadline;
 * a clear `same` joins it (never onto a thread waiting on his decision: mergeThreads joinRefusal),
 * `different` keeps it apart with the judge's reason, anything else (unsure, a failure, no answer
 * in time) leaves it its own. The mark goes from each. Never throws; with the switch off, nothing.
 */
export async function settleForNow(input: { taskId: string; sessionId: string; reply: string | undefined; stopRan: boolean; after?: string; turn: ReplyTurn }): Promise<void> {
  if (!oneMatterNow()) return;
  try {
    const [store, { readCardTags }] = await Promise.all([import('./threads-store.js'), import('../../lib/card-tag.js')]);
    const cards = readCardTags(input.reply).cards;
    const file = await store.readThreads(input.taskId);
    const marked = marksOfTurn(file.threads, input.sessionId, input.after);
    if (!marked.length) return;
    const at = new Date().toISOString();
    const apart = new Map<string, ThreadApart>();
    const judged: Array<{ t: OrgThread; candidates: OrgThread[] }> = [];
    for (const t of marked) {
      const base = { taskId: input.taskId, provisional: t.id, stopRan: input.stopRan };
      if (t.mergedInto || t.closed || t.movedTo) {
        log.task.info('one matter: placed', { ...base, by: 'session', how: t.mergedInto ? 'joined' : 'closed', kept: t.mergedInto?.id ?? null });
        continue;
      }
      const candidates = joinCandidates(file.threads, t).slice(0, JUDGE_CANDIDATES);
      const why = apartOf(cards.find((c) => c.thread === t.id));
      if (why) {
        apart.set(t.id, { reason: why.slice(0, 300), at, by: `task:${input.taskId}`, from: candidates.map((c) => c.id) });
        log.task.info('one matter: placed', { ...base, by: 'session', how: 'apart', kept: t.id });
      } else if (candidates.length) judged.push({ t, candidates });
      else log.task.info('one matter: placed', { ...base, by: 'none', how: 'no_candidates', kept: t.id });
    }
    await writeMarks(input.taskId, marked.map((t) => t.id), apart);
    // The judge's reads go on beside the next writes: the card queue never waits for a model.
    if (judged.length) void joinJudged(input, judged);
  } catch (err) {
    log.task.warn('one matter: threads his messages opened were not settled', { taskId: input.taskId, error: err instanceof Error ? err.message : String(err) });
  }
}

/** One locked write: the marks of `ids` go, and a reason to keep one apart stays on it. */
async function writeMarks(taskId: string, ids: readonly string[], apart: ReadonlyMap<string, ThreadApart>): Promise<void> {
  const store = await import('./threads-store.js');
  await store.writeThreadsFor(taskId, (cur) => ({
    file: { ...cur, threads: cur.threads.map((t) => {
      if (!ids.includes(t.id) || (!t.forNow && !apart.has(t.id))) return t;
      const { forNow: _f, ...rest } = t;
      return apart.has(t.id) ? { ...rest, apart: apart.get(t.id)! } : rest;
    }) },
    out: undefined,
  }));
}

/** C: each judged thread joins on a clear `same`, stays apart on `different`, stays its own otherwise; one log row each. Never throws. */
async function joinJudged(input: { taskId: string; sessionId: string; turn: ReplyTurn }, judged: ReadonlyArray<{ t: OrgThread; candidates: OrgThread[] }>): Promise<void> {
  const store = await import('./threads-store.js');
  for (const { t, candidates } of judged) {
    const base = { taskId: input.taskId, provisional: t.id, by: 'walnut' };
    try {
      const v = await judgeJoin(input.taskId, t, candidates).catch(() => ({ kind: 'failed' as const }));
      if (v.kind === 'same') {
        try {
          await store.mergeThread(input.taskId, t.id, v.into.id, 'agent', { replyTurn: input.turn });
        } catch (err) {
          log.task.info('one matter: placed', { ...base, verdict: 'same', how: 'refused', kept: t.id, error: err instanceof Error ? err.message : String(err) });
          continue;
        }
        const { rideLine } = await import('../sessions/status-riding.js');
        const m = t.messages[0];
        rideLine(input.sessionId, `thread-for-now:${t.id}`, `Walnut put his message in ${t.id} under ${v.into.id} ${JSON.stringify(v.into.title)}, the thread of its subject (${v.reason || 'one subject'}). If it is another subject, thread_split {"id":"${v.into.id}","message":"${m?.id ?? 'tm-...'}"} takes it back out.`);
        log.task.info('one matter: placed', { ...base, verdict: 'same', how: 'joined', kept: v.into.id });
      } else if (v.kind === 'different') {
        await writeMarks(input.taskId, [t.id], new Map([[t.id, { reason: (v.reason || 'Read as another subject by Walnut\'s check').slice(0, 300), at: new Date().toISOString(), by: 'agent' as const, from: candidates.map((c) => c.id) }]]));
        log.task.info('one matter: placed', { ...base, verdict: 'different', how: 'apart', kept: t.id });
      } else log.task.info('one matter: placed', { ...base, verdict: v.kind, how: 'own', kept: t.id });
    } catch (err) {
      log.task.warn('one matter: a thread his message opened was not judged', { ...base, error: err instanceof Error ? err.message : String(err) });
    }
  }
}
