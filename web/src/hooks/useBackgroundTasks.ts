import { useContext, useEffect, useId, useRef, useState } from 'react';
import { useEvent } from './useWebSocket';
import { onEventsMayBeMissed } from '@/api/events-missed';
import { fetchWorkflowProgress, WORKFLOW_NOT_KNOWN_YET, type WorkflowProgressSnapshot } from '@/api/sessions';
import { log } from '@/utils/log';
import { runWhenVisible } from '@/utils/page-visibility';
import { keptJson } from '@/utils/same-json';
import { RouteShownSignalContext, whileShown } from '@/contexts/RouteShownContext';
import { useCommittedRef } from './useCommittedRef';
import { getHostStatus, hostConnectedOf, useHostBack } from './useHostStatus';
import { useLeanCallback } from './useLeanCallback';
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

/**
 * The asks on a clock, for a host whose link is up but that has not answered yet (its server still starting, a
 * slow link): after this, half as long again each time, at most ASK_AGAIN_TIMES (about 40 s in all). Our own
 * numbers: past that a clock brings nothing the host's own signals do not, and every open panel would ask all
 * night. Raise ASK_AGAIN_TIMES if panels of a slow host stay empty. A host that is out is asked on its signals only.
 */
const ASK_AGAIN_MS = 2_000;
const ASK_AGAIN_MAX_MS = 15_000;
const ASK_AGAIN_TIMES = 6;
/** The host's last panel (`stale`) is shown once it has not said for this long: a host back by then shows its own first. */
const STALE_SHOWN_MS = 5_000;

/** A snapshot this mount still has to get: why it was asked, the stale one held meanwhile, and whether that one may show. */
interface Owed { why: string; held?: WorkflowProgressSnapshot; due?: true; timer?: ReturnType<typeof setTimeout> }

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

export function useBackgroundTasks(sessionId: string | undefined, sessionHost?: string): BackgroundTasksState {
  const [state, setState] = useState<BackgroundTasksState>(EMPTY);
  const stateRef = useCommittedRef(state);
  const hostRef = useCommittedRef(sessionHost);
  const shownSignal = useContext(RouteShownSignalContext);
  const mountId = useId();

  // Reset when switching sessions so a stale workflow panel doesn't leak across.
  useResetOnChange(sessionId, () => { setState(EMPTY); });

  // The persisted snapshot still wanted; null once the host has said or a live event did: live data is
  // fresher, so an answer that comes after one is dropped.
  const owedRef = useRef<Owed | null>(null);
  /** The panel on screen is a stale one: what the host says next takes its place, "none" too. */
  const staleShownRef = useRef(false);
  /** Asks now for what is owed; set only while this chat's page is on show. */
  const askNowRef = useRef<((o?: { missed: true }) => void) | null>(null);
  const owe = useLeanCallback((next: Owed | null) => {
    clearTimeout(owedRef.current?.timer);
    owedRef.current = next;
  }, []);

  // Reload persistence: the persisted snapshot is asked for on mount, and again until the host has said,
  // while the page is on show: a page put away (Home behind another route) asks nothing and asks as it shows.
  useEffect(() => {
    if (!sessionId) return undefined;
    owe({ why: 'mount' });
    staleShownRef.current = false;
    const stop = whileShown(shownSignal, () => {
      let run = 0;
      /** The newest ask's answer is still on its way; and events may have been missed since it was sent. */
      let out = false;
      let missed = false;
      let next: ReturnType<typeof setTimeout> | undefined;
      const show = (owed: Owed, snap: WorkflowProgressSnapshot) => {
        // The same progress as on screen keeps it: an answer that brought nothing new draws and says nothing.
        const to = keptJson(stateRef.current, snapshotToState(snap));
        if (to === stateRef.current) return;
        log.info('workflow', `${owed.why}: restored workflow snapshot: tasks=${to.tasks.length} agents=${to.agents.length} phases=${to.phases.length}`, { sessionId, ...(snap.stale ? { stale: true } : {}) });
        setState((prev) => keptJson(prev, snapshotToState(snap)));
      };
      const showHeld = (owed: Owed) => {
        // Never in the place of a panel already shown, which may be newer.
        if (!owed.held || !owed.due || stateRef.current !== EMPTY || staleShownRef.current) return;
        staleShownRef.current = true;
        show(owed, owed.held);
      };
      const ask = async (owed: Owed, mine: number, n: number): Promise<void> => {
        out = true;
        missed = false;
        const snap = await fetchWorkflowProgress(sessionId);
        if (mine !== run) return;
        out = false;
        if (owedRef.current !== owed) return;
        if (snap !== WORKFLOW_NOT_KNOWN_YET && !snap?.stale) {
          owe(null);
          if (snap) show(owed, snap);
          else if (staleShownRef.current) setState(EMPTY);
          staleShownRef.current = false;
          return;
        }
        if (snap !== WORKFLOW_NOT_KNOWN_YET && snap) owed.held = snap;
        showHeld(owed);
        if (missed) { void ask(owed, mine, 0); return; }
        // Its link is down: the host's return asks again (below), no clock.
        if (n >= ASK_AGAIN_TIMES || hostConnectedOf(getHostStatus(hostRef.current ?? '')) === false) return;
        next = setTimeout(() => {
          runWhenVisible(`bg-tasks:again:${sessionId}#${mountId}`, () => { if (mine === run && owedRef.current === owed) void ask(owed, mine, n + 1); });
        }, Math.min(ASK_AGAIN_MS * 1.5 ** n, ASK_AGAIN_MAX_MS));
      };
      const start = (o?: { missed: true }) => {
        const owed = owedRef.current;
        if (!owed) return;
        // Its answer may be the one wanted: asked again only if it is not.
        if (o && out) { missed = true; return; }
        clearTimeout(next);
        if (!owed.due) owed.timer ??= setTimeout(() => { owed.due = true; if (owedRef.current === owed) showHeld(owed); }, STALE_SHOWN_MS);
        void ask(owed, ++run, 0);
      };
      askNowRef.current = start;
      start();
      return () => {
        run++;
        out = false;
        clearTimeout(next);
        clearTimeout(owedRef.current?.timer);
        if (owedRef.current) owedRef.current.timer = undefined;
        if (askNowRef.current === start) askNowRef.current = null;
      };
    }, { afterCommit: true });
    return () => { stop(); owe(null); };
  }, [sessionId, shownSignal, owe, stateRef, hostRef, mountId]);

  /** Hidden tabs ask when shown (a reconnect or a host's return hits every tab). */
  const askOwed = () => runWhenVisible(`bg-tasks:ask:${sessionId}#${mountId}`, () => askNowRef.current?.());
  // Those signals ride the socket: asked once more each time one of them may have been missed (a reconnect: below).
  useEffect(() => onEventsMayBeMissed((why) => { if (why !== 'reconnected') askNowRef.current?.({ missed: true }); }), []);

  // The host is back: its link, and a moment later its server's word that it answers reads. Asked on both;
  // nothing owed asks nothing.
  useHostBack(sessionHost, askOwed);
  useEvent('host:answers-reads', (data) => {
    if (sessionHost && (data as { host?: string }).host === sessionHost) askOwed();
  });

  // On WS reconnect, re-fetch the persisted manifest. A server restart drops the
  // in-memory ClaudeCodeSession (and thus the live event stream) but the daemon
  // keeps running — reattach recovers `_bgTasks` server-side and, once the recovery
  // or reconcile logic corrects it, re-emits a fresh snapshot; but the client may
  // have missed that server-side stream state before this listener existed
  // (inc-1784012867247: no reconnect handler here means the panel kept showing
  // whatever it last got BEFORE the disconnect, forever — every other stream-backed
  // hook in the codebase already re-syncs on reconnect, this one didn't). Owing it
  // again lets a still-authoritative manifest fetch apply even though a live
  // snapshot arrived before the disconnect.
  useEvent('_ws:reconnected', () => {
    if (!sessionId) return;
    owe({ why: 'reconnect' });
    askOwed();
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
    owe(null);
    staleShownRef.current = false;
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
