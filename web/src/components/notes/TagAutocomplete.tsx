/**
 * Tag autocomplete popup — shows frequency-ranked vault tags when the user
 * types `#`. Inserts an atomic `tag` node (serializes to literal `#slug`).
 * Manual typing works before the backend `GET /tags` lands (empty list → only
 * the "Create" row). Same portal/keyboard shape as WikiLinkAutocomplete.
 */

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import { TAG_TRIGGER_KEY, type TagTriggerState } from './extensions/tag-trigger';
import { normalizeTagName } from './extensions/tag-node';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { useBesideCaret } from './useBesideCaret';
import { pickOnMove, usePickedRow } from './usePickedRow';
import { closedHere } from './extensions/tell-on-change';
import { isImeKey } from '@/utils/ime-key';
import '@/styles/pick-and-nav.css';

export interface TagSuggestion { tag: string; count: number }

/** The rows shown. */
const MAX_ROWS = 10;
const tagOf = (t: TagSuggestion) => t.tag;

interface TagAutocompleteProps {
  editor: Editor;
  state: TagTriggerState & { phase: 'searching' };
  /** Frequency-ranked tags from GET /tags (may be empty before B3 lands). */
  tags: TagSuggestion[];
  onClose: () => void;
  /** Receives the normalized slug to insert as a tag node. */
  onSelect: (slug: string) => void;
}

export function TagAutocomplete({ editor, state, tags, onClose, onSelect }: TagAutocompleteProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  const query = normalizeTagName(state.query);

  const found = useMemo(() => (query ? tags.filter(t => t.tag.includes(query)) : tags), [tags, query]);

  // By the rows shown: a tag past the last of them is taken by this row.
  const showCreate = query.length > 0 && !found.slice(0, MAX_ROWS).some(t => t.tag === query);
  const { rows: filtered, picked: selectedIdx, pick } = usePickedRow(query, { found, limit: MAX_ROWS, keyOf: tagOf, withNew: showCreate, isNew: (t) => t.tag === query });
  const rowCount = filtered.length + (showCreate ? 1 : 0);

  const place = useBesideCaret(editor, state.range, panelRef, rowCount ? `${rowCount} rows` : null);

  const choose = useCallback((idx: number) => {
    if (idx < filtered.length) onSelect(filtered[idx].tag);
    else if (showCreate) onSelect(query);
  }, [filtered, showCreate, query, onSelect]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); pick(selectedIdx + 1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); pick(selectedIdx - 1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); choose(selectedIdx); return; }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  });

  // Escape and an outside press close. Focus stays in the editor (no Tab trap: Tab picks a row),
  // and the outside click goes through: a press on the toolbar or the text does what it says.
  useOverlayLayer({ open: true, onClose: () => { closedHere(editor, TAG_TRIGGER_KEY); onClose(); }, refs: [panelRef], trapFocus: false, passOutsideClick: true });

  if (rowCount === 0) return null;

  return createPortal(
    <div
      ref={panelRef}
      className="notes-tag-panel wn-overlay wn-menu"
      style={{ ...place, zIndex: 'var(--z-menu)' }}
    >
      {filtered.map((t, i) => (
        <div
          key={t.tag}
          className="notes-tag-item wn-pick-row"
          data-active={i === selectedIdx ? 'true' : undefined}
          ref={i === selectedIdx ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          {...pickOnMove(() => pick(i))}
          onMouseDown={(e) => { e.preventDefault(); onSelect(t.tag); }}
        >
          <span className="notes-tag-item-name">#{t.tag}</span>
          {t.count > 0 && <span className="badge badge-count notes-tag-item-count">{t.count}</span>}
        </div>
      ))}
      {showCreate && (
        <div
          className="notes-tag-item notes-tag-create wn-pick-row"
          data-active={filtered.length === selectedIdx ? 'true' : undefined}
          ref={filtered.length === selectedIdx ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
          {...pickOnMove(() => pick(filtered.length))}
          onMouseDown={(e) => { e.preventDefault(); onSelect(query); }}
        >
          <span className="notes-tag-item-name">Create #{query}</span>
        </div>
      )}
    </div>,
    document.body,
  );
}
