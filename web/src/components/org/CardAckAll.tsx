/**
 * The card's own button on a card drawn as boxes, beside each box's own Acknowledge (2026-12-08, his
 * yes to both): "Acknowledge n replies" (thread-card-ack.ts boxesAckAll, ackRepliesLabel), the card's
 * primary button in its actions row, where a card without boxes draws its Acknowledge. Its press is the
 * card's own (no box): one write reading every open box drawn with an Acknowledge, so a list greys the
 * card whole in place for the stay (useAckStay.tsx `whole`). The count follows the boxes he greyed one by
 * one, saying how many are still unread, and the key stays live while one is (2026-12-11 picture review:
 * one box of two greyed, it still read "Acknowledge 2 replies", off). With none left it is off, drawn in
 * its place in the family's off look (buttons.css), so the card and the rows below never move and no blank
 * is left where it was (2026-12-11: a 57 px gap above his greyed box, "why such a large gap?"). A reply written into one of its boxes is counted, its room kept
 * (card-live-words.tsx LiveRoom). Drawn by OrgThreads.tsx
 * ThreadCard and PoppedThreadCard.tsx (tests/web/card-ack-all-guard.test.ts).
 */
import type { OrgThread, OrgThreadPatch } from '@/api/org-threads';
import { boxGreyed } from './ack-stay';
import { ACK_ALL_MIN, ackAllNow, ackAnswersPatch, boxesAckAll, ackRepliesLabel, ackRequestsLabel } from './thread-card-ack';
import type { CardLeave } from './useLeaveCard';
import type { CardBoxes } from './thread-card-boxes-model';
import { useAckStaysFor } from './ack-stay-store';
import { LiveRoom } from './card-live-words';
import { quietBox } from './conversation-status';
import { useConversations } from './ConversationStatus';
import { useKeysBelow } from './keys-below';
import { carriedShown } from './thread-card-boxes-model';
import { useExperimental } from '@/hooks/useExperimental';
import { drawnRun } from './drawn-open';
import { headOfBox, requestHeads, runOfBox } from './request-runs';

/**
 * His "Acknowledge n replies" on a card that waits on his decision (threads_keys_below): each answer as
 * its own box's Acknowledge would read it, so every box greys in its place and the decision stays open.
 */
export function ackEachBox(leave: Pick<CardLeave, 'patch'>, p: OrgThreadPatch): void {
  for (const a of p.ack_answers ?? []) void leave.patch(ackAnswersPatch([a]), a.id);
}

/** The boxes the card's key reads and counts, with its keys at its bottom: only what asks him to read, or he greyed; a message put aside or on its way is a grey line with no key of its own. Pure. */
export function cardKeyBoxes<B extends Pick<CardBoxes, 'decision' | 'open'>>(conv: ReturnType<typeof useConversations>, card: B, greyed: (a: { id: string; at: string }) => boolean): B {
  return { ...card, open: card.open.filter((b) => (b.ack && greyed(b.ack)) || !quietBox(conv, card, b)) };
}

export function CardAckAll({ t, boxes: card, compact, decides, onAck }: {
  t: OrgThread;
  boxes: Pick<CardBoxes, 'decision' | 'open' | 'earlier'>;
  /** The compact card (above a chat): never drawn there. */
  compact?: boolean;
  /** The card waits on his decision: its decision answers it. */
  decides?: boolean;
  onAck: (patch: OrgThreadPatch) => void;
}) {
  const m = useAckStaysFor(t.id);
  const opts = { compact, decides };
  const below = useKeysBelow();
  const greyed = (a: { id: string; at: string }) => boxGreyed(m, t.id, a.id, a.at);
  const conv = useConversations(t);
  const boxes = below ? cardKeyBoxes(conv, card, greyed) : card;
  // threads_request_response: a Request is one card with one Acknowledge, however many Responses it reads, so it counts once.
  const asRequests = useExperimental('threads_request_response') && below && !compact;
  const heads = asRequests ? requestHeads(t) : null;
  const keys = ({ left, written }: { left: boolean; written?: boolean }) => {
    const read = [...(boxes.decision ? [boxes.decision] : []), ...boxes.open].filter((b) => b.ack && !(left && greyed(b.ack)) && !(written && b.live));
    return { n: new Set(read.map((b) => drawnRun(t.id, b.key) ?? runOfBox(heads, b))).size, requests: read.every((b) => !!headOfBox(heads, b)) };
  };
  if (heads && keys({ left: false }).n < ACK_ALL_MIN) return null;
  // The card has the button: two or more boxes with their own Acknowledge, before his presses.
  if (!boxesAckAll(t, boxes, opts)) return null;
  // Those he has not greyed: the count follows his presses one by one, down to one.
  const left = boxesAckAll(t, boxes, { ...opts, min: 1, greyed });
  // Every box greyed by his presses: the button is off in its place, and counts none.
  if (!left) return <button type="button" className="btn btn-sm btn-primary org-thread-ack-all" data-testid="org-thread-ack-all-off" disabled tabIndex={-1}>All acknowledged</button>;
  // A box whose answer is still written (card-live-thread.ts) has no answer to read yet: never read by the button (ackAllNow).
  const all = ackAllNow(t, boxes, opts, greyed);
  // Only answers still written are left: the button's room, counted, not the sticky row's key
  // (org-threads.css reads .org-thread-ack-all), so it never covers the words being written.
  const own = heads ? keys({ left: true, written: !!all }) : { n: left.n, requests: false };
  const label = own.requests ? ackRequestsLabel : ackRepliesLabel;
  if (!all) return <LiveRoom primary all>{label(own.n)}</LiveRoom>;
  // An earlier update on screen that the newest one carries is read with it (thread-card-boxes.tsx `readsWith`): one more message
  // this key reads. It has no Acknowledge of its own, so where the key counts those (Requests) it adds none.
  const n = heads ? own.n : all.n + (below ? carriedShown(boxes, greyed) : 0);
  return (
    <button type="button" className="btn btn-sm btn-primary org-thread-ack-all" data-primary="" data-testid="org-thread-ack-all" data-n={n} onClick={() => onAck(all.patch)}>
      {label(n)}
    </button>
  );
}
