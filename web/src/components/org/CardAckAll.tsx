/**
 * The card's own button on a card drawn as boxes, beside each box's own Acknowledge (2026-12-08, his
 * yes to both): "Acknowledge n replies" (thread-card-ack.ts boxesAckAll, ackRepliesLabel), the card's
 * primary button in its actions row, where a card without boxes draws its Acknowledge. Its press is the
 * card's own (no box): one write reading every open box drawn with an Acknowledge, so a list greys the
 * card whole in place for the stay (useAckStay.tsx `whole`). The count follows the boxes he greyed one by
 * one; at one left the button goes and that box's own Acknowledge is the last, its room kept (hidden, as
 * a greyed card keeps the room of its controls), so the card and the rows below never move. A reply written
 * into one of its boxes is counted, its room kept (card-live-words.tsx LiveRoom). Drawn by OrgThreads.tsx
 * ThreadCard and PoppedThreadCard.tsx (tests/web/card-ack-all-guard.test.ts).
 */
import { useContext } from 'react';
import type { OrgThreadPatch } from '@/api/org-threads';
import { boxGreyed } from './ack-stay';
import { boxesAckAll, ackRepliesLabel } from './thread-card-ack';
import type { CardBoxes } from './thread-card-boxes-model';
import { AckStayContext } from './useAckStay';
import { isLiveText } from './card-live-thread';
import { LiveRoom } from './card-live-words';

export function CardAckAll({ t, boxes, compact, decides, onAck }: {
  t: { id: string; closed?: unknown };
  boxes: Pick<CardBoxes, 'decision' | 'open'>;
  /** The compact card (above a chat): never drawn there. */
  compact?: boolean;
  /** The card waits on his decision: its decision answers it. */
  decides?: boolean;
  onAck: (patch: OrgThreadPatch) => void;
}) {
  const m = useContext(AckStayContext);
  const opts = { compact, decides };
  // A box whose answer is still written (card-live-thread.ts) has no answer to read yet: never read by the button.
  const liveAck = (a: { id: string }) => [...(boxes.decision ? [boxes.decision] : []), ...boxes.open].some((b) => b.ack?.id === a.id && isLiveText(b.text));
  const all = boxesAckAll(t, boxes, { ...opts, greyed: (a) => liveAck(a) || boxGreyed(m, t.id, a.id, a.at) });
  if (!all) {
    const had = boxesAckAll(t, boxes, opts);
    if (!had) return null;
    // Only the answer being written brings the button: its room, which is not the sticky row's key
    // (org-threads.css reads .org-thread-ack-all), so it never covers the words being written.
    if (!boxesAckAll(t, boxes, { ...opts, greyed: liveAck })) return <LiveRoom className="btn btn-sm btn-primary">{ackRepliesLabel(had.n)}</LiveRoom>;
    // Boxes of a card that had the button are greyed (his presses one by one) and fewer than two are left:
    // the button goes, its room stays.
    return <button type="button" className="btn btn-sm btn-primary org-thread-ack-all" disabled tabIndex={-1} aria-hidden="true" style={{ visibility: 'hidden' }}>{ackRepliesLabel(had.n)}</button>;
  }
  return (
    <button type="button" className="btn btn-sm btn-primary org-thread-ack-all" data-primary="" data-testid="org-thread-ack-all" data-n={all.n} onClick={() => onAck(all.patch)}>
      {ackRepliesLabel(all.n)}
    </button>
  );
}
