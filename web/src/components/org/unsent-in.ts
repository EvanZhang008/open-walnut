/**
 * THE rule of what a Request keeps for words he has not sent, in any field of it: an answer's own Reply, the Request's, a decision's. The
 * Request is no line while one of them holds any (unsentIn), and in it what they are written on stands open, whatever he did with it: the
 * message the field is of, or, for the Request's own field, the message right over it (request-stands.ts `holds`, overField). His Hide all, a
 * minute that ends, a drawing made anew and a press elsewhere all ask here. Words in the card's own field are the card's (typedInCard).
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { draftHolds } from '@/utils/drafts';
import { decisionOf } from './card-field-target';
import { asAsked } from './kept-question';
import { askedIn } from './request-each';
import { piecesOf } from './request-pieces';
import { askedDrafts, boxReplyDraftKey, repliesIn } from './thread-box-draft';
import type { CardBox } from './thread-card-boxes-model';
import { replyKeyOf } from './thread-decided';

type Box = CardBox<OrgThreadMessage>;

/** The drafts that hold words for the question `t` asks: in its own field, and in the Reply of its box. */
export const unsentFor = (t: OrgThread): string[] => {
  const asked = asAsked(t);
  return [...new Set([...askedDrafts(t.id, [decisionOf(asked)]), boxReplyDraftKey(t.id, replyKeyOf(asked))])].filter(draftHolds);
};

/** Every draft that holds words in a field of the Request the boxes `run` are of. `decided`: a decision's box as the thread was when he answered it. */
export function unsentIn(t: OrgThread, run: readonly Box[], decided: (b: Box) => OrgThread | undefined = () => undefined): string[] {
  const asks = run.flatMap((b) => (b.kind === 'decision' ? [decided(b) ?? t] : piecesOf(t, b).flatMap((x) => askedIn(t, x.b, x.p) ?? [])));
  return [...new Set([...repliesIn(t, run), ...asks.flatMap(unsentFor)])];
}
