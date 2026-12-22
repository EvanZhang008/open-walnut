/**
 * The comment card (Conversation Mode): one question beside the passage it is
 * about, the way a comment sits beside a line in a document. It shows the
 * question's turns (each question and the answer's prose, tools left to the
 * timeline), the answer still arriving, and a composer that asks the next
 * follow-up into the same question. A pending question (an Ask just made) is
 * the card in its draft state: the composer alone, focused.
 *
 * Placement is the owner's (SessionChatHistory measures the passage); this file
 * is the card's shape and behaviour. Esc closes it; the number, title and
 * status word are the same ones the sidebar and the turn label show.
 *
 * Expand (the header's ⤢) makes the card bigger where it is, for a long answer:
 * the same top below its passage, wider and taller as far as the owner's
 * `style.grown` reaches. Esc or the button again brings it back to its size;
 * × still closes it. An answer that is more than prose (a table, a diagram, a
 * model-drawn HTML box) opens expanded by itself, also when it arrives while the
 * card is open; once the reader sizes the card themselves, that choice holds for
 * this question.
 *
 * Opened over a fullscreen review card (`fillRef`), ⤢ is a full-screen button
 * instead: the card fills the timeline's visible box, where it is, and the same
 * button (or Esc) brings it back (2026-10-29, the user: Enlarge should be "像正常
 * 的一个 full screen 在右上角", full screen in place).
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import type { CardGrown } from '@/utils/thread-card';
import type { ThreadViewStatus } from '@/utils/thread-meta';
import { ICON_CLOSE, ICON_COLLAPSE, ICON_EXPAND, ICON_SEND } from '@/components/common/Icons';
import { fitRowsAfterCommit } from '@/components/common/fit-rows';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { useImageAttachments, type ImageAttachments } from '@/components/common/image-attachments';
import { AttachPictureButton, PictureStrip, usePictureInput } from '@/components/common/PictureStrip';
import type { ImageAttachment } from '@/api/chat';
import { useDraft } from '@/hooks/useDraft';
import { useExperimental } from '@/hooks/useExperimental';
import { endGapOf, sendGoesToEnd } from '@/utils/send-keeps-place';
import { useHidesHighlights } from '@/hooks/useHidesHighlights';
import { claimFailedDraft, draftOriginOf, draftSaveMark, onDraftSettled, type DraftOrigin } from '@/utils/drafts';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { ThreadStatusWord } from './ThreadStatusWord';
import { afterOwnTransitions } from '@/utils/after-transitions';
import '@/styles/header-fit.css';
import '@/styles/thread-card.css';

/** The grow animation (`.thread-card.is-sizing` in thread-card.css). */
const GROW_MS = 160;

/** A full-screen card's margin inside the timeline's visible box. */
const FILL_INSET = 12;

/** Content that does not read at the card's resting width. */
const WIDE_CONTENT = '.markdown-body table, .markdown-body svg, .markdown-body iframe, iframe.rich-island, .markdown-body [style]';
/** Smaller than this, an <svg> is an icon (a pill, a button), not a diagram. */
const DIAGRAM_MIN_PX = 96;

export function hasWideContent(body: HTMLElement): boolean {
  for (const el of body.querySelectorAll<HTMLElement | SVGElement>(WIDE_CONTENT)) {
    if (el.closest('a, button')) continue;
    if (el.tagName.toLowerCase() === 'svg') {
      const r = el.getBoundingClientRect();
      if (r.width < DIAGRAM_MIN_PX && r.height < DIAGRAM_MIN_PX) continue;
    }
    return true;
  }
  return false;
}

export const CARD_ASK_PLACEHOLDER = 'Ask about this passage…';
export const cardFollowUpPlaceholder = (title: string): string => {
  const t = title.trim();
  const short = t.length > 36 ? `${t.slice(0, 35).trimEnd()}…` : t;
  return short ? `Reply in “${short}”…` : 'Follow up…';
};

export interface ThreadCommentCardProps {
  /** The question (or the pending page) the card shows. */
  threadKey: string;
  /** No question yet: an Ask waiting for its first message. */
  draft: boolean;
  number: string | undefined;
  title: string;
  naming?: boolean;
  status: ThreadViewStatus | undefined;
  unread: boolean;
  /** The question's turns, rendered by the owner (the same row renderer the timeline uses). */
  children?: ReactNode;
  /** A turn for this question is live (queued or running). */
  answering: boolean;
  /** Sent and no answer text yet: the card says it waits, not that it answers. */
  waiting?: boolean;
  /** Queued behind the turn running now (with `waiting`). */
  queued?: boolean;
  canAsk: boolean;
  /** The header's menu (the owner supplies the page menu). */
  menu?: ReactNode;
  onSend: (text: string, images?: ImageAttachment[], origin?: DraftOrigin) => Promise<boolean> | boolean;
  onClose: () => void;
  /** "Quote in chat": the chat's composer writes to this question from now on. */
  onQuote?: () => void;
  /** Where the box keeps its unsent words (the question's composer draft key):
   *  closing the card, leaving the page or a reload keeps them. */
  draftKey?: string | null;
  /** What the box opens with for a draft when it has no `draftKey`. */
  initialText?: string;
  /** Every change of the box's text (the owner keeps an unsent Ask's words). */
  onTextChange?: (text: string) => void;
  /** Where the card sits (content coordinates of its layer) and how tall it may
   *  grow; `grown`, how far it reaches expanded (no ⤢ without it). */
  style: { top: number; bottom?: number; left: number; width: number; maxHeight: number; grown?: CardGrown; away?: boolean };
  /** The scroll box whose visible area the card fills in full screen (⤢). Given,
   *  ⤢ toggles full screen; without it, ⤢ grows the card where it is. */
  fillRef?: RefObject<HTMLElement | null>;
  /** True while the owner is moving the timeline to the passage: the card's
   *  reveal on open waits, and the owner reveals it once it lands. */
  revealHeld?: RefObject<boolean>;
}

interface FillBox { top: number; left: number; width: number; height: number }

/** The visible part of the box below what its top padding leaves for the panel's
 *  glass header, inset on every side, in viewport px (the card is fixed there). */
function fillBoxOf(host: HTMLElement): FillBox {
  const r = host.getBoundingClientRect();
  const covered = parseFloat(getComputedStyle(host).paddingTop) || 0;
  return {
    top: Math.round(r.top + covered + FILL_INSET),
    left: Math.round(r.left + FILL_INSET),
    width: Math.max(0, Math.round(r.width - 2 * FILL_INSET)),
    height: Math.max(0, Math.round(r.height - covered - 2 * FILL_INSET)),
  };
}

/** Full screen over `fillRef`'s box: the box, kept current while the window or
 *  the panel resizes; null while not full. */
function useFillBox(full: boolean, fillRef: RefObject<HTMLElement | null> | undefined): FillBox | null {
  const [box, setBox] = useState<FillBox | null>(null);
  useLayoutEffect(() => {
    const host = fillRef?.current;
    if (!full || !host) { setBox(null); return; }
    const measure = () => {
      const next = fillBoxOf(host);
      setBox((prev) => (prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.height === next.height ? prev : next));
    };
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(host);
    window.addEventListener('resize', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); };
  }, [full, fillRef]);
  return full ? box : null;
}

/** The scroll boxes around `el`, nearest first: the ones a scrollIntoView can move. */
function scrollBoxesOf(el: Element): Element[] {
  const out: Element[] = [];
  for (let n = el.parentElement; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) out.push(n);
  }
  const root = document.scrollingElement;
  if (root && !out.includes(root)) out.push(root);
  return out;
}

/** Undo a grow's scroll on every box still where the grow left it; empties the list. */
function restoreGrowScroll(list: Array<{ el: Element; before: number; after: number }>): void {
  for (const b of list.splice(0)) if (Math.abs(b.el.scrollTop - b.after) < 1) b.el.scrollTop = b.before;
}

export const ThreadCommentCard = memo(function ThreadCommentCard(p: ThreadCommentCardProps) {
  const draft = useDraft(p.draftKey);
  const { text, setText } = draft;
  const [sending, setSending] = useState(false);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  // The question is dictated the way the composer's message is: into this box.
  const mic = useRef<BoxMicHandle | null>(null);
  // Pictures go with the question, as in the chat (common/image-attachments.ts).
  // Adding (from the moment it starts) or removing a picture is an edit of the draft.
  const rawPictures = useImageAttachments();
  const pictures = useMemo<ImageAttachments>(() => ({
    ...rawPictures,
    add: (files) => { draftSaveMark(draft.key); rawPictures.add(files); },
    remove: (index) => { draftSaveMark(draft.key); rawPictures.remove(index); },
  }), [rawPictures, draft.key]);
  const pictureInput = usePictureInput(pictures, p.canAsk);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const initialRef = useRef(p.initialText);
  initialRef.current = p.initialText;
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const autoGrowRef = useRef<(glide: boolean) => void>(() => {});
  /** The reader pressed ⤢ or Esc on this question: no more automatic sizing. */
  const userSized = useRef(false);
  // Full screen (⤢ with a `fillRef`): left when the card stops lying over a
  // review card, and for every new question.
  const canFill = !!p.fillRef;
  const canFillRef = useRef(canFill);
  canFillRef.current = canFill;
  const [full, setFull] = useState(false);
  useEffect(() => { if (!canFill) setFull(false); }, [canFill]);
  const fill = useFillBox(full && canFill, p.fillRef);
  // A card whose passage scrolled away is hidden by visibility, and its words (the reply,
  // the question) can carry find's marks: the highlight registry re-checks them when it turns.
  useHidesHighlights(!!p.style.away && !fill);

  // A new question (or a draft) opens with the composer ready; the body starts
  // at its newest turn, where the answer is.
  // Before the first paint, so a card whose answer holds a table opens expanded
  // instead of gliding there from small (autoGrow below).
  useLayoutEffect(() => {
    // A recording still running belongs to the question left: it must not land here.
    mic.current?.clear();
    // A grow's scroll record belongs to the question left.
    grewScroll.current = [];
    // A kept box (draftKey) loads its own words for the new key.
    if (!p.draftKey) setText(p.draft ? initialRef.current ?? '' : '');
    setExpanded(false);
    setFull(false);
    userSized.current = false;
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
    // A card that takes no questions holds the keyboard itself (its Esc).
    // The caret after the words already there (a kept draft): typing goes on
    // from them, never in front of them.
    const box = boxRef.current;
    if ((p.draft || p.canAsk) && box) {
      box.focus({ preventScroll: true });
      box.setSelectionRange(box.value.length, box.value.length);
    } else cardRef.current?.focus({ preventScroll: true });
    autoGrowRef.current(false);
  }, [p.threadKey, p.draft, p.canAsk]);

  // A Retry sent the words this card kept from a send that failed, so its pictures went too (useDraft empties the box).
  const sentTextRef = useRef(text);
  sentTextRef.current = text;
  const clearPictures = pictures.clear;
  useEffect(() => onDraftSettled((origin) => {
    if (origin.key === draft.key && sentTextRef.current.trim() === origin.text.trim()) clearPictures();
  }), [draft.key, clearPictures]);

  const onTextChange = p.onTextChange;
  useEffect(() => { onTextChange?.(text); }, [text, onTextChange]);

  const [sizing, setSizing] = useState(false);
  const toggleExpanded = useCallback(() => { userSized.current = true; setSizing(true); setExpanded((v) => !v); }, []);
  // The box keeps the keyboard across a size change; once the glide is over, a
  // card grown below the fold is scrolled whole into view. Shrinking it, or closing
  // it grown, gives the reader back the place that scroll moved them from, unless
  // they scrolled since (2026-10-25: a grown card closed with the passage 43px off).
  const firstRender = useRef(true);
  const grewScroll = useRef<Array<{ el: Element; before: number; after: number }>>([]);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    if (p.canAsk) boxRef.current?.focus({ preventScroll: true });
    if (!expanded) restoreGrowScroll(grewScroll.current);
    // Once the glide is really over: measured mid-glide, the reveal is short
    // and the card's foot ends under the fold (WebKit, 2026-10-31).
    return afterOwnTransitions(cardRef.current, () => {
      setSizing(false);
      const card = cardRef.current;
      // Over its review row the card is placed on screen already (useThreadCardPlace).
      if (!expanded || !card || canFillRef.current) return;
      const boxes = scrollBoxesOf(card);
      const before = boxes.map((el) => el.scrollTop);
      card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      grewScroll.current = boxes.map((el, i) => ({ el, before: before[i], after: el.scrollTop })).filter((b) => b.before !== b.after);
    }, GROW_MS);
  }, [expanded, p.canAsk]);
  useEffect(() => () => restoreGrowScroll(grewScroll.current), []);

  // Placed below a passage near the bottom of the box, the card would hang
  // under the fold: the smallest scroll that shows it whole (none when it is).
  // Not over a review row: placed on screen there, and its scroll margin would
  // still move the timeline (2026-10-29, 40px on prod).
  useLayoutEffect(() => {
    if (canFillRef.current || p.revealHeld?.current) return;
    cardRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [p.threadKey]);

  // The answer grows: follow it while the reader has not scrolled up.
  const pinned = useRef(true);
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && pinned.current) body.scrollTop = body.scrollHeight;
  });
  const onBodyScroll = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    pinned.current = body.scrollHeight - body.scrollTop - body.clientHeight < 24;
  }, []);

  // The textarea grows with its text, up to five lines.
  const grow = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    fitRowsAfterCommit(el, 5);
  }, []);
  useEffect(() => { grow(); }, [text, grow]);

  const sendKeepsPlaceOn = useExperimental('chat_send_keeps_place');
  const send = useCallback(async () => {
    const t = text.trim();
    const images = pictures.images;
    if ((!t && images.length === 0) || sending || !p.canAsk) return;
    setSending(true);
    // A first send turns an Ask into a question with its own key: the words go from the one they were typed under.
    const sentKey = draft.key;
    // The recordings dictated into the box whose words go now: the send names them (origin).
    const dictation = mic.current?.claimDictation(t);
    const origin = sentKey ? draftOriginOf(sentKey, t, dictation?.dictation) : undefined;
    // Experiment chat_send_keeps_place: a send while he reads earlier in the card's conversation
    // leaves it there (send-keeps-place.ts). Read as the send leaves: its rows are in by the answer.
    const wasPinned = pinned.current;
    const toEnd = sendGoesToEnd({ keepsPlace: sendKeepsPlaceOn, following: wasPinned, gapPx: bodyRef.current ? endGapOf(bodyRef.current) : 0 });
    try {
      const ok = await p.onSend(t, images.length ? images : undefined, origin);
      if (ok) {
        dictation?.settle();
        // A transcription landing after the send would repeat what was just sent.
        mic.current?.clear();
        pictures.clear();
        draft.clear(sentKey, t);
        // He left the end himself while the send was out (onBodyScroll): it stays where he went.
        if (toEnd && !(sendKeepsPlaceOn && wasPinned && !pinned.current)) pinned.current = true;
      } else if (origin) {
        // The words stay in the box, stored now, for the failed message's Retry to settle.
        draft.flush();
        claimFailedDraft(origin);
      }
    } finally {
      setSending(false);
      // Once the box is enabled again (focus on a disabled box goes nowhere).
      refocus.current = true;
    }
  }, [text, sending, p, draft, pictures, sendKeepsPlaceOn]);
  // Send (button or Enter) while the mic is recording waits for its last words.
  const gate = useSendAfterDictation([mic], () => { void send(); });
  // The keyboard back in the box after a send: done once the box is enabled
  // again (2026-11-08: focused while still disabled, it fell to the page, and
  // Esc no longer closed the card).
  const refocus = useRef(false);
  useEffect(() => {
    if (sending || !refocus.current) return;
    refocus.current = false;
    boxRef.current?.focus({ preventScroll: true });
  }, [sending]);

  const g = p.style.grown;
  // Worth a button only when expanding gains real room.
  const canGrow = !!g && (g.width > p.style.width + 24 || g.maxHeight > p.style.maxHeight + 24);
  const grown = expanded && canGrow && g ? g : null;

  // A table or a diagram in the answer opens the card expanded: on open before
  // the first paint (no glide from small), and later with the glide when one
  // streams in. Checked again on every change of the body's content.
  const autoGrow = useCallback((glide: boolean) => {
    const body = bodyRef.current;
    if (!body || userSized.current || !canGrow) return;
    if (!hasWideContent(body)) return;
    if (glide && !expandedRef.current) setSizing(true);
    setExpanded(true);
  }, [canGrow]);
  autoGrowRef.current = autoGrow;
  // The resting width can change under an open card (the panel resized): a
  // card that could not grow before may now.
  useLayoutEffect(() => { autoGrow(false); }, [autoGrow]);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || typeof MutationObserver === 'undefined') return;
    let raf = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => autoGrow(true));
    });
    mo.observe(body, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(raf); mo.disconnect(); };
  }, [p.threadKey, p.draft, autoGrow]);

  const toggleFull = useCallback(() => {
    setFull((v) => !v);
    if (p.canAsk) boxRef.current?.focus({ preventScroll: true });
  }, [p.canAsk]);
  // Full screen first; over a review card there is no shrink step (its ⤢ is
  // the full-screen button), so the next Esc closes it.
  const onEscape = () => {
    if (full) setFull(false);
    else if (grown && !canFill) { userSized.current = true; setExpanded(false); }
    else p.onClose();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape(); return; }
    // keyCode 229: WebKit's Enter that picks an IME candidate reports isComposing false.
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      gate.send();
    }
  };
  const onCardKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onEscape(); }
  };

  const placeholder = p.draft ? CARD_ASK_PLACEHOLDER : cardFollowUpPlaceholder(p.title);
  const box = grown
    ? { left: grown.left, width: grown.width, maxHeight: grown.maxHeight }
    : { left: p.style.left, width: p.style.width, maxHeight: p.style.maxHeight };
  const place = fill
    ? { position: 'fixed' as const, top: fill.top, left: fill.left, width: fill.width, height: fill.height, ['--thread-card-maxh' as string]: `${fill.height}px` }
    // A card over its passage (a file card with no room below it) hangs by its
    // bottom edge, so it grows upward and never reaches the passage.
    : {
      ...(p.style.bottom !== undefined ? { bottom: p.style.bottom } : { top: p.style.top }),
      left: box.left, width: box.width, ['--thread-card-maxh' as string]: `${box.maxHeight}px`,
      // Its passage scrolled out of the view: not drawn (and no press lands on it) until it is
      // back, in every state of the card alike (2026-11-11 review: an answered card stayed on
      // screen over other lines while its passage scrolled away).
      ...(p.style.away ? { visibility: 'hidden' as const, pointerEvents: 'none' as const } : {}),
    };
  return (
    <div
      ref={cardRef}
      className={`thread-card${grown ? ' is-expanded' : ''}${fill ? ' is-full' : ''}${sizing ? ' is-sizing' : ''}`}
      role="dialog"
      // Focusable, so a click on its text keeps the keyboard here: Esc then
      // answers the card, never the panel's fullscreen under it.
      tabIndex={-1}
      aria-label={p.draft ? 'New question' : `Question ${p.number ?? ''}: ${p.title}`.trim()}
      data-thread-key={p.threadKey}
      data-draft={p.draft ? 'true' : undefined}
      data-answering={p.answering ? 'true' : undefined}
      data-waiting={p.waiting ? 'true' : undefined}
      data-expanded={grown ? 'true' : undefined}
      data-full={fill ? 'true' : undefined}
      data-away={p.style.away && !fill ? 'true' : undefined}
      aria-hidden={p.style.away && !fill ? true : undefined}
      style={place}
      onKeyDown={onCardKeyDown}
    >
      <div className="thread-card-head" data-fit-header="">
        {p.draft ? (
          <span className="thread-map-num thread-map-num--new" aria-hidden="true">
            <svg viewBox="0 0 10 10" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M5 1.5v7M1.5 5h7" /></svg>
          </span>
        ) : (
          p.number !== undefined && <span className="thread-map-num" aria-hidden="true">{p.number}</span>
        )}
        <span className="thread-card-title" data-fit-title="" title={p.title}>{p.draft ? 'New question' : p.title}</span>
        {p.naming && <span className="thread-naming" data-fit-sub="">Naming…</span>}
        {!p.draft && <ThreadStatusWord status={p.status} unread={p.unread} className="thread-card-status" />}
        <span className="thread-card-head-actions" data-fit-actions="">
          {p.onQuote && (
            <button
              type="button"
              className="thread-card-quote"
              title="Write your next chat message to this question (the chat box names it)"
              onClick={p.onQuote}
            >
              Quote in chat
            </button>
          )}
          {p.menu}
          {canFill ? (
            <button
              type="button"
              className="btn btn-icon btn-sm thread-card-expand"
              aria-label={full ? 'Exit question full screen' : 'Question full screen'}
              title={full ? 'Exit full screen (Esc)' : 'Full screen'}
              onClick={toggleFull}
            >
              {full ? ICON_COLLAPSE : ICON_EXPAND}
            </button>
          ) : canGrow && (
            <button
              type="button"
              className="btn btn-icon btn-sm thread-card-expand"
              aria-label={grown ? 'Shrink back' : 'Expand'}
              title={grown ? 'Back to its size (Esc)' : 'Expand'}
              onClick={toggleExpanded}
            >
              {grown ? ICON_COLLAPSE : ICON_EXPAND}
            </button>
          )}
          <button type="button" className="btn btn-icon btn-sm thread-card-close" aria-label="Close" title="Close (Esc)" onClick={p.onClose}>
            {ICON_CLOSE}
          </button>
        </span>
      </div>
      {!p.draft && (
        <div ref={bodyRef} className="thread-card-body" onScroll={onBodyScroll}>
          {p.children}
          {p.waiting ? (
            <div className="thread-card-answering thread-card-waiting" role="status">
              <span className="thread-card-wait-dot" aria-hidden="true" />
              {p.queued ? 'Queued: waits for the answer running now' : 'Waiting for the first words…'}
            </div>
          ) : p.answering && (
            <div className="thread-card-answering" role="status">
              <span className="session-streaming-dot" />
              Answering…
            </div>
          )}
        </div>
      )}
      <PictureStrip pictures={pictures} className="thread-card-pictures" testId="thread-card-pictures" />
      {/* A press on a button here keeps the keyboard in the field. On a Mac, WebKit focuses nothing for
          a pressed button: the card, no longer typed in, would drop (ThreadReviewSidebar) and the
          button leave the pointer before the release. */}
      <div
        className={`thread-card-composer wn-input is-line${pictureInput.dragOver ? ' is-drag-over' : ''}`}
        onMouseDown={(e) => { if ((e.target as HTMLElement).closest('button')) e.preventDefault(); }}
        {...pictureInput.dropProps}
      >
        <textarea
          ref={boxRef}
          className="thread-card-input"
          data-draft-key={draft.key ?? undefined}
          rows={1}
          value={text}
          placeholder={p.canAsk ? placeholder : 'This engine cannot take questions'}
          disabled={!p.canAsk || sending}
          aria-label={placeholder}
          onChange={(e) => setText(e.target.value)}
          onPaste={pictureInput.onPaste}
          onKeyDown={onKeyDown}
        />
        <AttachPictureButton pictures={pictures} className="thread-card-attach" testId="thread-card-attach" disabled={!p.canAsk || sending} />
        <BoxMic className="thread-card-mic" boxRef={boxRef} text={text} setText={setText} handleRef={mic} disabled={!p.canAsk || sending} />
        <button
          type="button"
          className="thread-card-send wn-input-send"
          aria-label="Send"
          disabled={(!text.trim() && pictures.images.length === 0 && !gate.micBusy && !gate.waiting) || sending || !p.canAsk}
          onClick={gate.send}
          {...dictationWaitProps(gate, 'Send (Enter)')}
        >
          {ICON_SEND}
        </button>
      </div>
    </div>
  );
});
