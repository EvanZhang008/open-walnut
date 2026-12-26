import { useEffect, useCallback } from 'react';
import { useSearchParamsNow } from '@/hooks/useSearchParamsNow';
import { MarkdownEditorPanel } from '@/components/notes/MarkdownEditorPanel';
import { LockedNotePanel } from '@/components/notes/LockedNotePanel';
import { CoverButton, HiddenNoteCover, useHiddenNoteShown } from '@/components/notes/HiddenNoteCover';
import { VAULT_RAW_IO } from '@/components/notes/vault-raw-io';
import { useNoteContent } from '@/hooks/useNoteContent';
import type { FollowOptions } from '@/components/notes/wiki-link/useFollowWikiLink';
import { NoteMissingState } from '@/components/notes/NoteMissingState';
import { EmptyState, LoadingState } from '@/components/common/EmptyState';
import { ICON_NOTE } from '@/components/common/Icons';
import { openPopout } from './openPopout';

/**
 * Standalone single-note editor for a pop-out window.
 *
 * Loads the note named by `?path=` via `useNoteContent` (the same hook /notes
 * uses) and renders the SHARED MarkdownEditorPanel shell — so the pop-out has the
 * exact same toolbar (width / raw / bookmark-less) + rich typography as /notes.
 * Self-contained: works with the main window closed. Last-write-wins (single user).
 *
 * Wiki-link clicks open the target note in ITS OWN pop-out.
 */
export function PopoutNote() {
  const [params, setParams] = useSearchParamsNow();
  const notePath = params.get('path') ?? params.get('id') ?? '';
  // Opened by following a link (`create=1`): a note not written yet opens empty to write, as
  // on the Notes page; any other missing note shows as not here.
  const following = params.get('create') === '1';

  const {
    content,
    loading,
    saveStatus,
    onEditorUpdate,
    pendingExternal,
    applyExternalChange,
    dismissExternalChange,
    missing,
    createMissing,
    updatedAt,
    protection,
    remountKey,
  } = useNoteContent(notePath || null, {
    mayCreate: (p) => following && p === notePath,
    onSavedAs: (_from, to) => setParams({ path: to }, { replace: true }),
  });
  // Once the note is there, a reload of this window treats it as any other note.
  useEffect(() => {
    if (updatedAt && following) setParams((prev) => { const next = new URLSearchParams(prev); next.delete('create'); return next; }, { replace: true });
  }, [updatedAt, following, setParams]);

  useEffect(() => {
    const display = notePath.replace(/\.md$/, '') || 'Note';
    document.title = `${display} — Walnut`;
  }, [notePath]);

  const handleFollowLink = useCallback((path: string, opts?: FollowOptions) => {
    openPopout('note', { path, ...(opts?.mayCreate ? { create: 1 } : {}) });
  }, []);
  const cover = useHiddenNoteShown(remountKey, protection === 'hidden');

  if (!notePath) {
    return <EmptyState size="pane" icon={ICON_NOTE} title="No note to show" hint="This window was opened without a note path." />;
  }
  if (missing) return <NoteMissingState path={notePath} onCreate={createMissing} onClose={() => window.close()} closeLabel="Close window" />;
  // A locked or hidden note opens covered here too (docs/reference/locked-notes.md).
  if (protection === 'hidden' && !loading && !cover.shown) return <HiddenNoteCover notePath={notePath} onShow={cover.show} />;
  if (protection === 'locked' && !loading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        <LockedNotePanel key={notePath} notePath={notePath} onNavigate={handleFollowLink} />
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <MarkdownEditorPanel
        content={loading ? null : content}
        onEditorUpdate={onEditorUpdate}
        saveStatus={saveStatus}
        docId={notePath}
        breadcrumbPath={notePath}
        onNavigate={handleFollowLink}
        autoFocus
        placeholder="Start writing…"
        enableWikiLinks
        enableBlockTools
        onWikiLinkClick={handleFollowLink}
        attachmentNotePath={notePath}
        showWidthToggle
        showRawToggle
        showFormatToolbar
        showBreadcrumb
        pendingExternal={pendingExternal}
        onApplyExternal={applyExternalChange}
        onDismissExternal={dismissExternalChange}
        rawFlushIO={VAULT_RAW_IO}
        dictation={protection !== 'hidden'}
        headerActions={protection === 'hidden' ? <CoverButton onClick={cover.cover} testId="hidden-note-hide" /> : undefined}
        loadingFallback={<LoadingState size="pane" title="Loading note…" />}
      />
    </div>
  );
}
