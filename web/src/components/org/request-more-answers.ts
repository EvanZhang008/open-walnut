/**
 * Every answer the thread keeps under a message of his stands on its card (experiment threads_request_response;
 * 2026-12-23, the user of words he could not find: "why did you cut it"). A message has one place for its first answer,
 * and that is what its box draws; what the node answered it later is stored beside it, under the same message, and
 * stood nowhere (2026-12-24, QA on his threads: 21 messages in shared boxes, 141 alone). Each such answer is put on the
 * message's box with its own time (`more`), and the newest update too; words another box draws, words an answer there
 * already holds and an answer the node corrected are not said again; a later copy that holds an earlier one whole stands for both. For the drawing alone: nothing is marked read and
 * no Acknowledge changes. Pure.
 */
import type { ViewMessage } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { holdsWords } from '../../../../src/core/org/one-reply';
import type { ThreadReply } from '../../../../src/core/org/thread-requests';
import { storedOwn } from './request-runs';
import { flat, type CardBox, type CardBoxes } from './thread-card-boxes-model';

type Msg = OrgThreadMessage & { replies?: ThreadReply[] };
type Box = CardBox<OrgThreadMessage>;

const within = (whole: string, words: string): boolean => holdsWords(whole, words, words.trimEnd().endsWith('\u2026'));

export function withMoreAnswers(boxes: CardBoxes<OrgThreadMessage>, t: OrgThread, stored: ReturnType<typeof storedOwn> = storedOwn(!!boxes.decision)): CardBoxes<OrgThreadMessage> {
  const byId = new Map((t.messages as readonly Msg[]).map((m) => [m.id, m]));
  const all = [...(boxes.decision ? [boxes.decision] : []), ...boxes.earlier, ...boxes.open];
  const drawn = all.flatMap((b) => (b.text?.trim() ? [b.text] : []));
  const now = new Map<Box, Box>();
  // Of one answer kept under two messages, the one asked last has it, as everywhere (request-one-answer.ts).
  const answered = all.filter((b) => b.messages.length > 0 && !b.part && (!!b.text?.trim() || !!b.live || b.kind === 'decision'));
  for (const b of answered.sort((x, y) => (y.asked ?? y.at).localeCompare(x.asked ?? x.at))) {
    const more: NonNullable<Box['more']> = [];
    for (const m of [...b.messages].reverse()) {
      const replies = byId.get(m.id)?.replies ?? [];
      const newest = replies.length ? stored(byId.get(m.id)!) : undefined;
      const kept = replies.filter((r) => (r.kind === 'answer' || (r.name === newest?.name && r.at === newest.at)) && !replies.some((x) => x.replaces === r.name));
      // Newest first: of two that say the same, or one inside the other, the later one stands.
      for (const r of kept.sort((x, y) => y.at.localeCompare(x.at))) {
        const text = r.text.trim() || r.ask?.trim();
        if (!text || drawn.some((d) => within(d, text))) continue;
        drawn.push(text);
        // A copy that holds the box's own words is drawn in their place; the box keeps its words, which its Acknowledge and status go by.
        const whole = b.kind !== 'decision' && !!b.text?.trim() && !more.some((x) => x.whole) && within(text, b.text);
        more.push({ at: r.at, text, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}), ...(whole ? { whole: true as const } : {}) });
      }
    }
    if (more.length) now.set(b, { ...b, more: more.sort((x, y) => x.at.localeCompare(y.at)) });
  }
  if (!now.size) return boxes;
  const put = (b: Box): Box => now.get(b) ?? b;
  return { decision: boxes.decision && put(boxes.decision), open: boxes.open.map(put), earlier: boxes.earlier.map(put) };
}

/** `b` without the stored answers `shown` draws already beside it (a greyed picture of it, or the part held above). */
export function saysLess<M extends ViewMessage>(b: CardBox<M>, shown: Pick<CardBox<M>, 'text' | 'more'>): CardBox<M> {
  if (!b.more) return b;
  const says = [shown.text ?? '', ...(shown.more ?? []).map((r) => r.text)].map(flat);
  const more = b.more.filter((r) => !says.includes(flat(r.text)));
  if (more.length === b.more.length) return b;
  const { more: _more, ...rest } = b;
  return more.length ? { ...rest, more } : rest;
}

/** The box whose words stand as the Response: itself, or the copy that holds them whole. */
export const ownWords = <M extends ViewMessage>(b: CardBox<M>): CardBox<M> => { const r = b.live || b.answeredWith ? undefined : b.more?.find((x) => x.whole); return r ? moreBox(b, r) : b; };
/** The rest of its answers, in time: before its own words, and after them. */
export function besideOwn<M extends ViewMessage>(b: CardBox<M>): { before: CardBox<M>[]; after: CardBox<M>[] } {
  const own = ownWords(b);
  const rest = (b.more ?? []).filter((r) => own === b || r !== b.more!.find((x) => x.whole));
  // Words still being written are the newest.
  const early = (r: { at: string }): boolean => !!b.live || r.at <= own.at;
  return { before: rest.filter(early).map((r) => moreBox(b, r)), after: rest.filter((r) => !early(r)).map((r) => moreBox(b, r)) };
}

/** One of those answers as the box whose words are drawn: its files and pictures open from the session that wrote it. */
export const moreBox = <M extends ViewMessage>(b: Pick<CardBox<M>, 'key' | 'ackId' | 'messages'>, r: NonNullable<CardBox<M>['more']>[number]): CardBox<M> => ({
  key: b.key, ackId: b.ackId, kind: 'answer', messages: b.messages, text: r.text, at: r.at, ack: null, exchange: { n: 0, messages: b.messages, answer: { text: r.text, at: r.at, ...(r.sid ? { sid: r.sid } : {}), ...(r.host ? { host: r.host } : {}) }, known: true },
});
