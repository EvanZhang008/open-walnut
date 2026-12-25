/**
 * His short word on an answer ("ok, thanks") is a message of his in the Request it is about, in its place by time (experiment
 * threads_request_response; 2026-12-25: typed as a Reply in a Request, it stood apart from it once the page was opened anew).
 * The server stores it as an act on that Request (`reactsTo`), never as a Request of its own, so no head is his to stand
 * under; the box he typed it in says which one (`re`), else the Request the server says. His pick of an option is one too,
 * and is drawn at the decision. One the node answered keeps its box: those words are drawn there. Pure.
 */
import type { OrgThreadMessage } from '@/api/org-threads';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';

type Box = CardBox<OrgThreadMessage>;
type Msg = OrgThreadMessage & { req?: number; reqNode?: string; re?: string; reactsTo?: { req: number; reqNode?: string }; answers?: unknown; chose?: true };

const isWord = (m: Msg): boolean => !!m.reactsTo && !m.answers && !m.chose && !!m.text?.trim();
/** A box that holds such words and nothing said to him. */
const wordsAlone = (b: Box): boolean => b.kind !== 'decision' && b.messages.length > 0 && b.messages.every((m) => isWord(m as Msg)) && !b.text?.trim() && !b.live && !b.ack && !b.handedTo && !b.more?.length;

/** `boxes` with each such word in the box of the message it is about. */
export function withHisWords(boxes: CardBoxes<OrgThreadMessage>): CardBoxes<OrgThreadMessage> {
  const all = [...boxes.earlier, ...boxes.open], loose = all.filter(wordsAlone);
  if (!loose.length) return boxes;
  const homes = all.filter((b) => b.kind !== 'decision' && !loose.includes(b));
  const into = new Map<Box, OrgThreadMessage[]>(), gone = new Set<Box>();
  for (const b of loose) {
    const { re, reactsTo } = b.messages[0] as Msg;
    const home = homes.find((h) => !!re && h.messages.some((m) => m.id === re))
      ?? [...homes].reverse().find((h) => h.messages.some((m) => (m as Msg).req === reactsTo!.req && (m as Msg).reqNode === reactsTo!.reqNode));
    if (!home) continue;
    into.set(home, [...(into.get(home) ?? []), ...b.messages]);
    gone.add(b);
  }
  if (!gone.size) return boxes;
  const put = (bs: Box[]): Box[] => bs.filter((b) => !gone.has(b)).map((b) => (into.has(b) ? { ...b, messages: [...b.messages, ...into.get(b)!].sort((x, y) => x.at.localeCompare(y.at)) } : b));
  return { ...boxes, open: put(boxes.open), earlier: put(boxes.earlier) };
}
