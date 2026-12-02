import type { KeyboardEvent } from 'react';

/**
 * A list of a team is portalled to <body>, but React still hands its key presses up to the row
 * the pill sits in, and a task row opens its task on Enter (a pinned card also cancels the key,
 * so Enter never reached the button under it). A key pressed in the list stays in the list.
 * Escape goes on: it closes the list (the overlay layer hears it at the window).
 */
export function keepKeysInList(e: KeyboardEvent): void {
  if (e.key !== 'Escape') e.stopPropagation();
}

/**
 * The key that takes over the focus when this one is pressed by the keyboard: the next unlink key
 * of the same list, else the one before. The pressed row goes with the release, and without this
 * the focus would fall to the page (in a details popup, the next Tab started from its top).
 */
function nextKeyOf(key: HTMLElement): HTMLElement | null {
  const list = key.closest('[role="dialog"], [role="list"], ul, .wn-chips, .tdp-section') ?? key.parentElement?.parentElement;
  const keys = list ? [...list.querySelectorAll<HTMLElement>('.team-unlink')] : [];
  const at = keys.indexOf(key);
  return at < 0 ? null : keys[at + 1] ?? keys[at - 1] ?? null;
}

/** A broken chain link: a team row's "release from this team" control. */
const ICON_UNLINK = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6.5 9.5 5 11a2.1 2.1 0 0 1-3-3l1.5-1.5" />
    <path d="M9.5 6.5 11 5a2.1 2.1 0 0 1 3 3l-1.5 1.5" />
    <path d="M5.5 1.5v2M1.5 5.5h2M10.5 14.5v-2M14.5 10.5h-2" />
  </svg>
);

/** What a key that releases a worker from its team says under the pointer. */
export const releaseTitle = (worker: string): string => `Release "${worker}" from this team. It keeps running on its own.`;
/** What a key that takes this task out of its leader's team says under the pointer. */
export const leaveTitle = (leader: string): string => `Leave "${leader}". This task keeps running on its own.`;

/**
 * The unlink icon at the end of a team's row, wherever a task is drawn with its leader or its
 * workers: the Leader pill's list (LeaderPill.tsx), the Worker pill's list (SubtaskPill.tsx), the
 * workers line under a session's chat (SessionWorkingIndicator.tsx), the Parent and Subtasks rows
 * of a task's details (TaskDetailPane.tsx) and a board card's open subtasks (KanbanDetailTask.tsx).
 * One press releases the worker from the team; it keeps running on its own (the store's
 * `reparentTask(id, null)`, the same write as the kebab's "Leave leader").
 *
 * The family's small icon key (`.btn.btn-icon.btn-sm.btn-danger`): the quiet tool's grey at rest,
 * red under the pointer. Shown at rest, never only under the pointer (2026-12-01, the user, on a
 * worker's Team list that had none: "it shodl show clealrly unlink icon in current task also in
 * leader of the workder so that I can unlink"). tests/web/team-list-unlink-guard.test.ts holds
 * every source that reads a team to it.
 */
export function TeamUnlinkButton({ testId, taskId, title, label, onRelease }: {
  testId: string;
  /** The task whose row this icon ends. */
  taskId: string;
  /** The hover text: who leaves which team, and that it keeps running. */
  title: string;
  label: string;
  onRelease: () => void;
}) {
  return (
    <button
      type="button"
      className="btn btn-icon btn-sm btn-danger team-unlink"
      data-testid={testId}
      data-task-id={taskId}
      title={title}
      aria-label={label}
      onClick={(e) => {
        // Only a key that holds the focus hands it on (a pointer press in WebKit never took it).
        const next = document.activeElement === e.currentTarget ? nextKeyOf(e.currentTarget) : null;
        onRelease();
        next?.focus({ preventScroll: true });
      }}
    >
      {ICON_UNLINK}
    </button>
  );
}
