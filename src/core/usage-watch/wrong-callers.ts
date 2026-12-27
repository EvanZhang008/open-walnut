/**
 * Who made the calls the bad-arguments alarm counts, in its line's words.
 *
 * 2026-12-27, 03:05 UTC: "Agents often call a tool wrong" rang for task_list at 24.5%. 14 of the 15
 * refused calls were one session's, 12 of them a shell loop of 2.5 seconds with one wrong word, and
 * the alarm said none of it: it read as many agents, led astray by the tool. So the line names the
 * session most of the calls came from, or says how many sessions share them. A program's calls (no
 * session's) are in neither, as the share itself is of the calls sessions made (agg.ts sessionCalls).
 */
import { readEvents, readToolErrors, type ToolErrorRow } from './store.js'
import { BAD_ARGS_CODES, NO_SESSION_SID } from './record.js'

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

/** Whose calls of `op` were refused for their arguments since `since`; null when none was kept by its caller. */
export function wrongCallersLine(op: string, since: number): string | null {
  // An API's own refusal of the arguments keeps its code (missing_title), so the codes are read from the calls counted.
  const codes = new Set<string>(BAD_ARGS_CODES)
  for (const e of readEvents({ kind: 'op', name: op, problems: ['bad_args'], since, limit: 500 })) if (e.code) codes.add(e.code)
  const by = new Map<string, ToolErrorRow[]>()
  let all = 0
  for (const r of readToolErrors({ since, op })) {
    if (r.sid === NO_SESSION_SID || !codes.has(r.code)) continue
    all++
    const own = by.get(r.sid)
    if (own) own.push(r); else by.set(r.sid, [r])
  }
  const [top] = [...by].sort((a, b) => b[1].length - a[1].length)
  if (!top) return null
  const [sid, rows] = top
  if (rows.length * 2 <= all) return `the ${all} wrong calls came from ${by.size} sessions, at most ${rows.length} from one`
  const task = rows.find((r) => r.taskId)?.taskId
  const burst = mostInAMinute(rows)
  return `${rows.length} of the ${all} wrong calls came from one session, ${sid}${task ? ` (task ${task})` : ''}${burst >= BURST ? `, ${burst} of them within one minute` : ''}`
}
