/**
 * A thread card's ONE reply field (threads_box_input; 2026-12-20, the task owner's decision after review
 * r1: the one field is the CARD's, never a box's). The user's rule: every card has exactly one usable
 * reply place (12-18). Drawn once, at the card's end, after its last box (thread-card-decision.tsx draws
 * it in the one place every decision kind draws its boxes, so it sits right under the decision's options),
 * with ONE draft key per card (thread-box-draft.ts cardDraftKey). It never unmounts while the card is
 * drawn: not when a newer box comes, not when the decision changes kind (held, a step behind, the
 * thread's own), not in the stay after his choice, not greyed (it stays live: FollowUp stayLive). So his
 * focus, caret and words never move or split.
 *
 * Where a send files is read at his send, never at the drawing: the open decision when the card holds
 * one (its own send, registered in the card's slot: card-field-slot.ts), else the newest box that takes
 * words (replyBoxOf, the box's Follow up: its "Followed up" grey), else a plain Follow up of the card. In
 * the stay after his choice or reply the decision is answered: words then follow up the newest box. A
 * reply aimed at an older message comes later with reply-to.
 */
import { useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardLeave } from './useLeaveCard';
import type { useCardFieldSlot } from './card-field-slot';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { boxRefOf, replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { gatherCardDraft } from './thread-box-draft';
import { useChoiceHeld } from './useAckStay';
import { DECISION_FIELD } from './thread-decision-words';

/** Where a send goes now: the decision, a box's key, or the card (FollowUp `filesUnder`). */
export function filesUnderOf(b: Pick<CardBoxes<OrgThreadMessage>, 'open'>, decides: boolean): string {
  return decides ? 'decision' : replyBoxOf(b)?.key ?? 'card';
}

export function CardField({ t, owner, leave, onFollowUp, boxes, slot }: {
  t: OrgThread; owner: Task | undefined; leave: CardLeave; onFollowUp: NonNullable<OnFollowUp>;
  /** The card's boxes (useCardBoxes): the newest one that takes words is read at each send. */
  boxes: CardBoxes<OrgThreadMessage>;
  /** The card's slot (useCardFieldSlot), provided around its boxes: the open decision registers there. */
  slot: ReturnType<typeof useCardFieldSlot>;
}) {
  // Words an earlier version kept under a box's or the decision's own key: into the card's, before its composer reads it.
  useState(() => { gatherCardDraft(t.id, [...boxes.open, ...boxes.earlier].map((b) => b.key)); return null; });
  // His choice or reply holds the card (useAckStay.tsx): the decision is answered, his next words follow up.
  const held = useChoiceHeld(t.id);
  const now = useRef({ boxes, held });
  now.current = { boxes, held };
  // The decision said its own "Not sent" (an ask's, a letter's, a Board choice's Failed line): none here too.
  const said = useRef(false);
  const decides = slot.open && !held;
  return (
    <FollowUp threadId={t.id} title={t.title} owner={owner} failure={leave.failure} stayLive
      {...(decides ? { placeholder: slot.placeholder ?? DECISION_FIELD } : {})}
      filesUnder={filesUnderOf(boxes, decides)}
      quietFailure={() => said.current}
      onSend={(text, images) => {
        const at = now.current;
        const d = at.held ? null : slot.decision();
        said.current = !!d?.saysFailure;
        if (d) return d.send(text, images);
        const box = replyBoxOf(at.boxes);
        if (box) {
          const ref = boxRefOf(box);
          return leave.boxWords({ re: ref.re, seen: box.ack, key: box.key }, text, () => onFollowUp(t.id, text, images, ref));
        }
        return leave.words('follow-up', text, () => onFollowUp(t.id, text, images));
      }} />
  );
}
