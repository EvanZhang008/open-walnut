/**
 * What he sent from a message's Reply, standing greyed in the field's place (thread-box-reply.tsx, threads_keys_below),
 * or from the card's own field, standing in the line under it (thread-sending.tsx).
 * His words stand once and nothing on the card moves (2026-12-24: once filed they were drawn as a new box at the
 * card's end too; taken from their place then, the message under them went 98 px up). The place stays; who says the
 * words is the card's to decide, from the boxes it draws: the place says them while nothing came on them, and their box
 * is left out; the moment that box has more to say (an answer, one being written, "on it", a picture) it is drawn, and
 * the place only says they were sent.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

/** The words, and the messages the thread had as he sent them: the same words of his from before are another message. */
export interface SentInPlace { words: string; had: ReadonlySet<string>; height: number; pictures: boolean; /** When he sent them. */ at: string }

export const sentNow = (t: OrgThread, words: string, height: number, pictures: boolean): SentInPlace => ({ words, had: new Set(t.messages.map((m) => m.id)), height, pictures, at: new Date().toISOString() });

/** The server keeps very long words clipped: their start tells them. */
const startOf = (words: string) => words.trim().slice(0, 1000);
/** `m` is what `s` was filed as. Pure. */
export const filedAs = (s: SentInPlace, m: OrgThreadMessage): boolean => !s.had.has(m.id) && startOf(m.text) === startOf(s.words);
/** `s` has no answer among `messages` yet: not filed, or filed with nothing on it. Pure. */
export const unansweredYet = (s: SentInPlace, messages: readonly OrgThreadMessage[]): boolean =>
  !messages.some((m) => filedAs(s, m) && (m.answer || (m as { replies?: readonly unknown[] }).replies?.length));

/** Nothing but his words in it, waiting. */
const onlyWords = (b: CardBox<OrgThreadMessage>) => !b.text && !b.live && !b.handedTo?.length && b.waits !== false;

/** The boxes a card draws with `sent` standing on it, and those of `sent` a box says. `boxes` itself with none left out. Pure. */
export function boxesBesideSent(boxes: CardBoxes<OrgThreadMessage>, sent: readonly SentInPlace[]): { boxes: CardBoxes<OrgThreadMessage>; said: ReadonlySet<SentInPlace> } {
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
  const placed = (m: OrgThreadMessage) => sent.some((s) => !said.has(s) && filedAs(s, m));
  return t.messages.some(placed) ? { ...t, messages: t.messages.filter((m) => !placed(m)) } : t;
}
