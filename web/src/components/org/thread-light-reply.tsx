/**
 * "Reply to thread..." at the foot of the lighter card (threads_light_card): a key until he presses it, then a field in the foot's own
 * row, so nothing over it moves. Words he began stand in it, however the page is drawn again: they are kept under the card's own
 * draft key, where the older look keeps them too.
 *
 * What he writes here is about the thread, about no answer of it: it names none (box-ref.ts WHOLE_THREAD), so nothing he has not read is
 * read by it. What he sent stands in the field's place, in the room it had, with its time in front, till the card is drawn anew and has it
 * among its Requests (2026-12-28: drawn there at once, it came under a grey "Message" line and moved all under it by 123 px). A key where the
 * send key was, or his next letter, brings the field again, under it. On a card that waits on his decision, one that
 * stood there as he began to write, it is a Reply to the Request that decision is in: it names no decision, so it answers each one waiting
 * there that he had before him, and it stands as his own message, never in the field of one of them.
 */
import { useEffect, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Task } from '@open-walnut/core';
import type { ImageAttachment } from '@/api/chat';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { clearDraft, draftHolds, onDraftKeys, readDraftJson, shownDraft, writeDraftJson } from '@/utils/drafts';
import { STAY_LIVE } from '@/utils/stay-live';
import { jumpTo } from '@/hooks/scroll-jump';
import { WHOLE_THREAD, type PressRef } from '../../../../src/core/org/box-ref';
import { standingQuestions } from '../../../../src/core/org/kept-served';
import { useFieldLock } from './card-field-lock';
import { hadTo } from './words-begun';
import type { useCardFieldSlot } from './card-field-slot';
import { decisionOf, lockOf, type OpenDecision } from './card-field-target';
import { asAsked } from './kept-question';
import { sentNow, settle } from './sent-in-place';
import { useSeenAtPress } from './stay-seen';
import { useChoiceHeld } from './useAckStay';
import { FollowUp } from './thread-card-answer';
import { replyBoxOf, type CardBoxes } from './thread-card-boxes-model';
import { cardDraftKey } from './thread-box-draft';
import { SENT_ABOVE, SentStands, useDecisionWordsBack, WordsAtEnd, type BoxReplyTo } from './thread-box-reply';
import type { ThreadBox } from './thread-follow-up-send';
import { SentTime } from './thread-light-words';
import type { CardLeave } from './useLeaveCard';

export interface LightReplyProps {
  t: OrgThread; owner: Task | undefined; leave: CardLeave;
  boxes: CardBoxes<OrgThreadMessage>;
  /** The card waits on his decision. */
  asks: boolean;
  slot: ReturnType<typeof useCardFieldSlot>; now: number;
  /** How words he began in an older field go (WordsAtEnd). */
  reply: BoxReplyTo | null;
  /** Sends his words to the thread; `box`: what they are about; `press`: the question they answer. */
  post: (text: string, images: ImageAttachment[] | undefined, box: ThreadBox | undefined, press: PressRef | undefined) => Promise<boolean>;
  /** He opened the field: from its key, or from the card's menu on a card of one answer, which has no key (`one`). */
  open: boolean; onOpen: (open: boolean) => void;
  one: boolean;
  /** By conversation one of a thread's items shows the words he began (`true`), and the list draws what is left of older ones; left out: a card, which does both. */
  begins?: boolean;
}

export function LightReply(p: LightReplyProps) {
  const { t, open, onOpen } = p, draft = cardDraftKey(t.id);
  const began = useSyncExternalStore(onDraftKeys, () => draftHolds(draft)) && p.begins !== false, stands = p.slot.sent.some((s) => s.from === 'thread');
  useDecisionWordsBack(t.id, p.boxes.decision);
  // Emptied, it stays till he shuts it: nothing beside it moves under his hand.
  useEffect(() => { if (began && !open) onOpen(true); }, [began, open, onOpen]);
  return <>
    {(open || began || stands) ? <Field {...p} />
      : p.one ? null : <button type="button" className="btn btn-sm btn-ghost btn-foot light-foot-reply" data-testid="org-thread-reply-key" {...STAY_LIVE} onClick={() => onOpen(true)}>Reply to thread{'\u2026'}</button>}
    {p.begins === undefined && <WordsAtEnd t={t} asks={p.asks} boxes={p.boxes} to={p.reply} />}
  </>;
}

/** A phone's keyboard comes up over the field he is in: the field comes into sight with it, not at his first letter. */
function useKeyboardOver(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return undefined;
    let tall = view.height, frame = 0;
    const onResize = () => {
      const less = view.height < tall;
      tall = view.height;
      // In the next frame the page has given the keyboard its room (useVisualViewportInset.ts).
      if (less && !frame) frame = requestAnimationFrame(() => { frame = 0; const el = root.current; if (el?.contains(document.activeElement)) jumpTo(el, { block: 'nearest' }); });
    };
    view.addEventListener('resize', onResize);
    return () => { view.removeEventListener('resize', onResize); cancelAnimationFrame(frame); };
  }, [root]);
}

/** Which question of the card stood there as he began the words of `draft` ('': none), kept beside them. */
const forKey = (draft: string): string => `${draft}:for`;
const named = (asked: OpenDecision | null): string => (asked ? `${asked.id}\n${asked.ask}` : '');

/** The message whose Request holds the question the card asks; none: no message of it does (a card from before messages did, another task's question). */
const askedUnder = (t: OrgThread): string | undefined => { const { askId } = asAsked(t); return t.heldAsk ? undefined : standingQuestions(t).find(({ r }) => r.askId === askId)?.under; };

function Field({ t, owner, leave, boxes, asks, slot, reply, now, post, open, onOpen }: LightReplyProps) {
  // One he answered stands as it asked him while the card holds his press: these words are no second answer to it (2026-12-29: they took his pick away).
  const answered = useChoiceHeld(t.id), root = useRef<HTMLDivElement>(null), draft = cardDraftKey(t.id), asked = asks && !answered ? decisionOf(asAsked(t)) : null;
  const drawn = () => ({ open: slot.slot.drawn.current ?? boxes.open }), seen = useSeenAtPress(t.id);
  const field = useFieldLock(t.id, null, () => ({ box: replyBoxOf(drawn()), card: seen(), drewTo: hadTo(t) }), lockOf(null));
  const sent = slot.sent.filter((s) => s.from === 'thread'), [, taller] = useReducer((n: number) => n + 1, 0);
  // He goes on: the field stands again, under what he sent. Till then it is there unseen, with the caret in it.
  const [again, setAgain] = useState(false), unseen = sent.length > 0 && !again, box = () => root.current?.querySelector('textarea') ?? null;
  const had = useRef(shownDraft(draft).trim());
  // His own press brought it: the caret is in it at once. Words he began bring it with no press, and take the caret from nowhere.
  const [pressed] = useState(open);
  // What of it is out of sight comes in with that press, never at his first letter: at the bottom edge of a phone nothing does (thread-light-foot.css).
  useLayoutEffect(() => { if (pressed && root.current) { root.current.querySelector('textarea')?.focus({ preventScroll: true }); jumpTo(root.current, { block: 'nearest' }); } }, [pressed]);
  useKeyboardOver(root);
  const shut = () => { if (sent.length) setAgain(false); else onOpen(false); };
  return (
    /* One Escape shuts one thing: the field, and not the full page round it too. */
    <div ref={root} className="light-foot-field" {...(sent.length ? { 'data-sent': '' } : {})} onKeyDown={(e) => { if (e.key === 'Escape' && !unseen && !shownDraft(draft).trim() && !box()?.value) { e.preventDefault(); e.stopPropagation(); shut(); } }}>
      {sent.map((s, i) => (
        <div key={s.key} className="light-foot-sent">
          <SentStands s={s} there={reply?.said?.has(s) ? SENT_ABOVE : null} height={s.height + (s.more ?? 0)} taller={taller} lead={<SentTime s={s} t={t} now={now} />} />
          {i === sent.length - 1 && <button type="button" className="btn btn-sm btn-ghost btn-message light-foot-again" data-testid="org-thread-reply-again" aria-label="Reply to thread" {...(again ? { 'data-unseen': '', tabIndex: -1 } : {})} {...STAY_LIVE} onMouseDown={(e) => e.preventDefault()} onClick={() => { flushSync(() => setAgain(true)); box()?.focus({ preventScroll: true }); }}>Reply</button>}
        </div>
      ))}
      <div className="light-foot-next" {...(unseen ? { 'data-stays': '' } : {})}>
      <FollowUp threadId={t.id} title={t.title} owner={owner} cardOwner={t.owner} failure={leave.failure} stayLive filesUnder="thread" placeholder="Reply to thread"
        onWords={(value) => {
          field.onWords(value);
          const now = value.trim();
          if (now) setAgain(true);
          if (!now) { if (had.current) clearDraft(forKey(draft)); } else if (!had.current) writeDraftJson(forKey(draft), named(asked));
          had.current = now;
        }}
        onSend={async (text, images) => {
          const answers = !!asked && readDraftJson<string>(forKey(draft)) === named(asked);
          const under = answers ? askedUnder(t) : undefined, drewTo = hadTo(t, field.key);
          // With no such message his words answer the card itself.
          if (answers && !under) return field.send(() => leave.words('reply', text, () => post(text, images, undefined, t.askId ? { ask: t.askId, ...(drewTo ? { drewTo } : {}) } : undefined), images?.length ?? 0, drewTo));
          const to: ThreadBox = under ? { re: under, ...(drewTo ? { drewTo } : {}) } : { re: WHOLE_THREAD };
          if (t.closed) return field.send(() => leave.words('follow-up', text, () => post(text, images, undefined, undefined)));
          const said = sentNow(t, text, { from: 'thread', height: box()?.closest('.light-foot-next')?.getBoundingClientRect().height ?? 0, images });
          setAgain(false);
          slot.slot.sent(said, true);
          let ok = false;
          try { ok = await field.send(() => leave.boxWords({ ...to, seen: null }, text, () => post(text, images, to, undefined))); return ok; }
          finally { settle(said, ok ? 'taken' : 'failed'); if (!ok) { slot.slot.sent(said, false); setAgain(true); } }
        }} />
      </div>
    </div>
  );
}
