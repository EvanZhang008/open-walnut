/**
 * A thread's task chips: each task its live status dot and title, one click opens it. The card's
 * own chips and a Known card's "Waiting on" line (ThreadKnown.tsx) draw the same chip.
 */
import { memo, useMemo, useRef, useState, type RefObject } from 'react';
import type { Task } from '@open-walnut/core';
import { userStateOf } from '@open-walnut/org-tree';
import { shownState } from '@open-walnut/user-status';
import type { OrgThread } from '@/api/org-threads';
import { ICON_PLUS } from '@/components/common/Icons';
import { MenuCaret } from '@/components/controls';
import { TaskPickFlyout } from '@/components/tasks/AdoptWorkerFlyout';
import { attachPicks } from '@/components/tasks/adopt-candidates';
import { useStoreTask } from '@/contexts/TasksContext';
import { useOpenTask } from '@/hooks/useOpenTask';
import type { OverlayCloseReason } from '@/hooks/useOverlayLayer';
import { useLabelReader, useTaskLabel } from '@/hooks/useEntityLabels';
import { renderMarkdownWithRefs } from '@/utils/markdown';
import { log } from '@/utils/log';
import { STAY_LIVE } from '@/utils/stay-live';
import type { OrgThreadsState } from './org-threads-state';
import { CardWriteFailure, failureWords, type WriteFailure } from './thread-write-failure';

/** A task's live status dot, the colours of the Task view's tabs (OrgTaskRail TAB_DOT). */
const TASK_DOT: Record<string, string> = {
  needs: 'var(--error, #FF3B30)', working: 'var(--success, #34C759)', waiting: 'var(--fg-muted, #86868B)', done: 'var(--accent, #0A84FF)',
};

/** One task: its dot (when the task is loaded) and its title, or the `fallback` title, else the one looked up for it: never its id. */
export function TaskChip({ id, task: given, fallback }: { id: string; task: Task | undefined; fallback?: string }) {
  const openTask = useOpenTask();
  // Read from the store where none is handed in: a card's row draws again for the tasks it names alone.
  const stored = useStoreTask(given ? null : id);
  const task = given ?? stored ?? undefined;
  // A task with only something to read wears Needs you, where it is drawn (shownState).
  const state = task ? shownState(userStateOf(task)) : null;
  const label = useTaskLabel(task || fallback ? null : id);
  const title = task?.title ?? fallback ?? label?.title ?? 'A task';
  return (
    // Its name wraps whole (.wn-title), so it needs no hover text; the icon keeps its line (.wn-fixed).
    <button type="button" className="org-thread-task" data-testid="org-thread-task" data-task-id={id} {...STAY_LIVE} onClick={() => openTask(id)}>
      {state && <i className={state === 'working' ? 'wn-fixed task-working-pulse' : 'wn-fixed'} style={{ background: TASK_DOT[state] }} />}
      <span className="wn-title">{title}</span>
    </button>
  );
}

/** No chip of its own: the card names its tasks elsewhere (a Known card's "Waiting on" line). */
export const NO_CHIPS: readonly string[] = [];

/**
 * The tasks `words` name as pills (the renderer resolves them from the task labels, so it is read again when
 * one arrives): a card that draws those words gives them no second chip, on every surface that draws it.
 */
export function useTasksNamed(words: string | null | undefined): ReadonlySet<string> {
  const labels = useLabelReader();
  return useMemo(() => new Set(words ? [...labels.read(() => renderMarkdownWithRefs(words)).matchAll(/data-task-id="([^"]+)"/g)].map((m) => m[1]!) : []), [words, labels]);
}

/**
 * The row on every full card of a thread (the Threads list's, a task below's, the chat's): "+ Task", then
 * the tasks attached to it. `ids`: only these, when the card names the others elsewhere; else `words`, the
 * card's words as drawn: a task they name is not said again. `node`: whose list
 * it is drawn in, never offered on its own thread.
 */
export const TaskChips = memo(function TaskChips({ t, state, node, ids, words }: ChipsProps) {
  const named = useTasksNamed(ids ? null : words);
  const shown = ids ?? (t.tasks ?? []).filter((id) => id !== t.owner?.task_id && !named.has(id));
  return (
    <div className="org-thread-tasks" data-testid="org-thread-tasks" {...(shown.length ? {} : { 'data-none': '' })}>
      <AttachTask t={t} state={state} node={node} />
      {shown.map((id) => <TaskChip key={id} id={id} task={undefined} />)}
    </div>
  );
}, sameChips);

interface ChipsProps { t: OrgThread; state: Pick<OrgThreadsState, 'update'>; node?: string | undefined; ids?: readonly string[]; words?: string }

/** All the row reads of its props: a card drawn again for its words or its status draws none of it (each chip reads its own task). */
function sameChips(a: ChipsProps, b: ChipsProps): boolean {
  const list = (x: readonly string[] | undefined, y: readonly string[] | undefined) => x === y || (x?.length ?? 0) === (y?.length ?? 0) && (x ?? []).every((id, i) => id === y![i]);
  return a.t.id === b.t.id && a.t.owner?.task_id === b.t.owner?.task_id && list(a.t.tasks, b.t.tasks) && list(a.ids, b.ids) && a.words === b.words && a.node === b.node && a.state.update === b.state.update;
}

/**
 * "+ Task": the task picker over the card; a press attaches the task to the thread, a second one drops it.
 * It only links them: nothing starts, nobody is told, the thread stays where it is. First in the row, so
 * the open picker keeps its place as chips come and go; live on a greyed card, as the chips are.
 */
function AttachTask({ t, state, node }: { t: OrgThread; state: Pick<OrgThreadsState, 'update'>; node: string | undefined }) {
  const [open, setOpen] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null);
  return (<>
    <button ref={keyRef} type="button" className="btn btn-sm btn-ghost btn-dense btn-tight org-thread-attach" data-testid="org-thread-attach" {...STAY_LIVE}
      aria-haspopup="dialog" aria-expanded={open} title="Attach a task to this thread, or drop one" onClick={() => setOpen(!open)}>{ICON_PLUS}Task <MenuCaret /></button>
    {open && <AttachPicker t={t} state={state} node={node} anchorRef={keyRef} onClose={(why) => { setOpen(false); if (why === 'escape') keyRef.current?.focus({ preventScroll: true }); }} />}
  </>);
}

function AttachPicker({ t, state, node, anchorRef, onClose }: { t: OrgThread; state: Pick<OrgThreadsState, 'update'>; node: string | undefined; anchorRef: RefObject<HTMLButtonElement | null>; onClose: (why?: OverlayCloseReason) => void }) {
  const picked = useMemo(() => new Set(t.tasks ?? []), [t.tasks]);
  // Listed first as they were when it opened: a row never moves under his pointer at a press.
  const [first] = useState(picked);
  const [failed, setFailed] = useState<WriteFailure | null>(null);
  // One write at a time: each is made from the list the one before it left.
  const writing = useRef(false);
  const owner = t.owner?.task_id ?? node;
  const candidates = useMemo(() => attachPicks(owner, first), [owner, first]);
  const press = async (task: Task) => {
    if (writing.current) return;
    writing.current = true;
    setFailed(null);
    const drop = picked.has(task.id);
    log.info('org-threads', drop ? 'task dropped from a thread' : 'task attached to a thread', { threadId: t.id, attachedTaskId: task.id });
    await state.update(t.id, { ...(drop ? { tasks: [...picked].filter((id) => id !== task.id) } : { add_tasks: [task.id] }) }, undefined, {
      quiet: true, ...(t.owner ? { owner: t.owner.task_id } : {}),
      saved: (now) => { if (!drop && now && !now.tasks?.includes(task.id)) setFailed({ how: 'other', why: 'This thread holds as many tasks as it can. Drop one first.' }); },
      failed: (err) => setFailed({ how: 'other', why: failureWords(err) }),
    });
    writing.current = false;
  };
  return (
    <TaskPickFlyout open anchorRef={anchorRef} align="start" onClose={onClose} testId="attach-task"
      label="Tasks of this thread" title="Attach a task, or press an attached one to drop it" none="No open task to attach"
      candidates={candidates} picked={picked} error={failed && <CardWriteFailure failure={failed} />} onType={() => setFailed(null)}
      rowHint={(x) => (picked.has(x.id) ? 'Drop it from this thread' : 'Attach it to this thread')} onPick={(x) => void press(x)} />
  );
}
