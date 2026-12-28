/**
 * Note-link sub-panel for the slash command system.
 * Fuzzy-searches the vault note list and inserts an Obsidian-native [[Title]]
 * (plain text). A "Create" row lets the user link a not-yet-existing note —
 * the backend assigns the id on first save (NEVER an id in link text).
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { NoteListItem, NotesList } from '@/api/notes-v2';
import { NotesNoAnswerRow } from '../NotesNoAnswerRow';
import { pickOnMove, usePickedRow } from '../usePickedRow';
import { listNoAnswer, mayOfferNew, resolveWikiLinkTarget } from '../wiki-link/resolve-wiki-link';
import { MicInput } from '@/components/common/BoxMic';
import { EmptyState } from '@/components/common/EmptyState';
import { ICON_ARROW_LEFT } from '@/components/common/Icons';
import { isImeKey } from '@/utils/ime-key';
import '@/styles/pick-and-nav.css';
import { keyIsTheKeysOwn, pressActs } from '@/components/controls/press-acts';

const MAX_RESULTS = 15;
const pathOf = (note: NoteListItem) => note.path;

interface NoteLinkPanelProps {
  list: NotesList;
  /** Receives the title/name to embed inside [[ ]]. */
  onSelect: (noteName: string) => void;
  onBack: () => void;
}

export function NoteLinkPanel({ list, onSelect, onBack }: NoteLinkPanelProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(t);
  }, []);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list.notes;
    return list.notes.filter(n => n.name.toLowerCase().includes(q) || n.path.toLowerCase().includes(q) || n.title?.toLowerCase().includes(q));
  }, [list, query]);

  // Offered only for a name no note has, by its title or its file: never while the list has no titles.
  const noAnswer = listNoAnswer(list);
  const showCreate = mayOfferNew(query, list);
  const isNew = (n: NoteListItem) => { const to = resolveWikiLinkTarget(query, list); return to.kind === 'resolved' && to.note === n; };
  const { rows: results, picked: selectedIdx, pick } = usePickedRow(query, { found, limit: MAX_RESULTS, keyOf: pathOf, withNew: showCreate, isNew });

  // Total selectable rows = results + (create row?)
  const rowCount = results.length + (showCreate ? 1 : 0);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIdx] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx, results]);

  const choose = useCallback((idx: number) => {
    if (idx < results.length) {
      // Use display name (basename, no .md) for the bare [[Title]] form.
      onSelect(results[idx].name);
    } else if (showCreate) {
      onSelect(query.trim());
    }
  }, [results, showCreate, query, onSelect]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (isImeKey(e.nativeEvent)) return;
    // The Back key's own Enter and Space go back: they do not pick the highlighted row.
    if (keyIsTheKeysOwn(e)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      pick(selectedIdx + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      pick(selectedIdx - 1);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      choose(selectedIdx);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onBack();
    }
  };

  return (
    <div className="notes-slash-panel notes-task-search" onKeyDown={handleKeyDown}>
      <div className="notes-task-search-header">
        <button
          type="button"
          className="btn btn-icon btn-sm notes-task-search-back"
          {...pressActs(() => { onBack(); })}
          title="Back to commands"
        >{ICON_ARROW_LEFT}</button>
        <MicInput fieldClassName="mic-field-grow mic-field-compact"
          data-no-draft="picker"
          ref={inputRef}
          className="notes-task-search-input"
          type="text"
          value={query}
          setText={setQuery}
          placeholder="Link to note…"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="notes-task-search-list" ref={listRef}>
        {rowCount === 0 ? (
          noAnswer ? <NotesNoAnswerRow why={noAnswer} testId="note-link-no-answer" /> : <EmptyState size="row" title="No notes found" />
        ) : (
          <>
            {results.map((note, i) => (
              <div
                key={note.path}
                className="notes-task-search-item wn-pick-row"
                data-active={i === selectedIdx ? 'true' : undefined}
                {...pickOnMove(() => pick(i))}
                onMouseDown={(e) => { e.preventDefault(); onSelect(note.name); }}
              >
                <div className="notes-task-search-title wn-title">{note.name}</div>
                {note.path !== `${note.name}.md` && (
                  <div className="notes-task-search-meta">
                    <span className="notes-task-search-project">{note.path.replace(/\.md$/, '')}</span>
                  </div>
                )}
              </div>
            ))}
            {showCreate && (
              <div
                className="notes-task-search-item wn-pick-row"
                data-active={results.length === selectedIdx ? 'true' : undefined}
                {...pickOnMove(() => pick(results.length))}
                onMouseDown={(e) => { e.preventDefault(); onSelect(query.trim()); }}
              >
                <div className="notes-task-search-title wn-title">Link new note "{query.trim()}"</div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
