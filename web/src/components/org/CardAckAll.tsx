/**
 * The card's own button on a card drawn as boxes, beside each box's own Acknowledge (2026-12-08, his
 * yes to both): "Acknowledge n replies" (thread-card-ack.ts boxesAckAll, ackRepliesLabel), the card's
 * primary button in its actions row, where a card without boxes draws its Acknowledge. Its press is the
 * card's own (no box): one write reading every open box drawn with an Acknowledge, so a list greys the
 * card whole in place for the stay (useAckStay.tsx `whole`). Where it counts Requests it needs two still unread. The count follows the boxes he greyed one by
 * one, saying how many are still unread, and the key stays live while one is (2026-12-11 picture review:
 * one box of two greyed, it still read "Acknowledge 2 replies", off). With none left it is off, drawn in
 * its place in the family's off look (buttons.css), so the card and the rows below never move and no blank
 * is left where it was (2026-12-11: a 57 px gap above his greyed box, "why such a large gap?"). A reply written into one of its boxes is counted, its room kept
 * (card-live-words.tsx LiveRoom). Drawn by OrgThreads.tsx
 * ThreadCard and PoppedThreadCard.tsx (tests/web/card-ack-all-guard.test.ts).
 */
import { useContext, useRef } from 'react';
import type { OrgThread, OrgThreadMessage, OrgThreadPatch } from '@/api/org-threads';
import { answersDecision, boxGreyed, cardGreyed } from './ack-stay';
import { ACK_ALL_MIN, boxesAckAll, leftByMark, ackRepliesLabel, ackRequestsLabel, ACK_ALL_LABEL } from './thread-card-ack';
import type { CardLeave } from './useLeaveCard';
import type { CardBox, CardBoxes } from './thread-card-boxes-model';
import { useAckStaysFor } from './ack-stay-store';
import { LiveRoom } from './card-live-words';
import { InCardView } from './held-press';
import { cardBoxStatus, doneBox } from './conversation-status';
import { useConversations } from './ConversationStatus';
import { useKeysBelow } from './keys-below';
import { wordInRoom } from './ThreadState';
import { carriedShown } from './thread-card-boxes-model';
import { useExperimental } from '@/hooks/useExperimental';
import { drawnRun, useDrawingOf } from './drawn-open';
import { headOfBox, requestHeads, runOfBox } from './request-runs';
import { acksOf } from './request-one-answer';
import { holdsOf, type BoxHolds } from './RequestCard';
import { useUnopened } from './long-answer';

/**
 * His "Acknowledge n replies" on a card that waits on his decision (threads_keys_below): one write of every message, as a press
 * on boxes and not on the card, so each greys in its place, the decision stays open, and one Undo gives them all back. An
 * answer goes by two names (its own, and its box's mark): a write for each had the server refuse the second as read already (2026-12-27).
 */
export function ackEachBox(leave: Pick<CardLeave, 'patch'>, p: OrgThreadPatch): void {
  void leave.patch(p, p.ack_answers?.at(-1)?.id);
}

/** The boxes the card's key reads and counts, with its keys at its bottom: what asks him to read, what he greyed, and what he put aside, which it never reads but whose room it keeps (his Snooze, its end and its time over move nothing). Not one on its way or read. Pure. */
export function cardKeyBoxes<B extends Pick<CardBoxes, 'decision' | 'open'>>(conv: ReturnType<typeof useConversations>, card: B, greyed: (a: { id: string; at: string }) => boolean): B {
  return { ...card, open: card.open.filter((b) => (b.ack && greyed(b.ack)) || !conv || !(doneBox(conv, card, b))) };
}

/** What a key for the whole card goes by: his presses on it (`m`), its boxes as such a key reads them, and what is not for it to read (`greyed`: what he greyed, and what he put aside, `away`, which it counts and reads no more than one he greyed). */
export function useCardKey(t: OrgThread, card: Pick<CardBoxes<OrgThreadMessage>, 'decision' | 'open' | 'earlier'>, below: boolean) {
  const m = useAckStaysFor(t.id), conv = useConversations(t);
  const pressed = (a: { id: string; at: string }) => boxGreyed(m, t.id, a.id, a.at);
  const boxes = below ? cardKeyBoxes(conv, card, pressed) : card;
  const away = below && conv ? boxes.open.filter((b) => b.ack && cardBoxStatus(conv, boxes, b, { earlier: false, below })?.status === 'wait').map((b) => b.ack!) : [];
  const greyed = (a: { id: string; at: string }) => pressed(a) || away.some((x) => x.id === a.id && x.at === a.at);
  return { m, boxes, pressed, away, greyed };
}

export function CardAckAll({ t, boxes: card, compact, decides, onAck }: {
  t: OrgThread;
  boxes: Pick<CardBoxes<OrgThread['messages'][number]>, 'decision' | 'open' | 'earlier'>;
  /** The compact card (above a chat): never drawn there. */
  compact?: boolean;
  /** The card waits on his decision: its decision answers it. */
  decides?: boolean;
  onAck: (patch: OrgThreadPatch) => void;
}) {
  // In the Card view nothing is louder than the choice, so this key is a plain one there.
  const loud = !useContext(InCardView);
  const drawing = useDrawingOf(t.id);
  const opts = { compact, decides };
  const below = useKeysBelow();
  const { m, boxes, pressed, away, greyed } = useCardKey(t, card, below), unopened = useUnopened();
  // threads_request_response: a Request is one card with one Acknowledge, however many Responses it reads, so it counts once.
  const asRequests = useExperimental('threads_request_response') && below && !compact;
  const heads = asRequests ? requestHeads(t) : null;
  // The one answer to what of a box is still his, asked of each box once a draw: the count, whether the key stands and what it names all
  // read it. A Request holds several messages, each with an Acknowledge of its own, and so may the box of a decision, which has no mark:
  // they are asked by each of them (holdsOf). One still written keeps its room.
  const byMark = leftByMark(greyed), each = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open];
  const holds = new Map(each.map((b): [CardBox<OrgThreadMessage>, BoxHolds] => [b, heads ? holdsOf(t, b, greyed) : { left: b.live ? [] : byMark(b), had: acksOf(b) }]));
  const reads = (b: CardBox<OrgThreadMessage>) => holds.get(b)!.left, had = (b: CardBox<OrgThreadMessage>) => holds.get(b)!.had;
  const leftOf = (b: CardBox<OrgThreadMessage>) => { const names = reads(b); return names.length || !b.live ? names : byMark(b); };
  // A Request with an answer he has not had on his screen (had-on-screen.ts) is neither counted nor read: "Acknowledge 2 requests" is done with both.
  const runOf = (b: CardBox<OrgThreadMessage>) => drawnRun(drawing, b) ?? runOfBox(heads, b);
  const later = new Set(!unopened.size ? [] : each.filter((b) => (heads ? holdsOf(t, b, greyed, unopened).left.length < reads(b).length : !!b.ack && unopened.has(b.ack.id))).map(runOf));
  const takes = (b: CardBox<OrgThreadMessage>) => (later.has(runOf(b)) ? [] : reads(b));
  const keys = ({ left, of }: { left: boolean; /** What it counts of each box; none: what is still his. */ of?: typeof reads }) => {
    const read = each.filter((b) => had(b).length && !(left && !(of ?? leftOf)(b).length));
    return { n: new Set(read.map(runOf)).size, requests: read.every((b) => !!headOfBox(heads, b)?.n) };
  };
  // One left has its own Acknowledge, and a second key for the same press is one too many (2026-12-25, the user: "I don't want
  // extra things like this"). Where this key stood while he looked its room stays, so nothing beside it moves; drawn anew, not even that.
  const shown = useRef(false), spent = useRef(false);
  const several = !heads || keys({ left: true }).n >= ACK_ALL_MIN;
  if (heads && keys({ left: false }).n < ACK_ALL_MIN) return null;
  // The card has the button: two or more boxes with their own Acknowledge, before his presses.
  const before = boxesAckAll(t, boxes, { ...opts, left: had });
  if (!before) return null;
  // Those he has not greyed: the count follows his presses one by one, down to one.
  const left = boxesAckAll(t, boxes, { ...opts, min: 1, left: leftOf });
  // As wide as when it counts them all, so his presses move nothing beside it.
  const whole = keys({ left: false });
  const labelOf = (requests: boolean) => (!heads ? ackRepliesLabel : requests ? ackRequestsLabel : () => ACK_ALL_LABEL);
  const room = labelOf(whole.requests)(heads ? whole.n : before.n + (below ? carriedShown(boxes, () => false) : 0));
  const inRoom = (word: string) => wordInRoom(word, { was: below ? room : undefined, own: true });
  if (several) { shown.current = true; spent.current = false; }
  else if (left) spent.current = true;
  if (!several && !shown.current) return null;
  if (spent.current) return <LiveRoom primary={loud} all>{room}</LiveRoom>;
  // Nothing left to read but what he put aside: its room alone.
  if (!left && away.some((a) => !pressed(a))) return <LiveRoom primary={loud} all>{room}</LiveRoom>;
  // Every box greyed by his presses: the button is off in its place, and counts none.
  if (!left) return <button type="button" className={`btn btn-sm${loud ? ' btn-primary' : ''} org-thread-ack-all`} data-testid="org-thread-ack-all-off" disabled tabIndex={-1}>{inRoom('All acknowledged')}</button>;
  // His answer to the decision beside it greyed the card: this key's room alone, so the field and the keys by it stand where they stood.
  if (below && cardGreyed(m, t.id) && answersDecision(m.stays.get(t.id))) return <LiveRoom primary={loud} all>{room}</LiveRoom>;
  // A box whose answer is still written (card-live-thread.ts) has no answer to read yet: never read by the button (`reads`).
  const all = boxesAckAll(t, boxes, { ...opts, min: 1, left: takes });
  // Only answers still written are left: the button's room, counted, not the sticky row's key
  // (org-threads.css reads .org-thread-ack-all), so it never covers the words being written.
  const own = heads ? keys({ left: true, ...(all ? { of: takes } : {}) }) : { n: left.n };
  const label = labelOf(whole.requests);
  if (!all) return <LiveRoom primary={loud} all>{later.size ? room : label(own.n)}</LiveRoom>;
  // One alone he has had on his screen has its own key; this one's room stays, so it comes in with nothing moving.
  if (later.size && (heads ? own.n : all.n) < ACK_ALL_MIN) return <LiveRoom primary all>{room}</LiveRoom>;
  // An earlier update on screen that the newest one carries is read with it (thread-card-boxes.tsx `readsWith`): one more message
  // this key reads. It has no Acknowledge of its own, so where the key counts those (Requests) it adds none.
  const n = heads ? own.n : all.n + (below ? carriedShown(boxes, greyed) : 0);
  return (
    <button type="button" className={`btn btn-sm${loud ? ' btn-primary' : ''} org-thread-ack-all`} data-primary="" data-testid="org-thread-ack-all" data-n={n} onClick={() => onAck(all.patch)}>
      {inRoom(label(n))}
    </button>
  );
}
