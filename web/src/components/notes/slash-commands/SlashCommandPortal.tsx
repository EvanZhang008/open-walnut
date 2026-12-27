/**
 * React portal that renders the slash command floating panel at the cursor
 * position. Manages the state machine: commands -> (task-search | note-link) ->
 * closed. Block-insert commands run inline via cmd.run() and close immediately.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import type { Task } from '@open-walnut/core';
import { resolveWikiLinkTarget } from '../wiki-link/resolve-wiki-link';
import type { NotesList } from '@/api/notes-v2';
import { listIsCurrent, NO_NOTES_LIST_YET } from '@/stores/notes-corpus-store';
import type { SlashCommandState, NoteSlashCommand, SlashRange } from './types';
import { SlashCommandMenu } from './SlashCommandMenu';
import { TaskSearchPanel } from './TaskSearchPanel';
import { NoteLinkPanel } from './NoteLinkPanel';
import { taskPath } from '@/utils/task-path';
import { taskReferenceLabel } from '@/utils/project-display';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';

interface SlashCommandPortalProps {
  editor: Editor;
  state: SlashCommandState & { atBlockStart?: boolean };
  tasks?: Task[];
  focusedTaskId?: string;
  /** Notes for the "Link to note" sub-panel (Obsidian-native [[Title]] insert). */
  wikiLinkNotes?: NotesList;
  /** A link was written to a name the list cannot answer for (NotesEditor.onWikiLinkUnknown). */
  onWikiLinkUnknown?: () => void;
  onClose: () => void;
}

export function SlashCommandPortal({ editor, state, tasks, focusedTaskId, wikiLinkNotes, onWikiLinkUnknown, onClose }: SlashCommandPortalProps) {
  const sharedTasks = useTasksContextSafe();
  const [subPanel, setSubPanel] = useState<'task-search' | 'note-link' | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(null);
  // Store the range when transitioning to sub-panels (range is lost from state)
  const rangeRef = useRef<SlashRange | null>(null);

  // Update range ref whenever we get a range from the extension
  useEffect(() => {
    if (state.phase !== 'closed' && 'range' in state) {
      rangeRef.current = state.range;
    }
  }, [state]);

  // Reset sub-panel and coords when the slash command state closes
  useEffect(() => {
    if (state.phase === 'closed') {
      setSubPanel(null);
      setCoords(null);
    }
  }, [state.phase]);

  // Calculate cursor position for panel placement.
  // Default: panel appears ABOVE the "/" (like editor autocomplete).
  // Falls back to below if not enough space above.
  useEffect(() => {
    if (state.phase === 'closed') return;
    const range = 'range' in state ? state.range : rangeRef.current;
    if (!range) return;

    try {
      const c = editor.view.coordsAtPos(range.from);
      const panelH = panelRef.current?.getBoundingClientRect().height || 120;
      const aboveTop = c.top - panelH - 4;
      const belowTop = c.bottom + 4;
      const top = aboveTop >= 0 ? aboveTop : belowTop;
      setCoords({ left: c.left, top });
    } catch {
      // coordsAtPos can fail for invalid positions — panel stays hidden
    }
  }, [state, editor]);

  const handleCommandSelect = useCallback((cmd: NoteSlashCommand) => {
    // Block-insert commands run immediately as one transaction, then close.
    if (cmd.run) {
      const range = rangeRef.current;
      if (range) {
        const docSize = editor.state.doc.content.size;
        if (range.from < docSize && range.to <= docSize) {
          cmd.run(editor, range);
        }
      }
      onClose();
      return;
    }
    // Reference commands open a secondary panel.
    if (cmd.subPanel === 'task-search') setSubPanel('task-search');
    else if (cmd.subPanel === 'note-link') setSubPanel('note-link');
  }, [editor, onClose]);

  // Handle task selection — validate range, insert link, close
  const handleTaskSelect = useCallback((task: Task) => {
    const range = rangeRef.current;
    if (!range) { onClose(); return; }

    const docSize = editor.state.doc.content.size;
    if (range.from >= docSize || range.to > docSize) { onClose(); return; }

    const label = taskReferenceLabel(task);

    editor
      .chain()
      .focus()
      .deleteRange(range)
      .insertContent([
        {
          type: 'text',
          marks: [{ type: 'link', attrs: { href: taskPath(task.id) } }],
          text: label,
        },
        { type: 'text', text: ' ' },
      ])
      .run();

    onClose();
  }, [editor, onClose]);

  // Handle note-link selection — insert Obsidian-native [[Title]] (plain text).
  const handleNoteLinkSelect = useCallback((noteName: string) => {
    const range = rangeRef.current;
    if (!range) { onClose(); return; }
    const docSize = editor.state.doc.content.size;
    if (range.from >= docSize || range.to > docSize) { onClose(); return; }

    editor
      .chain()
      .focus()
      .deleteRange(range)
      .insertContent(`[[${noteName}]] `)
      .run();

    // A name no note seems to have: the link is the same either way, and the list learns whether one does.
    const kind = wikiLinkNotes && resolveWikiLinkTarget(noteName, wikiLinkNotes).kind;
    if (kind === 'unknown' || (kind === 'unresolved' && !listIsCurrent())) onWikiLinkUnknown?.();
    onClose();
  }, [editor, onClose, wikiLinkNotes, onWikiLinkUnknown]);

  // Back from a sub-panel -> command list
  const handleBack = useCallback(() => {
    setSubPanel(null);
    editor.commands.focus();
  }, [editor]);

  // Escape and an outside press close (the layer takes Escape before the panels see it, so a
  // sub-panel's Escape goes back to the command list here). Focus stays in the editor or the
  // sub-panel's field (Tab picks a row: no trap), and the outside click goes through.
  useOverlayLayer({
    open: state.phase !== 'closed',
    onClose,
    onEscape: () => {
      if (!subPanel) return false;
      handleBack();
      return true;
    },
    refs: [panelRef],
    trapFocus: false,
    passOutsideClick: true,
  });

  if (state.phase === 'closed' || !coords) return null;

  let panel: React.ReactNode = null;
  if (subPanel === 'task-search') {
    panel = (
      <TaskSearchPanel
        tasks={tasks ?? sharedTasks?.tasks ?? []}
        focusedTaskId={focusedTaskId}
        onSelect={handleTaskSelect}
        onBack={handleBack}
      />
    );
  } else if (subPanel === 'note-link') {
    panel = (
      <NoteLinkPanel
        list={wikiLinkNotes ?? NO_NOTES_LIST_YET}
        onSelect={handleNoteLinkSelect}
        onBack={handleBack}
      />
    );
  } else if (state.phase === 'commands') {
    panel = (
      <SlashCommandMenu
        query={state.query}
        atBlockStart={state.atBlockStart ?? true}
        onSelect={handleCommandSelect}
        onClose={onClose}
      />
    );
  }

  if (!panel) return null;

  // The portal is the overlay (wn-overlay draws the frame and the layer); each panel inside is its
  // content. It clips them to its corner: a panel paints the raised surface edge to edge.
  return createPortal(
    <div
      ref={panelRef}
      className="notes-slash-portal wn-overlay"
      style={{ position: 'fixed', left: coords.left, top: coords.top, overflow: 'hidden' }}
    >
      {panel}
    </div>,
    document.body,
  );
}
