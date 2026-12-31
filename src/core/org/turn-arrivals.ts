/**
 * Words written before his message came answer nothing it asks. A turn works for minutes, and a message he sends meanwhile
 * reaches it between two of its messages; at the turn's end it reads as one of the turn's, so what the agent had said before it
 * stood under it as its answer. Which message of the turn is the first that can have read him is told by record, never by
 * wording: the place the CLI took his line at in the turn's order (reply-turn-reached.ts), else, for an engine that tells none,
 * the times the turn's messages began at. With no record of the turn all of it counts as after him, as before. Pure.
 */
import { closesNow, namesRequest } from '../../lib/card-turn.js';
import type { CardTag } from '../../lib/card-tag.js';
import type { TurnWindow } from '../session-hooks/turn-window.js';
import { replyPartText } from './reply-part.js';
import { reachedTurn } from './reply-turn-reached.js';
import { Edit } from './thread-requests-edit.js';
import { standsWith } from './thread-requests-also.js';
import { splitRequestKey } from './thread-requests.js';
import { threadIdNow, type OrgThread, type ThreadMessage, type ThreadsFile } from './threads-model.js';

/** How many of the turn's messages were written before his message `m` reached it. */
export type Arrived = (m: Pick<ThreadMessage, 'at' | 'key' | 'delivery'>) => number;

/** `window`: the turn's order; `messages`: how many messages its end is read with. An order of another number of messages is not this turn's. */
export function arrivedIn(window: TurnWindow | undefined, messages: number): Arrived {
  if (!window || window.messages.length !== messages) return () => 0;
  return (m) => {
    const to = reachedTurn(window, m), at = Date.parse(m.at);
    if (to === 'start') return 0;
    return window.messages.filter((x) => (typeof to === 'object' ? x.seq < to.seq : x.at !== undefined && x.at < at)).length;
  };
}

/** The Requests words `t` had this turn are for where they name none, `t` as they found it: the newest he had asked by then, and those asked together with it. None: he had asked nothing. Pure. */
function askedThen(then: OrgThread, end: string, readTo?: string): number[] {
  const key = new Edit(then).askedBy(end);
  return key ? [...standsWith(then, key, new Set(), readTo), splitRequestKey(key).req] : [];
}

/**
 * The turn's lines (`reads`, `of`: the message each is read from), each whose words another of his messages came after, with a later line of the card that read
 * that one, held to what he had written by then (`asked`), with the Request that is where it names none. The two are different answers, in one Request or in
 * two: the older one stood under his new message, and nobody looked at that again. A close and a merge stay as they are. Pure.
 */
export function heldToTheirTime<R extends { cards: CardTag[] }>(file: ThreadsFile, reads: R[], of: readonly number[], arrived: Arrived, how: { end: string; readTo?: string; held?: readonly OrgThread[] }): R[] {
  const lines = reads.flatMap((r, i) => r.cards.filter((c) => !c.merge).map((c) => ({ on: threadIdNow(file, c.thread), msg: of[i]! })));
  return reads.map((r, i) => {
    const msg = of[i]!;
    const cards = r.cards.map((c) => {
      if (c.merge || closesNow(c) || !replyPartText(c.part)) return c;
      const on = threadIdNow(file, c.thread), t = [...file.threads, ...(how.held ?? [])].find((x) => x.id === on);
      if (!t || !t.messages.some((m) => arrived(m) > msg && lines.some((l) => l.on === on && l.msg >= arrived(m)))) return c;
      const then = { ...t, messages: t.messages.filter((m) => arrived(m) <= msg) }, its = namesRequest(c) ? [] : askedThen(then, how.end, how.readTo);
      return { ...c, asked: then.messages.at(-1)?.id ?? '', ...(its.length ? { continues: its, kept: true as const } : {}) };
    });
    return cards.some((c, k) => c !== r.cards[k]) ? { ...r, cards } : r;
  });
}

/** His messages no line of the turn read, by the message each line stands in: they came after the last line of their card. A card with no line, or one whose line the Stop check holds (`held`), has none. Pure. */
export function afterTheLines(file: ThreadsFile, reads: ReadonlyArray<{ cards: readonly CardTag[] }>, of: readonly number[], arrived: Arrived, held: readonly CardTag[]): (t: Pick<OrgThread, 'id'>, m: ThreadMessage) => boolean {
  const last = new Map<string, number>();
  reads.forEach((r, i) => { for (const c of r.cards) last.set(threadIdNow(file, c.thread), of[i]!); });
  for (const c of held) last.delete(threadIdNow(file, c.thread));
  return (t, m) => { const at = last.get(t.id); return at !== undefined && arrived(m) > at; };
}
