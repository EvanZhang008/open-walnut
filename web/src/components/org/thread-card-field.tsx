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
 * after his choice or reply the decision is answered: his words follow up the newest box.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, readDraft, readDraftJson, shownDraft, subscribeDraft, writeDraft, writeDraftJson } from '@/utils/drafts';
import type { CardLeave } from './useLeaveCard';
import type { useCardFieldSlot } from './card-field-slot';
import { FollowUp, type OnFollowUp } from './thread-card-answer';
import { boxRefOf, replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey, cardMovedKey, cardTargetKey, gatherCardDraft } from './thread-box-draft';
import { decisionOf, filesUnderOf, lockOf, parsedLock, sameLock, sendTargetOf, targetLineOf, type FieldLock, type OpenDecision } from './card-field-target';
import { useDecisionWordsBack, useWordsAtEnd, type BoxReplyTo } from './thread-box-reply';
import { useCardGreyed, useCardStaying, useChoiceHeld, useHoldsPresses } from './useAckStay';
import { DECISION_FIELD } from './thread-decision-words';
import { useSending } from './thread-sending';
import { useFootSends } from './foot-sent';
import { boxesBesideSent, sentNow, withoutPlaced } from './sent-in-place';
import { useAckStaysOf } from './ack-stay-store';
import { useSeenAtPress } from './stay-seen';
import { asBegun, forgetBegun, noteBegun } from './words-begun';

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
  const toKey = cardTargetKey(t.id);
  // The lock kept beside the draft, as stored (undefined: none): the one read of it.
  const stored = (): unknown => readDraftJson<unknown>(toKey);
  // Words an earlier version kept under a box's or the decision's own key: into the card's, with what they were begun for, before its composer reads it.
  useState(() => { gatherCardDraft(t.id, [...boxes.open, ...boxes.earlier].map((b) => b.key), decisionOf(t)); return null; });
  // His choice or reply holds the card (useAckStay.tsx): the decision is answered, his next words follow up.
  const held = useChoiceHeld(t.id);
  const open: OpenDecision | null = slot.open && !held ? decisionOf(t) : null;
  // Whether the field has words, and what they were begun for (kept beside the draft, so a reload keeps both).
  const [words, setWords] = useState(() => !!shownDraft(key).trim());
  const [lock, setLock] = useState<FieldLock | null>(() => {
    if (!shownDraft(key).trim()) return null;
    // Words under the card's key with no lock: an older version's Follow up kept them there, a follow-up (written below).
    return parsedLock(stored()) ?? lockOf(null);
  });
  const now = useRef({ open, lock });
  now.current = { open, lock };
  // The words the field shows now (FollowUp onWords), whether a send of its words is on its way, and
  // whether words came into it while that send was out (he typed again before it was taken).
  const shows = useRef(shownDraft(key));
  const sending = useRef(false);
  const during = useRef(false);
  // Read at once by the next change, before the card draws again: one lock per start of words.
  const lockNow = (l: FieldLock | null) => {
    now.current = { ...now.current, lock: l };
    setLock(l);
    if (l) writeDraftJson(toKey, l); else clearDraft(toKey);
  };
  // The stored lock agrees with the field at mount: none while it is empty, one beside words (outside the render: its write reaches other boxes).
  useEffect(() => {
    const l = now.current.lock;
    const was = stored();
    if (!l && was !== undefined) clearDraft(toKey);
    else if (l && !sameLock(parsedLock(was), l)) writeDraftJson(toKey, l);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toKey]);
  // What his words were begun for, written in another tab, window or device (the drafts store mirrors the
  // key, and the server's copy can land after this mounts): this field follows it while it shows words.
  // Taken away there while words stay here (that window sent or emptied its own): words keep one.
  useEffect(() => subscribeDraft(toKey, () => {
    if (sending.current || !shows.current.trim()) return;
    const l = parsedLock(stored());
    if (!l) lockNow(now.current.lock ?? lockOf(now.current.open));
    else if (!sameLock(l, now.current.lock)) { now.current = { ...now.current, lock: l }; setLock(l); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [toKey]);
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
  // His reply in that slot from his Send on (the field emptied; words he types again take it back), marked, till the card's next update or its stay's end (thread-sending.tsx); a decision's answer draws its own line.
  // Where the list holds his presses that line is their place on the card, and their box is left out while it says nothing more (sent-in-place.ts).
  const drawn = useMemo(() => withoutPlaced(t, slot.sent, boxesBesideSent(boxes, slot.sent).said), [t, slot.sent, boxes]);
  const reply = useSending(drawn, staying, useAckStaysOf((m) => m.stays.has(t.id)));
  const { places } = reply, stand = slot.slot.sent;
  useLayoutEffect(() => { for (const s of places) stand(s, true); return () => { for (const s of places) stand(s, false); }; }, [places, stand]);
  // In a list that holds his presses his answer greys the card as it stood at his press: the decision draws no answered
  // line there, so this field's note says his words for it too, or they were nowhere (the user, 2026-12-23).
  const holds = useHoldsPresses();
  const foot = useFootSends(t, slot, key, asMessages);
  // Whether the field shows words now, any way they came: `words` holds his sent words' lock until the send settles.
  const [showing, setShowing] = useState(() => !!shownDraft(key).trim());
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
    lockNow(lockOf(now.current.open));
    shows.current = began;
    writeDraft(key, began);
    clearDraft(openId);
    setWords(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, key]);
  useDecisionWordsBack(t.id, boxes.decision);
  const cardNow = useSeenAtPress(t.id);
  // The decision said its own "Not sent" (an ask's, a letter's, a Board choice's Failed line): none here too.
  const said = useRef(false);
  const drawnOr = () => ({ open: slot.slot.drawn.current ?? boxes.open });
  const target = sendTargetOf(lock, open, drawnOr());
  const line = targetLineOf(words, lock, open, target);
  // The note's room is always there under the field, hidden while there is nothing to say: the line his
  // first word brings fills it in and moves nothing below (2026-12-23, the live page: the card below went
  // down about 20 px at the first word he dictated). The words it would show, so it is as tall as they are.
  const room = { text: kept && staying ? kept : targetLineOf(true, lock, open, target) ?? '', hidden: true };
  return (<>
    {brought}
    <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} stayLive held={places.length > 0 || foot.tall}
      {...(open ? { placeholder: slot.placeholder ?? DECISION_FIELD } : {})}
      filesUnder={filesUnderOf(target)}
      quietFailure={() => said.current}
      answers={() => sendTargetOf(now.current.lock, now.current.open, drawnOr()).to === 'decision'}
      note={reply.text && reply.mark && !showing ? { text: reply.text, mark: reply.mark, earlier: reply.earlier } : line ? { text: line } : room}
      onWords={(value) => {
        // Any way words come (his keys, dictation, another window, the server's copy): review r3 finding 1.
        shows.current = value;
        const has = !!value.trim();
        setShowing(has);
        if (has) setKept(null);
        // A send on its way owns its words' lock until it settles (the composer empties as it sends).
        if (sending.current) { during.current = has; if (has) setWords(true); return; }
        setWords(has);
        noteBegun(key, value, replyBoxOf(drawnOr()), cardNow());
        // From empty to words: what they are for is fixed now (as another window fixed it, when it did); emptied: free again.
        if (has && !now.current.lock) lockNow(parsedLock(stored()) ?? lockOf(now.current.open));
        else if (!has && now.current.lock) lockNow(null);
      }}
      onSend={async (text, images) => {
        const at = now.current;
        const to = sendTargetOf(at.lock, at.open, drawnOr());
        const shown = targetLineOf(true, at.lock, at.open, to);
        const d = to.to === 'decision' ? slot.decision() : null;
        said.current = !!d?.saysFailure;
        const box = to.to === 'box' ? asBegun(key, to.box) : null;
        const asMessage = d ? null : foot.send(text, images, box);
        const lined = !asMessage && (!d || holds);
        if (lined) reply.begin(text, !d && holds ? sentNow(t, text, 0, !!images?.length) : undefined);
        sending.current = true;
        during.current = false;
        let ok = false;
        try {
          ok = await (d ? d.send(text, images, key)
            : box ? (() => {
              const ref = boxRefOf(box, t.messages);
              return leave.boxWords({ re: ref.re, seen: box.ack, key: box.key }, text, () => onFollowUp(t.id, text, images, ref));
            })()
            : leave.words('follow-up', text, () => onFollowUp(t.id, text, images)));
        } catch (e) { foot.failed(asMessage); if (lined) reply.failed(); throw e; } finally { sending.current = false; }
        if (!ok) foot.failed(asMessage);
        if (lined) { if (ok) reply.taken(); else reply.failed(); }
        if (!ok) {
          // Not taken: his words come back with what they were begun for.
          if (now.current.lock && stored() === undefined) writeDraftJson(toKey, now.current.lock);
          return ok;
        }
        forgetBegun(key);
        // Words he typed while it was on its way are a new start: locked now, with their line.
        if (during.current && shows.current.trim()) { setWords(true); lockNow(lockOf(now.current.open)); noteBegun(key, shows.current, replyBoxOf(drawnOr()), cardNow()); return ok; }
        setWords(false);
        lockNow(null);
        if (greyedNow.current) setKept(shown);
        return ok;
      }} />
  </>);
}
