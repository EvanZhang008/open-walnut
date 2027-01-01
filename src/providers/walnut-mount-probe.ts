/**
 * Whether the Walnut MCP server starts on a session's host now, tried once beside the session.
 *
 * Claude Code reads nothing on its stdin while it (re)starts an MCP server: with one that hangs, an
 * interrupt or the user's next message waits up to 60 s (measured on 2.1.356, for `mcp_reconnect` and
 * `mcp_set_servers` alike). A server is restarted because something was wrong with it, so the same
 * program is first started here, through the host's own daemon, given one `initialize` line and a few
 * seconds: only one that answers is asked of the session. A start costs about 0.1 s of CPU.
 */
import { shellQuote } from './session-io.js'
import type { SessionMcpServer } from '../core/types.js'

/** An answer later than this is no answer: the session would wait as long. */
export const MOUNT_PROBE_MS = 10_000

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'walnut-start-check', version: '1' } },
})

/** Printed before the server starts: without it nothing was tried there (a shell that ended first, a refused script). */
const BEGUN = 'walnut-start-check'

/**
 * The script: the server's own command with the session's environment for it, one line in, the first line out.
 * Nothing is tried where the daemon keeps its socket elsewhere (a demo's short dir, daemon-standalone.ts
 * GATEWAY_SOCK_PATH): what would fail there says nothing of the session's server.
 */
export function mountProbeScript(server: SessionMcpServer, daemonDir: string, sid: string): string {
  const env = { WALNUT_AGENT_SOCKET: `${daemonDir}/agent-gateway.sock`, WALNUT_SESSION_ID: sid, ...(server.env ?? {}) }
  return `[ -e ${shellQuote(env.WALNUT_AGENT_SOCKET)} ] || exit 0\necho ${BEGUN}\nprintf '%s\\n' ${shellQuote(INITIALIZE)} | env ${[...Object.entries(env).map(([k, v]) => `${k}=${v}`), server.command, ...(server.args ?? [])].map(shellQuote).join(' ')} 2>/dev/null | head -n 1\n`
}

/** Whether the server answered the initialize; null when it was never started. */
export function answersInitialize(stdout: string): boolean | null {
  const lines = stdout.split('\n'), at = lines.indexOf(BEGUN)
  if (at < 0) return null
  try {
    const reply = JSON.parse(lines[at + 1]!) as { id?: unknown; result?: unknown }
    return reply.id === 1 && typeof reply.result === 'object' && reply.result !== null
  } catch { return false }
}

/**
 * True when the server answered, false when it did not. Null when that was not tried (an older daemon, no
 * link, a run refused or ended before it): Claude Code is asked then, as before. A host too slow to say
 * within the limit is no such host: the server would hang there as well.
 */
export async function walnutServerStarts(host: string | null | undefined, server: SessionMcpServer, sid: string): Promise<boolean | null> {
  const [{ getConnectedDaemonConnection }, { HOST_SCRIPT_CAPABILITY, runScriptOverLink }] = await Promise.all([
    import('./daemon-connection.js'), import('../core/hosts/host-script.js'),
  ])
  const conn = getConnectedDaemonConnection(host || '__local__')
  if (!conn?.daemonDir || !conn.hasCapability(HOST_SCRIPT_CAPABILITY)) return null
  const began = performance.now()
  const run = await runScriptOverLink(conn, { script: mountProbeScript(server, conn.daemonDir, sid), args: [], timeoutMs: MOUNT_PROBE_MS, maxOutputBytes: 256 * 1024 }).catch(() => null)
  return (run && answersInitialize(run.stdout)) ?? (performance.now() - began >= MOUNT_PROBE_MS ? false : null)
}
