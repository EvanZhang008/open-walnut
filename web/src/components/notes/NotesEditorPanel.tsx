import type { Editor } from '@tiptap/core';
import { HeaderEndRow, MarkdownEditorPanel } from './MarkdownEditorPanel';
import { VAULT_RAW_IO } from './vault-raw-io';
import type { FollowLink } from './wiki-link/useFollowWikiLink';
import { EmptyState, UnavailableState } from '@/components/common/EmptyState';
import { ICON_NOTE } from '@/components/common/Icons';
import type { PendingExternalChange } from '@/hooks/useNoteContent';
import { useExperimental } from '@/hooks/useExperimental';
import { CoverButton, HiddenNoteCover, useHiddenNoteShown } from './HiddenNoteCover';
import { NoteProtectMenu, type NoteProtectAction } from './NoteProtectMenu';

/**
 * NotesEditorPanel — the /notes-page binding of the shared MarkdownEditorPanel
 * shell. It supplies the vault-specific configuration (full chrome: width, raw,
 * bookmark, breadcrumb, backlinks; wikilinks + #tags on; frontmatter-preserving
 * raw-flush IO) and is driven by NotesPage, which owns useNoteContent.
 *
 * The shell (MarkdownEditorPanel) is reused by every other surface — pop-outs,
 * the global-notes widget/popup, task/memory panels — so the editor + toolbar
 * stay identical everywhere.
 *
 * A hidden note (docs/reference/locked-notes.md) opens covered (HiddenNoteCover.tsx) until Show,
 * for this open only; shown, it is the same editor with dictation off and a Hide in its header.
 */

interface NotesEditorPanelProps {
  notePath: string | null;
  /** Remount key of the editor (useNoteContent.remountKey): kept when the note is renamed in place. */
  remountKey?: string;
  content: string | null;
  updatedAt: string | null;
  saveStatus: 'saved' | 'saving' | 'error' | 'idle';
  onEditorUpdate: (editor: Editor) => void;
  onNavigate: FollowLink;
  /** Locate the current note in the sidebar tree (#1 button). */
  onLocate?: () => void;
  /** Reveal a breadcrumb folder segment in the sidebar tree (#4). */
  onBreadcrumbNavigate?: (folderPath: string) => void;
  /**
   * Set when an external/AI write (or a true 409 conflict) was DEFERRED while the
   * editor was dirty (§6.2 dirty-guard). Drives the non-destructive reload banner.
   */
  pendingExternal?: PendingExternalChange | null;
  onApplyExternal?: () => void;
  onDismissExternal?: () => void;
  isFavorite?: boolean;
  onToggleFavorite?: () => void;
  /** Read only (the phone's default for a note, until Edit). */
  readOnly?: boolean;
  /** The note is hidden from AI: it opens covered until Show, whatever the experiment says. */
  hidden?: boolean;
  /**
   * Hide, encrypt or unhide the note (NoteProtectMenu); absent where a note cannot be locked or
   * hidden. The Lock control shows only with the `locked_notes` experiment on.
   */
  onProtect?: (action: NoteProtectAction) => void;
  /** Keys last in the header's row (MarkdownEditorPanel headerEnd): the page's Open in new window. */
  headerEnd?: React.ReactNode;
}

export function NotesEditorPanel({
  notePath,
  remountKey,
  content,
  updatedAt,
  saveStatus,
  onEditorUpdate,
  onNavigate,
  onLocate,
  onBreadcrumbNavigate,
  pendingExternal,
  onApplyExternal,
  onDismissExternal,
  isFavorite,
  onToggleFavorite,
  readOnly = false,
  hidden = false,
  onProtect,
  headerEnd,
}: NotesEditorPanelProps) {
  const lockOn = useExperimental('locked_notes');
  const cover = useHiddenNoteShown(remountKey ?? notePath, hidden);
  if (!notePath) {
    return (
      <EmptyState
        size="pane"
        icon={ICON_NOTE}
        title="No note open"
        hint="Pick a note from the list, or create one."
      />
    );
  }
  if (hidden && !cover.shown) return <HiddenNoteCover notePath={notePath} onShow={cover.show} header={<HeaderEndRow>{headerEnd}</HeaderEndRow>} />;

  return (
    <MarkdownEditorPanel
      content={content}
      onEditorUpdate={onEditorUpdate}
      saveStatus={saveStatus}
      updatedAt={updatedAt}
      docId={notePath}
      remountKey={remountKey}
      emptyEditorAhead
      breadcrumbPath={notePath}
      onNavigate={onNavigate}
      onLocate={onLocate}
      onBreadcrumbNavigate={onBreadcrumbNavigate}
      autoFocus={!readOnly}
      readOnly={readOnly}
      placeholder="Start writing…"
      enableWikiLinks
      enableBlockTools
      onWikiLinkClick={onNavigate}
      attachmentNotePath={notePath}
      showWidthToggle
      showRawToggle
      showFormatToolbar
      showBookmark
      showLocate
      showBreadcrumb
      showBacklinks
      isFavorite={isFavorite}
      onToggleFavorite={onToggleFavorite}
      pendingExternal={pendingExternal}
      onApplyExternal={onApplyExternal}
      onDismissExternal={onDismissExternal}
      rawFlushIO={VAULT_RAW_IO}
      dictation={!hidden}
      headerActions={hidden || (onProtect && lockOn && !readOnly) ? (
        <>
          {hidden && <CoverButton onClick={cover.cover} testId="hidden-note-hide" />}
          {onProtect && lockOn && !readOnly && <NoteProtectMenu hidden={hidden} onAction={onProtect} />}
        </>
      ) : undefined}
      headerEnd={headerEnd}
      findPrimary
      loadingFallback={
        <UnavailableState size="pane" title="Couldn't load this note" />
      }
    />
  );
}

