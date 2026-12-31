import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useEvent } from './useWebSocket';
import { fetchWorkflowProgress, WORKFLOW_NOT_KNOWN_YET, type WorkflowProgressSnapshot } from '@/api/sessions';
import { log } from '@/utils/log';
import { runWhenVisible } from '@/utils/page-visibility';
import { keptJson } from '@/utils/same-json';
import { useResetOnChange } from './useResetOnChange';

/** One background task / dynamic-workflow subagent. Mirrors the backend
 *  SessionBackgroundTasksPayload.tasks[] shape (web defines its own copy — no
 *  backend type import, same convention as StreamingBlock). */
export interface BackgroundTask {
  taskId: string;
  description?: string;
  subagentType?: string;
  /** CLI task kind (local_agent | local_shell | in_process_teammate | …) —
   *  lets the panel split background AGENTS from plain background TASKS.
   *  Absent on tasks recovered from disk (recovery only keeps id→status). */
  taskType?: string;
  status: string; // running | completed | failed | stopped | paused
  tokens?: number;
  lastTool?: string;
  summary?: string;
  workflowName?: string;
  /** The Agent tool call that spawned this task — ties a ledger row to a chat tool block. */
  toolUseId?: string;
  /** Tool calls made so far (task_progress.usage.tool_uses). */
  toolUses?: number;
  /** CLI-reported wall time (task_progress.usage.duration_ms). */
  durationMs?: number;
  /** Server clock at the first task_started — the row ticks its elapsed off this. */
  startedAt?: number;
  /** Server clock at the first terminal status. */
  endedAt?: number;
  /** CLI detached this task from the turn (is_backgrounded). */
  isBackgrounded?: boolean;
  ownedBySubagent?: boolean;
  endedPerLevel?: boolean;
  /** Nesting level (1 = spawned by the main agent). */
  spawnDepth?: number;
  /** A light subagent's prompt (taskType walnut_subagent). */
  prompt?: string;
  /** A Walnut subagent's own (hidden) session: its conversation, which the panel shows and the user can write in (taskType walnut_subagent). */
  walnutSessionId?: string;
  /** The host a Walnut subagent runs on, when it is not the parent's. */
  host?: string;
  /** A Walnut subagent's engine (claude, codex, ...). */
  engine?: string;
  /** A Walnut subagent that was closed: its session is gone, only its last answer is kept. */
  closed?: boolean;
}

/** A phase in a dynamic workflow (mirrors backend WorkflowPhaseInfo). */
export interface WorkflowPhase {
  index: number;
  title: string;
}

/** One subagent inside a dynamic workflow (mirrors backend WorkflowAgentInfo).
 *  Accumulated server-side by agentId across task_progress snapshots. */
export interface WorkflowAgent {
  agentId: string;
  index: number;
  label?: string;
  phaseIndex?: number;
  phaseTitle?: string;
  model?: string;
  status: string; // running | completed | failed | stopped | pending
  promptPreview?: string;
  resultPreview?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  startedAt?: number;
  /** CLI clock when the agent was handed its work (see workflow-stages.ts). */
  queuedAt?: number;
  /** Why a failed agent failed. */
  error?: string;
}

export interface BackgroundTasksState {
  /** Workflow name (when a dynamic workflow is running). */
  workflowName?: string;
  /** Human description of the workflow (from the generated script's meta). */
  workflowDescription?: string;
  /** The workflow script Claude generated — lets the UI show WHAT was created. */
  scriptSource?: string;
  /** Count of tasks still running (server-authoritative in-flight count). */
  inFlight: number;
  foregroundActive?: boolean;
  /** All background tasks seen this turn (legacy / non-workflow view). */
  tasks: BackgroundTask[];
  /** Workflow phases (dynamic workflows only). */
  phases: WorkflowPhase[];
  /** Per-subagent breakdown, accumulated server-side (dynamic workflows only). */
  agents: WorkflowAgent[];
}

/** While the session's host cannot say (a server restart, a link drop), asked again after this, half as long again each time. */
const ASK_AGAIN_MS = 2_000;
const ASK_AGAIN_MAX_MS = 15_000;
/** The host's last panel (`stale`) is shown from the third ask, about 5 s in: a host back by then shows its own first. */
const STALE_SHOWN_FROM_ASK = 2;

const EMPTY: BackgroundTasksState = { inFlight: 0, tasks: [], phases: [], agents: [] };

/**
 * Live view of a session's background tasks / dynamic-workflow progress.
 *
 * Driven by `session:background-tasks` snapshots the server emits on every
 * task_started/progress/updated/notification. The server sends a full snapshot
 * each time (not deltas) — including the accumulated per-subagent `agents` union
 * for dynamic workflows — so we just replace state; a dropped event self-heals on
 * the next snapshot.
 *
 * `inFlight > 0` means the session is busy with background work even when the
 * main turn has produced its `result` — the UI uses this to keep showing
 * "running". It mirrors the backend's `hasActiveBackgroundWork()` and is
 * intentionally NOT derived from `result` events. The `agents`/`phases` fields
 * are display-only and must never feed completion logic.
 *
 * PERSISTENCE: live events only fire while the session is in memory. On page
 * reload / after server restart, the panel would be empty. So on mount we also
 * fetch the on-disk run manifest (/api/sessions/:id/workflow) as a fallback —
 * but a live event ALWAYS wins over the persisted snapshot (it's fresher), so
 * once any live snapshot arrives the fetch result is ignored.
 */
/** The fetched snapshot is either the live process's ledger (tasks populated,
 *  same rows the event stream carries) or the on-disk workflow manifest (tasks
 *  empty by construction — only workflow agents are persisted). */
function snapshotToState(snap: WorkflowProgressSnapshot): BackgroundTasksState {
  return {
    workflowName: snap.workflowName,
    workflowDescription: snap.workflowDescription,
    scriptSource: snap.scriptSource,
    inFlight: snap.inFlight ?? 0,
    foregroundActive: snap.foregroundActive,
    tasks: Array.isArray(snap.tasks) ? (snap.tasks as BackgroundTask[]) : [],
    phases: Array.isArray(snap.phases) ? snap.phases : [],
    agents: Array.isArray(snap.agents) ? (snap.agents as WorkflowAgent[]) : [],
  };
}

export function useBackgroundTasks(sessionId: string | undefined): BackgroundTasksState {
  const [state, setState] = useState<BackgroundTasksState>(EMPTY);
  // True once a live event has set state — gates the persisted-manifest fallback
  // so a slow fetch can't clobber fresher live data (race on reload of a live run).
  const sawLiveRef = useRef(false);

  // Reset when switching sessions so a stale workflow panel doesn't leak across.
  useResetOnChange(sessionId, () => { setState(EMPTY); sawLiveRef.current = false; });

  // The newest ask of the persisted snapshot: a later one (or a session switch, an unmount) ends it.
  const askRef = useRef<{ over: boolean; timer?: ReturnType<typeof setTimeout> }>({ over: true });

  /** The session this mount shows now: a job a hidden tab kept back asks for no other. */
  const shownRef = useRef<string | undefined>(undefined);
  const mountId = useId();
  const endAsk = useCallback(() => { askRef.current.over = true; clearTimeout(askRef.current.timer); }, []);

  /** Ask for the persisted snapshot until the session's host has said, or a live event did. */
  const askPersisted = useCallback((sid: string, why: string): void => {
    if (shownRef.current !== sid) return;
    endAsk();
    const ask: { over: boolean; timer?: ReturnType<typeof setTimeout> } = { over: false };
    askRef.current = ask;
    const once = async (n: number): Promise<void> => {
      const snap = await fetchWorkflowProgress(sid);
      if (ask.over || sawLiveRef.current) return;
      const waits = snap === WORKFLOW_NOT_KNOWN_YET || snap?.stale === true;
      if (snap && snap !== WORKFLOW_NOT_KNOWN_YET && (!snap.stale || n >= STALE_SHOWN_FROM_ASK)) {
        log.info('workflow', `${why}: restored workflow snapshot: tasks=${snap.tasks?.length ?? 0} agents=${snap.agents?.length ?? 0} phases=${snap.phases?.length ?? 0}`, { sessionId: sid, ...(snap.stale ? { stale: true } : {}) });
        // The same progress as on screen keeps it: an answer that brought nothing new draws nothing.
        // A stale one never takes the place of a panel already shown, which may be newer.
        setState((prev) => (snap.stale && prev !== EMPTY ? prev : keptJson(prev, snapshotToState(snap))));
      }
      if (!waits) return;
      ask.timer = setTimeout(() => {
        // Hidden tabs ask when shown.
        runWhenVisible(`bg-tasks:host-out:${sid}#${mountId}`, () => { if (!ask.over && !sawLiveRef.current) void once(n + 1); });
      }, Math.min(ASK_AGAIN_MS * 1.5 ** n, ASK_AGAIN_MAX_MS));
    };
    void once(0);
  }, [endAsk, mountId]);

  // Reload persistence: pull the on-disk manifest on mount. Only applied if
  // no live event has arrived yet (live data is authoritative + fresher).
  useEffect(() => {
    if (!sessionId) return undefined;
    shownRef.current = sessionId;
    askPersisted(sessionId, 'mount');
    return () => { shownRef.current = undefined; endAsk(); };
  }, [sessionId, askPersisted, endAsk]);

  // On WS reconnect, re-fetch the persisted manifest. A server restart drops the
  // in-memory ClaudeCodeSession (and thus the live event stream) but the daemon
  // keeps running — reattach recovers `_bgTasks` server-side and, once the recovery
  // or reconcile logic corrects it, re-emits a fresh snapshot; but the client may
  // have missed that server-side stream state before this listener existed
  // (inc-1784012867247: no reconnect handler here means the panel kept showing
  // whatever it last got BEFORE the disconnect, forever — every other stream-backed
  // hook in the codebase already re-syncs on reconnect, this one didn't). Setting
  // sawLiveRef back to false lets a still-authoritative manifest fetch apply even
  // though a live snapshot arrived before the disconnect.
  useEvent('_ws:reconnected', () => {
    if (!sessionId) return;
    sawLiveRef.current = false;
    // Hidden tabs defer the manifest fetch until shown (reconnect hits every tab).
    runWhenVisible(`bg-tasks:reconnect:${sessionId}#${mountId}`, () => askPersisted(sessionId, 'reconnect'));
  });

  useEvent('session:background-tasks', (data) => {
    const d = data as {
      sessionId?: string;
      workflowName?: string;
      workflowDescription?: string;
      scriptSource?: string;
      inFlight?: number;
      foregroundActive?: boolean;
      tasks?: BackgroundTask[];
      phases?: WorkflowPhase[];
      agents?: WorkflowAgent[];
    };
    if (!sessionId || d.sessionId !== sessionId) return;
    sawLiveRef.current = true;
    // debug (gated), NOT info: this fires on EVERY task_progress snapshot. During a
    // large fan-out the snapshots are frequent, and log.info routes through the
    // browser-logger forwarder to the server log file — per-snapshot info logging on
    // a streaming hot path is the documented event-loop-starvation pattern. Opt in
    // with localStorage.walnutLogLevel = 'debug' when tracing.
    log.debug('workflow', `background-tasks snapshot: inFlight=${d.inFlight ?? 0} tasks=${d.tasks?.length ?? 0} agents=${d.agents?.length ?? 0}`, { sessionId });
    setState({
      workflowName: d.workflowName,
      workflowDescription: d.workflowDescription,
      scriptSource: d.scriptSource,
      inFlight: d.inFlight ?? 0,
      foregroundActive: d.foregroundActive,
      tasks: Array.isArray(d.tasks) ? d.tasks : [],
      phases: Array.isArray(d.phases) ? d.phases : [],
      agents: Array.isArray(d.agents) ? d.agents : [],
    });
  });

  return state;
}
