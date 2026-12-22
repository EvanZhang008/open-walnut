import { useRef, useState } from 'react';
import { dictationWaitProps, useSendAfterDictation, type SendAfterDictation } from '@/hooks/useSendAfterDictation';
import { DatePicker, formatDateTimeDisplay } from '@/components/common/DatePicker';
import { PinTierPicker } from '@/components/common/PinTierPicker';
import { useShowPriority } from '@/hooks/useShowPriority';
import { SyncChoiceField } from './SyncChoice';
import { MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { projectGroupKey } from '@/utils/project-display';
import { MenuCaret } from '@/components/controls';
import {
  PRIORITY_CYCLE,
  PRIORITY_OPTIONS,
  nextValue,
} from '@/components/sessions/task-meta-constants';

export type ConfirmField = 'title' | 'due' | 'start' | 'end' | 'pin' | 'priority' | 'project';

export interface ConfirmDraft {
  title: string;
  due?: string;
  start?: string;
  /** End of the working block (start→end). Independent of the due deadline. */
  end?: string;
  /** Built-in tier name or a custom tier id (`ct_*`). */
  pin?: string;
  priority?: 'immediate' | 'important' | 'backlog';
  /** Target project. Empty/undefined = Inbox. */
  project?: string;
  /** The AI invented this project name — it doesn't exist yet. Drives the "new" badge. */
  projectIsNew?: boolean;
  /** In a project that syncs to an outside service: true keeps the task local (the Sync field). */
  local?: boolean;
  aiFields: Set<ConfirmField>;
}

interface Props {
  draft: ConfirmDraft;
  /** The sentence in the NL input above — drives the "was:" line under an AI-rewritten title. */
  rawText: string;
  /**
   * Flat list of existing project names (Project is the single grouping layer).
   * MUST come from the project REGISTRY (`useProjectRegistry`), not from the
   * loaded task list: an existing-but-empty project mentions no task, so a
   * task-derived list makes it look new and the "new" badge below lies.
   */
  projectOptions: string[];
  submitting: boolean;
  onChange: (patch: Partial<ConfirmDraft>) => void;
  onCreate: () => void;
  /** The owner's send-after-dictation gate: Create stays pressable while dictated words are coming, and shows the wait. */
  dictation?: Pick<SendAfterDictation, 'waiting' | 'micBusy'>;
  /** The draft the owner keeps this form in (its fields carry it). */
  draftKey?: string;
}

function AiBadge({ visible }: { visible: boolean }) {
  return visible ? <span className="qtc-confirm-ai" aria-label="AI suggested">✦</span> : null;
}

/**
 * The always-visible task form. Nothing here waits on the AI: every field is
 * directly editable from the moment the composer opens, and the background
 * parse back-fills fields (✦-badged) only where the user hasn't typed.
 */
export function QuickTaskConfirm({
  draft,
  rawText,
  projectOptions,
  submitting,
  onChange,
  onCreate,
  dictation,
  draftKey,
}: Props) {
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [startPickerOpen, setStartPickerOpen] = useState(false);
  const [endPickerOpen, setEndPickerOpen] = useState(false);
  const showPriority = useShowPriority();
  const titleMic = useRef<BoxMicHandle | null>(null);
  const projectMic = useRef<BoxMicHandle | null>(null);
  // These fields feed the owner's sentence gate only after their own final words land.
  const fieldsGate = useSendAfterDictation([titleMic, projectMic], onCreate, draftKey);
  const createBusy = fieldsGate.micBusy || dictation?.micBusy;
  const createWaiting = fieldsGate.waiting || dictation?.waiting;

  const priorityOption = PRIORITY_OPTIONS.find((option) => option.value === draft.priority);
  const priorityLabel = priorityOption ? `${priorityOption.icon} ${priorityOption.label}` : 'No priority'; // empty-state-ok: button label
  // Badge a project the AI invented, but only while it's still absent from the
  // known list — the moment the user picks an existing name it isn't new anymore.
  const showNewProjectBadge = !!draft.projectIsNew
    && !!projectGroupKey(draft.project).trim()
    && !projectOptions.some((p) => p.toLowerCase() === draft.project!.trim().toLowerCase());

  return (
    <div
      className="qtc-confirm-panel"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (datePickerOpen || startPickerOpen || endPickerOpen)) {
          event.preventDefault();
          event.stopPropagation();
          setDatePickerOpen(false);
          setStartPickerOpen(false);
          setEndPickerOpen(false);
        }
      }}
    >
      <label className="qtc-confirm-field qtc-confirm-title-field">
        <span className="qtc-confirm-label">Title <AiBadge visible={draft.aiFields.has('title')} /></span>
        <MicInput
          className="qtc-confirm-input qtc-confirm-title"
          data-draft-key={draftKey}
          value={draft.title}
          maxLength={500}
          disabled={submitting}
          placeholder="Task title"
          setText={(text) => onChange({ title: text })}
          micRef={titleMic}
          target={draftKey}
          onEnter={fieldsGate.send}
        />
        {draft.aiFields.has('title') && !!rawText.trim() && (
          <span className="qtc-confirm-was">was: &quot;{rawText}&quot;</span>
        )}
      </label>

      <div className="qtc-confirm-field">
        <span className="qtc-confirm-label">Details</span>
        <div className="qtc-chips qtc-confirm-chips">
          {/* Calendar semantics: Start is the primary date and leads; the
              due/end date is usually empty, so its empty state is a low-key
              "+ Due" ghost rather than a full chip. */}
          <button
            type="button"
            className="btn btn-sm qtc-field"
            disabled={submitting}
            aria-haspopup="dialog"
            aria-expanded={startPickerOpen}
            onClick={() => { setDatePickerOpen(false); setEndPickerOpen(false); setStartPickerOpen((open) => !open); }}
          >
            {draft.start ? `Start ${formatDateTimeDisplay(draft.start)}` : 'No start'}{/* empty-state-ok: button label */} <AiBadge visible={draft.aiFields.has('start')} />
            <MenuCaret />
          </button>
          <button
            type="button"
            className={`btn btn-sm qtc-field${!draft.end ? ' btn-ghost' : ''}`}
            disabled={submitting}
            aria-haspopup="dialog"
            aria-expanded={endPickerOpen}
            onClick={() => { setDatePickerOpen(false); setStartPickerOpen(false); setEndPickerOpen((open) => !open); }}
          >
            {draft.end ? `End ${formatDateTimeDisplay(draft.end)}` : '+ End'} <AiBadge visible={draft.aiFields.has('end')} />
            <MenuCaret />
          </button>
          <button
            type="button"
            className={`btn btn-sm qtc-field${!draft.due ? ' btn-ghost' : ''}`}
            disabled={submitting}
            aria-haspopup="dialog"
            aria-expanded={datePickerOpen}
            onClick={() => { setStartPickerOpen(false); setEndPickerOpen(false); setDatePickerOpen((open) => !open); }}
          >
            {draft.due ? `Due ${formatDateTimeDisplay(draft.due)}` : '+ Due'} <AiBadge visible={draft.aiFields.has('due')} />
            <MenuCaret />
          </button>
          {showPriority && (
            <button
              type="button"
              className="btn btn-sm qtc-field"
              disabled={submitting}
              onClick={() => onChange({ priority: nextValue(PRIORITY_CYCLE, draft.priority) as ConfirmDraft['priority'] })}
            >
              {priorityLabel} <AiBadge visible={draft.aiFields.has('priority')} />
            </button>
          )}
        </div>
        {datePickerOpen && (
          <div className="qtc-date-picker">
            <DatePicker inline date={draft.due} onChange={(due) => onChange({ due: due ?? undefined })} />
          </div>
        )}
        {startPickerOpen && (
          <div className="qtc-date-picker">
            <DatePicker inline date={draft.start} onChange={(start) => onChange({ start: start ?? undefined })} />
          </div>
        )}
        {endPickerOpen && (
          <div className="qtc-date-picker">
            <DatePicker inline date={draft.end} onChange={(end) => onChange({ end: end ?? undefined })} />
          </div>
        )}
      </div>

      {/* Pinned area — its OWN labelled field, not a chip in Details. Which tier
          a task lands in decides whether the user ever sees it again, so it gets
          the same always-visible three-button row as the session launcher
          instead of a chip you had to click up to three times to read. */}
      <div className="qtc-confirm-field">
        <span className="qtc-confirm-label">
          Pinned <AiBadge visible={draft.aiFields.has('pin')} />
        </span>
        <PinTierPicker
          value={draft.pin}
          disabled={submitting}
          onChange={(pin) => onChange({ pin })}
        />
      </div>

      <div className="qtc-confirm-grid">
        <label className="qtc-confirm-field">
          <span className="qtc-confirm-label">
            Project <AiBadge visible={draft.aiFields.has('project')} />
            {showNewProjectBadge && <span className="badge qtc-confirm-new" title="This project doesn't exist yet — it will be created">new</span>}
          </span>
          <MicInput
            className="qtc-confirm-input qtc-confirm-project"
            data-draft-key={draftKey}
            value={draft.project ?? ''}
            list="qtc-project-options"
            disabled={submitting}
            placeholder="Inbox"
            setText={(text) => onChange({ project: text })}
            micRef={projectMic}
            target={draftKey}
            onEnter={fieldsGate.send}
          />
          <datalist id="qtc-project-options">
            {projectOptions.map((project) => <option key={project} value={project} />)}
          </datalist>
        </label>
      </div>

      <SyncChoiceField
        project={draft.project}
        local={!!draft.local}
        disabled={submitting}
        onChange={(local) => onChange({ local })}
      />

      <div className="qtc-confirm-footer">
        <button type="button" className="btn btn-primary btn-sm qtc-confirm-primary" aria-busy={submitting ? true : undefined} disabled={submitting || (!draft.title.trim() && !createBusy && !createWaiting)} onClick={fieldsGate.waiting ? fieldsGate.cancel : dictation?.waiting ? onCreate : fieldsGate.send}
          {...dictationWaitProps({ waiting: !!createWaiting })}>
          {submitting ? 'Creating…' : 'Create'}
        </button>
        <span className="qtc-confirm-key-hint wn-keyboard-only">Enter to create · Esc to close</span>
      </div>
    </div>
  );
}
