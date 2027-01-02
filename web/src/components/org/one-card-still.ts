/**
 * What of a thing on show in the Card view (OneCardView.tsx) is his still, read from the thread's records and never from the
 * keys the page happens to draw: a question with no options draws none, and a long answer he has not opened draws no
 * Acknowledge, and with either the card went by at his answer to another question on it.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { answersDecision, NO_BOXES, type Stay } from './ack-stay';
import { askedIn, eachOf } from './request-each';
import { besideOwn, ownWords } from './request-more-answers';
import type { CardBox } from './thread-card-boxes-model';
import { boxesIn, type Conversation } from './thread-time-model';

type Box = CardBox<OrgThreadMessage>;
const piecesOf = (b: Box) => { const { before, after } = besideOwn(b); return [...before, ownWords(b), ...after].filter((p) => !!p.text?.trim()); };

/** One question kept open beside a thread's own, as the thread asks it (thread-decided.ts askedAs). */
export const questionKey = (t: Pick<OrgThread, 'ask' | 'needsAt'>): string => `${(t.ask ?? '').replace(/\s+/g, ' ')} ${t.needsAt ?? ''}`;

/** Something in `c` waits on him yet, his presses here (`stay`) and the questions he answered here (`gave`) aside. Pure. */
export function waitsStill(c: Conversation, stay: Stay | undefined, gave: ReadonlySet<string>): boolean {
  const read = stay && !stay.whole ? stay.boxes : NO_BOXES, t = c.t;
  return boxesIn(c).some((b) => (b.kind === 'decision' && !(stay && answersDecision(stay))) || piecesOf(b).some((p) => {
    const q = askedIn(t, b, p), each = eachOf(t, b, p);
    if (q && each.status !== 'acknowledged' && !gave.has(questionKey(q))) return true;
    return each.acks.some((k) => !read.has(k.id) && !(b.ack && read.has(b.ack.id)));
  }));
}

/**
 * He dealt with it here, all of that is filed (`busy`: some is on its way), and a minute on it asks him all the same: it was never
 * answered, and is his again. Else it stays out of the view for as long as the page is open, with "Nothing needs you" in its place
 * (2027-01-01). Keeps in `was` since when nothing is on its way. Pure but for that.
 */
export function asksStill(was: { idle?: number }, busy: boolean, after: number, now = Date.now()): boolean {
  if (busy) { delete was.idle; return false; }
  was.idle ??= now;
  return now - was.idle >= after;
}

/** When the newest words of an agent in `c` were said. Pure. */
export const newestSaid = (c: Conversation): string => boxesIn(c).flatMap((b) => piecesOf(b).map((p) => p.at)).sort().pop() ?? '';

/** Choices stay at the foot of `body` only once the words they answer show over them, never in their place (styles/one-card-view.css). */
export function pinUnderWords(body: Element): void {
  const end = body.getBoundingClientRect().bottom;
  for (const part of body.querySelectorAll<HTMLElement>('.org-thread-box-choices[data-pins]')) {
    const words = part.previousElementSibling?.getBoundingClientRect();
    part.toggleAttribute('data-far', !!words && words.top + Math.min(words.height, 72) > end - part.offsetHeight);
  }
}

/** He writes in `body` now: words of his stand in the field the focus is in. */
export const writesIn = (body: Element | null): boolean => { const on = document.activeElement; return on instanceof HTMLTextAreaElement && !!body?.contains(on) && !!on.value.trim(); };

/** Told as words he sent stand on the card `at`, and on that one alone: a function per card, which keeps no draw alive. */
export const stoodFor = (at: string | null, landed: { readonly current: { id: string; sent?: boolean } | null }, sent: () => void) => (_thread: string, _s: unknown, on: boolean): void => { const l = landed.current; if (on && l?.id === at) { l.sent = true; sent(); } };
type Times = { at?: string; filedAt?: string; wordedAt?: string };
/** When an agent last said something on it: a reply, one put in other words since, or the answer an older record keeps on his message itself. */
export const newestOn = (t: OrgThread): string => [t.opener, ...t.messages].flatMap((m) => { const x = m as { replies?: Times[]; answer?: Times } | undefined; return [...(x?.replies ?? []), x?.answer ?? {}]; }).flatMap((x) => [x.at ?? '', x.filedAt ?? '', x.wordedAt ?? '']).sort().pop() ?? '';
/** The newest of all a thing on show says, by every reading that calls it news: what has passed is set by this alone, for a reading it lacks would be news at every draw. */
export const newestAll = (t: OrgThread, c: Conversation | null | undefined, said: readonly string[] = []): string => [newestOn(t), c ? newestSaid(c) : '', ...said.map(newestIn)].sort().pop()!;
export const newestIn = (said: string): string => said.split(' ').map((x) => x.slice(x.lastIndexOf('@') + 1)).sort().pop() ?? '';
