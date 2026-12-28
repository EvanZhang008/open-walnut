/**
 * WikiLink Autocomplete popup — shows note suggestions when user types [[.
 * Positioned near the cursor, navigated via keyboard.
 */

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { EmptyState } from '@/components/common/EmptyState';
import type { Editor } from '@tiptap/core';
import type { WikiLinkState } from './WikiLinkExtension';
import type { NoteListItem, NotesList } from '@/api/notes-v2';
import { NotesNoAnswerRow } from '../NotesNoAnswerRow';
import { listNoAnswer, mayOfferNew, resolveWikiLinkTarget } from './resolve-wiki-link';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useBesideCaret } from '../useBesideCaret';
import { pickOnMove, usePickedRow } from '../usePickedRow';
import { closedHere } from '../extensions/tell-on-change';
import { WIKI_LINK_KEY } from './WikiLinkExtension';
import { isImeKey } from '@/utils/ime-key';
import '@/styles/pick-and-nav.css';

/** The rows shown. */
const MAX_ROWS = 10;
const pathOf = (note: NoteListItem) => note.path;

interface WikiLinkAutocompleteProps {
  editor: Editor;
  state: WikiLinkState & { phase: 'searching' };
  list: NotesList;
  onClose: () => void;
  onSelect: (note: NoteListItem) => void;
  onCreateNew: (name: string) => void;
}

export function WikiLinkAutocomplete({
  editor,
  state,
  list,
  onClose,
  onSelect,
  onCreateNew,
}: WikiLinkAutocompleteProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const rangeRef = useRef(state.range);
  rangeRef.current = state.range;

  // Filter notes by query
  const found = useMemo(() => {
    const q = state.query.toLowerCase().trim();
    if (!q) return list.notes;
    return list.notes.filter(n => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q) || n.title?.toLowerCase().includes(q));
  }, [list, state.query]);
  // Offered only for a name no note has, by its title or its file: never while the list has no titles.
  const noAnswer = listNoAnswer(list);
  const newName = state.query.trim();
  const showCreateOption = mayOfferNew(newName, list);

  const isNew = (n: NoteListItem) => { const to = resolveWikiLinkTarget(newName, list); return to.kind === 'resolved' && to.note === n; };
  const { rows: filtered, picked: selectedIdx, pick } = usePickedRow(state.query, { found, limit: MAX_ROWS, keyOf: pathOf, withNew: showCreateOption, isNew });

  const place = useBesideCaret(editor, state.range, panelRef, `${filtered.length} rows${showCreateOption ? ', create' : ''}`);

  // Select handler — declared before keyboard effect that depends on it
  const handleSelect = useCallback((idx: number) => {
    if (idx < filtered.length) {
      onSelect(filtered[idx]);
    } else if (showCreateOption) {
      onCreateNew(newName);
    }
  }, [filtered, onSelect, onCreateNew, newName, showCreateOption]);

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return; // Enter takes the word being composed, not a note
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        pick(selectedIdx + 1);
        return;
      }

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        pick(selectedIdx - 1);
        return;
      }

      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        handleSelect(selectedIdx);
        return;
      }
    };

    // The `true` flag registers in the capture phase, which fires before the
    // bubble phase. This is essential because ProseMirror consumes keyboard
    // events during the bubble phase; listening in the bubble phase would mean
    // our handler never receives ArrowUp/ArrowDown/Enter/Tab when the
    // editor is focused.
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  });

  // Escape and an outside press close. Focus stays in the editor (no Tab trap: Tab picks a row),
  // and the outside click goes through: a press on the toolbar or the text does what it says.
  useOverlayLayer({ open: true, onClose: () => { closedHere(editor, WIKI_LINK_KEY); onClose(); }, refs: [panelRef], trapFocus: false, passOutsideClick: true });

  return createPortal(
    <div
      ref={panelRef}
      className="notes-wikilink-panel wn-overlay wn-menu"
      style={{ ...place, zIndex: 'var(--z-menu)' }}
    >
      {filtered.length === 0 && !showCreateOption ? (
        noAnswer ? <NotesNoAnswerRow why={noAnswer} testId="wikilink-no-answer" /> : <EmptyState size="row" title="No notes found" />
      ) : (
        <>
          {filtered.map((note, i) => (
            <div
              key={note.path}
              className="notes-wikilink-item wn-pick-row"
              data-active={i === selectedIdx ? 'true' : undefined}
              ref={i === selectedIdx ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              {...pickOnMove(() => pick(i))}
              onClick={() => { onSelect(note); }}
            >
              <span className="notes-wikilink-name">{note.name}</span>
              {note.path !== `${note.name}.md` && (
                <span className="notes-wikilink-path">{note.path.replace(/\.md$/, '')}</span>
              )}
            </div>
          ))}
          {showCreateOption && (
            <div
              className="notes-wikilink-item notes-wikilink-create wn-pick-row"
              data-active={filtered.length === selectedIdx ? 'true' : undefined}
              ref={filtered.length === selectedIdx ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              {...pickOnMove(() => pick(filtered.length))}
              onClick={() => onCreateNew(newName)}
            >
              <span className="notes-wikilink-create-label">Create "{newName}"</span>
            </div>
          )}
        </>
      )}
    </div>,
    document.body,
  );
}
