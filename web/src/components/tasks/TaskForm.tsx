import { useRef, useState, type FormEvent } from 'react';
import type { Task, TaskPriority } from '@open-walnut/core';
import { BoxMic, type BoxMicHandle } from '../common/BoxMic';
import { useShowPriority } from '@/hooks/useShowPriority';
import { useSendAfterDictation, dictationWaitProps } from '@/hooks/useSendAfterDictation';
import { useDraftValue } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import { MicInput } from '@/components/common/BoxMic';
import { ICON_CLOSE } from '@/components/common/Icons';
import { useModalOverlay } from '@/hooks/useModalOverlay';

export interface TaskFormData {
  title: string;
  priority: TaskPriority;
  /** '' = Inbox (no project). */
  project: string;
  due_date: string;
  /** The words under the title, what and why: the task's description, saved with the create. */
  description: string;
}

interface TaskFormProps {
  initial?: Partial<Task>;
  projects: string[];
  /** A promise that rejects keeps the form's draft (the create did not land). */
  onSubmit: (data: TaskFormData) => void | Promise<unknown>;
  onCancel: () => void;
}

export function TaskForm({ initial, projects, onSubmit, onCancel }: TaskFormProps) {
  const showPriority = useShowPriority();
  // The whole form is one draft of this task (or of a new one): closing the dialog keeps
  // it, Save or Add drops it, and so does Cancel.
  const form = useDraftValue<TaskFormData>(draftKey('task-form', initial?.id ?? 'new'), {
    title: initial?.title ?? '', priority: initial?.priority ?? 'none', project: initial?.project ?? '',
    due_date: initial?.due_date ?? '', description: '',
  });
  const { title, priority, project, due_date: dueDate } = form.value;
  // A draft kept by an older build called these words `note`.
  const description = form.value.description ?? (form.value as { note?: string }).note ?? '';
  const field = <K extends keyof TaskFormData>(k: K) => (v: TaskFormData[K]) => form.setValue((f) => ({ ...f, [k]: v }));
  const setTitle = field('title');
  const setPriority = field('priority');
  const setProject = field('project');
  const setDueDate = field('due_date');
  const setDescription = field('description');
  const cancel = () => { form.clear(); onCancel(); };
  // A task with an id is being edited; one that only names its project is still a new task.
  const editing = Boolean(initial?.id);
  // Escape and the close key leave the dialog and keep the draft, as a press beside it does.
  useModalOverlay(onCancel);
  // Why the task was not added, said in the form: the notice corner is dimmed under a dialog.
  const [error, setError] = useState('');
  const titleBox = useRef<HTMLInputElement | null>(null);
  const titleMic = useRef<BoxMicHandle | null>(null);
  const descBox = useRef<HTMLTextAreaElement | null>(null);
  const descMic = useRef<BoxMicHandle | null>(null);
  // One create per press: a second press while the first is on its way adds nothing.
  const sending = useRef(false);
  const projectMic = useRef<BoxMicHandle | null>(null);

  const submitNow = () => {
    // The title's `required` is off while words are coming, so the browser's own prompt is asked here.
    if (!title.trim()) { titleBox.current?.reportValidity(); return; }
    if (sending.current) return;
    sending.current = true;
    titleMic.current?.clear();
    descMic.current?.clear();
    const sentKey = form.key;
    setError('');
    void Promise.resolve(onSubmit({
      title: title.trim(),
      priority,
      project: project.trim(),
      due_date: dueDate,
      description: description.trim(),
    })).then(() => form.clear(sentKey), (err: unknown) => {
      setError(err instanceof Error && err.message ? err.message : 'The task was not added. Try again.');
    }).finally(() => { sending.current = false; });
  };
  // Save while a mic records waits for the final words, then submits.
  const gate = useSendAfterDictation([titleMic, descMic, projectMic], submitNow);
  const wordsComing = gate.micBusy || gate.waiting;
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    gate.send();
  };

  return (
    // The family's dialog (overlay-family.css: wn-scrim, wn-dialog, wn-dialog-head). No phone layer:
    // a phone never shows the Tasks page (apps/TasksApp.tsx).
    <div className="app-modal-overlay wn-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <form className="app-modal task-form-modal wn-dialog" role="dialog" aria-modal="true" aria-label={editing ? 'Edit task' : 'Add task'} onSubmit={handleSubmit}>
        <div className="task-form-head wn-dialog-head" data-fit-header="">
          <div className="app-modal-title" data-fit-title="">{editing ? 'Edit task' : 'Add task'}</div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={onCancel} aria-label="Close">{ICON_CLOSE}</button>
        </div>

        <div className="form-group">
          <label htmlFor="task-title">Title</label>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              ref={titleBox}
              id="task-title"
              type="text"
              data-draft-key={form.key ?? undefined}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Task title"
              // Not required while dictated words are on their way, so Save can wait for them.
              required={!wordsComing}
              autoFocus
              style={{ flex: 1 }}
            />
            <BoxMic boxRef={titleBox} text={title} setText={setTitle} handleRef={titleMic} />
          </div>
        </div>

        <div className="form-row">
          {showPriority && (
            <div className="form-group">
              <label htmlFor="task-priority">Priority</label>
              <select id="task-priority" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                <option value="none">None (untriaged)</option>
                <option value="backlog">Backlog</option>
                <option value="important">Important</option>
                <option value="immediate">Immediate</option>
              </select>
            </div>
          )}

          <div className="form-group">
            <label htmlFor="task-due">Due Date</label>
            <input
              id="task-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>
        </div>

        <div className="form-group">
          <label htmlFor="task-project">Project</label>
          <MicInput
            id="task-project"
            type="text"
            data-draft-key={form.key ?? undefined}
            value={project}
            setText={setProject}
            micRef={projectMic}
            list="projects-list"
            placeholder="Leave empty for Inbox"
          />
          <datalist id="projects-list">
            {projects.map((p) => <option key={p} value={p} />)}
          </datalist>
        </div>

        {!editing && (
          <div className="form-group">
            <label htmlFor="task-description">Description</label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
              <textarea
                ref={descBox}
                id="task-description"
                data-draft-key={form.key ?? undefined}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional: what and why…"
                rows={3}
                style={{ flex: 1 }}
              />
              <BoxMic boxRef={descBox} text={description} setText={setDescription} handleRef={descMic} />
            </div>
          </div>
        )}

        {error && <div className="wn-form-error cron-form-error" role="alert">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn btn-ghost" onClick={cancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" {...dictationWaitProps(gate)}>{editing ? 'Save' : 'Add task'}</button>
        </div>
      </form>
    </div>
  );
}
