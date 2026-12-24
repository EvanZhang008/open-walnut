/**
 * The question of a decision he made, back on the card that asked it (experiment
 * threads_request_response). While it waits on him the decision's own box says what he decides; once he
 * picks, that box goes and the node's words stay under his message without the question, so weeks later
 * his choice stood there with nothing saying what it chose. The thread keeps the question with those words
 * (ThreadReply.ask): the box names it (`decided`), drawn over them, unless they say it themselves.
 *
 * It is a field of its own, never part of the words: a box's status, Snooze and "is this new" find its
 * reply by its words. A decision that still stands (thread-requests.ts askStands: asked here, in another
 * task, or kept open) is asked where it is answered, and not here. One the node took back is stored as one he
 * answered in words, and reads so. Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { sameEnd } from '../../../../src/core/org/one-reply';
import { askStands, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { ownPart } from './request-runs';
import { flat, type CardBoxes } from './thread-card-boxes-model';

interface Asked { ask: string; words: string; at: string; under?: string }
type Keeps = { id?: string; replies?: ThreadReply[] };

/** `boxes` with the question of each decision he made on the words that asked it. Itself when none did. */
export function withDecidedQuestions<B extends CardBoxes<OrgThreadMessage>>(boxes: B, t: OrgThread): B {
  const asked = [t.opener as Keeps | undefined, ...(t.messages as Keeps[])].flatMap((m) => (m?.replies ?? []).flatMap((r): Asked[] => (
    r.kind === 'ask' && r.ask?.trim() && !askStands(r, t as Parameters<typeof askStands>[1]) ? [{ ask: r.ask.replace(/\s+/g, ' ').trim(), words: flat(ownPart(r.text)), at: r.at, ...(m?.id ? { under: m.id } : {}) }] : [])));
  if (!asked.length) return boxes;
  type Box = B['open'][number];
  // Its words, and where they stand: under the message they answer; on a box of the node's words alone, by when they were said.
  const of = <X extends { text?: string; at: string }>(x: X, b: Box): X => {
    const words = flat(ownPart(x.text ?? ''));
    const hit = words ? asked.find((a) => a.words === words && (b.messages.length ? b.messages.some((m) => m.id === a.under) : sameEnd(a.at, x.at))) : undefined;
    return hit && !flat(x.text!).includes(hit.ask) ? { ...x, decided: hit.ask } : x;
  };
  const one = (b: Box): Box => {
    const own = of(b, b);
    const more = b.more?.map((r) => of(r, b));
    return more?.some((r, i) => r !== b.more![i]) ? { ...own, more } : own;
  };
  const [open, earlier] = [boxes.open.map(one), boxes.earlier.map(one)];
  return open.every((b, i) => b === boxes.open[i]) && earlier.every((b, i) => b === boxes.earlier[i]) ? boxes : { ...boxes, open, earlier };
}
