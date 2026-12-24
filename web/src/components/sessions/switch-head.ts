/**
 * How the line above a session that took over from an earlier one of its task starts (TaskEarlierSessions.tsx):
 * "Switched Claude Code → Codex" for another engine, "Moved This Mac → Dev box" for a move to another machine
 * with the engine kept, and both when both changed. A move read "Switched Claude Code → Claude Code" and named
 * no machine (2026-12-23).
 *
 * `from.host`: the earlier session's machine as the page names it, undefined when its row is not known (then
 * only the engines are said, as before).
 */
export function switchHead(from: { engine: string; host?: string }, to: { engine: string; host: string }): string {
  if (from.host === undefined || from.host === to.host) return `Switched ${from.engine} → ${to.engine}`;
  const moved = `Moved ${from.host} → ${to.host}`;
  return from.engine === to.engine ? moved : `${moved}, switched ${from.engine} → ${to.engine}`;
}
