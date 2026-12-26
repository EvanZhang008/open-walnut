/**
 * What a turn said on one card for more than one of his Requests. A line speaks for one place on a thread, the one it
 * names (thread-requests-said.ts); the turn's other answers there (CardTag `also`, turn-words.ts) are written here, each a
 * reply of its own under the Request its own line named (2026-12-26: two results for two Requests were joined into one
 * reply, under neither). One small write before the line's own, so they stand whatever that line then comes to (a decision
 * the card asks already writes nothing). The line's own answer goes with them, for the line's write after it reads the
 * others as what he was answered last, and says the same words, which are stored once. A place that is none is told as any line's is, and its words stand under his
 * newest question. They are of the turn's end (`at`), not of the write: a message he sent since is answered by none of
 * them, and a turn read twice files them once.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { closesNow } from '../../lib/card-turn.js';
import { replyPartText } from './reply-part.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import { saidOfLine } from './reply-said.js';
import { waitsForAnswer } from './thread-answer-facts.js';
import { answerMark, FIRST_ROUND, isPointerThread, isTold, requestKey, splitRequestKey, type RequestThread } from './thread-requests.js';
import { Edit, unreadByNode } from './thread-requests-edit.js';
import { fileOne, kindSaid } from './thread-requests-replies.js';
import { keyOf, requestHomes, validateSaid, type RequestHomes, type SaidRefusal } from './thread-requests-said.js';
import { threadIdNow, type OrgThread } from './threads-model.js';
import type { TurnWrite } from './turn-write-mark.js';
import { turnWritingNow } from './turn-wrote.js';
import { keepAsWaited } from './unnamed-answer.js';

/** `at`: the turn's end. `filedAt`: the write's time. `newsOnly`: a done line's words are a result he has not read (card-line-below.ts saidThere). `readTo`: what the turn before this one had read (SaidLine.readTo). */
interface AlsoWrite { at: string; filedAt: string; homes: () => RequestHomes; saidOn: boolean; turn: TurnWrite | null; newsOnly?: boolean; readTo?: string }

/** `t` with the turn's other answers there filed, then the line's own words (`own`), itself when they stand already; and the places refused. Pure. */
export function withAlso(t: OrgThread, also: readonly CardTag[], own: CardTag | null, w: AlsoWrite): { t: OrgThread; refused: SaidRefusal[] } {
  const e = new Edit(t), refused: SaidRefusal[] = [];
  const sid = w.turn?.sid, write = w.turn?.row ?? w.turn?.call;
  for (const c of own ? [...also, own] : also) {
    const text = replyPartText(c.part), line = text ? saidOfLine({ ...c, thread: t.id }) : null;
    if (!text || !line) continue;
    const { done, ...news } = line, said = w.newsOnly ? news : line;
    const { place, refused: no } = validateSaid(e, said, t, w.homes);
    // The line's own place is told where it is named (ownPlaces), or by its own write.
    if (c !== own) refused.push(...no);
    // The same end read again: filed already, wherever his newest question is by now.
    if (e.keys().some((k) => e.head(k)!.replies().some((r) => r.at === w.at && r.text === text))) continue;
    const key = place?.key ?? e.askedBy(w.at), head = key ? e.head(key) : null;
    if (!key || !head) continue;
    const { node } = splitRequestKey(key), { replaces, for: others } = place ?? {};
    const its = new Set([key, ...(others ?? []).map((n) => requestKey(n, node))]);
    const byEnd = (keys: ReadonlySet<string>) => e.msgs.flatMap((m, i) => (m.req !== undefined && keys.has(requestKey(m.req, m.reqNode)) && m.at <= w.at && !unreadByNode(m) ? [i] : []));
    // The reply hangs on his newest message there the turn could have read.
    const to = byEnd(new Set([key])).at(-1);
    fileOne(head, e.round(key, FIRST_ROUND), {
      at: w.at, text, ...kindSaid(said, { kind: 'answer' }, w.at), from: 'answer', now: true,
      ...(sid ? { sid, ...(write ? { write } : {}) } : {}), ...(to !== undefined && to !== head.last() ? { to } : {}),
      ...(place && !replaces ? { named: true as const } : {}), ...(others ? { for: others } : {}), ...(replaces ? { replaces, corrects: true as const } : {}),
    }, w.filedAt, w.saidOn, () => []);
    if (said.kind !== 'answer') continue;
    // His messages these words answer take them, unless an earlier turn answered them.
    const answer = { text, at: w.at, part: true as const, ...(sid ? { sid } : {}) };
    for (const i of byEnd(its)) if (waitsForAnswer(t, e.msgs[i]!) && !e.msgs[i]!.answer?.handedTo) e.setMessage(i, { answer, answerFiled: answerMark(answer) });
  }
  // His other questions there wait on, as after any words filed (unnamed-answer.ts).
  if (e.changed) keepAsWaited(e, t as unknown as RequestThread, w.filedAt, w.readTo);
  return { t: e.t, refused };
}

/**
 * The lines with the place of their own words named, where the turn answered other Requests of the card too and these words
 * name none: his newest question up to the turn's end, as `withAlso` files such words. Left to the card's own rule they
 * were stored nowhere once he wrote again before the end was read: the other answer, stored first, reads as the last one
 * he got. A place the line named and the card does not take goes to `told`. Pure.
 */
export function ownPlaces(threads: readonly OrgThread[], cards: readonly CardTag[], at: string, told: SaidRefusal[]): CardTag[] {
  return cards.map((c) => {
    const t = c.also?.length && !c.merge && replyPartText(c.part) ? threads.find((x) => x.id === c.thread && !isPointerThread(x)) : undefined, line = t && saidOfLine(c);
    if (!t || !line || line.kind === 'ask' || isTold(line)) return c;
    const e = new Edit(t), { place, refused } = validateSaid(e, line, t, () => requestHomes(threads));
    const key = place ? null : e.askedBy(at), req = key ? splitRequestKey(key).req : 0;
    if (!key || keyOf(e, req) !== key) return c;
    told.push(...refused);
    const { replaces: _none, ...rest } = c;
    return { ...rest, continues: [req] };
  });
}

/**
 * Write what the turn's lines hold for other Requests than their own (`cards`' `also`), and their own answer, on `node`'s
 * threads: what was refused goes to `out.said`, each thread written to `out.changed`. A closed thread takes nothing yet, for its line may open
 * it: the caller runs what is answered once the lines are written, when one still closed is told.
 */
export async function writeAlso(node: string, cards: readonly CardTag[], at: string, out: { said: SaidRefusal[]; changed?: string[] }, opts: { newsOnly?: boolean; readTo?: string } = {}): Promise<() => Promise<void>> {
  const closed: CardTag[] = [];
  const write = async (given: readonly CardTag[], last: boolean): Promise<void> => {
    if (!given.length) return;
    const { writeThreadsFor } = await import('./threads-store.js');
    const turn = await turnWritingNow();
    for (const c of given) await writeThreadsFor(node, (cur) => {
      const id = threadIdNow(cur, c.thread), t = cur.threads.find((x) => x.id === id && !isPointerThread(x));
      // A line for a thread that is not here is refused as a whole line already (reply-card.ts cardLines).
      if (!t) return { file: cur, out: undefined };
      if (t.closed && !last) { closed.push(c); return { file: cur, out: undefined }; }
      const { also, ...own } = c;
      const got = withAlso(t, also!, own.state === 'needs' || own.merge || closesNow(own) ? null : own, { at, filedAt: new Date().toISOString(), homes: () => requestHomes(cur.threads), saidOn: replyIsCardNow(), turn, ...opts });
      out.said.push(...got.refused);
      if (got.t === t) return { file: cur, out: undefined };
      out.changed?.push(t.id);
      return { file: { ...cur, threads: cur.threads.map((x) => (x === t ? got.t : x)) }, out: undefined, changed: { kind: 'updated' as const, threadId: t.id } };
    });
  };
  await write(cards.filter((c) => c.also?.length), false);
  return () => write(closed.splice(0), true);
}
