import { useRef, useEffect, useLayoutEffect, useCallback, useMemo, useState } from 'react';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { updateSession } from '@/api/sessions';
import { keepSavingOver, movedText, stopSaving, unsavedText } from '@/api/keep-saving';
import { WriteSuperseded } from '@/api/write-retry';
import { dropHeld, heldDraft, holdOver, onFieldText } from '@/hooks/useNoteGone';
import { dropCopy, keepCopy, keepCopyIfSlow } from '@/components/notes/unsaved-copies';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { computeContentHashClient } from '@/utils/content-hash';
import { untilComposed } from '@/utils/until-composed';
import { threeWayMerge } from '@open-walnut/three-way-merge';
import { MicButton } from '../common/MicButton';
import { LinkifiedText } from '../common/LinkifiedText';
import { CollapsibleUrlEditor, type CollapsibleUrlEditorHandle } from '../common/CollapsibleUrlEditor';
import { SESSION_NOTE_LABEL, SESSION_NOTE_TITLE } from '../chat/composer-words';

/**
 * One reference note, shared by every session surface. It is the top band of the
 * composer card (ChatInput's `noteSlot`), so reading and editing are the same
 * element: a small "Note" label with its controls on one row, then the text in
 * the chat's own type. Edit in place; the autosave keeps the full text, links and
 * line breaks included. Closing the editor trims leading blank lines and trailing
 * whitespace. Empty notes use the Note pill.
 */

/** The text a closed note keeps: no blank lines before it, no whitespace after it. */
export function tidyNote(value: string): string {
  return value.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '');
}

const saveKey = (sessionId: string) => `session-note:${sessionId}`;
/** What the server has not taken has a copy in storage too (unsaved-copies.ts). */
const copyOf = (sessionId: string) => `save:${saveKey(sessionId)}`;
/** The text of an earlier visit still on its way: shown, so what is typed next contains it. */
const onItsWay = (sessionId: string) => { const t = unsavedText(saveKey(sessionId)); return new Set(t === undefined ? [] : [t]); };

export interface SessionNoteState {
  note: string;
  hasNote: boolean;
  saveStatus: 'idle' | 'saving' | 'saved' | 'error';
  handleChange: (value: string) => void;
  /** Save now, tidied (the editor closed). */
  finish: () => void;
}

/** `read`: the session's record is here, so no `initialNote` means it has no note (and not that nobody knows yet). */
export function useSessionNote(sessionId: string, initialNote?: string, onNoteChanged?: () => void, read = initialNote !== undefined): SessionNoteState {
  // A note still on its way to the server (closed during a restart) shows again, not the older one.
  const [note, setNote] = useSetOnChange(unsavedText(saveKey(sessionId)) ?? initialNote ?? '');
  const [saveStatus, setSaveStatus] = useSetOnChange<SessionNoteState['saveStatus']>('idle');
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const savedIndicatorRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastSavedRef = useRef(initialNote ?? '');
  const noteRef = useRef(initialNote ?? '');
  noteRef.current = note;
  /** The value of the save in flight, so a second save of it is skipped. */
  const sendingRef = useRef<string | null>(null);
  /** Every value this hook sent for this session: the server's echo of one of them
   *  is not news, and must not replace what the user typed since. */
  const sentRef = useRef<Set<string>>(null as never);
  sentRef.current ??= onItsWay(sessionId);
  /** Versions of the note this hook was already past: one that comes in late is no change. */
  const pastRef = useRef(new Set<string>());
  const moveTo = (text: string) => {
    if (text !== lastSavedRef.current) pastRef.current.add(lastSavedRef.current);
    pastRef.current.delete(text);
    lastSavedRef.current = text;
  };
  /** A text merged with a newer version of the note, not in the box yet. */
  const meetingRef = useRef<{ text: string; version: string } | null>(null);
  /** The text shown is one an earlier visit left, still on its way: the first edit takes it back. */
  const earlierRef = useRef(sentRef.current.size > 0);
  const sessionRef = useRef(sessionId);
  const goneRef = useRef(false);

  // Unsaved words meet the note as it is now: both stay. The same lines changed: a note is short and
  // has no other place to hold them, so the other text goes under what is typed.
  const meet = useLeanCallback((base: string, ours: string, theirs: string) => {
    const merge = threeWayMerge(base, ours, theirs);
    const both = merge.ok ? merge.merged : `${tidyNote(ours)}\n\n${theirs}`;
    handleChange(both, theirs);
    if (both === noteRef.current) moveTo(theirs);
    else meetingRef.current = { text: both, version: theirs };
  }, []);
  // The version moves only as the box shows the text made from it: a key, a blur or the panel closing
  // before that still has the old text, and would be saved over the other writer's words.
  useLayoutEffect(() => {
    const met = meetingRef.current;
    if (met && note === met.text) { meetingRef.current = null; moveTo(met.version); }
  });

  // Sync when the session changes, or when the note changed elsewhere.
  const [composed, setComposed] = useState(0);
  useEffect(() => {
    const next = initialNote ?? '';
    const base = lastSavedRef.current;
    const news = sessionRef.current === sessionId && next !== base && !sentRef.current.has(next) && !pastRef.current.has(next);
    const composing = news ? untilComposed() : null;
    if (composing) { // not under a word an input method composes; a save that met a version by then has brought it in
      void composing.then(() => { if (!goneRef.current && sessionRef.current === sessionId && lastSavedRef.current === base) setComposed((n) => n + 1); });
      return;
    }
    if (sessionRef.current === sessionId && sentRef.current.has(next)) {
      lastSavedRef.current = next;
      return;
    }
    if (sessionRef.current === sessionId && noteRef.current !== lastSavedRef.current) {
      if (next !== lastSavedRef.current && !pastRef.current.has(next)) meet(lastSavedRef.current, noteRef.current, next);
      return;
    }
    sessionRef.current = sessionId;
    sentRef.current = onItsWay(sessionId);
    pastRef.current = new Set();
    meetingRef.current = null;
    earlierRef.current = sentRef.current.size > 0;
    setNote(unsavedText(saveKey(sessionId)) ?? next);
    lastSavedRef.current = next;
    setSaveStatus('idle');
    // A save refused, or never answered, after the note closed. (No note yet where it had one: the
    // session is still being read.)
    const held = unsavedText(saveKey(sessionId)) === undefined ? heldDraft(saveKey(sessionId)) : undefined;
    if (held && (read || !held.base)) {
      keepCopy(copyOf(sessionId), saveKey(sessionId), { md: held.md, base: held.base, hash: null });
      dropHeld(saveKey(sessionId));
      meet(held.base ?? '', held.md, next);
    }
  }, [sessionId, initialNote, read, composed]);

  // The text a page that is gone left of this note (recover-unsaved.ts), met here as when the note opens on it.
  // While the session is still being read it is held instead, and the read above meets it.
  useEffect(() => (!read ? undefined : onFieldText(saveKey(sessionId), (left) => {
    if (noteRef.current !== lastSavedRef.current || unsavedText(saveKey(sessionId)) !== undefined) return false;
    keepCopy(copyOf(sessionId), saveKey(sessionId), { md: left.md, base: left.base, hash: null });
    meet(left.base ?? '', left.md, lastSavedRef.current);
    return true;
  })), [sessionId, read]);

  /** `base`: the version `value` was made from, when the box may not show it yet (a merge). */
  const saveNote = useCallback(async (value: string, base = lastSavedRef.current) => {
    if (value === base && sendingRef.current === null) dropCopy(copyOf(sessionId));
    if (value === base || value === sendingRef.current) return;
    const words = { md: value, base, hash: null };
    const answered = keepCopyIfSlow(copyOf(sessionId), saveKey(sessionId), words);
    sendingRef.current = value;
    const sent = sentRef.current;
    sent.add(value);
    setSaveStatus('saving');
    const gone = () => goneRef.current || sessionRef.current !== sessionId;
    try {
      const { text: landed } = await keepSavingOver(saveKey(sessionId), { text: value, base, hash: computeContentHashClient(base) }, 'a session note',
        (text, expectedHash) => updateSession(sessionId, { human_note: text, expectedHash }), { ours: (t) => sent.has(t), alone: gone });
      answered();
      if (unsavedText(saveKey(sessionId)) === undefined) dropCopy(copyOf(sessionId)); // else a newer text's
      // A text of this note held meanwhile (an earlier visit's save gave up) is in the one that landed.
      const held = heldDraft(saveKey(sessionId));
      if (held && sent.has(held.md)) dropHeld(saveKey(sessionId));
      // The answer can come long after (a restart): the panel may show another session by then.
      if (sessionRef.current !== sessionId) return;
      if (landed === value) { meetingRef.current = null; pastRef.current.add(base); moveTo(landed); }
      else meet(value, noteRef.current, landed); // merged while no box showed it: what landed has `value` in it
      setSaveStatus('saved');
      clearTimeout(savedIndicatorRef.current);
      savedIndicatorRef.current = setTimeout(() => setSaveStatus('idle'), 2000);
      onNoteChanged?.();
    } catch (err) {
      answered();
      if (err instanceof WriteSuperseded) return;
      if (gone()) {
        // No box shows it any more: kept for when the note is opened again.
        if (unsavedText(saveKey(sessionId)) === undefined) {
          holdOver(saveKey(sessionId), { md: value, base, hash: null, stillThere: true }, (t) => sent.has(t));
          dropCopy(copyOf(sessionId)); // the hold has its own
        }
        return;
      }
      keepCopy(copyOf(sessionId), saveKey(sessionId), words);
      sentRef.current.delete(value);
      const theirs = movedText(err);
      const composing = theirs ? untilComposed() : null;
      if (composing) { setSaveStatus('idle'); void composing.then(() => { if (!gone()) void saveNote(noteRef.current); }); return; } // it asks again then
      if (theirs) { setSaveStatus('idle'); meet(lastSavedRef.current, noteRef.current, theirs.text); return; }
      setSaveStatus('error');
    } finally {
      if (sendingRef.current === value) sendingRef.current = null;
    }
  }, [sessionId, onNoteChanged]);

  const handleChange = useCallback((value: string, madeFrom?: string) => {
    if (earlierRef.current) { earlierRef.current = false; stopSaving(saveKey(sessionId)); }
    meetingRef.current = null;
    setNote(value);
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => saveNote(value, madeFrom), 1000);
  }, [saveNote]);

  /** The box shows what is saved: no copy is left of what was typed and taken back. */
  const settled = () => { if (sendingRef.current === null && meetingRef.current === null) dropCopy(copyOf(sessionId)); };

  const finish = useLeanCallback(() => {
    clearTimeout(debounceRef.current);
    // Opened and closed with no edit: nothing to write, not even the tidy-up.
    if (noteRef.current === lastSavedRef.current && sendingRef.current === null) { settled(); return; }
    const tidy = tidyNote(noteRef.current);
    if (tidy !== noteRef.current) setNote(tidy);
    void saveNote(tidy);
  }, [saveNote]);

  /** The panel closed inside the autosave's delay: what was typed is saved now. */
  const flush = useLeanCallback(() => {
    if (noteRef.current !== lastSavedRef.current) void saveNote(noteRef.current);
    else settled();
  }, []);

  useEffect(() => {
    goneRef.current = false;
    return () => {
      goneRef.current = true;
      clearTimeout(debounceRef.current);
      flush();
      clearTimeout(savedIndicatorRef.current);
    };
  }, []);

  return { note, hasNote: note.trim().length > 0, saveStatus, handleChange, finish };
}

interface SessionNotesPartProps {
  noteState: SessionNoteState;
  /** Expansion is owned by the parent so the kebab "Notes" item, pill, and row stay in sync. */
  expanded: boolean;
  onToggleExpanded: () => void;
  /**
   * Explicit "close" (not toggle). Blur-driven collapse MUST NOT toggle: a stray
   * blur racing a click would re-OPEN a just-closed editor (or close a just-opened
   * one — the 2026-07-30 "flashes open then shut" bug). Falls back to toggle.
   */
  onCollapse?: () => void;
}

/** Text-only "Note" pill next to btw — only rendered while NO note exists. */
export function SessionNotesPill({ noteState, expanded, onToggleExpanded }: SessionNotesPartProps) {
  if (noteState.hasNote) return null;
  return (
    <button
      className={`btn btn-sm btn-ghost side-question-pill session-notes-pill${expanded ? ' is-open' : ''}`}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      onClick={onToggleExpanded}
      title={SESSION_NOTE_TITLE}
    >
      <span>{SESSION_NOTE_LABEL}</span>
    </button>
  );
}

/**
 * Label budget for a link inside the note row. ≈ a long host + "/…/" + the last
 * path segment — short enough that one deploy link can't eat the row, long
 * enough to still say WHERE it goes and WHAT it is. The host is never
 * abbreviated (you must be able to see a link's destination).
 *
 * Shrinking is safe precisely BECAUSE the full URL is one click away: clicking
 * the note swaps in the textarea, which always holds the raw text verbatim.
 * Short to scan, full to edit.
 */
const NOTE_LINK_LABEL_MAX = 48;

/** Slim always-visible row once a note exists (or while composing a new one). */
export function SessionNotesBar({ noteState, expanded, onToggleExpanded, onCollapse }: SessionNotesPartProps) {
  const { note, hasNote, saveStatus, handleChange, finish } = noteState;
  const editorRef = useRef<CollapsibleUrlEditorHandle>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const close = onCollapse ?? onToggleExpanded;
  const collapse = useLeanCallback(() => { finish(); close(); }, [finish, close]);

  // The collapsed view keeps the note's LINE STRUCTURE — a note is a checklist
  // ("1. … 2. … 3. …"), and folding it to one line destroyed the shape the user
  // typed. Each line is rendered separately so newlines survive visually; the
  // links are linkified inline within their own line, never lifted out.
  const lines = useMemo(() => tidyNote(note).split('\n'), [note]);

  // Focus the editor the moment it opens. No setTimeout: the old 50ms delay
  // left focus parked on <body> right after the collapsed row unmounted, which
  // is the window the blur-collapse race lived in.
  useEffect(() => {
    if (expanded) editorRef.current?.focus();
  }, [expanded]);

  // Collapse on POINTERDOWN OUTSIDE the card — not on blur. Blur cannot be
  // trusted here: expanding unmounts the focused collapsed row, which fires a
  // focusout with relatedTarget=null; whether that lands in the pre- or
  // post-expand render is browser timing, and in real Chrome it landed post-
  // expand and instantly closed the editor ("it just flashes", 2026-07-30).
  // An outside pointerdown has no such race: the opening click already ended
  // by the time this effect registers the listener.
  useEffect(() => {
    if (!expanded) return;
    const onDocPointerDown = (e: PointerEvent) => {
      if (cardRef.current && !cardRef.current.contains(e.target as Node)) collapse();
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    return () => document.removeEventListener('pointerdown', onDocPointerDown);
  }, [expanded, collapse]);

  // No note and not composing → nothing (the pill is the entry point)
  if (!hasNote && !expanded) return null;

  const status = saveStatus === 'saving'
    ? <span className="session-notes-status">Saving…</span>
    : saveStatus === 'saved'
      ? <span className="session-notes-status session-notes-status-saved">Saved</span>
      : saveStatus === 'error'
        ? <span className="session-notes-status" role="alert">Not saved</span>
        : null;

  return (
    <div
      ref={cardRef}
      className={`session-notes${hasNote ? ' session-notes--has-note' : ''}${expanded ? ' is-editing' : ''}`}
      role="region"
      aria-label={SESSION_NOTE_LABEL}
      // Keyboard escape hatches: Tab out to a REAL element → collapse (keyboard
      // parity with outside-click); Escape → collapse. relatedTarget=null blurs
      // (unmount race, window switch) deliberately do nothing — see above.
      onBlur={(e) => {
        if (expanded && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) collapse();
      }}
      onKeyDown={(e) => {
        if (expanded && e.key === 'Escape') { e.stopPropagation(); collapse(); }
      }}
    >
      <div className="session-notes-heading">
        <span className="session-notes-label">Note</span>
        <span className="session-notes-heading-actions">
          {status}
          {expanded && (
            <MicButton size="sm" onTranscribe={(text) => handleChange(note ? note + ' ' + text : text)} />
          )}
          <button type="button" className={expanded ? 'btn btn-sm btn-link' : 'btn btn-sm btn-link btn-link-quiet'} onClick={expanded ? collapse : onToggleExpanded}>
            {expanded ? 'Done' : 'Edit'}
          </button>
        </span>
      </div>
      {expanded ? (
        // Edit mode: everything is editable, but URLs display COLLAPSED (pill)
        // until the caret moves into them — then they expand to the full text
        // in place, and re-collapse when the caret leaves. The model text is
        // always verbatim; only the presentation shrinks.
        <div className="session-notes-body">
          <CollapsibleUrlEditor
            ref={editorRef}
            className="session-notes-textarea session-notes-editor"
            value={note}
            onChange={handleChange}
            placeholder="Write a note for this session…"
          />
        </div>
      ) : (
        // Not a <button>: an <a> inside a button is invalid HTML and browsers
        // won't dispatch the anchor's navigation. A role=button div keeps the
        // "click the row to edit" affordance while letting links live inside.
        <div
          className="session-notes-toggle"
          role="button"
          tabIndex={0}
          onClick={onToggleExpanded}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggleExpanded(); }
          }}
          title={note}
        >
          <span className="session-notes-preview">
            {lines.map((line, i) => (
              <span className="session-notes-line" key={i}>
                <LinkifiedText text={line} max={NOTE_LINK_LABEL_MAX} />
              </span>
            ))}
          </span>
        </div>
      )}
    </div>
  );
}
