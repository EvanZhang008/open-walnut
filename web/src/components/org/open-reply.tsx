/**
 * The reply field that stands open in the last row of a message, in the place of a Reply key: one look for a Request of a
 * thread (thread-box-reply.tsx) and for a thread's card in the chat (chat-card-reply.tsx). A person sees where to write
 * without a press first.
 *
 * A list has hundreds of them, so what stands there is a plain box; the composer, with its menus and its draft, takes its
 * place, at the same size, on a click, on the focus of the Tab key, or on a paste or a drop into it. Left empty it is the
 * plain box again. Its microphone and its send are drawn on the plain box too, where the composer has them: a press on that
 * microphone opens the composer and records at once. The row is as tall as its keys, and as wide as a key where a row breaks
 * (styles/open-reply.css), so neither the box nor the press on it moves anything.
 */
import { createContext, useContext, useEffect, useRef, type DragEvent, type FocusEvent, type KeyboardEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { ICON_SEND } from '@/components/common/Icons';
import { MIC_GLYPH } from '@/components/common/mic-glyph';
import { followGrown } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { STAY_LIVE } from '@/utils/stay-live';
import type { OrgThread } from '@/api/org-threads';
import { MESSAGE_KEYS } from './message-keys';
import { MIC_AT_WORK } from './stay-writing';
import { ownerName } from './thread-origin';
import '@/styles/open-reply.css';

/** What it says while empty. */
export const OPEN_REPLY_WORD = 'Reply';
/** The same on a card of another task than the one it is drawn in (`here`): whose session the words go to. */
export const openReplyWord = (owner: OrgThread['owner'], here: string | undefined): string => (owner && owner.task_id !== here ? `${OPEN_REPLY_WORD} to ${ownerName(owner).title}` : OPEN_REPLY_WORD);
/** Its name: what it replies to, by its first words. */
export const replyName = (to: string): string => (to ? `Reply to \u201c${to}\u201d` : 'Reply to this message');

/** The field of a decision that waits stands right over this row (request-stands.ts fieldRightOver): here is a quiet key till it is pressed. */
export const FieldRightOver = createContext(false);

const PLAIN = '.reply-open-plain';
/** The plain box the focus was put back on (restOn): it opens at his next key, not at that focus. */
let resting: Element | null = null;

/** `el` has the focus for that alone. */
export const isResting = (el: Element): boolean => el === resting;

/** After Escape: the focus on the plain box of `row`, which stays plain. */
export function restOn(row: Element | null): void {
  const plain = row?.querySelector<HTMLElement>(PLAIN) ?? null;
  resting = plain;
  plain?.focus({ preventScroll: true });
  resting = null;
}

/** Frames the composer gets to put its microphone on the page. */
const MIC_FRAMES = 60;
/** Starts the microphone of the composer that opens in `row`, as his press on it would. */
function talkIn(row: Element, left = MIC_FRAMES): void {
  const mic = row.querySelector<HTMLButtonElement>('.mic-btn');
  if (!mic) { if (left > 0 && row.isConnected) requestAnimationFrame(() => talkIn(row, left - 1)); return; }
  mic.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  mic.click();
}

/** How long after a drag left the box it is gone: one that goes on to a part of the box comes in again at once. */
const DRAG_GONE_MS = 120;

/**
 * The row's box. `children`: the composer, once it is open.
 * `onOpen`: he opened it; `drag`: something he drags is over it, which may only pass: no focus, and nothing scrolls. `onLeave`: that went on, with nothing left in it.
 */
export function OpenReply({ testId, name, word = OPEN_REPLY_WORD, className, rowRef, onOpen, onLeave, children }: { testId: string; name: string; word?: string; className?: string; rowRef?: Ref<HTMLDivElement>; onOpen: (drag?: boolean) => void; onLeave: () => void; children: ReactNode }) {
  const asKey = useContext(FieldRightOver), gone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), dragged = useRef(false);
  useEffect(() => () => clearTimeout(gone.current), []);
  const onDragEnter = () => { clearTimeout(gone.current); if (!children) { dragged.current = true; onOpen(true); } };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    const row = e.currentTarget;
    clearTimeout(gone.current);
    if (dragged.current) gone.current = setTimeout(() => { dragged.current = false; if (!row.contains(document.activeElement) && fieldEmpty(row)) onLeave(); }, DRAG_GONE_MS);
  };
  // What he let go of over it is his Reply: the focus comes with it.
  const onDrop = (e: DragEvent<HTMLDivElement>) => { clearTimeout(gone.current); dragged.current = false; fieldIn(e.currentTarget)?.focus({ preventScroll: true }); };
  // A key that writes opens it, and is written in the composer. Enter and Space open it alone. It is the box's: the card has shortcuts of
  // one letter or digit (OneCardView.tsx). One held with Cmd, Ctrl or Alt is a command of the page's; a paste comes as a paste.
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || !(e.key.length === 1 || e.key === 'Enter' || e.key === 'Process')) return;
    e.stopPropagation();
    if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
    onOpen();
  };
  return (
    <div ref={rowRef} className={`reply-open${asKey && !children ? ' is-key' : ''}${className ? ` ${className}` : ''}`} data-testid={testId} data-open={children ? '' : undefined} {...STAY_LIVE}
      // The click opens it, never the focus its press would bring: the box may not be replaced between the press and the click.
      onClick={children ? undefined : () => onOpen()} onDragEnter={onDragEnter} onDragOver={() => clearTimeout(gone.current)} onDragLeave={onDragLeave} onDrop={onDrop}>
      {children || (asKey ? <button type="button" className={`${MESSAGE_KEYS.reply} reply-open-plain`} aria-label={name}>{OPEN_REPLY_WORD}</button> : (
        <div className="reply-open-plain wn-input is-line" role="textbox" tabIndex={0} aria-label={name} aria-placeholder={word}
          onMouseDown={(e) => e.preventDefault()} onFocus={(e) => { if (resting !== e.currentTarget) onOpen(); }}
          onKeyDown={onKeyDown} onPaste={() => onOpen()}>{word}</div>
      ))}
      {!children && !asKey && (
        <span className="reply-open-keys">
          {/* The press goes on to the row, which opens the composer. */}
          <button type="button" className="wn-field-key reply-open-mic" data-testid="reply-open-mic" aria-label="Voice input" title="Voice input" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={(e) => talkIn(e.currentTarget.closest('.reply-open')!)}>{MIC_GLYPH}</button>
          <span className="reply-open-send" aria-hidden>{ICON_SEND}</span>
        </span>
      )}
    </div>
  );
}

/** What keeps a composer with no words where it is: a voice on its way into it, a picture or a file, a menu of it that stands open. */
const IN_USE = `${MIC_AT_WORK}, img, .chat-attachment-list, [aria-expanded="true"]`;
export const fieldIn = (el: Element | null | undefined): HTMLTextAreaElement | null => el?.querySelector<HTMLTextAreaElement>('textarea') ?? null;

/** Nothing of his is in the composer in `root`, nor on its way into it: it may be the plain box again. */
export const fieldEmpty = (root: Element): boolean => !fieldIn(root)?.value.trim() && !root.querySelector(IN_USE);

/** Calls `close` once the focus has left the composer in `root` with nothing in it. */
export function useLeftEmpty(root: RefObject<HTMLElement | null>, close: () => void): { onFocus: () => void; onBlur: (e: FocusEvent) => void } {
  const inIt = useRef(false), wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(wait.current), []);
  const onFocus = useLeanCallback(() => { inIt.current = true; }, []);
  const onBlur = useLeanCallback((e: FocusEvent) => {
    // The window lost the focus, not the field.
    if (document.activeElement === e.target) return;
    inIt.current = false;
    // In the next step: the focus may go on to a key of the composer, or to a menu of it drawn elsewhere on the page.
    clearTimeout(wait.current);
    wait.current = setTimeout(() => { if (!inIt.current && root.current && fieldEmpty(root.current)) close(); }, 0);
  }, [root, close]);
  return { onFocus, onBlur };
}

/** His words wrap and the composer in `root` grows: it stays whole in sight, as it came, so what he types is never under the list's end and his send moves nothing.
 *  Not once he scrolled away from it, to read as he dictates (scroll-jump.ts followGrown). */
export function useWholeInSight(root: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    const row = root.current;
    if (!open || !row || typeof ResizeObserver === 'undefined') return undefined;
    let high = row.offsetHeight;
    const grows = new ResizeObserver(() => {
      const now = row.offsetHeight;
      const field = row.closest('.reply-open') ?? row;
      if (now > high && row.contains(document.activeElement)) followGrown(field, field.getBoundingClientRect().height - (now - high));
      high = now;
    });
    grows.observe(row);
    return () => grows.disconnect();
  }, [root, open]);
}
