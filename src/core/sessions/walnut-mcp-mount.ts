/**
 * Which Walnut MCP mount a new Claude Code session gets (`--mcp-config`).
 *
 * A session reaches Walnut two ways: the `walnut` CLI in Bash, and the Walnut MCP
 * tools. The mount is the host's own `walnut mcp-server` (src/providers/walnut-mcp-stdio.ts),
 * which relays every call through the session's host daemon exactly as the CLI
 * does, so it works on every host, the Mac and a remote dev box alike. It is
 * started through the session's own `WALNUT_AGENT_SOCKET` (`<daemon dir>/agent-gateway.sock`,
 * the shim beside it in `<daemon dir>/bin`), never a `walnut` on PATH: on a Mac
 * with Walnut installed, PATH's `walnut` is the hub CLI, which has no such command.
 *
 * Decided at EVERY spawn of a Claude Code process (a fresh start, a cold resume, a
 * fork), never stored on the session record: the record keeps the caller's own
 * profile. Until 2026-11-10 it was decided once, at a session's first spawn, and
 * stored, so every session older than the mount (Main, the VPs, every long-lived
 * lead) replayed a record with no mount on each resume and never got the tools.
 * A process that is already running is given the mount live, before the next turn
 * it is sent, with Claude Code's own `mcp_set_servers` control request
 * (liveWalnutMcpServers), so no turn is cut and no process is restarted for it.
 *
 * Context cost (Claude Code 2.1.312, measured 2026-11-01): Claude Code defers MCP
 * tools behind ToolSearch, so the 150-odd tools cost about 2K tokens at session
 * start; the hub's `open-walnut mcp`, which marks every tool always-load, costs
 * about 76K.
 */
import path from 'node:path'
import type { SessionMcpServer, SessionProfile } from '../types.js'

/**
 * The walnut CLI entry of THIS running install, when identifiable.
 *
 * The bare bin name `open-walnut` proved unreliable: whether it exists on
 * PATH depends on how the package was linked (this very machine only links
 * `walnut`), and a dead command means the MCP mount silently never comes up —
 * the session falls back to raw curl. The server process IS the CLI
 * (`bun dist/cli.js web ...`, `bun src/cli.ts web ...` from source, the
 * compiled file, whose argv[1] is its own entry `/$bunfs/root/walnut`), so its
 * own argv[1] is the one entry we can trust absolutely, run by its own
 * runtime (process.execPath). Guarded by a basename allowlist so a test runner
 * (vitest) is never mistaken for the CLI.
 */
export function cliEntryOf(argv1: string | undefined): string | null {
  if (!argv1) return null
  const base = path.basename(argv1)
  return base === 'cli.js' || base === 'cli.ts' || base === 'open-walnut.js' || base === 'walnut.js' || base === 'open-walnut' || base === 'walnut'
    ? path.resolve(argv1)
    : null
}

/** The daemon capability saying its `walnut` CLI serves `walnut mcp-server`. */
export const WALNUT_MCP_CAPABILITY = 'walnut-mcp-v1'

/** Whether a Claude Code session gets the mount when config `session.premount_walnut_mcp` is unset. */
export const WALNUT_MCP_DEFAULT = true

/** A Walnut mount verdict (SessionRecord.mcpMountStatus.walnut) that started it, or is still starting it. */
export const WALNUT_MOUNT_STARTED: ReadonlySet<string> = new Set(['connected', 'pending'])

/** A Walnut mount verdict (the init's, reconcileMcpMountStatus) that leaves the process without the tools. */
export const WALNUT_MOUNT_NOT_HAD: ReadonlySet<string> = new Set(['blocked', 'failed', 'needs-auth'])

/**
 * The session's process has Walnut's tools, as the send path reads it (claude-code-session.ts
 * ensureLiveWalnutMount): requested, by its profile or a verdict that started it, and not refused.
 * The mount is added at each spawn, never stored in the profile, so the verdict is what says so.
 */
export function walnutMountHad(record: { mcpMountStatus?: Record<string, string>; profile?: { mcpServers?: Record<string, unknown> } | null }): boolean {
  const verdict = record.mcpMountStatus?.walnut
  const requested = !!record.profile?.mcpServers?.walnut || (verdict !== undefined && WALNUT_MOUNT_STARTED.has(verdict))
  return requested && !WALNUT_MOUNT_NOT_HAD.has(verdict ?? '')
}

/** The mount: the session's host daemon's own `walnut`, found from the socket it injected. */
export function hostWalnutMcpServer(): SessionMcpServer {
  return {
    command: '/bin/sh',
    // No `${...}`: Claude Code expands `${VAR}` in --mcp-config itself, before the shell runs.
    args: ['-c', 'exec "$(dirname "$WALNUT_AGENT_SOCKET")/bin/walnut" mcp-server'],
  }
}

export interface WalnutMcpMountInput {
  /** config `session.premount_walnut_mcp` (undefined = WALNUT_MCP_DEFAULT). */
  setting: boolean | undefined
  /** The profile the caller asked for. */
  profile: SessionProfile | undefined
  /** This server is a cloud replica, whose gateway runs no op. */
  cloud?: boolean
  /** The session's host daemon advertises WALNUT_MCP_CAPABILITY. */
  hostServesMcp: boolean
  /** The session runs on this machine (the hub's own `open-walnut mcp` reaches the API there). */
  local: boolean
  /** The hub's own mount (profiles.ts walnutMcpProfile), for a local session whose daemon is older. */
  hubMount: () => SessionProfile
}

/** The profile the session spawns with: the caller's, plus the Walnut mount when it gets one. */
export function withWalnutMcpMount(input: WalnutMcpMountInput): SessionProfile | undefined {
  const { profile } = input
  const on = input.setting ?? WALNUT_MCP_DEFAULT
  if (!on || input.cloud || profile?.slim) return profile
  // A caller that brings its own profile has chosen its tools: the Personal AI's and
  // an ask's already mount walnut, the companion's chat lane takes it out on purpose,
  // and the record may already hold that profile, so adding one here would make the
  // first process and a resumed one differ. Only the old explicit opt-in adds to it.
  if (profile?.mcpServers?.walnut || (profile && input.setting !== true)) return profile
  let walnut: SessionMcpServer | undefined
  if (input.hostServesMcp) walnut = hostWalnutMcpServer()
  // The old opt-in, kept for a daemon that predates the host server: only a local
  // session can reach the API the hub's mount calls. Never by default, because it
  // lists every schema up front.
  else if (input.setting === true && input.local) walnut = input.hubMount().mcpServers?.walnut
  if (!walnut) return profile
  return { ...(profile ?? {}), mcpServers: { ...(profile?.mcpServers ?? {}), walnut } }
}

/** Whether a mount is the hub's own `mcp` command (profiles.ts walnutMcpProfile), as any install built it. */
export function isHubMount(server: SessionMcpServer | undefined): boolean {
  const args = server?.args ?? []
  if (args.length === 1) return args[0] === 'mcp' && server!.command === 'open-walnut'
  return args.length === 2 && args[1] === 'mcp' && cliEntryOf(args[0]) !== null
}

/**
 * The servers a local spawn names when its profile's own Walnut mount is the hub's, built by another
 * install, else null (spawn with them as they are).
 *
 * A profile that carries the hub's mount (the Personal AI's lanes: Main, an ask, a console agent; the old
 * opt-in) is kept on the session's record, and the mount names the file of the install that built it.
 * On the Mac that file is one deploy's stage (`$TMPDIR/open-walnut-stage.<n>/dist-bin/walnut-...` or
 * `.../dist/cli.js`), which a later deploy removes once nothing runs from it. Replayed at a resume, the
 * mount failed to start (ENOENT, or the old file's process closing at once) and the session ran with no
 * Walnut tools: 2026-11-24 and 25, Main at each resume, and a Main AI chat whose record named a stage
 * of about 2026-10-11. So each spawn names this install's own entry and keeps the mount's env (its
 * listing role). The tools it lists are the same, so the conversation's cached prefix is too.
 */
export function currentHubMounts(
  servers: Record<string, SessionMcpServer> | undefined,
  input: Pick<WalnutMcpMountInput, 'local' | 'hubMount'>,
): Record<string, SessionMcpServer> | null {
  const own = servers?.walnut
  if (!input.local || !own || !isHubMount(own)) return null
  const now = input.hubMount().mcpServers?.walnut
  // This install names no entry of its own (only the bare `open-walnut` on PATH): keep what was built.
  if (!now || !isHubMount(now) || now.command === 'open-walnut') return null
  if (now.command === own.command && sameArgs(now.args, own.args)) return null
  return { ...servers, walnut: { ...own, command: now.command, args: [...(now.args ?? [])] } }
}

function sameArgs(a: string[] | undefined, b: string[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? [])
}

/**
 * The servers to hand a RUNNING process that has no Walnut mount, or null when it
 * should get none. `mcp_set_servers` replaces the session's dynamically added set
 * (its `--mcp-config` servers; settings and plugin servers are untouched), so a
 * process launched with other servers of its own is left alone: only one launched
 * with none is given the set it would get at a new spawn.
 *
 * A profile that names `walnut` while the process has none (its init did not list it:
 * 2026-11-11, four clouddev sessions spawned before their record's profile carried the
 * mount) is given that profile's own set, the one it was meant to run with, its hub mount
 * naming this install (currentHubMounts). A profile that leaves `walnut` out chose to, and
 * gets nothing.
 */
export function liveWalnutMcpServers(
  input: WalnutMcpMountInput,
): Record<string, SessionMcpServer & { type: 'stdio' }> | null {
  const own = input.profile?.mcpServers
  if (own && Object.keys(own).length > 0) {
    if (!own.walnut || input.cloud || input.profile?.slim) return null
    if (sameServer(own.walnut, hostWalnutMcpServer()) && !input.hostServesMcp) return null
    const set = currentHubMounts(own, input) ?? own
    return Object.fromEntries(Object.entries(set).map(([name, server]) => [name, { type: 'stdio' as const, ...server }]))
  }
  const walnut = withWalnutMcpMount(input)?.mcpServers?.walnut
  return walnut ? { walnut: { type: 'stdio', ...walnut } } : null
}

/** Whether a mount (or the `config` of Claude Code's `mcp_status` row) is the host's own server, hostWalnutMcpServer. */
export function isHostWalnutMount(server: { command?: unknown; args?: unknown } | null | undefined): boolean {
  if (!server || typeof server.command !== 'string') return false
  const args = Array.isArray(server.args) && server.args.every((a) => typeof a === 'string') ? server.args as string[] : undefined
  return sameServer({ command: server.command, args }, hostWalnutMcpServer())
}

function sameServer(a: SessionMcpServer, b: SessionMcpServer): boolean {
  return a.command === b.command && sameArgs(a.args, b.args)
}
