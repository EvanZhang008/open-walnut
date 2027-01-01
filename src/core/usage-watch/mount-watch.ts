/**
 * A session whose Walnut MCP server went away has none of its Walnut tools: counted for the
 * real-use monitor as a failed `tools/list` of that session with code `tools_gone`.
 *
 * 2026-11-25 audit: a session (Main) resumed with "119 deferred tools are no longer available (MCP
 * server disconnected)" and no row said so; it had dropped to none twice before. The MCP server
 * cannot tell of its own end, and the short-list report (gateway-record.ts recordShortToolList) comes
 * only from a server that is still there to see its whole list. So the session runner asks Claude
 * Code at a turn end (`mcp_status`, claude-code-session.ts checkWalnutMountHere: a new process at its
 * first, then at most every TURN_END_MOUNT_GAP_MS) and this judges the answer: the mount is gone
 * when Claude Code lists it failed, absent, or connected with no tool, or still pending at the next
 * ask of the same process (turns ran without it). One row per drop: the
 * mount must be seen connected again (or a new process start) before another counts, and a runner
 * that knows nothing yet (a server restart re-attached it) takes a row of the last few hours for the
 * drop it sees.
 *
 * A role's own shorter list (experiment mcp_tools_by_role, about 84 tools for a worker) is no drop:
 * it is that session's whole list.
 */
import { log } from '../../logging/index.js'
import { isHostWalnutMount } from '../sessions/walnut-mcp-mount.js'
import { MOUNT_OP } from './counters.js'
import { SHORT_LIST_OP } from './gateway-record.js'
import { recordMountVerdict, recordToolError } from './record.js'
import { readToolErrors } from './store.js'

export const TOOLS_GONE_CODE = 'tools_gone'

/** What one session runner last saw of its process's Walnut mount. */
export interface MountSeen {
  pid: number
  /** Seen pending at a turn end, with no connected answer since. */
  pending?: boolean
  /** A drop is counted, and no other counts until the mount is seen connected again. */
  told?: boolean
}

/** A drop already in the store for this long stands for the same one after a server restart. */
const TOLD_KEEP_MS = 6 * 3_600_000

/**
 * The status Claude Code's `mcp_status` answer gives the walnut server: `{ mcpServers: [{ name,
 * status, tools? }] }`. Null when the answer names no list (an older CLI, a timeout): nothing judged.
 */
export function walnutMountStatus(reply: unknown): { status: string; tools?: number } | null {
  const list = (reply as { mcpServers?: unknown } | null)?.mcpServers
  if (!Array.isArray(list)) return null
  const row = list.find((s) => (s as { name?: unknown } | null)?.name === 'walnut') as { status?: unknown; tools?: unknown } | undefined
  if (!row) return { status: 'absent' }
  const status = typeof row.status === 'string' ? row.status : 'unknown'
  return Array.isArray(row.tools) ? { status, tools: row.tools.length } : { status }
}

/**
 * A turn's init line (`system/init`, at every turn's start) read as an `mcp_status` answer, with the
 * turn's own Walnut tools on the walnut row: what the turn starts with. Claude Code adds tools within
 * a turn only when the server lists them (its first list arriving late, a list_changed, a restart).
 * Null when the line names no servers.
 *
 * 2026-11-29 audit: two sessions began a turn just after Claude Code gave up on Walnut's tool list at
 * a wake (init: walnut connected, none of its tools) and ran it to its end without them, 4 h 08 min
 * and 54 min; the turn-end check saw the mount connected again by then and counted nothing.
 */
export function initMountReply(sys: { tools?: unknown; mcp_servers?: unknown }): { mcpServers: unknown[] } | null {
  if (!Array.isArray(sys.mcp_servers)) return null
  const tools = Array.isArray(sys.tools) ? sys.tools.filter((t): t is string => typeof t === 'string' && t.startsWith('mcp__walnut__')) : []
  return { mcpServers: sys.mcp_servers.map((m) => ((m as { name?: unknown } | null)?.name === 'walnut' ? { ...(m as object), tools } : m)) }
}

/**
 * The build the walnut server of an `mcp_status` answer runs, when it is older than the one its host
 * runs now (`running`, that host daemon's version, the build a new server there starts from), else
 * null. Only the host's own server (its row's `config`, hostWalnutMcpServer) starts from that build:
 * the hub's mount (the Personal AI's lanes) names its own install and is never judged, nor is a row
 * with no `config`. A host server from before builds were named says "1"; one run from source says
 * "dev" and is never judged, nor is a host whose version is not known.
 */
export function walnutServerBehind(reply: unknown, running: string | null | undefined): string | null {
  if (!running || !running.startsWith('walnut-daemon-')) return null
  const list = (reply as { mcpServers?: unknown } | null)?.mcpServers
  if (!Array.isArray(list)) return null
  const row = list.find((s) => (s as { name?: unknown } | null)?.name === 'walnut') as { status?: unknown; serverInfo?: { version?: unknown }; config?: { command?: unknown; args?: unknown } } | undefined
  if (!isHostWalnutMount(row?.config)) return null
  const version = row?.status === 'connected' ? row.serverInfo?.version : undefined
  if (typeof version !== 'string' || version === 'dev' || version === running) return null
  return version
}

/** What the last turn start of one process showed of its Walnut tools (judgeTurnTools). */
export interface TurnTools { pid: number; had: boolean }

/**
 * A turn's start (its init line) against the last one of the same process: `dropped` when the last
 * turn started with Walnut's tools and this one starts with none, its server connected or failed
 * (2026-11-29: 96 to 0 at a wake, for 4 h 08 min and 54 min). This decides the restart only: a
 * process's first turn, and the first after its server (re)started (pending), never ask for one, since
 * a new server's first list may come within the turn (2026-11-29, 64 of 1,394 process starts began with
 * 0 and got them mid-turn). Whether a turn counts as without its tools is judgeWalnutMount's, at every
 * turn start. So a session whose tools never come back is restarted once, not at every turn.
 */
export function judgeTurnTools(prev: TurnTools | undefined, pid: number, sys: { tools?: unknown; mcp_servers?: unknown }): { next: TurnTools; dropped: boolean } {
  const had = prev?.pid === pid && prev.had
  const m = walnutMountStatus(initMountReply(sys))
  if (!m) return { next: { pid, had }, dropped: false }
  if (m.status === 'connected' && m.tools !== 0) return { next: { pid, had: true }, dropped: false }
  const dropped = had && (m.status === 'connected' || m.status === 'failed')
  return { next: { pid, had: false }, dropped }
}

/** Judge one turn end's answer (or a turn's start, initMountReply): what to remember, and the reason to count a drop (only once per drop). */
export function judgeWalnutMount(prev: MountSeen | undefined, pid: number, reply: unknown): { seen: MountSeen; gone?: string } {
  const was: MountSeen = prev && prev.pid === pid ? prev : { pid }
  const m = walnutMountStatus(reply)
  if (!m) return { seen: was }
  // Turned off on purpose: no fault and no tool missing.
  if (m.status === 'disabled') return { seen: { pid } }
  if (m.status === 'connected' && m.tools !== 0) return { seen: { pid } }
  if (m.status === 'pending' && !was.pending) return { seen: { ...was, pending: true } }
  const why = m.status === 'connected' ? 'no_tools' : m.status
  if (was.told) return { seen: was }
  return { seen: { pid, told: true }, gone: why }
}

/** A mount refused by a policy or the user's settings is by design (record.ts recordMountVerdict), not one that did not come up. */
const isMountFault = (r: { op: string; code?: string }): boolean => r.op === MOUNT_OP && r.code !== 'mount_blocked' && r.code !== 'mount_disabled'

/**
 * A running session whose tools were tried for and did not come back (walnut-mount-recovery.ts): rings
 * the alarm whether it never had them, lost them, or was attached after a server restart. `attached`:
 * this server did not start the process, so a row of the last hours already stands for it.
 */
export function recordToolsNotBack(v: { sid: string; taskId?: string | null; host?: string | null; status: string; ms: number; attached: boolean }, now = Date.now()): boolean {
  if (v.attached && readToolErrors({ since: now - TOLD_KEEP_MS, session: v.sid }).some((r) => r.sid === v.sid && isMountFault(r))) return false
  recordMountVerdict({ sid: v.sid, ...(v.taskId ? { taskId: v.taskId } : {}), host: !v.host || v.host === '__local__' ? 'local' : v.host, status: v.status, ms: v.ms, now })
  return true
}

/** Names told in one line; the rest are counted. */
const TASKS_TOLD = 5

/** Whose Walnut tools did not come up since `since`, for the alarm's line (health-monitor usage.mount): who is to act must know where. */
export function withoutToolsLine(since: number): string | null {
  const rows = readToolErrors({ since }).filter(isMountFault)
  const who = [...new Map(rows.map((r) => [r.sid, `${r.taskId ? `task ${r.taskId}` : `session ${r.sid}`} on ${r.host ?? 'local'}`])).values()]
  if (!who.length) return null
  return `without them: ${who.slice(0, TASKS_TOLD).join(', ')}${who.length > TASKS_TOLD ? ` and ${who.length - TASKS_TOLD} more` : ''}`
}

/**
 * Count a drop. `fresh`: the runner had seen nothing of this process before (a server restart
 * re-attached it), so a row of the last hours already stands for it: false then.
 */
export function recordToolsGone(input: { sid: string; taskId?: string | null; host?: string | null; why: string; fresh?: boolean }, now = Date.now()): boolean {
  const where = !input.host || input.host === '__local__' ? 'local' : input.host
  try {
    const before = input.fresh === true && readToolErrors({ since: now - TOLD_KEEP_MS, session: input.sid })
      .some((r) => r.sid === input.sid && r.code === TOOLS_GONE_CODE)
    if (before) return false
    recordToolError({ at: now, sid: input.sid, ...(input.taskId ? { taskId: input.taskId } : {}), host: where, op: SHORT_LIST_OP, client: 'mcp', code: TOOLS_GONE_CODE })
    log.session.warn('real use: a session has none of its Walnut MCP tools', { sessionId: input.sid, ...(input.taskId ? { taskId: input.taskId } : {}), host: where, why: input.why })
    return true
  } catch { return false }
}
