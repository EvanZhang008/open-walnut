/**
 * Who made the calls the bad-arguments alarm counts, in its line's words.
 *
 * 2026-12-27, 03:05 UTC: "Agents often call a tool wrong" rang for task_list at 24.5%. 14 of the 15
 * refused calls were one session's, 12 of them a shell loop of 2.5 seconds with one wrong word, and
 * the alarm said none of it: it read as many agents, led astray by the tool. So the line names the
 * session most of the calls came from, or says how many sessions share them. A program's calls (no
 * session's) are in neither, as the share itself is of the calls sessions made (agg.ts sessionCalls).
 */
import { sessionCalls } from './agg.js'
import { readHours, type ToolErrorRow } from './store.js'
import { wrongCallsBySession } from './wrong-calls.js'

const MINUTE_MS = 60_000
/** Fewer than this in a minute is no loop worth saying. */
const BURST = 3

/** The most of these calls that fell within one minute. */
function mostInAMinute(rows: readonly ToolErrorRow[]): number {
  const at = rows.map((r) => r.at).sort((a, b) => a - b)
  let most = 0
  for (let first = 0, last = 0; last < at.length; last++) {
    while (at[last]! - at[first]! >= MINUTE_MS) first++
    most = Math.max(most, last - first + 1)
  }
  return most
}

/**
 * Whose calls of `op` were refused for their arguments since `since` (record.ts badArgShareSince, the
 * share's own start); null when none was kept by its caller. The tool counts every such call; its
 * caller is kept for at most 100 a minute (record.ts noteGatewayRow), so the line says when some are missing.
 */
export function wrongCallersLine(op: string, since: number): string | null {
  const by = wrongCallsBySession(op, since)
  const kept = [...by.values()].reduce((n, rows) => n + rows.length, 0)
  const [top] = [...by].sort((a, b) => b[1].length - a[1].length)
  if (!top) return null
  const [sid, rows] = top
  const counted = readHours(since, { kind: 'op', name: op }).reduce((n, h) => n + sessionCalls(h.agg).badArgs, 0)
  const calls = kept < counted ? `${kept} wrong calls whose caller was kept (${counted} in all)` : `${kept} wrong calls`
  if (rows.length * 2 <= kept) return `the ${calls} came from ${by.size} sessions, at most ${rows.length} from one`
  const task = rows.find((r) => r.taskId)?.taskId
  const burst = mostInAMinute(rows)
  return `${rows.length === kept ? 'all' : `${rows.length} of the`} ${calls} came from one session, ${sid}${task ? ` (task ${task})` : ''}${burst >= BURST ? `, ${burst === rows.length ? 'all' : `${burst} of them`} within one minute` : ''}`
}
