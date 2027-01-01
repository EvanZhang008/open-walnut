/**
 * A task's sessions over its life, and the engine switch inside a task
 * (server: src/web/routes/engine-switch-v1.ts, core/sessions/engine-switch.ts).
 */
import { ApiError, apiDelete, apiGet, apiPost } from './client';
import { writeRetryable } from './write-retry';
import { mintOpId } from './op-id';

export interface TaskSessionRow {
  session_id: string;
  engine: string;
  model: string | null;
  /** The name its engine lists that model by; absent from an older server. */
  model_name?: string;
  host: string | null;
  cwd: string | null;
  started_at: string | null;
  last_active_at: string | null;
  /** Starts of its process, not messages: never shown. */
  message_count: number;
  process_status: string;
  active: boolean;
  superseded_by?: string;
  /** No message ever reached it. */
  no_turns?: boolean;
  switched_from?: {
    session_id: string; engine: string; model: string | null; at: string;
    carried_turns: number; trimmed_turns: number; compacted: boolean; transcript_path: string | null;
    /** What of the conversation went along; null or absent when its record does not say. */
    carried?: 'whole' | 'summary' | 'part' | null;
    /** The turns the session it took over from had of its own in that stretch, null when not known. */
    from_turns?: number | null;
  };
  /** A switch back to this session's engine resumed it with the turns it missed (the latest one). */
  resumed?: TaskSessionResume;
  /** Every such resume, oldest first. */
  resumes?: TaskSessionResume[];
}

export interface TaskSessionResume { session_id: string; engine: string; at: string; carried_turns: number; from_turns?: number | null }

export interface TaskSessionsAnswer {
  taskId: string;
  activeSessionId: string | null;
  sessions: TaskSessionRow[];
  legacySessionIds: string[];
}

export function fetchTaskSessions(taskId: string): Promise<TaskSessionsAnswer> {
  return apiGet<TaskSessionsAnswer>(`/api/v1/tasks/${encodeURIComponent(taskId)}/sessions`, undefined, { priority: 'low' });
}

/** `back`: the messages that waited for what was called off, for the message box, as a Stop hands them back (hooks/handed-back.ts). */
export interface CancelSwitchAnswer { cancelled: boolean; delivered?: boolean; back?: { messageIds: string[]; messages: string[]; asSent: Array<string | null> } }

/**
 * Call off a switch that has not stopped the old session yet. `only`: the one switch or waiting pick of that id, the others
 * go on; without it all of them. What waited for it comes back for the message box, or with `deliver` goes to the session
 * that stays. A lost answer is asked for again under the same op id: the server took the words off its queue already.
 */
export async function cancelEngineSwitch(taskId: string, opts: { deliver?: boolean; only?: string } = {}): Promise<CancelSwitchAnswer> {
  const q = new URLSearchParams({ ...(opts.deliver ? { deliver: '1' } : { to_box: '1' }), ...(opts.only ? { only: opts.only } : {}) });
  const opId = mintOpId();
  for (let attempt = 0; ; attempt++) {
    try {
      return await apiDelete<CancelSwitchAnswer>(`/api/v1/tasks/${encodeURIComponent(taskId)}/switch-engine?${q}`, { opId, timeoutMs: 30_000 });
    } catch (err) {
      if (attempt >= SWITCH_RETRY_DELAYS_MS.length || !writeRetryable(err)) throw err;
      await new Promise((r) => setTimeout(r, SWITCH_RETRY_DELAYS_MS[attempt]));
    }
  }
}

export interface SwitchEngineAnswer {
  state: 'pending' | 'switching' | 'done';
  taskId: string;
  switchId?: string;
  sessionId?: string;
}

/** How long a switch keeps trying while the server is away (a deploy restart takes 10 to 60 s). */
export const SWITCH_RETRY_TOTAL_MS = 90_000;
/** A newer pick for the same task took this one's place before a retry: nothing more is sent. */
export class SwitchSuperseded extends Error {
  constructor() { super('A newer engine pick took the place of this one.'); this.name = 'SwitchSuperseded'; }
}
/** taskId -> the generation of its newest pick in this tab. */
const latestPick = new Map<string, number>();

/** The wait before each new attempt. */
export const SWITCH_RETRY_DELAYS_MS = [1000, 2000, 3000, 5000];

/**
 * Switch the task's engine now (the picker closed on another engine): a running turn is
 * stopped, and the new session starts with the carried conversation alone. Answers once
 * the switch is checked; the task row reports the rest (`engine_switch`).
 *
 * A request cut by a lost connection or a server restart (2026-11-05: "Load failed" during a
 * deploy) is tried again under the same op id until SWITCH_RETRY_TOTAL_MS have passed, each
 * attempt and wait cut to the time left, so the server applies the pick once. A retry that finds
 * the earlier attempt took effect reads as that: the task already on the engine (`same_engine`),
 * or the switch still running (`switch_in_progress`).
 */
export async function switchTaskEngine(
  taskId: string, pick: { engine: string; model?: string; effort?: string; /** The new session's first message. */ text?: string }, opts: { withdraw?: boolean } = {},
): Promise<SwitchEngineAnswer> {
  const deadline = Date.now() + SWITCH_RETRY_TOTAL_MS;
  const opId = mintOpId();
  // A newer pick for the task ends this one's retries (review round 5: a Pi pick still retrying
  // after the user picked Codex could switch the task back to Pi once Walnut was back).
  const generation = (latestPick.get(taskId) ?? 0) + 1;
  latestPick.set(taskId, generation);
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0 && latestPick.get(taskId) !== generation) throw new SwitchSuperseded();
    const left = deadline - Date.now();
    try {
      return await apiPost<SwitchEngineAnswer>(`/api/v1/tasks/${encodeURIComponent(taskId)}/switch-engine`, {
        engine: pick.engine, ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}),
        ...(pick.text ? { text: pick.text } : {}),
        when: 'now', detach: true, wait_ms: 15_000,
      }, { timeoutMs: Math.max(1000, Math.min(30_000, left)), opId });
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { code?: unknown } | undefined)?.code : undefined;
      // A newer pick took this one's place (here, or queued on the server), or the person called it off: its answer is not
      // this one's, and no failure.
      if (code === 'switch_superseded' || code === 'switch_cancelled' || latestPick.get(taskId) !== generation) throw new SwitchSuperseded();
      // A withdrawal (the person picked the engine the task is on again): the task staying there is the answer.
      if ((attempt > 0 || opts.withdraw) && code === 'same_engine') return { state: 'done', taskId };
      if (attempt > 0 && code === 'switch_in_progress') return { state: 'switching', taskId };
      const wait = SWITCH_RETRY_DELAYS_MS[Math.min(attempt, SWITCH_RETRY_DELAYS_MS.length - 1)];
      if (!writeRetryable(err) || Date.now() + wait >= deadline) throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
