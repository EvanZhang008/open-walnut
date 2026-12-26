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
 * Where a send files is fixed when the field's words begin (card-field-target.ts; review r2 finding 1),
 * however they come: his first keystroke, dictation, or words another tab, window or device wrote under
 * the card's key, with the lock that window took (cardTargetKey, followed here; review r3 finding 1). The
 * open decision when the card holds one (its own send, registered in the card's slot: card-field-slot.ts),
 * else a reply to the newest message: the newest box that takes words as drawn (replyBoxOf, the box's
 * Follow up: its "Followed up" grey), else a plain Follow up of the card. While the field has words a quiet
 * line under it says where they go; a decision that is no longer open when he sends (answered elsewhere,
 * changed) makes them a reply, never an answer to a question he did not see when he began. In the stay
 * after his choice or reply the decision is answered: his words follow up the newest box. With no box that takes
 * them and a question that came as he typed, they name that question's own box (words-begun.ts lineBoxOf).
 */
import { useEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, readDraft, shownDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import type { CardLeave } from './useLeaveCard';
import type { useCardFieldSlot } from './card-field-slot';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey, cardMovedKey, cardTargetKey, gatherCardDraft } from './thread-box-draft';
import { decisionOf, filesUnderOf, lockOf, sendTargetOf, targetLineOf, type OpenDecision } from './card-field-target';
import { useFieldLock } from './card-field-lock';
import { boxReplyRef } from './box-reply-ref';
import { replyFromBox, useDecisionWordsBack, useWordsAtEnd, type BoxReplyTo } from './thread-box-reply';
import { useCardGreyed, useCardStaying, useChoiceHeld, useHoldsPresses } from './useAckStay';
import { DECISION_FIELD } from './thread-decision-words';
import { noteOf, useFieldSaid } from './thread-sending';
import { useFootSends } from './foot-sent';
import { useSeenAtPress } from './stay-seen';
import { lineBoxOf } from './words-begun';

/** The draft key of the field that holds the focus in this window, if any. */
const focusedKey = (): string | null => (document.activeElement as HTMLElement | null)?.getAttribute?.('data-draft-key') ?? null;

export function CardField({ t, owner, leave, onFollowUp, boxes, slot, reply: to, asMessages = false }: {
  t: OrgThread; owner: Task | undefined; leave: CardLeave; onFollowUp: NonNullable<OnFollowUp>;
  /** The card's boxes (useCardBoxes): the newest one that takes words, as drawn, takes a reply. */
  boxes: CardBoxes<OrgThreadMessage>;
  /** The card's slot (useCardFieldSlot), provided around its boxes: the open decision registers there. */
  slot: ReturnType<typeof useCardFieldSlot>;
  /** How a Reply of the card is sent: his words on a thread merged into it, over this field (useWordsAtEnd). */
  reply: BoxReplyTo | null;
  /** The card draws his Requests: what he sends here is a message of one at once (foot-sent.ts). */
  asMessages?: boolean;
}) {
  const brought = useWordsAtEnd(t, boxes, to);
  const key = cardDraftKey(t.id);
  // Words an earlier version kept under a box's or the decision's own key: into the card's, with what they were begun for, before its composer reads it.
  useState(() => { gatherCardDraft(t.id, [...boxes.open, ...boxes.earlier].map((b) => b.key), decisionOf(t)); return null; });
  // His choice or reply holds the card (useAckStay.tsx): the decision is answered, his next words follow up.
  const held = useChoiceHeld(t.id);
  const open: OpenDecision | null = slot.open && !held ? decisionOf(t) : null;
  const drawnOr = () => ({ open: slot.slot.drawn.current ?? boxes.open });
  const cardNow = useSeenAtPress(t.id);
  // What the words in it were begun for, kept beside the draft, so a reload and another window keep it (card-field-lock.ts).
  // Words under the card's key with no lock: an older version's Follow up kept them there, a follow-up.
  const field = useFieldLock(t.id, open, () => ({ box: replyBoxOf(drawnOr()), card: cardNow() }), lockOf(null));
  const { lock, words } = field;
  const openNow = useRef(open);
  openNow.current = open;
  // The line his last send showed, its room kept (hidden) while the card stays where his press left it
  // (greyed whole, then live and held in its place after news till he lets it go), so nothing below
  // moves (review r3 finding 5; 2026-12-21, thread-list-every-press-stays.spec.ts: news ended the grey and
  // the card's end rose 22 px as that room went). The slot keeps its room at every other time too (`room`
  // below), so no end of a stay takes any away.
  const [kept, setKept] = useState<string | null>(null);
  const greyed = useCardGreyed(t.id);
  const greyedNow = useRef(greyed);
  greyedNow.current = greyed;
  const staying = useCardStaying(t.id);
  useEffect(() => { if (!staying) setKept(null); }, [staying]);
  // His reply in that slot from his Send on (the field emptied), marked, as he types on too (2026-12-25: he typed again, and what he had sent was nowhere on the card), till the card's next update or its stay's end (thread-sending.tsx); a decision's answer draws its own line.
  const reply = useFieldSaid(t, boxes, slot);
  // In a list that holds his presses his answer greys the card as it stood at his press: the decision draws no answered
  // line there, so this field's note says his words for it too, or they were nowhere (the user, 2026-12-23).
  const holds = useHoldsPresses();
  const foot = useFootSends(t, slot, key, asMessages);
  // A reply he began for this decision elsewhere (the Inbox's ask, letter or Board choice field, under the
  // open decision's own key: card-field-slot.ts DecisionSend id): on the card's field once per decision
  // (cardMovedKey), while it holds none, and then only there (review r2 finding 8, r3 finding 4). Never
  // while he types in that field here: a focused box keeps its words, and they would show in two fields.
  const openId = open ? slot.id : null;
  useEffect(() => {
    if (!openId || openId === key || shownDraft(key).trim() || readDraft(cardMovedKey(t.id)) === openId) return;
    const typing = focusedKey();
    if (typing === key || typing === openId) return;
    const began = shownDraft(openId);
    if (!began.trim()) return;
    writeDraft(cardMovedKey(t.id), openId);
    writeDraftJson(cardTargetKey(t.id), lockOf(openNow.current));
    writeDraft(key, began);
    clearDraft(openId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, key]);
  useDecisionWordsBack(t.id, boxes.decision);
  // The decision said its own "Not sent" (an ask's, a letter's, a Board choice's Failed line): none here too.
  const said = useRef(false);
  const target = sendTargetOf(lock, open, drawnOr());
  const line = targetLineOf(words, lock, open, target), goneLine = target.to !== 'decision' && target.gone ? line : null;
  // The note's room is always there under the field, hidden while there is nothing to say: the line his
  // first word brings fills it in and moves nothing below (2026-12-23, the live page: the card below went
  // down about 20 px at the first word he dictated). The words it would show, so it is as tall as they are.
  const room = { text: kept && staying ? kept : targetLineOf(true, lock, open, target) ?? '', hidden: true };
  return (<>
    {brought}
    <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} stayLive held={reply.places.length > 0 || foot.tall}
      {...(open ? { placeholder: slot.placeholder ?? DECISION_FIELD } : {})}
      filesUnder={filesUnderOf(target)}
      quietFailure={() => said.current}
      answers={() => sendTargetOf(field.at(), openNow.current, drawnOr()).to === 'decision'}
      // Words he types for a question that is gone say so first, whatever else he sent.
      note={(goneLine ? { text: goneLine } : null) ?? noteOf([...foot.far, ...reply.lines]) ?? (line ? { text: line } : room)}
      onWords={(value) => {
        // Any way words come (his keys, dictation, another window, the server's copy): review r3 finding 1.
        if (value.trim()) setKept(null);
        field.onWords(value);
      }}
      onSend={async (text, images) => {
        const at = field.at(), asks = openNow.current;
        const to = sendTargetOf(at, asks, drawnOr());
        const shown = targetLineOf(true, at, asks, to);
        const d = to.to === 'decision' ? slot.decision() : null;
        said.current = !!d?.saysFailure;
        const box = d || to.to === 'decision' ? null : lineBoxOf(key, { ...drawnOr(), decision: boxes.decision }, !!asks);
        const asMessage = d ? null : foot.send(text, images, box);
        const sent = !asMessage && (!d || holds) ? reply.begin(text, { from: !d && holds ? 'line' : 'answer', pictures: !!images?.length, re: box ? boxReplyRef(t, box)?.re : undefined }) : null;
        let ok = false;
        try {
          ok = await field.send(() => (d ? d.send(text, images, key)
            : box ? replyFromBox(leave, t, box, text, (ref) => onFollowUp(t.id, text, images, ref))
            : leave.words('follow-up', text, () => onFollowUp(t.id, text, images))));
        } catch (e) { foot.failed(asMessage); reply.failed(sent); throw e; }
        if (!ok) foot.failed(asMessage);
        else foot.taken(asMessage);
        if (ok) reply.taken(sent); else reply.failed(sent);
        if (ok && !field.typing() && greyedNow.current) setKept(shown);
        return ok;
      }} />
  </>);
}
