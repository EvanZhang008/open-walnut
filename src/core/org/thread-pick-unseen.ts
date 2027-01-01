/**
 * A count to be taken once: the answers a pick on an option stored as read, in the time the page could not say that it drew one of them
 * nowhere (8945f6bf725 until 88ef97e389c). It goes again, with its field in GET /api/v1/thread-closed-unread, once the number is given.
 *
 * What is stored: the pick keeps its time, how far the card went (`drewTo`) and which answers were named as not on the screen; each answer
 * keeps the act that read it, with the time of that act (ThreadReply.acted), also after it was marked unread (UnreadWas). So what a pick
 * read is exact, but for an answer marked unread a second time since.
 *
 * What is not: whether an answer was on the screen, and which card the option was pressed on. A page named no answer where all had been in
 * sight, where some were drawn nowhere, and where it was loaded before answers were named at all. So none is surely of the fault and each is
 * `cannot_tell`: the most it can be for these picks, never how many it was. A pick with no `drewTo` (the phone, a question's form above the
 * chat) named nothing in any case, and is counted apart. So is a button of a letter or a Board choice pressed on the card: it files no
 * message, so the card holds no more than its time, and what it named is on the letter's or the Board's own record, which is not read here.
 *
 * Ids, times and numbers, never a word. Pure.
 */
import { matchIdRef } from '../../lib/id-ref.js';
import { drewNot } from './box-ref.js';
import { requestOfAsk } from './request-replied.js';
import { actMarked, personsReply } from './thread-answer-facts.js';
import { hisOwnAct, validReplies, type ThreadReply } from './thread-requests.js';
import type { OrgThread, ThreadMessage } from './threads-model.js';

/** From when 8945f6bf725 came to trunk, which is before it was live: no earlier pick was made on a page of it. Until its mend was live. */
export const PICKS_FROM = '2026-12-31T05:14:45.000Z', PICKS_TO = '2027-01-01T05:04:00.000Z';
const IDS_MAX = 50;

/** What the user did with an answer after the pick that read it, each answer once, under the first of these that holds. */
export interface AfterPick {
  /** Marked unread, then acknowledged by the user by itself. An Acknowledge of an answer that still reads as read is stored nowhere. */ acknowledged_later: number;
  /** Unread again now: marked so by the user, or by an agent or Walnut. */ marked_unread: number; given_back: number;
  /** A Reply on that very answer; else any later word or press of the user's on its card. */ replied_to: number; wrote_on_card: number;
  nothing: number;
}
/** What a pick said of its card: some answers not on the screen, none (a question is no answer), or nothing at all; `on_an_item`: a letter's or a Board choice's, which the card does not say. */
const SAID = ['named_some', 'named_none', 'no_drew_to', 'on_an_item'] as const;
type Said = typeof SAID[number];
/** One pick, and the answers it read. `elsewhere`: of `answers`, those outside its Request as the card groups them now. */
export interface PickRead { task: string; thread: string; said: Said; answers: number; elsewhere: number; after: AfterPick }

interface Tally { picks: number; cards: number; answers: number; elsewhere: number; after: AfterPick }
export interface PickUnseen {
  from: string; to: string; from_is: typeof FROM_IS;
  /** All the picks of the time. */
  picks: Record<Said, number>;
  /** Of those, the ones that read an answer. The fault is among `named_none`; a page that named some may have left out another. */
  read: Record<Said, Tally>;
  /** The answers of `read.named_none`. */
  surely_of_the_fault: 0; cannot_tell: number;
  not_recorded: typeof NOT_RECORDED;
  /** The cards of `read.named_none`, the first ones. */
  threads: string[];
}
const FROM_IS = 'when the change came to trunk: it was live later';
const NOT_RECORDED = ['whether an answer was on the screen', 'which card the option was pressed on', 'whether the page was loaded before the change', 'the act of a pick on an answer marked unread, acknowledged and marked unread again after it'] as const;

const noAfter = (): AfterPick => ({ acknowledged_later: 0, marked_unread: 0, given_back: 0, replied_to: 0, wrote_on_card: 0, nothing: 0 });

/** The user's own word or press, which went. */
const went = (m: ThreadMessage): boolean => personsReply(m) && m.via !== 'import' && m.delivery?.state !== 'dropped' && !m.delivery?.withdrawn;
/** An option of a question of `asks`, pressed or typed as its label; never an Acknowledge. A label typed with no question named is known by the question alone, which it answered as a choice. */
const isPick = (m: ThreadMessage, asks: readonly ThreadReply[]): boolean => went(m) && !actMarked(m) && !m.onQuestion?.several
  && (m.onQuestion?.pick !== undefined || !!m.picked || asks.some((r) => r.acted?.how === 'choice' && r.acted.at === m.at));

function afterOf(t: OrgThread, r: ThreadReply, pick: { at: string }): keyof AfterPick {
  if (r.unread?.was?.acted?.at === pick.at) {
    if (!r.acted) return r.unread.by === 'human' ? 'marked_unread' : 'given_back';
    if (r.acted.how === 'ack' && r.acted.by === 'human') return 'acknowledged_later';
  }
  const later = t.messages.filter((m) => m.at > pick.at && went(m));
  return later.some((m) => !!r.id && m.replyTo?.id === r.id) ? 'replied_to' : later.length ? 'wrote_on_card' : 'nothing';
}

/** The picks on card `t` of `task` in the time. */
export function picksOn(t: OrgThread, task: string): PickRead[] {
  const inTime = (at: string | undefined): at is string => !!at && at >= PICKS_FROM && at < PICKS_TO;
  const all = [t.opener, ...t.messages].flatMap((h) => validReplies(h?.replies)), asks = all.filter((r) => r.kind === 'ask');
  const isAsk = (id: string): boolean => asks.some((r) => r.id === id);
  const picks: Array<{ at: string; said: Said }> = t.messages.filter((m) => inTime(m.at) && isPick(m, asks))
    .map((m) => ({ at: m.at, said: m.drewTo === undefined ? 'no_drew_to' : [...drewNot(m.drewTo)].every(isAsk) ? 'named_none' : 'named_some' }));
  if (t.letter || t.choice) for (const { acted } of asks) if (acted?.pick && inTime(acted.at) && !t.messages.some((m) => m.at === acted.at)) picks.push({ at: acted.at, said: 'on_an_item' });
  return picks.map(({ at, said }) => {
    // Marked unread before the pick, an answer holds the older act under the mark; after it, the pick's. The line that says how a letter ended is the user's own (`by`), no answer.
    const byIt = (act: ThreadReply['acted']): boolean => act?.at === at && hisOwnAct(act.how);
    const read = all.filter((r) => r.kind !== 'ask' && r.by !== 'human' && (byIt(r.acted) || byIt(r.unread?.was?.acted)));
    const ask = asks.find((r) => r.id && r.acted?.at === at)?.id, place = (r: ThreadReply): string => `${r.at}\n${r.name}`;
    const its = new Set(ask && read.length ? requestOfAsk(t, ask).flatMap((q) => q.replies.map(place)) : []), after = noAfter();
    for (const r of read) after[afterOf(t, r, { at })] += 1;
    return { task, thread: t.id, said, answers: read.length, elsewhere: ask ? read.filter((r) => !its.has(place(r))).length : 0, after };
  });
}

function tally(read: readonly PickRead[]): Tally {
  const after = noAfter();
  for (const x of read) for (const k of Object.keys(after) as Array<keyof AfterPick>) after[k] += x.after[k];
  const sum = (k: 'answers' | 'elsewhere'): number => read.reduce((n, x) => n + x[k], 0);
  return { picks: read.length, cards: new Set(read.map((x) => x.thread)).size, answers: sum('answers'), elsewhere: sum('elsewhere'), after };
}

/** The count as it is told, without the cards that `skip` names by their id or their task's, whole or by its start. */
export function pickUnseenOf(all: readonly PickRead[], skip: readonly string[] = []): PickUnseen {
  const ids = new Set(all.flatMap((x) => [x.thread, x.task])), out = new Set(skip.flatMap((ref) => matchIdRef(ids, ref, (id) => id)));
  const kept = all.filter((x) => !out.has(x.thread) && !out.has(x.task));
  const by = <X>(of: (its: PickRead[]) => X): Record<Said, X> => {
    return Object.fromEntries(SAID.map((said) => [said, of(kept.filter((x) => x.said === said))])) as Record<Said, X>;
  };
  const read = by((its) => tally(its.filter((x) => x.answers)));
  return {
    from: PICKS_FROM, to: PICKS_TO, from_is: FROM_IS, picks: by((its) => its.length), read,
    surely_of_the_fault: 0, cannot_tell: read.named_none.answers, not_recorded: NOT_RECORDED,
    threads: [...new Set(kept.flatMap((x) => (x.said === 'named_none' && x.answers ? [x.thread] : [])))].slice(0, IDS_MAX),
  };
}
