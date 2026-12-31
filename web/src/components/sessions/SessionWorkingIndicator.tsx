import { WorkingIndicator, type WorkingIndicatorProps } from './StreamingBlockView';
import { useSessionStatus } from '@/hooks/useSessionStatus';
import { useBackgroundRunning } from '@/hooks/useBackgroundRunning';
import { useForegroundActive } from '@/stores/background-agents-store';
import { openBackgroundPanel } from '@/stores/background-panel-store';
import { backgroundAgentsOnly, backgroundRunningLabel } from './background-ledger';
import { memo, useMemo, type ReactNode } from 'react';
import { useTaskListSelect, useTaskStoreActions } from '@/contexts/TasksContext';
import { useOpenTask } from '@/hooks/useOpenTask';
import { DisclosureButton } from '@/components/controls';
import { keepPress } from '@/components/controls/press-keeps-target';
import { isBoolean, usePageViewOf } from '@/utils/view-memory';
import { ICON_CHEVRON_RIGHT } from '@/components/common/Icons';
import { TeamUnlinkButton, releaseTitle } from '@/components/tasks/TeamUnlinkButton';
import { log } from '@/utils/log';
import { WORKERS_VIEW_ID, workersWorkingLabel, workersWorkingOf, type WorkingWorker } from './workers-working';
import { LineRoom } from './LineRoom';
import '@/styles/subtask-pill.css';
import '@/styles/session-working.css';

/**
 * The live-turn line at the end of the chat, and where the session's background work
 * shows (since 2026-10-26, in place of a Background bar at the top of the session).
 * Three shapes:
 *
 *  - a turn running: its "<engine> is working…" line, with "· 1 subagent running ›"
 *    (or commands) before its clock and token count while anything else runs;
 *  - only subagents running (the turn itself is waiting on them): "2 subagents are
 *    working… ›";
 *  - the turn over, background work still going: one quiet "1 command still running
 *    in the background ›" line in the working line's place;
 *  - its task's workers (subtasks) at work: "3 subtasks are working…", folded until the user opens it
 *    (workers-working.ts), under whichever line shows, its own turn's included, so it never blinks
 *    out when the lead's turn starts. Open, it is a vertical list, one worker a row: until 2026-12-22
 *    workers were drawn as wrapping chips, which were hard to read with eleven of them.
 *    A row opens its worker and ends in the team's unlink icon, which releases it
 *    from this task (TeamUnlinkButton.tsx).
 *
 * The line's place stays when the line goes (LineRoom.tsx): a turn's end moves nothing on the page.
 *
 * Every one opens the Background tasks panel; the session's ⋮ menu opens it too, also
 * after everything finished.
 *
 * Drawn for what it says, never for each draw of the chat around it (`working` keeps its object while
 * it says the same: SessionChatHistory useKeepEqual).
 */
export const SessionWorkingIndicator = memo(function SessionWorkingIndicator({ sessionId, working, resuming, machineAway }: {
  sessionId: string;
  /** The live turn's working line; without it, only the after-turn background line. */
  working?: Omit<WorkingIndicatorProps, 'note'>;
  /** A sent message waits for its first words: its line, before the turn's. */
  resuming?: boolean;
  /** Its machine does not answer or is lost (the line over the composer says so): nothing here is known to work, so no line says that it does. */
  machineAway?: boolean;
}) {
  const status = useSessionStatus(sessionId);
  const foregroundActive = useForegroundActive(sessionId);
  const { tasks, running } = useBackgroundRunning(sessionId);
  const agents = backgroundAgentsOnly(tasks);
  const workers = useWorkersWorking(sessionId);
  const backgroundOnly = status?.process_status === 'running' && !status.archived
    && !status.pendingPermissionTool && foregroundActive === false && agents.length > 0;
  const label = backgroundRunningLabel(running);

  let line: ReactNode = null;
  if (machineAway) {
    line = null;
  } else if (backgroundOnly) {
    line = (
      <BackgroundLine
        words={agents.length === 1 ? '1 subagent is working…' : `${agents.length} subagents are working…`}
        title="Open running background agents"
        onOpen={() => openBackgroundPanel(sessionId, agents[0].taskId)}
      />
    );
  } else if (working) {
    // One element whether or not a note rides it: another type at this spot remounts the working
    // line and restarts its clock at 0s.
    line = (
      <WorkingIndicator {...working} note={label ? <button
        type="button"
        className="session-background-note"
        data-testid="session-background-note"
        onClick={() => openBackgroundPanel(sessionId)}
        title="Open background tasks"
      >
        <span className="session-background-note-sep" aria-hidden="true">·</span>
        {label} running<span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
      </button> : undefined} />
    );
  } else if (resuming) {
    // One line at a time: two would leave the place two lines high under the turn's one.
    line = (
      <div className="session-streaming-indicator">
        <span className="session-streaming-dot" />
        Waiting for response…
      </div>
    );
  } else if (label) {
    line = <BackgroundLine after words={`${label} still running in the background`} title="Open background tasks" onOpen={() => openBackgroundPanel(sessionId)} />;
  }
  // The workers stand under the line's place, so neither moves when the line comes or goes.
  return (
    <div className="session-working-row">
      <LineRoom>{line}</LineRoom>
      {workers.length > 0 && <WorkersWorkingRow sessionId={sessionId} workers={workers} />}
    </div>
  );
});

/** The task's workers at work, kept as one string in the list's select so it re-renders only on a change. */
function useWorkersWorking(sessionId: string): WorkingWorker[] {
  const key = useTaskListSelect(({ tasks }) => JSON.stringify(workersWorkingOf(tasks, sessionId)), [sessionId]) ?? '[]';
  return useMemo(() => JSON.parse(key) as WorkingWorker[], [key]);
}

/** A line of its own that opens the Background tasks panel: subagents at work, or (`after`) what the ended turn left running. */
function BackgroundLine({ words, title, after, onOpen }: { words: string; title: string; after?: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      className={`session-working-indicator session-background-working${after ? ' session-background-after' : ''}`}
      data-testid={after ? 'session-background-note' : undefined}
      title={title}
      onClick={onOpen}
    >
      <span className="session-working-label">{words}</span>
      <span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
    </button>
  );
}

function WorkersWorkingRow({ sessionId, workers }: { sessionId: string; workers: WorkingWorker[] }) {
  const openTask = useOpenTask();
  // The store's writes only: this line is drawn under a running turn, and reading the whole list
  // would draw it again on every task write (tests/web/tasks-context-readers-ratchet.test.ts).
  const actions = useTaskStoreActions();
  // The unlink icon beside a worker: it leaves this task's team and keeps running on its own (the
  // same store write as the Leader pill's list), and with the link gone it leaves this line.
  const release = (w: WorkingWorker) => {
    if (!actions) return;
    log.info('tasks', 'worker released', { workerTaskId: w.id, sessionId, from: 'workers-line' });
    actions.reparentTask(w.id, null);
  };
  // Folded until he opens it, at every count; his open or close is kept for this session (usePageViewOf).
  const [picked, setPicked] = usePageViewOf<boolean | null>('session', WORKERS_VIEW_ID, sessionId, null, (v): v is boolean | null => v === null || isBoolean(v));
  const open = picked ?? false;
  const label = workersWorkingLabel(workers.length);
  // The rows are the Leader pill's list rows (subtask-pill.css), so a team reads the same in both.
  return (
    <div className="session-working-row session-workers" data-testid="session-workers-working" data-open={open ? 'true' : 'false'}>
      <DisclosureButton expanded={open} inline data-testid="session-workers-toggle" title={open ? 'Hide the subtasks' : 'Show each subtask'} onClick={() => setPicked(!open)}>
        <span className="session-working-label">{label}</span>
      </DisclosureButton>
      {open && (
        <ul className="session-workers-list" aria-label="Subtasks at work">
          {workers.map((w) => (
            <li key={w.id} className="leader-sub-item" data-testid="session-worker-item" data-task-id={w.id}>
              <button
                type="button"
                className="leader-sub-row"
                data-testid="session-worker-open"
                title={`Open ${w.name}`}
                // The chat above grows while he presses: the press keeps its row (press-keeps-target.ts).
                onPointerDown={(e) => keepPress(e.currentTarget, e)}
                onClick={() => openTask(w.id)}
              >
                <span className="leader-sub-title wn-title">{w.name}</span>
                <span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
              </button>
              {actions && <TeamUnlinkButton testId="session-worker-unlink" taskId={w.id} title={releaseTitle(w.name)} label={`Release ${w.name} from this task's team`} onRelease={() => release(w)} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
