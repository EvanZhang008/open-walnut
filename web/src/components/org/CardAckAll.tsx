/**
 * The card's own button on a card drawn as boxes, beside each box's own Acknowledge (2026-12-08, his
 * yes to both): "Acknowledge n replies" (thread-card-ack.ts boxesAckAll, ackRepliesLabel), the card's
 * primary button in its actions row, where a card without boxes draws its Acknowledge. Its press is the
 * card's own (no box): one write reading every open box drawn with an Acknowledge, so a list greys the
 * card whole in place for the stay (useAckStay.tsx `whole`). The count follows the boxes he greyed one by
 * one; at one left the button goes and that box's own Acknowledge is the last. Drawn by OrgThreads.tsx
 * ThreadCard and PoppedThreadCard.tsx (tests/web/card-ack-all-guard.test.ts).
 */
import { useContext } from 'react';
import type { OrgThreadPatch } from '@/api/org-threads';
import { boxGreyed } from './ack-stay';
import { boxesAckAll, ackRepliesLabel } from './thread-card-ack';
import type { CardBoxes } from './thread-card-boxes-model';
import { AckStayContext } from './useAckStay';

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
  const all = boxesAckAll(t, boxes, { compact, decides, greyed: (a) => boxGreyed(m, t.id, a.id, a.at) });
  if (!all) return null;
  return (
    <button type="button" className="btn btn-sm btn-primary org-thread-ack-all" data-primary="" data-testid="org-thread-ack-all" data-n={all.n} onClick={() => onAck(all.patch)}>
      {ackRepliesLabel(all.n)}
    </button>
  );
}
