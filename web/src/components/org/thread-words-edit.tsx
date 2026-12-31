/**
 * A thread's own words written on its open card: its title (ThreadTitle) and its Description
 * (thread-description-row.tsx). A press turns the words into a field that lies over them, so nothing
 * on the card moves; leaving the field, or its save key, saves; Escape or a blank field keeps the old
 * words. One field for both (WordsField), as OrgEditableName is for a name: a save that does not go
 * keeps his words in the field and says why. While he types, the lists hold the card where it is
 * (thread-words-held.ts).
 */
import { useContext, useEffect, useLayoutEffect, useRef, useState, type HTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { MicInput } from '@/components/common/BoxMic';
import { ICON_PENCIL } from '@/components/common/Icons';
import { THREAD_DESCRIPTION_MAX, THREAD_TITLE_MAX } from '../../../../src/core/org/threads-model-facts';
import { useCardIds } from './card-ids';
import { isImeKey } from '@/utils/ime-key';
import { CardWriteFailure, failureOfPatch, failureWords, type WriteFailure } from './thread-write-failure';
import { InCardView } from './held-press';
import { useWordsHeld } from './thread-words-held';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-words-edit.css';

/** Which words of the thread: each its field on the record, its length and whether it takes new lines. */
const WORDS = {
  title: { label: 'Thread title', max: THREAD_TITLE_MAX, lines: false },
  description: { label: 'Thread description', max: THREAD_DESCRIPTION_MAX, lines: true },
} as const;

export interface WordsOf { t: OrgThread; state: OrgThreadsState }

/**
 * The field over the words it replaces: `children`, drawn as before and unseen, keep the room, and
 * his words take more only once they are others and need it.
 */
export function WordsField({ t, state, what, onDone, children }: WordsOf & { what: keyof typeof WORDS; /** `byKey`: a key ended it, so the focus goes back to what opened it. */ onDone: (byKey: boolean) => void; children: ReactNode }) {
  const { label, max, lines } = WORDS[what];
  // What he began from: an update meanwhile changes neither it nor his words.
  const [from] = useState(() => (t[what] ?? '').trim());
  const [draft, setDraft] = useState(from);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<WriteFailure | null>(null);
  const box = useRef<HTMLInputElement>(null);
  // Once per edit: the blur of a field that goes away is not a second save.
  const ended = useRef(false);
  useWordsHeld(t);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (lines) el.setSelectionRange(el.value.length, el.value.length); else el.select();
  }, [lines]);
  const end = (byKey: boolean) => { ended.current = true; onDone(byKey); };
  const save = async (byKey: boolean) => {
    if (ended.current || saving) return;
    const next = lines ? draft.trim() : draft.replace(/\s+/g, ' ').trim();
    // Untouched, blank or the same words: nothing to save.
    if (draft === from || !next || next === from) { end(byKey); return; }
    setSaving(true);
    setFailed(null);
    let why = failureWords(null);
    const ok = await state.update(t.id, { [what]: next }, undefined, { quiet: true, ...(t.owner ? { owner: t.owner.task_id } : {}), failed: (err) => { why = failureWords(err); } });
    // Escape meanwhile: it is closed already.
    if (ended.current) return;
    if (ok) { end(byKey); return; }
    setSaving(false);
    setFailed(failureOfPatch({ [what]: next }, why));
  };
  return (
    // A press in the field is the field's: never the card's head under it.
    <span className="thread-words" data-testid={`org-thread-${what}-edit`} onClick={(e) => e.stopPropagation()}>
      <span className="thread-words-drawn" aria-hidden="true" inert>{children}</span>
      {draft !== from && <span className="thread-words-typed" aria-hidden="true">{`${draft}\u200b`}</span>}
      <MicInput data-no-draft="rename"
        ref={box}
        multiline={lines ? 'lines' : 'wrap'}
        fieldClassName="mic-field-over"
        data-testid={`org-thread-${what}-input`}
        aria-label={label}
        aria-invalid={failed ? true : undefined}
        aria-keyshortcuts={lines ? 'Meta+Enter Control+Enter' : 'Enter'}
        value={draft}
        maxLength={max}
        readOnly={saving}
        setText={setDraft}
        onEnter={() => void save(true)}
        onBlur={() => void save(false)}
        onKeyDown={(e) => {
          // The keys that end or fill the field are its own, never the pane's.
          if (e.key === 'Enter') e.stopPropagation();
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          // An Escape of the IME drops its candidate, not his words.
          if (isImeKey(e.nativeEvent)) return;
          e.preventDefault();
          end(true);
        }}
      />
      <CardWriteFailure failure={failed} />
    </span>
  );
}

/** Whether these words are being written, and the control that opens them, which takes the focus back when a key ends the field. */
export function useWordsEdit<E extends HTMLElement>() {
  const [editing, setEditing] = useState(false);
  const opener = useRef<E>(null);
  const back = useRef(false);
  useLayoutEffect(() => { if (!editing && back.current) { back.current = false; opener.current?.focus({ preventScroll: true }); } }, [editing]);
  return { editing, opener, start: () => setEditing(true), done: (byKey: boolean) => { back.current = byKey; setEditing(false); } };
}

/**
 * What makes an element one press, by the pointer or by Enter and Space on it: a card's head, which
 * holds a press of its own (its title), and the title, whose words wrap as plain text, so neither is a
 * <button>. A key on something inside is that thing's own.
 */
export function pressProps(onPress: () => void): Pick<HTMLAttributes<HTMLElement>, 'role' | 'tabIndex' | 'onClick' | 'onKeyDown'> {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: () => onPress(),
    onKeyDown: (e) => {
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      if (!e.repeat) onPress();
    },
  };
}

/** A card's title: a press edits it on an open card (`state`, the list it writes to); with none it is plain words (a folded copy, a card read whole elsewhere). */
export function ThreadTitle({ t, state, className, rename = 0, onEnd, after }: { t: OrgThread; /** A key right after its last word, on that word's line (thread-watch-bar.css). */ after?: ReactNode; state?: OrgThreadsState; className?: string; /** The field shut again. */ onEnd?: () => void; /** Counts up at each Rename of the card's menu, which opens the field as a press on the name does (thread-light-head.tsx). */ rename?: number }) {
  const words = useCardIds()(t.title);
  // In the Card view a press on the card hands its keys back, so its name is no field there: he renames it in the List.
  const inCard = useContext(InCardView);
  if (inCard) state = undefined;
  const { editing, opener, start, done } = useWordsEdit<HTMLSpanElement>();
  useEffect(() => { if (rename) start(); }, [rename]); // eslint-disable-line react-hooks/exhaustive-deps -- once per press
  const look = { className: `org-thread-title${className ? ` ${className}` : ''}`, 'data-testid': 'org-thread-title' };
  if (after && !(state && editing)) {
    const named = { className: 'org-thread-title-words', 'data-testid': 'org-thread-title' };
    return <span className={`${look.className} has-title-key`}>{state ? <span {...named} ref={opener} {...pressProps(start)} onClick={(e) => { e.stopPropagation(); start(); }} title="Click to rename">{words}</span> : <span {...named}>{words}</span>}{after}</span>;
  }
  if (!state) return <span {...look}>{words}</span>;
  if (editing) return <span {...look} className={`${look.className} is-renamed-here`}><WordsField t={t} state={state} what="title" onDone={onEnd ? (...all) => { done(...all); onEnd(); } : done}>{words}</WordsField></span>;
  return <span {...look} ref={opener} {...pressProps(start)} onClick={(e) => { e.stopPropagation(); start(); }} title="Click to rename">{words}</span>;
}

/** The small pencil beside words that have a press of their own already (the chat card's title opens the thread) or none to see (a folded Description). */
export function WordsPencil({ what, edit }: { what: keyof typeof WORDS; edit: Pick<ReturnType<typeof useWordsEdit<HTMLButtonElement>>, 'opener' | 'start'> }) {
  const label = what === 'title' ? 'Rename this thread' : 'Edit the description';
  return (
    <button ref={edit.opener} type="button" className="btn btn-icon btn-sm thread-words-pencil" aria-label={label} title={label} data-testid={`org-thread-${what}-pencil`}
      onClick={(e) => { e.stopPropagation(); edit.start(); }}>{ICON_PENCIL}</button>
  );
}

/** What on the words has a press of its own. */
const OWN_PRESS = 'a, button, summary, input, textarea, select, label, img, video, [role="button"]';

/** A press on the words themselves edits them, unless it was on a link or key in them, or ended a selection. */
export function pressEdits(e: MouseEvent<HTMLElement>): boolean {
  if (e.defaultPrevented || !(e.target instanceof Element) || e.target.closest(OWN_PRESS)) return false;
  const picked = window.getSelection();
  return !picked || picked.isCollapsed;
}
