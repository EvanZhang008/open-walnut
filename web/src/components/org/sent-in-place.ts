/**
 * THE ONE RULE of where words he just sent are (2026-12-25): where he sent them, from his press on, until the card is
 * drawn anew, pictures and all. A Request draws them as a message of his in it, at the place a reload gives them: from its
 * Reply in the room the field had (thread-box-reply.tsx), from the card's own field by their time (foot-sent.ts); and the box
 * they are filed as stands in that Request (drawn-open.ts sentInto), never in one of its own at the card's end. Any other
 * message's Reply, a decision's too, shows them in its field's place, all of them in the order he sent them; his answer to a decision, from the card's own field, is in the line under it (thread-sending.tsx).
 * His words stand once and nothing on the card moves (2026-12-24: once filed they were drawn as a new box at the
 * card's end too; taken from their place then, the message under them went 98 px up). The place stays; who says the
 * words is the card's to decide, from the boxes it draws: the place says them while nothing came on them, and their box
 * is left out; the moment that box has more to say (an answer, one being written, "on it") it is drawn, and
 * the place only says they were sent. In the Time view the place goes on saying them, and it is their box that leaves them out
 * (2026-12-26: both said them, so each stood twice once answered).
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { ImageAttachment } from '@/api/chat';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

/** The words, and the messages the thread had as he sent them: the same words of his from before are another message. */
export interface SentInPlace { words: string; had: ReadonlySet<string>; height: number; /** Pictures went with them which their place does not draw (one line of text): their box is drawn as soon as it is there. */ pictures: boolean; /** The pictures their place draws. */ images?: readonly ImageAttachment[]; /** Sent from the card's own field: the card draws them as a message of the thread (foot-sent.ts), a reply to `re`. */ foot?: { re?: string }; /** When he sent them. */ at: string }

export const sentNow = (t: OrgThread, words: string, height: number, pictures: boolean, images?: readonly ImageAttachment[]): SentInPlace => ({ words, had: new Set(t.messages.map((m) => m.id)), height, pictures, ...(images?.length ? { images } : {}), at: new Date().toISOString() });

/** The server keeps very long words clipped: their start tells them. */
const startOf = (words: string) => words.trim().slice(0, 1000);
/** `m` is what `s` was filed as. Pure. */
export const filedAs = (s: SentInPlace, m: Pick<OrgThreadMessage, 'id' | 'text'>): boolean => !s.had.has(m.id) && startOf(m.text) === startOf(s.words);
/** A place of `standing` says `m` in full, for as long as it stands (the Time view): the box `m` is in leaves its words out. Pure. */
export const saidInPlace = (standing: readonly SentInPlace[] | undefined, m: Pick<OrgThreadMessage, 'id' | 'text'>): boolean =>
  !!standing?.some((s) => !s.foot && !s.pictures && filedAs(s, m));
/** `s` has no answer among `messages` yet: not filed, or filed with nothing on it. Pure. */
export const unansweredYet = (s: SentInPlace, messages: readonly OrgThreadMessage[]): boolean =>
  !messages.some((m) => filedAs(s, m) && (m.answer || (m as { replies?: readonly unknown[] }).replies?.length));

/** A Request holds a sentence he just sent from the card's foot: folded, or behind the line of those he is done with, it would hide it. Pure. */
export const tookFromFoot = (run: ReadonlyArray<{ b: Pick<CardBox<OrgThreadMessage>, 'messages'> }>, sent: readonly SentInPlace[]): boolean =>
  sent.some((s) => !!s.foot && run.some(({ b }) => b.messages.some((m) => filedAs(s, m))));

/** Nothing but his words in it, waiting. */
const onlyWords = (b: CardBox<OrgThreadMessage>) => !b.text && !b.live && !b.handedTo?.length && b.waits !== false;

/** The boxes a card draws with `sent` standing on it, and those of `sent` a box says. `boxes` itself with none left out. Pure. */
export function boxesBesideSent(boxes: CardBoxes<OrgThreadMessage>, all: readonly SentInPlace[]): { boxes: CardBoxes<OrgThreadMessage>; said: ReadonlySet<SentInPlace> } {
  // Words from the card's own field are messages already.
  const sent = all.filter((s) => !s.foot);
  if (!sent.length) return { boxes, said: NONE_SAID };
  const said = new Set<SentInPlace>(), less = new Map<CardBox<OrgThreadMessage>, CardBox<OrgThreadMessage>[]>();
  for (const b of [...boxes.open, ...boxes.earlier]) {
    const of = b.messages.map((m) => sent.find((x) => filedAs(x, m)));
    if (!of.some(Boolean)) continue;
    // Questions in a row wait in one box: the last ones, each said by its place, are left out of it, and the box with them once nothing else is in it.
    let n = of.length;
    while (n && of[n - 1] && !of[n - 1]!.pictures) n--;
    if (onlyWords(b) && !of.slice(0, n).some(Boolean)) less.set(b, n ? [{ ...b, messages: b.messages.slice(0, n) }] : []);
    else for (const s of of) if (s) said.add(s);
  }
  const rest = (b: CardBox<OrgThreadMessage>) => less.get(b) ?? [b];
  return { said, boxes: less.size ? { ...boxes, open: boxes.open.flatMap(rest), earlier: boxes.earlier.flatMap(rest) } : boxes };
}
export const NONE_SAID: ReadonlySet<SentInPlace> = new Set();
/** `t` as the card draws it: without the messages of his that a place says (`sent`, but for those a box says: `said`). `t` itself with none. Pure. */
export function withoutPlaced<T extends Pick<OrgThread, 'messages'>>(t: T, sent: readonly SentInPlace[], said: ReadonlySet<SentInPlace>): T {
  const placed = (m: OrgThreadMessage) => sent.some((s) => !s.foot && !said.has(s) && filedAs(s, m));
  return t.messages.some(placed) ? { ...t, messages: t.messages.filter((m) => !placed(m)) } : t;
}
