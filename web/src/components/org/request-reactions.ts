/**
 * His act on an answer (his thanks as an older release stored it, `act`) is a message of his in the Request it is about, in its place by time (experiment
 * threads_request_response; 2026-12-25: typed as a Reply in a Request, it stood apart from it once the page was opened anew).
 * The server stores it as an act on that Request (`reactsTo`), never as a Request of its own, so no head is his to stand
 * under. Each goes by itself, two in a row share a box of the card: to the box he typed it in (`re`), else to what he had asked
 * last in the Request the server says when he said it; with none before it on the card it keeps its own box. The box may be that Request's open decision. His pick of an option
 * is such an act too, and is drawn at the decision. One the node answered keeps its box: those words are drawn there. Pure.
 */
import type { OrgThreadMessage } from '@/api/org-threads';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Msg = OrgThreadMessage & { req?: number; reqNode?: string; re?: string; reactsTo?: { req: number; reqNode?: string }; answers?: unknown; chose?: true };

/** His word is an act on a Request, and no question. */
export const isWord = (m: OrgThreadMessage): boolean => { const w = m as Msg; return !!w.reactsTo && !w.answers && !w.chose && !!w.text?.trim(); };
/** What he asked last in a box: never a word of his on an answer, which asks nothing. Pure. */
export const lastAsked = (b: Pick<Box, 'messages'>): OrgThreadMessage | undefined => b.messages.filter((m) => !(m as Msg).reactsTo).at(-1);
/** A box that holds nothing said to him. */
const unanswered = (b: Box): boolean => b.kind !== 'decision' && !b.text?.trim() && !b.live && !b.ack && !b.handedTo && !b.more?.length;

/** `boxes` with each such word in the box of the message it is about. */
export function withHisWords(boxes: CardBoxes<OrgThreadMessage>): CardBoxes<OrgThreadMessage> {
  const all = [...boxes.earlier, ...(boxes.decision ? [boxes.decision] : []), ...boxes.open];
  // What he asked, with its box: never such a word itself.
  const asked = all.flatMap((b) => b.messages.filter((m) => !(m as Msg).reactsTo).map((m) => ({ m: m as Msg, b }))).sort((x, y) => x.m.at.localeCompare(y.m.at));
  const homeOf = (w: Msg): Box | undefined => {
    const mine = asked.filter(({ m }) => m.req !== undefined && m.req === w.reactsTo!.req && m.reqNode === w.reactsTo!.reqNode);
    return (w.re ? asked.find(({ m }) => m.id === w.re) : undefined)?.b ?? (mine.filter(({ m }) => m.at <= w.at).pop())?.b;
  };
  const into = new Map<Box, OrgThreadMessage[]>(), left = new Map<Box, OrgThreadMessage[]>();
  for (const b of all) {
    if (!unanswered(b) || !b.messages.some(isWord)) continue;
    const stays = b.messages.filter((m) => {
      const home = isWord(m) ? homeOf(m as Msg) : undefined;
      if (!home || home === b) return true;
      into.set(home, [...(into.get(home) ?? []), m]);
      return false;
    });
    if (stays.length < b.messages.length) left.set(b, stays);
  }
  if (!into.size) return boxes;
  const put = (b: Box): Box[] => {
    const stays = left.get(b) ?? b.messages, more = into.get(b);
    if (stays === b.messages && !more) return [b];
    if (!stays.length && !more) return [];
    return [{ ...b, messages: more ? [...stays, ...more].sort((x, y) => x.at.localeCompare(y.at)) : stays, ...(left.has(b) && stays.length ? { asked: stays[0]!.at } : {}) }];
  };
  return { decision: boxes.decision ? put(boxes.decision)[0]! : null, open: boxes.open.flatMap(put), earlier: boxes.earlier.flatMap(put) };
}
