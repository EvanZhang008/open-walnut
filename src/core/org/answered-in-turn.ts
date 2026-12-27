/**
 * A decision he answered while the turn that asked it still ran (2026-12-27: his pick, then the turn's end stored the
 * decision's explanation a second time, joined with what the turn said after it: on his card twice, and the later words were
 * no message of their own, so the newest chat card called itself old).
 *
 * Such a decision is stored before its turn ends (reply-held-decision.ts, or the session's own op), and its words stand on that
 * message with his answer. So the turn's end writes what else the turn said on that card and never those words again:
 *  - every writer of the end reads the lines through here (reply-card.ts writeCards): the state line's summary, his
 *    question's answer (reply-part-answers.ts) and the words kept last (thread-requests-also.ts);
 *  - it is known by what is stored, no memory of the held reply, so a restart in between changes nothing: his act on that very
 *    question, given since the session's turn before this one ended, on a message that holds the line's words. Words that stand
 *    nowhere else are never left out;
 *  - the same words again, whole, on a later line of the turn are that message too: the line says where the card stands, no more;
 *  - where the turn said nothing else there, the words answer what he asked before them and nothing he wrote since (`answers`);
 *    what the turn said outside its lines can (reply-part-answers.ts outsideAnswer);
 *  - another question the turn asks there has the words written for it, or none (needsPatch), never those of the one he answered;
 *  - a thread that asks him that very question again keeps the line whole.
 * Pure but for turnAnswered, which reads the threads as they are now.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow, sameAskAs } from './reply-card-decision.js';
import { answeredByHim, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadMessage, ThreadsFile } from './threads-model.js';
import { norm, standsIn } from './thread-text-stands.js';
import { joined, ownPieces, turnPieces, type TurnLine, type TurnPiece } from './turn-words.js';

export interface AnsweredInTurn {
  /** The turn's decision lines, each with the turn's other words on its thread; itself where nothing of it stands with his answer. Read once the turn's decisions are written: one asked again keeps its words. */
  decisions: (cards: readonly CardTag[]) => CardTag[];
  /** The same for every other line, and for a decision line that asks something else than he answered, before any of them is written. */
  others: (cards: readonly CardTag[]) => CardTag[];
  /** The lines whose words answer his messages: a line with no words left is the decision whose words it said again. */
  answering: (cards: readonly CardTag[]) => CardTag[];
  /** The turn's lines without the ones whose words stand with his answer. */
  lines: readonly TurnLine[];
  /** Whether the turn's words on `t` can answer his message `m` there. */
  answers: (t: Pick<OrgThread, 'id'>, m: Pick<ThreadMessage, 'at'>) => boolean;
}

/** What a thread's lines are written with: the decisions he answered there (`held`), the turn's other words (`rest`), and since when he had answered, where it said none. */
interface OnThread { held: readonly CardTag[]; rest: readonly TurnPiece[]; since?: string }

/** The turn's `lines` (`cards`: the ones to write) read against `file`, the threads as they are. `since`: when the session's turn before it ended; unknown, nothing is left out. */
export function answeredInTurn(file: ThreadsFile, cards: readonly CardTag[], lines: readonly TurnLine[], since: string | undefined, endedAt?: string): AnsweredInTurn {
  const threads = new Map<string, OnThread>(), gone = new Set<CardTag>();
  const asks = (p: { c: CardTag }): boolean => p.c.state === 'needs';
  const pieces = since && lines.some(asks) ? turnPieces(file, lines, cards) : [];
  for (const id of new Set(pieces.filter(asks).map((p) => p.to))) {
    const t = file.threads.find((x) => x.id === id);
    if (!t) continue;
    const his = requestsOf(t as unknown as RequestThread).flatMap((v) => v.replies).filter((r) => r.kind === 'ask' && answeredByHim(r) && r.acted!.at > since!);
    const holder = (p: TurnPiece): ThreadReply | undefined => (asks(p) && !(t.state === 'needs' && sameAskAs(t, p.c)) ? his.find((r) => sameAskAs(r, p.c) && standsIn(p.text, r.text)) : undefined);
    const on = ownPieces(pieces.filter((p) => p.to === id), t, endedAt), held = on.filter(holder);
    if (!held.length) continue;
    // Said again, whole and word for word, on another line of the turn: that is the message he has.
    const stands = (p: TurnPiece): boolean => held.includes(p) || (!asks(p) && held.some((h) => norm(h.text) === norm(p.text)));
    const rest = on.filter((p) => !stands(p));
    threads.set(id, { held: held.map((p) => p.c), rest, ...(rest.length ? {} : { since: held.map((p) => holder(p)!.acted!.at).sort()[0]! }) });
    if (rest.length) for (const p of on) if (stands(p)) gone.add(p.c);
  }
  /** A decision line that asks what he answered, whose words are left out only once it is known not to be asked again. */
  const again = (c: CardTag): boolean => asks({ c }) && !!threads.get(c.thread)?.held.some((h) => sameAskAs(h, c));
  const line = (c: CardTag): CardTag => {
    const its = c.merge || !c.state || (closesNow(c) && c.close !== 'files') ? undefined : threads.get(c.thread);
    if (!its || (!its.rest.length && again(c))) return c;
    const { turnTotal: _whole, part: _part, ...kept } = c;
    return { ...kept, ...(its.rest.length ? joined(its.rest) : {}) };
  };
  return {
    decisions: (list) => list.map((c) => (asks({ c }) ? line(c) : c)),
    others: (list) => list.map((c) => (again(c) ? c : line(c))),
    answering: (list) => list.map((c) => { const its = threads.get(c.thread); return its && !its.rest.length && !asks({ c }) && !c.merge && !closesNow(c) ? { ...its.held.at(-1)!, thread: c.thread } : c; }),
    lines: gone.size ? lines.filter((l) => !gone.has(l.c)) : lines,
    answers: (t, m) => !(m.at >= (threads.get(t.id)?.since ?? '\uffff')),
  };
}

/** answeredInTurn on `node`'s threads as they are now. `prevEndedAt`: when the session's turn before it ended; not known (a first turn), since the first decision this one stored early (`early`: reply-card-held.ts). */
export async function turnAnswered(node: string, cards: readonly CardTag[], turn: { lines: readonly TurnLine[]; prevEndedAt?: string; early: ReadonlyMap<string, string>; endedAt?: string }): Promise<AnsweredInTurn> {
  const { readThreads } = await import('./threads-store.js');
  return answeredInTurn(await readThreads(node), cards, turn.lines, turn.prevEndedAt ?? [...turn.early.values()].sort()[0], turn.endedAt);
}
