/**
 * His Reply on ANY conversation of a boxed card, whatever its status (threads_box_input; 2026-12-22, the
 * user: he must be able to reply to every conversation at any time, an acknowledged one too). While a
 * decision was open the card's one field answered it, and no other box had a way to reply.
 *
 * Every box's foot has a quiet Reply key (answer, waiting, update, first post, decision, combined; behind
 * Earlier; greyed in its stay), the one drawn by useBoxReply for every card kind. Its press opens a field
 * under that box, focused, and nothing above it moves. A box the card's resting field already files under
 * gets the focus there instead: no second field. The words go as a Follow up of that box by the path that
 * exists (core/org/thread-box-follow-up.ts): they name it, read only it, and never answer or close the
 * open decision. A closed card takes no box, so there they are filed as its Follow up always was.
 *
 * The words are kept under the box's own key until sent, and a card drawn again with words there shows
 * the field again. Escape or a second press closes an empty field. As his Send goes the focus moves to the
 * box's Reply key, never to the card's resting field: his next words there would answer the decision.
 * Guard: tests/web/thread-box-reply.test.ts (every status and every kind of box has the key).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { draftKey, shownDraft } from '@/utils/drafts';
import { jumpTo } from '@/hooks/scroll-jump';
import { typingOutside } from '@/utils/focus-unless-typing';
import { insideAwayHome } from '@/utils/home-away';
import { STAY_LIVE } from '@/utils/stay-live';
import { namesBoxOf, takesBoxInput } from '../../../../src/core/org/thread-box-follow-up';
import { firstWords, pinReply } from './card-field-target';
import { FollowUp } from './thread-card-answer';
import { boxRefOf, type CardBox } from './thread-card-boxes-model';
import type { ThreadBox } from './thread-follow-up-send';
import type { CardLeave } from './useLeaveCard';

type Box = CardBox<OrgThreadMessage>;

/** How a card sends his words from one of its boxes, and the node whose card it is. None: nothing can take them. */
export interface BoxReplyTo {
  owner: Task | undefined;
  send: (b: Box, text: string, images?: ImageAttachment[]) => Promise<boolean>;
}

/** Where a box's own reply waits until sent: never the key of an older version's box field, which the card's field gathers (thread-box-draft.ts). */
export const boxReplyDraftKey = (threadId: string, key: string): string => draftKey('thread-follow', threadId, 'reply', key);

/**
 * What a reply from box `b` names: the box, and the time its Acknowledge drew when it has one. A box with
 * no id of its own on the thread (a decision drawn apart) names the summary, so the words still go as a
 * box's, which the server never takes for the decision's answer. None on a closed thread. Pure.
 */
export function boxReplyRef(t: OrgThread, b: Pick<Box, 'ackId' | 'ack'>): ThreadBox | undefined {
  if (!takesBoxInput(t)) return undefined;
  return namesBoxOf(t, b.ackId) ? boxRefOf(b) : { re: 'description' };
}

/** His words from box `b`, through the card's one leave path; `send` gets what they name. */
export function replyFromBox(leave: CardLeave, t: OrgThread, b: Box, text: string, send: (box?: ThreadBox) => Promise<boolean>): Promise<boolean> {
  const ref = boxReplyRef(t, b);
  return ref
    ? leave.boxWords({ re: ref.re, seen: ref.at === undefined ? null : b.ack, key: b.key }, text, () => send(ref))
    : leave.words('follow-up', text, () => send());
}

const fieldIn = (el: Element | null | undefined) => el?.querySelector<HTMLTextAreaElement>('textarea') ?? null;
/** The focus into `field`, brought into view the way every jump of a Threads list is (the list's keepers told first). */
const goTo = (field: HTMLTextAreaElement | null) => { if (!field) return; field.focus({ preventScroll: true }); jumpTo(field, { block: 'nearest' }); };

/** The card's resting field, when a send from it files under this box now and he can type in it: the card's one field, or the decision's own: in its box, or at the end of a card of a task below (threads_keys_below). */
function restingField(key: HTMLElement, b: Box): HTMLTextAreaElement | null {
  const card = key.closest('[data-testid="org-thread"]');
  const under = b.kind === 'decision' ? 'decision' : b.key;
  const one = Array.from(card?.querySelectorAll<HTMLElement>('.is-card-field[data-files-under]') ?? []).find((f) => f.dataset.filesUnder === under);
  const field = fieldIn(one) ?? (b.kind === 'decision' ? fieldIn(key.closest('[data-testid="org-thread-entry"]')) ?? fieldIn(card?.querySelector('.is-popped .ask-card > .ask-card-answer')) : null);
  return field && (insideAwayHome(field) || getComputedStyle(field).visibility !== 'hidden') ? field : null;
}

/** Box `b`'s Reply: its key, for the box's foot, and its field, under that foot while open. Neither with nothing to take the words, nor on new words alone of a box held above (`part`: that box has them). */
export function useBoxReply(t: OrgThread, b: Box, to: BoxReplyTo | null | undefined): { key: ReactNode; field: ReactNode } {
  const draft = boxReplyDraftKey(t.id, b.key);
  const [open, setOpen] = useState(() => !!shownDraft(draft).trim());
  // Each press that opens it puts the focus in it, once it is drawn; a card drawn with words kept takes no focus.
  const [presses, setPresses] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (presses) goTo(fieldIn(root.current)); }, [presses]);
  if (!to || b.part) return { key: null, field: null };
  // Words or a picture in it: kept, never closed away.
  const holds = () => !!fieldIn(root.current)?.value.trim() || !!root.current?.querySelector('img');
  const close = () => { setOpen(false); keyRef.current?.focus({ preventScroll: true }); };
  const press = () => {
    if (open) { if (holds()) goTo(fieldIn(root.current)); else close(); return; }
    const resting = keyRef.current && restingField(keyRef.current, b);
    if (resting) {
      if (b.kind !== 'decision') {
        // His next words there are for this message, whatever comes while he types; left empty, for the newest again.
        pinReply(t.id, b.key);
        resting.addEventListener('blur', () => { if (!resting.value.trim()) pinReply(t.id, null); }, { once: true });
      }
      goTo(resting);
      return;
    }
    setOpen(true);
    setPresses((n) => n + 1);
  };
  const send = async (text: string, images?: ImageAttachment[]): Promise<boolean> => {
    keyRef.current?.focus({ preventScroll: true });
    // Not taken: his words are in the field again, and so is the focus, unless he went on to type elsewhere.
    const back = () => { if (!typingOutside(root.current)) fieldIn(root.current)?.focus({ preventScroll: true }); };
    const ok = await to.send(b, text, images).catch((e: unknown) => { back(); throw e; });
    // Words he typed while it was on its way stay, in the open field.
    if (!ok) back(); else if (!holds()) setOpen(false);
    return ok;
  };
  return {
    key: <button ref={keyRef} type="button" className="btn btn-sm btn-ghost org-thread-box-reply-key" data-testid="org-thread-box-reply" aria-expanded={open} {...STAY_LIVE} onClick={press}>Reply</button>,
    field: open ? (
      <div ref={root} className="org-thread-box-reply" data-testid="org-thread-box-reply-field" {...STAY_LIVE}
        onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !holds()) { e.preventDefault(); e.stopPropagation(); close(); } }}>
        <FollowUp threadId={t.id} title={t.title} owner={to.owner} cardOwner={t.owner} placeholder={'Reply\u2026'} box={{ key: b.key, name: firstWords(b.messages[0]?.text ?? b.text ?? '') }} draft={draft} stayLive onSend={send} />
      </div>
    ) : null,
  };
}
