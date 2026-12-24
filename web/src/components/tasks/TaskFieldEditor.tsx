import { useCallback, useMemo } from 'react';
import { MarkdownEditorPanel } from '@/components/notes/MarkdownEditorPanel';
import { useFieldContent } from '@/hooks/useFieldContent';
import { computeContentHashClient } from '@/utils/content-hash';
import { useNavigate } from 'react-router-dom';

/**
 * TaskFieldEditor — a task's description or note edited with the SHARED rich
 * editor (MarkdownEditorPanel), the same one /notes uses. Always-on autosave
 * (no Edit/Save buttons) via useFieldContent; wikilink/#tag enabled (links into
 * the vault, though the task itself isn't reverse-indexed).
 *
 * A save names the version it was made from (useFieldContent), so it never goes over an
 * agent's newer text. The field is a flat markdown string (no frontmatter), so
 * raw-mode flush isn't offered here — just the rendered editor + width toggle.
 */
export function TaskFieldEditor({
  taskId,
  field,
  value,
  save,
  placeholder,
}: {
  taskId: string;
  field: 'description' | 'note';
  value: string;
  save: (taskId: string, body: string, expectedHash: string | undefined) => Promise<{ contentHash: string }>;
  placeholder?: string;
}) {
  const navigate = useNavigate();
  const doSave = useCallback((body: string, expectedHash?: string) => save(taskId, body, expectedHash), [save, taskId]);
  const contentHash = useMemo(() => computeContentHashClient(value), [value]);
  const { content, saveStatus, onEditorUpdate, pendingExternal, applyExternalChange } = useFieldContent(
    `${taskId}:${field}`,
    value,
    doSave,
    { contentHash },
  );

  return (
    <MarkdownEditorPanel
      content={content}
      onEditorUpdate={onEditorUpdate}
      saveStatus={saveStatus}
      docId={`${taskId}:${field}`}
      pendingExternal={pendingExternal}
      onApplyExternal={applyExternalChange}
      placeholder={placeholder}
      enableWikiLinks
      enableBlockTools
      showWidthToggle
      onWikiLinkClick={(path) => navigate(`/notes?path=${encodeURIComponent(path)}`)}
    />
  );
}
