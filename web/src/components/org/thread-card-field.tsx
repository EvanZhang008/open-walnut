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
 * Where a send files is fixed at his first keystroke (card-field-target.ts; review r2 finding 1): the
 * open decision when the card holds one (its own send, registered in the card's slot: card-field-slot.ts),
 * else a reply to the newest message: the newest box that takes words as drawn (replyBoxOf, the box's
 * Follow up: its "Followed up" grey), else a plain Follow up of the card. While the field has words a quiet
 * line under it says where they go; a decision that is no longer open when he sends (answered elsewhere,
 * changed) makes them a reply, never an answer to a question he did not see when he began. In the stay
 * after his choice or reply the decision is answered: his words follow up the newest box.
 */
import { useEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, readDraft, readDraftJson, shownDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import type { CardLeave } from './useLeaveCard';
import type { useCardFieldSlot } from './card-field-slot';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { boxRefOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey, cardTargetKey, gatherCardDraft } from './thread-box-draft';
import { decisionOf, filesUnderOf, lockOf, parsedLock, sendTargetOf, targetLineOf, type FieldLock, type OpenDecision } from './card-field-target';
import { useCardGreyed, useChoiceHeld } from './useAckStay';
import { DECISION_FIELD } from './thread-decision-words';

export function CardField({ t, owner, leave, onFollowUp, boxes, slot }: {
  t: OrgThread; owner: Task | undefined; leave: CardLeave; onFollowUp: NonNullable<OnFollowUp>;
  /** The card's boxes (useCardBoxes): the newest one that takes words, as drawn, takes a reply. */
  boxes: CardBoxes<OrgThreadMessage>;
  /** The card's slot (useCardFieldSlot), provided around its boxes: the open decision registers there. */
  slot: ReturnType<typeof useCardFieldSlot>;
}) {
  const key = cardDraftKey(t.id);
  // Words an earlier version kept under a box's or the decision's own key: into the card's, before its composer reads it.
  useState(() => { gatherCardDraft(t.id, [...boxes.open, ...boxes.earlier].map((b) => b.key)); return null; });
  // His choice or reply holds the card (useAckStay.tsx): the decision is answered, his next words follow up.
  const held = useChoiceHeld(t.id);
  const open: OpenDecision | null = slot.open && !held ? decisionOf(t) : null;
  // Whether the field has words, and what they were begun for (kept beside the draft, so a reload keeps both).
  const [words, setWords] = useState(() => !!shownDraft(key).trim());
  const [lock, setLock] = useState<FieldLock | null>(() => {
    if (shownDraft(key).trim()) return parsedLock(readDraftJson(cardTargetKey(t.id)));
    if (readDraft(cardTargetKey(t.id))) clearDraft(cardTargetKey(t.id));
    return null;
  });
  const now = useRef({ open, lock });
  now.current = { open, lock };
  // Read at once by his next key, before the card draws again: one lock per start of words.
  const lockNow = (l: FieldLock | null) => {
    now.current = { ...now.current, lock: l };
    setLock(l);
    if (l) writeDraftJson(cardTargetKey(t.id), l); else clearDraft(cardTargetKey(t.id));
  };
  // The line his last send showed, its room kept (hidden) while the card stays greyed, so nothing below moves.
  const [kept, setKept] = useState<string | null>(null);
  const greyed = useCardGreyed(t.id);
  const wasGreyed = useRef(greyed);
  useEffect(() => { if (wasGreyed.current && !greyed) setKept(null); wasGreyed.current = greyed; }, [greyed]);
  // A reply he began for this decision elsewhere (the Inbox's ask, letter or Board choice field, under the
  // open decision's own key: card-field-slot.ts DecisionSend id): on the card's field once, while it holds
  // none, and then only there (review r2 finding 8).
  const openId = open ? slot.id : null;
  useEffect(() => {
    if (!openId || openId === key || shownDraft(key).trim()) return;
    const active = document.activeElement as HTMLElement | null;
    if (active?.getAttribute?.('data-draft-key') === key) return;
    const began = shownDraft(openId);
    if (!began.trim()) return;
    writeDraft(key, began);
    clearDraft(openId);
    setWords(true);
    lockNow(lockOf(now.current.open));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, key]);
  // The decision said its own "Not sent" (an ask's, a letter's, a Board choice's Failed line): none here too.
  const said = useRef(false);
  const drawnOr = () => ({ open: slot.slot.drawn.current ?? boxes.open });
  const target = sendTargetOf(lock, open, drawnOr());
  const line = targetLineOf(words, lock, open, target);
  return (
    <FollowUp threadId={t.id} title={t.title} owner={owner} failure={leave.failure} stayLive
      {...(open ? { placeholder: slot.placeholder ?? DECISION_FIELD } : {})}
      filesUnder={filesUnderOf(target)}
      quietFailure={() => said.current}
      note={line ? { text: line } : kept ? { text: kept, hidden: true } : null}
      onWords={(value) => {
        const has = !!value.trim();
        setKept(null);
        setWords(has);
        // From empty to words: what they are for is fixed now; emptied: free again.
        if (has && !now.current.lock) lockNow(lockOf(now.current.open));
        else if (!has && now.current.lock) lockNow(null);
      }}
      onSend={async (text, images) => {
        const at = now.current;
        const to = sendTargetOf(at.lock, at.open, drawnOr());
        const shown = targetLineOf(true, at.lock, at.open, to);
        const d = to.to === 'decision' ? slot.decision() : null;
        said.current = !!d?.saysFailure;
        const sent = d ? d.send(text, images)
          : to.to === 'box' ? (() => {
            const ref = boxRefOf(to.box);
            return leave.boxWords({ re: ref.re, seen: to.box.ack, key: to.box.key }, text, () => onFollowUp(t.id, text, images, ref));
          })()
          : leave.words('follow-up', text, () => onFollowUp(t.id, text, images));
        const ok = await sent;
        if (ok) { setWords(false); lockNow(null); setKept(shown); }
        return ok;
      }} />
  );
}
