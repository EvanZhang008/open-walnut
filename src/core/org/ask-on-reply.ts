/**
 * The question a turn's report asks stands on the reply of that same turn (2026-12-25; the user, 2026-12-24: "it is one
 * message plus decision ... normally you need not split it"). The turn's end files the reply on its card, then the status
 * answer asks and its question was placed beside it with an explanation of its own: he read the same twice, with two keys.
 *
 * So the card asks it itself, as when the node's thread_update asks with no words of its own: the question and its choices
 * go on the reply, one message on every surface, and the report stops asking it (thread-report-ask.ts askNowOnThread).
 * The same turn and the same card decide, never the words: the one reply the node wrote there since the turn began, not
 * read, that answers one message of his at most. A reply that answers more says other things too, and of two replies
 * nothing says which one asks: then the question is placed beside them, as before. The report's own explanation is kept
 * under the question, handled, when the reply does not hold it word for word.
 */
import type { StatusReport } from '../user-status.js';
import { log } from '../../logging/index.js';
import { reportAskOf, taskAskWords } from './thread-report-ask.js';
import { byOp } from './ask-beside-reply.js';
import { mintAskId } from '../ask-decision.js';
import { hadByAnother, needsThreadOf } from './card-decision.js';
import type { AskScope } from './ask-threads.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';
import { Edit } from './thread-requests-edit.js';
import { fileCarried } from './thread-requests-replies.js';
import { actedOn, FIRST_ROUND, isTold, type ThreadReply } from './thread-requests.js';
import { sameWords } from './thread-keep-one.js';
import { standsIn } from './thread-text-stands.js';
import { answerTo } from './thread-said.js';

/** One turn: the end of the turn before it, and its own end. */
export interface AskingTurn { since: string; endedMs: number }

/** Two clocks of one end. */
const END_SLACK_MS = 1_000;

/**
 * The reply on `t` the question of `turn` stands on, or undefined. A call writes while its turn runs; a line's reply is
 * filed at its turn's end, a moment after the end on record, so one of the turn before may be later than `since`: it is
 * told by this turn's own end. Pure.
 */
export function replyAskedOn(t: OrgThread, turn: AskingTurn): string | undefined {
  const e = new Edit(t), ofTurn = (r: ThreadReply): boolean => (byOp(r) ? r.at > turn.since : Date.parse(r.at) >= turn.endedMs - END_SLACK_MS);
  const said = e.keys().flatMap((k) => e.head(k)?.replies() ?? []).filter((r) => r.kind !== 'ask' && ofTurn(r) && !isTold(r) && !actedOn(r));
  if (said.length !== 1) return undefined;
  const one = said[0]!;
  return t.messages.filter((m) => m.answer && m.answer.at > turn.since && sameWords(answerTo(m)!.text, one.text)).length > 1 ? undefined : one.text;
}

/** `file` with `more`, what the report said about the question `askId` on `id`, kept under it as handled. Pure. */
export function withExplanation(file: ThreadsFile, id: string, askId: string, more: string, at: string): ThreadsFile {
  const t = file.threads.find((x) => x.id === id);
  if (!t) return file;
  const e = new Edit(t);
  for (const key of e.keys()) {
    const head = e.head(key)!, ask = head.replies().find((r) => r.kind === 'ask' && r.askId === askId && !r.acted);
    if (!ask) continue;
    // Only words he has whole: a longer explanation says what the reply does not (2026-12-26).
    if (head.replies().some((r) => standsIn(more, r.text))) return file;
    fileCarried(head, e.round(key, FIRST_ROUND), { at, filedAt: at, kind: 'update', from: 'answer', text: more, placed: true, acted: { at, how: 'done', in: ask.at } });
    return { ...file, threads: file.threads.map((x) => (x === t ? e.t : x)) };
  }
  return file;
}

/**
 * Put the question `report` asks on the reply its `turn` wrote, when there is one: answers the thread, null when it is to be
 * placed as before. The session (`sid`) is told once where its question stands and how to take it back. `lines`: the threads the same answer writes a line for, which keep it. Never throws.
 */
export async function askOnTurnReply(x: { taskId: string; sid: string; report: StatusReport; turn: AskingTurn | undefined; scope: AskScope | undefined; lines?: ReadonlyArray<{ id: string }> }): Promise<string | null> {
  const { taskId, report, turn } = x;
  const ask = reportAskOf(report), own = report.ask_own;
  if (!turn || !ask || !own) return null;
  try {
    const store = await import('./threads-store.js');
    const file = await store.readThreads(taskId);
    // A card that asks it already, or holds its place since an earlier turn, keeps it.
    if (needsThreadOf(file.threads, taskAskWords(ask)) || file.threads.some((t) => t.reportAsk?.id === ask.id)) return null;
    const id = store.askThreadsPlaced(taskId, file, ask, new Date().toISOString(), report.ask_thread, x.scope).threads.find((t) => t.reportAsk?.id === ask.id)?.id;
    const t = file.threads.find((y) => y.id === id);
    // He answered there while the report was being made: placed as before, where his words are read as the answer.
    if (!t || x.lines?.some((l) => l.id === t.id) || !replyAskedOn(t, turn)) return null;
    // The report keeps the id of a question it asked before in these words: one another card had is that card's, unless the session named it.
    const minted = mintAskId();
    let decision = ask.id;
    await store.patchThread(taskId, t.id, {
      state: 'needs', ask: ask.ask, user_kind: own.kind, user_kind_why: own.why,
      ...(report.ask_options?.length ? { options: report.ask_options.map((o) => ({ label: o.label, ...(o.detail ? { detail: o.detail } : {}), ...(o.recommended ? { recommended: true } : {}) })) } : {}),
    }, `task:${taskId}`, undefined, { author: true, openOnly: true, reportOf: turn.endedMs, reader: x.sid,
      decision: (cur) => { decision = !report.ask_said && hadByAnother(cur.threads, ask.id, t.id) ? minted : ask.id; return decision; } });
    const more = report.ask_more?.trim();
    if (more) {
      await store.writeThreadsFor(taskId, (cur) => {
        const next = withExplanation(cur, t.id, decision, more, new Date().toISOString());
        return { file: next, out: undefined, ...(next === cur ? {} : { changed: { kind: 'swept' as const } }) };
      });
    }
    const told = await import('./reply-card-told.js');
    await told.tellRefusals({ taskId, sessionId: x.sid, refusals: [told.refusal.asksOn(t.id, decision, ask.ask)], turnEnd: new Date(turn.endedMs).toISOString(), via: 'status answer' });
    log.session.info('status question: the ask stands on the reply of its turn', { taskId, threadId: t.id, askId: decision });
    return t.id;
  } catch (err) {
    log.session.info('status question: the ask is placed beside the reply of its turn', { taskId, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
