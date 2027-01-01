import type { StageEntry } from './task-stages';

/**
 * How the line above a session that took over from an earlier one of its task starts (TaskEarlierSessions.tsx):
 * "Switched Claude Code → Codex" for another engine, "Moved This Mac → Dev box" for a move to another machine
 * with the engine kept, both when both changed, and what it is when neither did: a new session of that engine,
 * or (`resumed`) the one it had before. Never the same name on both sides of an arrow.
 *
 * `from.host`: the earlier session's machine as the page names it, undefined when its row is not known (then
 * only the engines are said).
 */
export function switchHead(from: { engine: string; host?: string }, to: { engine: string; host: string }, kind: StageEntry['kind'] = 'started'): string {
  const moved = from.host === undefined || from.host === to.host ? '' : `Moved ${from.host} → ${to.host}`;
  if (from.engine !== to.engine) return `${moved ? `${moved}, switched` : 'Switched'} ${from.engine} → ${to.engine}`;
  return moved || (kind === 'resumed' ? `Back in the earlier ${to.engine} session` : `Started a new ${to.engine} session`);
}

/** "1 turn", "3 turns": the one unit a part of the conversation is counted in. */
export const turnsText = (n: number): string => `${n} turn${n === 1 ? '' : 's'}`;

/**
 * How that line ends: what of the conversation the session really got. Never a count of turns as if that were
 * all of it: a session that got a summary read "carried 59 turns", and one that knew everything "carried 0 turns".
 * Empty when its record does not say.
 */
export function carriedWords(entry: StageEntry): string {
  if (entry.kind === 'resumed') return entry.missed ? `the ${turnsText(entry.missed)} it missed went along` : 'nothing was missed';
  if (entry.carried === 'whole') return 'the whole conversation went along';
  if (entry.carried === 'known') return 'the last summary and what came after it went along';
  if (entry.carried === 'summary') return 'a summary of the conversation went along';
  if (entry.carried === 'part') return `only the newest part went along${entry.trimmed ? ` (${turnsText(entry.trimmed)} left out to fit)` : ''}`;
  return '';
}
