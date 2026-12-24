import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useYieldsToTaskOpen } from '@/hooks/useOpenTask';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { createPortal } from 'react-dom';
import { MarkdownEditorPanel } from './MarkdownEditorPanel';
import type { RawFlushIO } from './MarkdownEditorPanel';
import type { Editor } from '@tiptap/core';
import type { PendingExternalChange } from '@/hooks/useNoteContent';
import type { Task } from '@open-walnut/core';
import { ICON_COLLAPSE } from '@/components/common/Icons';
import { useFullscreenArea } from '@/components/layout/fullscreen-area';
import { FULLSCREEN_YIELD_EVENT } from '@/hooks/useFullscreen';
import '@/styles/header-fit.css';
import { fetchGlobalNotes, saveGlobalNotes } from '@/api/notes';

// Raw-flush cold-start IO — same shape as PopoutGlobalNotes: the raw view's
// fallback save goes through the legacy global endpoint, frontmatter-preserving.
const GLOBAL_RAW_IO: RawFlushIO = {
  notePath: 'global-notes.md',
  read: async () => {
    const { content, contentHash } = await fetchGlobalNotes();
    return { content, contentHash };
  },
  save: (_id, content, contentHash) => saveGlobalNotes(content, contentHash),
  splitFrontmatter: true,
};

interface GlobalNotesPopupProps {
  content: string;
  onDirty: (editor: Editor) => void;
  saving: boolean;
  onClose: () => void;
  pendingExternal: PendingExternalChange | null;
  onApplyExternal: () => void;
  tasks?: Task[];
  focusedTaskId?: string;
}

export function GlobalNotesPopup({ content, onDirty, saving, onClose, pendingExternal, onApplyExternal, tasks, focusedTaskId }: GlobalNotesPopupProps) {
  const phone = usePhoneLayout();
  // Escape and the shared scroll lock; a picker inside the editor that took the key keeps it.
  useModalOverlay(onClose);
  // A task link in the notes opens on Home: the popup gives way.
  useYieldsToTaskOpen(onClose);
  // The Scratchpad's full screen is the same sheet as a side bar's or a session's (2026-12-10, the
  // user: "side bar need ot be able to open in fiull screen also"): laid over the page area beside
  // the rail, which stays usable (fullscreen-tab.css reads --fullscreen-left), and a move to another
  // page ends it, as it ends theirs.
  useFullscreenArea(true);
  const { pathname } = useLocation();
  const openedOn = useRef(pathname);
  useEffect(() => { if (pathname !== openedOn.current) onClose(); }, [pathname, onClose]);
  // One full screen at a time: another that opens (the agenda's, a column's yield) ends this one.
  useEffect(() => {
    window.addEventListener(FULLSCREEN_YIELD_EVENT, onClose);
    return () => window.removeEventListener(FULLSCREEN_YIELD_EVENT, onClose);
  }, [onClose]);

  return createPortal(
    <div className={`notes-popup-overlay notes-popup-sheet-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} role="dialog" aria-modal="true" aria-label="Scratchpad" onClick={onClose}>
      <div className="notes-popup-container notes-popup-sheet wn-dialog" onClick={e => e.stopPropagation()}>
        <div className="notes-popup-header wn-dialog-head" data-fit-header="">
          <span className="notes-popup-title pane-title" data-fit-title="">Scratchpad</span>
          <div className="notes-popup-actions" data-fit-actions="">
            {saving && <span className="notes-popup-saving">Saving…</span>}
            <button className="btn btn-icon notes-popup-close wn-dialog-close" onClick={onClose} aria-label="Exit full screen" title="Exit full screen (Esc)">{ICON_COLLAPSE}</button>
          </div>
        </div>
        <div className="notes-popup-body">
          {/* saveStatus idle — the popup header already shows its own "Saving…"
              next to the collapse button, so we don't duplicate it in the shell. */}
          {/* Same feature set as PopoutGlobalNotes — both are full-width surfaces
              over the same doc; wikilinks/raw were missing here by accident. */}
          <MarkdownEditorPanel
            content={content}
            onEditorUpdate={onDirty}
            saveStatus="idle"
            docId="notes/global"
            autoFocus
            enableWikiLinks
            enableBlockTools
            showWidthToggle
            showRawToggle
            showFormatToolbar
            rawFlushIO={GLOBAL_RAW_IO}
            pendingExternal={pendingExternal}
            onApplyExternal={onApplyExternal}
            tasks={tasks}
            focusedTaskId={focusedTaskId}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
