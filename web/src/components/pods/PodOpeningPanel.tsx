/**
 * The column of a launch that waits in the start queue: for a Kubernetes pod of its own (docs/reference/kubernetes-pods.md),
 * or for the cloud companion's machine to say whether it started the task while this computer was away. It shows the
 * wait's own words from the task row, Start now (for a pod: on the task's usual machine) and Cancel, and turns into
 * the real session's column the moment the session starts, in the pod or elsewhere.
 * Keyed like a workspace launch's column (preparing-columns.ts), so it outlives a reload.
 */
import { useEffect, useRef, useState } from 'react';
import type { Task } from '@open-walnut/core';
import { useStoreTask } from '@/contexts/TasksContext';
import { cancelQueuedStart, fetchTask, startQueuedNow } from '@/api/tasks';
import { fetchSessionsForTask } from '@/api/sessions';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { log } from '@/utils/log';
import { NoticeClose } from '@/components/common/NoticeClose';
import { NoticeStatus } from '@/components/common/NoticeCard';
import { PendingHeader } from '@/components/sessions/PendingSessionPanel';
import { WorkspacePreparingPanel } from '@/components/workspaces/WorkspacePreparingPanel';
import { refusedStartWords } from '@/components/tasks/StartQueueLine';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { startQueueWords } from '@/utils/start-queue-words';
import { POD_CLUSTER_LABEL } from '@/utils/host-display-label';
import '@/styles/pods.css';

const POLL_MS = 3_000;
/** The start left the queue: its session's record is there within moments, or it did not start. */
const NO_SESSION_MS = 30_000;

interface Props {
  taskId: string;
  initialTask?: Task | null;
  message?: string;
  onClose: () => void;
  onSessionReady: (sessionId: string) => void;
}

/** The start queue's entry, when this column stands for it: a wait for a pod, or for a machine's answer. */
function columnEntry(task: Task | null | undefined) {
  const q = task?.start_queue;
  return q?.wait_for_pod || q?.wait_for_companion ? q : null;
}

/** The column of a start that waits: in the start queue, or for its isolated workspace. */
export function LaunchWaitPanel({ queued, launchError, ...props }: Props & { queued?: boolean; launchError?: string }) {
  const task = useStoreTask(props.taskId) ?? props.initialTask;
  const latched = useRef(!!queued);
  if (columnEntry(task)) latched.current = true;
  return latched.current && !launchError ? <PodOpeningPanel {...props} /> : <WorkspacePreparingPanel {...props} launchError={launchError} />;
}

function PodOpeningPanel({ taskId, initialTask, message, onClose, onSessionReady }: Props) {
  useServerPlatform();
  const storeTask = useStoreTask(taskId);
  const [ownTask, setOwnTask] = useState<Task | null>(initialTask ?? null);
  const task = storeTask ?? ownTask;
  const queued = columnEntry(task);
  // Which wait it was stays known once the entry is gone: the header goes on naming the pod's cluster, or no machine.
  const machine = useRef(false);
  if (queued) machine.current = !queued.wait_for_pod;
  const forMachine = machine.current;
  const [openedAt] = useState(() => Date.now());
  const done = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const promote = useLeanCallback((sessionId: string) => {
    if (done.current) return;
    done.current = true;
    log.info('pods', 'opening column promoted to its session', { taskId, sessionId });
    onSessionReady(sessionId);
  }, [taskId, onSessionReady]);

  // A missed event never strands the column: the task and its sessions are read while it waits.
  const queuedAt = useRef(0);
  if (queued) queuedAt.current = Date.parse(queued.at) || queuedAt.current;
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [fresh, sessions] = await Promise.all([
          storeTask ? null : fetchTask(taskId).catch((err: unknown) => {
            if ((err as { status?: number }).status === 404) { if (alive) closeRef.current(); return null; }
            throw err;
          }),
          fetchSessionsForTask(taskId),
        ]);
        if (!alive) return;
        if (fresh) setOwnTask(fresh as Task);
        const since = (queuedAt.current || openedAt) - 5_000;
        const started = sessions.find((s) => !s.archived && Date.parse(s.startedAt ?? '') >= since);
        if (started) promote(started.claudeSessionId);
      } catch { /* the next tick asks again */ }
    };
    const timer = setInterval(() => { void tick(); }, POLL_MS);
    void tick();
    return () => { alive = false; clearInterval(timer); };
  }, [taskId, storeTask, promote, openedAt]);

  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (queued || !task) { setSettled(false); return undefined; }
    const t = setTimeout(() => setSettled(true), NO_SESSION_MS);
    return () => clearTimeout(t);
  }, [!!queued, !!task]); // eslint-disable-line react-hooks/exhaustive-deps

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>, after?: () => void) => {
    setBusy(true);
    setError(null);
    try { await fn(); after?.(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };

  const refused = task && !queued ? refusedStartWords(task) : '';
  const failed = !!refused || (settled && !queued);
  const label = failed ? 'The session did not start' : queued ? forMachine ? 'Waiting for a machine…' : 'Opening a pod for this task…' : 'Starting the session…';
  const detail = failed ? refused.replace(/^Did not start:\s*/, '') || 'Start it from its task.' : queued ? forMachine ? startQueueWords(queued) : task?.pod?.message ?? queued.reason : undefined;
  const words = message ?? queued?.params.message;
  return (
    <div className="session-panel pending-session-panel pod-opening-panel" data-testid="pod-opening-panel" data-task-id={taskId} data-state={failed ? 'failed' : queued ? 'opening' : 'starting'}>
      <PendingHeader cwd={task?.title ?? ''} dirName={task?.title ?? 'New task'} hostTag={forMachine ? undefined : POD_CLUSTER_LABEL} onClose={onClose}
        status={<NoticeStatus tone={failed ? 'error' : 'live'} className="session-panel-badge">{failed ? 'Failed' : queued ? forMachine ? 'Waiting…' : 'Opening…' : 'Starting…'}</NoticeStatus>} />
      {words?.trim() && (
        <div className="pending-session-prompt">
          <div className="session-msg session-msg-user">
            <div className="session-msg-content pending-session-prompt-text">{words}</div>
          </div>
        </div>
      )}
      <div className="pending-session-body">
        {failed ? <div className="pending-session-error-icon">!</div>
          : <div className="pending-session-spinner-wrap"><span className="wn-spinner wn-spinner-lg" /></div>}{/* empty-state-ok: the panel's own words stand right below it */}
        <div className="pending-session-info">
          <span className="pending-session-label" data-testid="pod-opening-label">{label}</span>
          {detail && <span className="pod-opening-words" data-testid="pod-opening-detail">{detail}</span>}
          {queued && !failed && <span className="pod-opening-words">{forMachine ? '' : 'It takes a few minutes. '}You can close this; the task starts by itself.</span>}
          {error && <span className="pod-opening-words" role="alert">{error} <NoticeClose onClose={() => setError(null)} label="Hide this line" testId="pod-opening-error-close" /></span>}
        </div>
        {queued && !failed && (
          <div className="pending-session-actions">
            <button type="button" className="btn" disabled={busy} data-testid="pod-opening-start-now" title={forMachine ? 'Start it now, without waiting for the answer' : 'Start it now on the machine it would use without a pod'}
              onClick={() => { void act(() => startQueuedNow(taskId)); }}>{forMachine ? 'Start now' : 'Start now without a pod'}</button>
            <button type="button" className="btn btn-ghost" disabled={busy} data-testid="pod-opening-cancel" title="Give up this start: the task stays, not started"
              onClick={() => { void act(() => cancelQueuedStart(taskId), onClose); }}>Cancel</button>
          </div>
        )}
        {failed && (
          <div className="pending-session-actions">
            <button type="button" className="btn" onClick={onClose} data-testid="pod-opening-dismiss">Dismiss</button>
          </div>
        )}
      </div>
    </div>
  );
}
