/**
 * The one search field: a magnifier, the words, then its keys (the hit count, the clear key, the
 * mic), all drawn by styles/input-box.css ("Fields", `wn-field`) as the message box
 * is: one corner, fill, edge and focus, 34 px tall (28 px with `small`, beside `.btn-sm`).
 *
 * 2026-11-21 UI audit: the Home, Display menu, Mail, Apps, Memory and Settings searches each drew
 * their own (an underlined bar, a flat bar, a tall white box, a darker bar, a round clear key).
 * A new search uses this; standard.md "Inputs".
 *
 * It is a MicInput, so typing, voice input, Enter and blur waiting for dictated words all work as
 * there. Esc and the keys a page binds stay the owner's (`onKeyDown`); the clear key shows while
 * there are words and runs `onClear`, then puts the caret back in the field.
 *
 * A search still running turns the magnifier into the busy ring, in the same slot: the words keep the
 * width they have when it ends (2026-11-24: in a 25% Home panel a ring beside the keys left the
 * typed words 50 px while the search ran, 74 px once it ended).
 *
 * A search that matches exact characters and is never dictated (a vault's items, a workflow's
 * agents by their generated names, a tag's token) is ExactSearchField below: the same box,
 * magnifier and clear key, with no mic. 2026-12-22, the UI audit: Passwords drew a bar of its own
 * (32 px, its own fill and corner, the browser's blue clear cross), the workflow overview a bare
 * box with no magnifier.
 */
import { useRef, type InputHTMLAttributes, type PointerEvent, type ReactNode, type Ref, type RefObject } from 'react';
import { MicInput, type MicInputProps } from '@/components/common/BoxMic';
import { ICON_CLOSE, ICON_SEARCH } from '@/components/common/Icons';

export interface SearchFieldProps extends Omit<MicInputProps, 'before' | 'after' | 'compact'> {
  /** A search still running: the ring in the leading icon's slot, never a key of its own. */
  busy?: boolean;
  /** The ring's own class, a hook for tests (`todo-search-spinner`). */
  busyClassName?: string;
  /** Hits, shown at the right while there are words. Leave it out where another row already shows them. */
  count?: number | null;
  countTitle?: string;
  /** The clear key (shown while there are words). Without it the field has none. */
  onClear?: () => void;
  /** Show the clear key also with no words: a search still applied after its words were deleted (Mail). */
  showClear?: boolean;
  clearLabel?: string;
  /** The clear key's own class, a hook for tests and callers (`todo-search-clear`). */
  clearClassName?: string;
  clearTestId?: string;
  /** 28 px tall, for a row of small buttons (a toolbar, Settings). */
  small?: boolean;
  /** The leading glyph; the magnifier by default. */
  icon?: ReactNode;
}

type Box = RefObject<HTMLInputElement | null>;

/** The field's own hold on its box, beside the caller's ref. */
function useFieldBox(ref: Ref<HTMLInputElement> | undefined) {
  const box = useRef<HTMLInputElement | null>(null);
  const setRefs = (el: HTMLInputElement | null) => {
    box.current = el;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLInputElement | null }).current = el;
  };
  return { box, setRefs };
}

const fieldClass = (small: boolean | undefined, fieldClassName: string | undefined) => ['wn-field', small ? 'is-sm' : '', fieldClassName].filter(Boolean).join(' ');

/* The field's two parts are plain functions, not components: a draw of the field draws no more
   than it did (tests/web/row-fanout-draws-ratchet.test.ts counts the Org list's search). */

/** The glyph before the words; a press on it puts the caret in the box. */
function fieldGlyph(box: Box, glyph: ReactNode) {
  const focusBox = (e: PointerEvent) => { e.preventDefault(); box.current?.focus(); };
  return <span className="wn-field-icon" aria-hidden="true" onPointerDown={focusBox}>{glyph}</span>;
}

/** The clear key leaves when the words do. When it holds the focus then (its owner emptied the
 *  search on Escape, in whatever phase it heard the key), the box takes the focus: it never falls
 *  to the page, out of a board's or a drawer's Tab trap. React runs a ref's cleanup while the key
 *  is still in the document, so the key can still say that it has the focus; the box is read from
 *  the document, as its own ref is between two draws then. The focus moves once the draw is
 *  done, and only if it fell to the page: React hears no focus while it commits (the mic's field
 *  must hear this one), and an owner that put the focus somewhere itself keeps it there. One
 *  function for every field: a ref that changed with a draw would run its cleanup on every draw. */
function boxTakesFocusFromKey(key: HTMLButtonElement | null) {
  if (!key) return undefined;
  return () => {
    if (document.activeElement !== key) return;
    const box = key.closest('.wn-field')?.querySelector('input');
    queueMicrotask(() => {
      if (!document.activeElement || document.activeElement === document.body) box?.focus({ preventScroll: true });
    });
  };
}

/** The clear key: it runs `onClear`, then puts the caret back in the box. */
function fieldClearKey({ box, onClear, label, className, testId }: { box: Box; onClear: () => void; label: string; className?: string; testId?: string }) {
  return (
    <button
      ref={boxTakesFocusFromKey}
      type="button"
      className={className ? `wn-field-key ${className}` : 'wn-field-key'}
      aria-label={label}
      title={label}
      data-testid={testId}
      onClick={() => { onClear(); box.current?.focus({ preventScroll: true }); }}
    >
      {ICON_CLOSE}
    </button>
  );
}

export function SearchField({ busy, busyClassName, count, countTitle, onClear, showClear, clearLabel = 'Clear search', clearClassName, clearTestId, small, icon = ICON_SEARCH, fieldClassName, ref, value, ...input }: SearchFieldProps) {
  const { box, setRefs } = useFieldBox(ref);
  return (
    <MicInput
      data-no-draft="search"
      {...input}
      ref={setRefs as Ref<HTMLInputElement>}
      value={value}
      fieldClassName={fieldClass(small, fieldClassName)}
      before={fieldGlyph(box, busy ? <span className={busyClassName ? `wn-spinner wn-field-busy ${busyClassName}` : 'wn-spinner wn-field-busy'} /> : icon)}
      after={<>
        {value && count != null && <span className="wn-field-count" title={countTitle}>{count}</span>}
        {(value || showClear) && onClear && fieldClearKey({ box, onClear, label: clearLabel, className: clearClassName, testId: clearTestId })}
      </>}
    />
  );
}

export interface ExactSearchFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: string;
  /** The words typed; the clear key sets none (''). */
  setText: (text: string) => void;
  /** 28 px tall, for a row of small buttons (a toolbar, Settings). */
  small?: boolean;
  /** The field's class: the box's own layout (width, flex) goes on it, as on a MicInput's. */
  fieldClassName?: string;
  ref?: Ref<HTMLInputElement>;
}

/**
 * The search field for words matched as exact characters: typed, never dictated, so it has no
 * mic (tests/web/compose-voice-guard.test.ts names each use and why). The clear key shows while
 * there are words.
 */
export function ExactSearchField({ value, setText, small, fieldClassName, ref, type = 'search', ...input }: ExactSearchFieldProps) {
  const { box, setRefs } = useFieldBox(ref);
  return (
    <span className={fieldClass(small, fieldClassName)}>
      {fieldGlyph(box, ICON_SEARCH)}
      <input data-no-draft="search" {...input} type={type} ref={setRefs} value={value} onChange={(e) => setText(e.target.value)} />
      {value && fieldClearKey({ box, onClear: () => setText(''), label: 'Clear search' })}
    </span>
  );
}
