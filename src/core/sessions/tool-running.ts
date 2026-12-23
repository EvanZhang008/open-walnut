/**
 * Whether a session's turn is inside a tool call now, for a held note that would join that turn.
 *
 * A line written to a running Claude CLI is read at its next tool boundary. One that comes while the
 * model writes its last words finds no boundary: the CLI reads it after the turn and starts a turn of
 * its own (2026-11-16: three notices into the Walnut VP 1 to 5 s after its last words, each an
 * agent-ack turn), which moves the task on the user's board. A tool that has run for JOIN_AFTER_MS and
 * is still running leaves a boundary ahead, and time to write the line before it.
 *
 * Read from the tool facts on the bus, so a session its host runs is known here too. In memory: after a
 * restart a session counts as in no tool until its next one starts.
 */
import { bus, EventNames } from '../event-bus.js';

export const JOIN_AFTER_MS = 2_000;

/** Tools of the main agent that have no result yet, by session: tool id to when it started. */
const open = new Map<string, Map<string, number>>();
/** Sessions with a held note that joins at the next such tool. */
const wanting = new Set<string>();
const timers = new Set<ReturnType<typeof setTimeout>>();
let started = false;

export function toolRuns(sid: string, now = Date.now()): boolean {
  return [...(open.get(sid)?.values() ?? [])].some((at) => at <= now - JOIN_AFTER_MS);
}

/** Tell the listener once a tool of this session has run long enough to be joined. */
export function wantTool(sid: string): void {
  wanting.add(sid);
}

export function startToolRunning(onTool: (sid: string) => void): void {
  if (started) return;
  started = true;
  bus.subscribe('tool-running', (event) => {
    const d = (event.data ?? {}) as { sessionId?: string; toolUseId?: string; parentToolUseId?: string; replayed?: boolean; lineAt?: number; process_status?: string };
    const sid = d.sessionId;
    if (!sid) return;
    if (event.name === EventNames.SESSION_TOOL_USE) {
      // A subagent's tools are no boundary of the turn; a replayed or late fact is of the past.
      if (!d.toolUseId || d.parentToolUseId || d.replayed || event.late) return;
      const at = Math.min(d.lineAt ?? Date.now(), Date.now());
      const tools = open.get(sid) ?? new Map<string, number>();
      open.set(sid, tools.set(d.toolUseId, at));
      if (!wanting.has(sid)) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (wanting.has(sid) && toolRuns(sid)) { wanting.delete(sid); onTool(sid); }
      }, Math.max(0, at + JOIN_AFTER_MS - Date.now()));
      timer.unref?.();
      timers.add(timer);
    } else if (event.name === EventNames.SESSION_TOOL_RESULT) {
      const tools = open.get(sid);
      if (d.toolUseId && tools?.delete(d.toolUseId) && !tools.size) open.delete(sid);
    } else if (event.name !== EventNames.SESSION_STATUS_CHANGED || (d.process_status && d.process_status !== 'running')) {
      open.delete(sid);
    }
  }, {
    global: true,
    interest: [
      EventNames.SESSION_TOOL_USE, EventNames.SESSION_TOOL_RESULT, EventNames.SESSION_RESULT, EventNames.SESSION_ERROR,
      EventNames.SESSION_TURN_SETTLED, EventNames.SESSION_STATUS_CHANGED,
    ],
  });
}

export function stopToolRunning(): void {
  bus.unsubscribe('tool-running');
  started = false;
  for (const t of timers) clearTimeout(t);
  timers.clear();
  open.clear();
  wanting.clear();
}
