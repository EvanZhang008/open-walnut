/**
 * A thread card's own reply field (threads_box_input: the one field is the CARD's, never a box's), for a
 * card that asks nothing. While the card waits on a decision it is not drawn: a typed answer is the last
 * option of the decision, in its box (card-foot-field.ts says when). Drawn once, at the card's end, after its last box (thread-card-decision.tsx), with
 * ONE draft key per card (thread-box-draft.ts cardDraftKey). It does not unmount as newer boxes come, nor
 * greyed (it stays live: FollowUp stayLive), so the focus, caret and words never move or split.
 *
 * A send is a reply to the newest message: the newest box that takes words as drawn (replyBoxOf, the box's
 * Follow up: its "Followed up" grey), else a plain Follow up of the card. It never answers a decision. While the
 * field has words a quiet line under it says where they go; words begun for a question that is no longer open
 * stand over it in the field of their own key (thread-box-reply.tsx WordsAtEnd). With no box that takes them and a question that came during
 * typing, they name that question's own box (words-begun.ts lineBoxOf).
 */
import { useEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { CardLeave } from './useLeaveCard';
import { useAtEnd, type useCardFieldSlot } from './card-field-slot';
import { saysSame, useFootField } from './card-foot-field';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey, gatherCardDraft } from './thread-box-draft';
import { asAsked } from './kept-question';
import { decisionOf, filesUnderOf, lockOf, sendTargetOf, targetLineOf } from './card-field-target';
import { useFieldLock } from './card-field-lock';
import { boxReplyRef } from './box-reply-ref';
import { replyFromBox, useDecisionWordsBack, WordsAtEnd, type BoxReplyTo } from './thread-box-reply';
import { useCardGreyed, useCardStaying, useHoldsPresses } from './useAckStay';
import { noteOf, useFieldSaid } from './thread-sending';
import { useFootSends } from './foot-sent';
import { useSeenAtPress } from './stay-seen';
import { hadTo, lineBoxOf } from './words-begun';

interface CardFieldProps {
  t: OrgThread; owner: Task | undefined; leave: CardLeave; onFollowUp: NonNullable<OnFollowUp>;
  /** The card's boxes (useCardBoxes): the newest one that takes words, as drawn, takes a reply. */
  boxes: CardBoxes<OrgThreadMessage>;
  /** The card waits on a decision, whose box has its own field. */
  asks: boolean;
  /** The card's slot (useCardFieldSlot), provided around its boxes. */
  slot: ReturnType<typeof useCardFieldSlot>;
  /** How a Reply of the card is sent: words on a thread merged into it, or for a question it asks no more, over this field (WordsAtEnd). */
  reply: BoxReplyTo | null;
  /** The card draws Requests: what is sent here is a message of one at once (foot-sent.ts). */
  asMessages?: boolean;
  /** The card draws one question of those that wait (WordsAtEnd). */
  one?: boolean;
}

export function CardField(p: CardFieldProps) {
  const draws = useFootField(p.t.id, p.slot.slot, p.slot.sent, p.asks ? decisionOf(asAsked(p.t)) : null, saysSame(useAtEnd(p.slot.slot), p.slot.slot.drawn.current ?? p.boxes.open));
  useDecisionWordsBack(p.t.id, p.boxes.decision);
  return <><WordsAtEnd t={p.t} asks={p.asks} one={p.one} boxes={p.boxes} to={p.reply} />{draws && <Field {...p} />}</>;
}

function Field({ t, owner, leave, onFollowUp, boxes, asks, slot, asMessages = false }: CardFieldProps) {
  const key = cardDraftKey(t.id);
  // Words an earlier version kept under a box's own key, into the card's, with what they were begun for, before its composer reads it.
  useState(() => { gatherCardDraft(t.id, [...boxes.open, ...boxes.earlier].map((b) => b.key)); return null; });
  const drawnOr = () => ({ open: slot.slot.drawn.current ?? boxes.open });
  const cardNow = useSeenAtPress(t.id);
  // What the words in it were begun for, kept beside the draft, so a reload and another window keep it (card-field-lock.ts).
  // Words under the card's key with no lock: an older version's Follow up kept them there, a follow-up.
  const field = useFieldLock(t.id, null, () => ({ box: replyBoxOf(drawnOr()), card: cardNow(), drewTo: hadTo(t) }), lockOf(null));
  const { lock, words } = field;
  // The line the last send showed, its room kept (hidden) while the card stays where the press left it
  // (greyed whole, then live and held in its place after news till it is let go), so nothing below
  // moves (thread-list-every-press-stays.spec.ts: without the room, the card's end would rise when news
  // ends the grey). The slot keeps its room at every other time too (`room`
  // below), so no end of a stay takes any away.
  const [kept, setKept] = useState<string | null>(null);
  const greyed = useCardGreyed(t.id);
  const greyedNow = useRef(greyed);
  greyedNow.current = greyed;
  const staying = useCardStaying(t.id);
  useEffect(() => { if (!staying) setKept(null); }, [staying]);
  // The sent reply in that slot from Send on (the field emptied), marked, and kept during further typing so that sent words are always visible on the card, till the card's next update or its stay's end (thread-sending.tsx).
  const reply = useFieldSaid(t, boxes, slot);
  const holds = useHoldsPresses();
  const foot = useFootSends(t, slot, key, asMessages);
  const target = sendTargetOf(lock, null, drawnOr());
  const line = targetLineOf(words, lock, null, target), goneLine = target.to !== 'decision' && target.gone ? line : null;
  // The note's room is always there under the field, hidden while there is nothing to say: the line the
  // first word brings, typed or dictated, fills it in and does not push the card below down. The words it would show, so it is as tall as they are.
  const room = { text: kept && staying ? kept : targetLineOf(true, lock, null, target) ?? '', hidden: true };
  return (
    <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} stayLive held={reply.places.length > 0 || foot.tall}
      filesUnder={filesUnderOf(target)}
      // Words typed for a question that is gone say so first, whatever else was sent.
      note={(goneLine ? { text: goneLine } : null) ?? noteOf([...foot.far, ...reply.lines]) ?? (line ? { text: line } : room)}
      onWords={(value) => {
        // Any way words come (keys, dictation, another window, the server's copy).
        if (value.trim()) setKept(null);
        field.onWords(value);
      }}
      onSend={async (text, images) => {
        const at = field.at(), shown = targetLineOf(true, at, null, sendTargetOf(at, null, drawnOr()));
        const box = lineBoxOf(key, { ...drawnOr(), decision: boxes.decision }, asks);
        // A question that came since he began is not what they answer: the send says how far the card went then (core/org/request-replied.ts askedSince).
        const before = hadTo(t, key);
        const asMessage = foot.send(text, images, box);
        const sent = asMessage ? null : reply.begin(text, { from: holds ? 'line' : 'answer', pictures: !!images?.length, re: box ? boxReplyRef(t, box)?.re : undefined });
        let ok = false;
        try {
          ok = await field.send(() => (box ? replyFromBox(leave, t, box, text, (ref) => onFollowUp(t.id, text, images, ref))
            : leave.words('follow-up', text, () => onFollowUp(t.id, text, images, undefined, undefined, undefined, before ? { drewTo: before } : undefined))));
        } catch (e) { foot.failed(asMessage); reply.failed(sent); throw e; }
        if (ok) foot.taken(asMessage); else foot.failed(asMessage);
        if (ok) reply.taken(sent); else reply.failed(sent);
        if (ok && !field.typing() && greyedNow.current) setKept(shown);
        return ok;
      }} />
  );
}
