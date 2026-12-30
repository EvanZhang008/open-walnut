/**
 * The box a person answers in, in their own words: an ask's "Other…", a letter's reply or note, a
 * correction's why. It is Walnut's own input bar with voice input, not the browser's native text
 * box. One look everywhere, the composer's: a rounded bar that grows
 * with the text up to its cap and then scrolls, no native resize grip, and the composer's mic inside
 * (BoxMic, the same dictation). Enter sends when the box has a send; Shift+Enter breaks the line.
 * tests/web/answer-box-guard.test.ts fails on a free-text answer box that is not this one.
 *
 * Words for an AI take pictures too, as the chat does, in every such box (an org thread's
 * follow-up included): pass `pictures` (useImageAttachments) and
 * the box takes a pasted or dropped picture and has an attach button; the owner sends
 * `pictures.images` with the words. tests/web/answer-box-pictures-guard.test.ts fails on a box that
 * reaches an AI without it.
 */
import { useContext, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { ICON_SEND } from '@/components/common/Icons';
import { fitRows, fitRowsAfterCommit, maxRowsHeight } from '@/components/common/fit-rows';
import type { ImageAttachments } from '@/components/common/image-attachments';
import { AttachPictureButton, PictureStrip, usePictureInput } from '@/components/common/PictureStrip';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { SendsVoiceNow, markedText } from '@/voice/said-now';
import '@/styles/answer-box.css';

export interface AnswerBoxProps {
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  /** Enter (and the send button, when `sendLabel` is set) hands the trimmed words here. */
  onSubmit?: (text: string) => void;
  /** A send button at the bar's end, with these words. */
  sendLabel?: string;
  /** The send button's own state (an answer on its way); the box stays editable. */
  sending?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  /** Lines shown while empty (default 1). */
  minRows?: number;
  /** Lines it grows to before it scrolls (default 6). */
  maxRows?: number;
  ariaLabel?: string;
  testId?: string;
  sendTestId?: string;
  /** The draft the words are kept under, for the page's draft tools. */
  draftKey?: string | null;
  className?: string;
  /** A class on the textarea itself (a page's tests and zoom rules find the box by it). */
  inputClassName?: string;
  boxRef?: RefObject<HTMLTextAreaElement | null>;
  /** Cleared by the owner when the words are sent, so a late dictation never lands twice. */
  micRef?: RefObject<BoxMicHandle | null>;
  /** More controls at the bar's end, before the send. */
  children?: ReactNode;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onBlur?: () => void;
  id?: string;
  maxLength?: number;
  /** Shown, not editable (an answer on its way or settled); the mic is off too. */
  readOnly?: boolean;
  /** The pictures going with the words (useImageAttachments): paste, drop and attach take them. */
  pictures?: ImageAttachments;
}

export function AnswerBox({
  value, onChange, placeholder, onSubmit, sendLabel, sending, disabled, autoFocus, minRows = 1, maxRows = 6,
  ariaLabel, testId, sendTestId, draftKey, className, inputClassName, boxRef, micRef, children, onKeyDown, onBlur, id, maxLength, readOnly,
  pictures,
}: AnswerBoxProps) {
  const own = useRef<HTMLTextAreaElement>(null);
  const box = boxRef ?? own;
  const ownMic = useRef<BoxMicHandle | null>(null);
  const mic = micRef ?? ownMic;
  // Grow with the text up to maxRows, then scroll (WebKit before field-sizing needs this).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => fitRows(el, maxRows);
    // With every other box of this commit (a page of cards each mounts one), before the frame paints.
    fitRowsAfterCommit(el, maxRows);
    // Measured while its column was still sliding in (narrow, the placeholder wrapped):
    // the height is read again once the width settles. Only a width change refits, so
    // the box's own new height never loops back here.
    if (typeof ResizeObserver !== 'function') return;
    let width = el.clientWidth;
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fit();
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [value, maxRows, box]);
  const takesPictures = !!pictures && !readOnly && !disabled;
  const hasPictures = !!pictures && pictures.images.length > 0;
  const pictureInput = usePictureInput(pictures, takesPictures);
  const submitNow = () => {
    const t = value.trim();
    if ((!t && !hasPictures) || disabled || sending || !onSubmit) return;
    onSubmit(t);
    mic.current?.clear();
  };
  // Enter and the send button wait for a live dictation's words, then send. The draft key names
  // what the box writes to: a box reused for another object drops the old one's words and wait.
  const gate = useSendAfterDictation([mic], submitNow, draftKey);
  // Where the view moves on with his Send, it goes before its voice is words (voice/said-now.ts).
  const saysNow = useContext(SendsVoiceNow), handing = useRef(false);
  const submit = () => {
    if (!saysNow || !onSubmit || disabled || sending || !mic.current?.busy()) { gate.send(); return; }
    // One press, one message: the recorder takes a moment to give its clip.
    if (handing.current) return;
    handing.current = true;
    void mic.current.handOff().then(async (said) => {
      const text = said && ('text' in said ? said.text.trim() : await markedText(said.clip, said));
      if (text) { onSubmit(text); mic.current?.clear(); }
    }).finally(() => { handing.current = false; });
  };
  return (
    <div
      className={`answer-box wn-input is-line${className ? ` ${className}` : ''}${disabled ? ' is-disabled' : ''}${hasPictures ? ' has-pictures' : ''}${pictureInput.dragOver ? ' is-drag-over' : ''}`}
      data-testid={testId ? `${testId}-box` : 'answer-box'}
      data-takes-pictures={pictures ? '' : undefined}
      {...pictureInput.dropProps}
    >
      {pictures && <PictureStrip pictures={pictures} className="answer-box-pictures" testId={testId ? `${testId}-pictures` : 'answer-box-pictures'} readOnly={readOnly} />}
      <textarea
        ref={box}
        id={id}
        maxLength={maxLength}
        readOnly={readOnly}
        className={`answer-box-input${inputClassName ? ` ${inputClassName}` : ''}`}
        data-testid={testId}
        data-draft-key={draftKey ?? undefined}
        rows={minRows}
        value={value}
        placeholder={placeholder}
        // An `id` means a <label htmlFor> names it; else the placeholder does.
        aria-label={ariaLabel ?? (id ? undefined : placeholder)}
        autoFocus={autoFocus}
        disabled={disabled}
        style={{ maxHeight: maxRowsHeight(maxRows) }}
        onChange={(e) => onChange(e.target.value)}
        onPaste={pictureInput.onPaste}
        onBlur={onBlur}
        onKeyDown={(e) => {
          onKeyDown?.(e);
          if (e.defaultPrevented) return;
          if (onSubmit && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
        }}
      />
      <span className="answer-box-tools">
        {pictures && !readOnly && (
          <AttachPictureButton pictures={pictures} className="answer-box-attach" testId={testId ? `${testId}-attach` : 'answer-box-attach'} disabled={disabled || sending} />
        )}
        <BoxMic boxRef={box} text={value} setText={onChange} handleRef={mic} target={draftKey} disabled={disabled || sending || readOnly} />
        {children}
        {onSubmit && sendLabel && (
          // The one send key of every input box (input-box.css): the arrow, its words as its name.
          <button type="button" className="answer-box-send wn-input-send" data-testid={sendTestId} aria-label={sendLabel} disabled={disabled || sending || (!value.trim() && !hasPictures && !gate.micBusy && !gate.waiting)} onClick={submit} {...dictationWaitProps(gate, sendLabel)}>
            {ICON_SEND}
          </button>
        )}
      </span>
    </div>
  );
}
