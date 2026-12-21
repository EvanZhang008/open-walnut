/**
 * Edit a card's summary or its waiting on, in the card (spec 6.1, G31). The
 * summary is a textarea with an `n/300` count, the waiting on one line of at
 * most 80 (`A CR, a team, a person`). Enter saves, Shift+Enter is a new line,
 * Escape cancels, leaving the field saves. While it saves the field is read
 * only; a failure puts the old text back and says `Couldn't save: <reason>`.
 * The draft lives here, never in the payload, so a reload cannot wipe it; the
 * save names the `*_at` seen when the editor opened, and if someone wrote the
 * field since, it asks: `The leader changed this while you were editing.`
 * with Keep mine (write again without the check) or Use theirs (drop the draft).
 * An empty summary clears the card's own, so the task's summary shows again.
 */
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { useTasksContextSafe } from '@/contexts/TasksContext';
import { log } from '@/utils/log';
import { BoxMic, type BoxMicHandle } from '@/components/common/BoxMic';
import { useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { MAX_SUMMARY, MAX_WAITING_ON } from '../../../../../src/core/boards/board-lanes';
import type { KanbanCardEditorProps, SetCardResult } from './kanban-contract';
import { cutTitle } from './kanban-changes-model';

/** `The leader`, a writer task's title, or `Someone` (another window of the user). */
export function conflictWriter(by: string, ownerId: string | undefined, titleOf: (id: string) => string): string {
  if (!by.startsWith('task:')) return 'Someone';
  const id = by.slice(5);
  if (ownerId && id === ownerId) return 'The leader';
  return cutTitle(titleOf(id) || 'Another task');
}

export function KanbanCardEditor({ field, card, openedAt, api, onClose }: KanbanCardEditorProps) {
  const isSummary = field === 'summary';
  // The card's own summary edits as written (its links kept); a worker's summary seeds as plain text, as before.
  const original = isSummary
    ? (card.summary?.source === 'card' ? card.summary.text : card.summary?.plain ?? card.summary?.text) ?? ''
    : card.waiting?.text ?? '';
  const max = isSummary ? MAX_SUMMARY : MAX_WAITING_ON;
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState<{ current: string; by: string } | null>(null);
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const done = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const mic = useRef<BoxMicHandle | null>(null);
  const store = useTasksContextSafe();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const write = async (checkSince: boolean) => {
    const value = draft.trim();
    if (value === original.trim() && checkSince) { done.current = true; onClose(); return; }
    setSaving(true);
    setError('');
    const res: SetCardResult = await api.setCard(card.taskId, { [field]: value }, checkSince ? openedAt ?? '' : undefined);
    setSaving(false);
    if (res.ok) {
      done.current = true;
      log.info('board', 'kanban card field saved', { cardTaskId: card.taskId, field, length: value.length });
      onClose();
      return;
    }
    if ('conflict' in res) {
      setConflict({ current: res.conflict.current, by: res.conflict.by });
      return;
    }
    log.warn('board', 'kanban card field save failed', { cardTaskId: card.taskId, field, error: res.error });
    setDraft(original);
    mic.current?.clear();
    setError(res.error || 'the server did not answer');
  };

  const saveNow = () => { if (!saving && !conflict && !done.current) void write(true); };
  // Enter and leaving the editor wait for a live dictation's words, then save.
  const gate = useSendAfterDictation([mic], saveNow);
  // A blur while a save already waits must not cancel it.
  const save = () => { if (!gate.waiting) gate.send(); };
  const cancel = () => { done.current = true; onClose(); };
  const useTheirs = () => { done.current = true; onClose(); };

  const titleOf = (id: string) => store?.tasks.find((t) => t.id === id)?.title ?? '';
  const ownerId = store?.tasks.find((t) => t.id === card.taskId)?.parent_task_id;
  const common = {
    value: draft,
    readOnly: saving,
    maxLength: max,
    'aria-label': isSummary ? 'Card summary' : 'Waiting on',
    'aria-invalid': error ? true : undefined,
    onChange: (e: { target: { value: string } }) => { setDraft(e.target.value); if (error) setError(''); },
    onKeyDown: (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
      if (e.key === 'Enter' && !(isSummary && e.shiftKey)) { e.preventDefault(); save(); }
    },
    onClick: (e: MouseEvent) => e.stopPropagation(),
    onPointerDown: (e: PointerEvent) => e.stopPropagation(),
  };
  return (
    // Leaving the editor saves; a move to its own mic menu is not leaving it.
    <div ref={rootRef} className="kanban-editor" onBlur={(e: FocusEvent) => {
      if (!rootRef.current?.contains(e.relatedTarget as Node | null) && !conflict) save();
    }} data-testid={`kanban-card-${isSummary ? 'summary' : 'waiting'}-editor`} data-saving={saving || undefined}>
      {isSummary ? (
        <textarea ref={ref} className="kanban-editor-input is-summary" data-testid="kanban-card-summary-input" data-no-draft="autosave" rows={4} {...common} />
      ) : (
        <input ref={ref} className="kanban-editor-input" data-testid="kanban-card-waiting-input" data-no-draft="autosave" placeholder="A CR, a team, a person" {...common} />
      )}
      <div
        className="kanban-editor-foot"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        // WebKit focuses no button on a click, so a press on the mic's retry or menu
        // would blur the box with nowhere to go and save-and-close the editor.
        onMouseDown={(e) => {
          const t = e.target as HTMLElement;
          if (t.closest('.box-mic') && !t.closest('input, textarea')) e.preventDefault();
        }}
      >
        {saving && <span className="wn-spinner kanban-spinner" data-testid="kanban-editor-saving" aria-label="Saving" />}
        {isSummary && <span className="kanban-editor-count" data-testid="kanban-card-summary-count">{draft.length}/{max}</span>}
        {isSummary && (
          <BoxMic boxRef={ref} text={draft} handleRef={mic} disabled={saving}
            setText={(v) => { setDraft(v.slice(0, max)); if (error) setError(''); }} />
        )}
      </div>
      {error && <div className="kanban-editor-error" data-testid="kanban-editor-error" role="alert">Couldn't save: {error}</div>}
      {conflict && (
        <div className="kanban-editor-conflict" data-testid="kanban-editor-conflict" role="alert">
          <span>{conflictWriter(conflict.by, ownerId, titleOf)} changed this while you were editing.</span>{' '}
          <button type="button" className="btn btn-link btn-sm kanban-text-btn" data-testid="kanban-editor-keep-mine"
            onMouseDown={(e) => e.preventDefault()} onClick={() => { setConflict(null); void write(false); }}>Keep mine</button>{' '}
          <button type="button" className="btn btn-link btn-sm kanban-text-btn" data-testid="kanban-editor-use-theirs"
            onMouseDown={(e) => e.preventDefault()} onClick={useTheirs}>Use theirs</button>
        </div>
      )}
    </div>
  );
}
