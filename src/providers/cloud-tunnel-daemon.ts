/**
 * The session runtime the paired Mac drives on the cloud companion, through
 * /daemon-tunnel (web/ws/daemon-tunnel.ts). It runs inside the companion's one
 * Walnut server, beside the runtime of the companion's own `__cloud__` sessions
 * (`localDaemon`), and never as that one: two Walnuts must never share a runtime,
 * each would reconcile, reap and push hook rules into the other's sessions.
 *
 *   Mac server ──wss /daemon-tunnel──▶ companion [ relay ──ws 127.0.0.1──▶ THIS runtime ] ──▶ claude
 *
 * Its own dir, port, registry and streams under the service user's home, so
 * nothing it writes collides with the companion's own, and it survives a
 * reboot of /tmp. Its sessions belong to the Mac, not to this server process:
 *   - a restart of the companion, on the same build or a new one, never ends
 *     them: the runtime stops with the server and leaves its CLIs running
 *     (WALNUT_DAEMON_KEEP_SESSIONS; the unit stops its main process only,
 *     KillMode=process in scripts/cloud/ensure-harness.sh), and the next server
 *     takes them over from the registry;
 *   - it starts with the server (startTunnelDaemonAtBoot), not at the Mac's first
 *     connect, so they are looked after while the Mac sleeps.
 *
 * With the experiment `in_process_daemon` off it is a daemon program of its own, as
 * before 2026-12-30; a server that finds that program running takes its dir over.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LocalDaemon } from './local-daemon.js'
import { inProcessDaemonWanted } from './in-process-daemon.js'
import { log } from '../logging/index.js'
import { isProductionDaemonDir, localDaemonDirChoice } from '../lib/daemon-dir.js'

/**
 * Where it lives. `WALNUT_TUNNEL_DAEMON_DIR` is for tests (a throwaway dir).
 *
 * Keyed by the credential's `daemonKey`: the immutable id of the Mac that owns
 * it (machine-credentials.ts), never its name, so two Macs can never share a
 * daemon, its sessions or its streams, and re-pairing a name inherits none. A
 * credential minted before ownership was recorded (no key) keeps the dir it
 * always had, so a box's running sessions survive the upgrade that introduced
 * the keying, and so does the Mac that adopts it.
 */
export function tunnelDaemonDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir(), owner?: string): string {
  const base = env.WALNUT_TUNNEL_DAEMON_DIR || path.join(home, '.local', 'state', 'open-walnut', 'primary-daemon')
  if (owner === undefined) return base
  // Device ids (and the names an earlier build keyed by) are
  // [A-Za-z0-9][A-Za-z0-9_.-]{0,63}; anything else never names a dir.
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(owner)) throw new Error(`the key of the tunnel's Walnut server ${JSON.stringify(owner)} is not a device id`)
  return path.join(`${base}.by-device`, owner, 'daemon')
}

/** Its streams: beside a keyed dir, or `<dir>-streams` for the unkeyed one. */
export function tunnelStreamsDir(dir: string): string {
  return path.basename(dir) === 'daemon' && path.basename(path.dirname(path.dirname(dir))).endsWith('.by-device')
    ? path.join(path.dirname(dir), 'streams')
    : `${dir}-streams`
}

/**
 * The dir must be neither the production default nor the replica's own daemon
 * dir: sharing either is exactly the two-servers-one-daemon state this exists
 * to prevent. Returns the refusal, or null when the dir is safe.
 */
export function tunnelDaemonDirRefusal(dir: string, replicaDaemonDir: string): string | null {
  const resolved = path.resolve(dir)
  if (isProductionDaemonDir(resolved)) return `the dir of the tunnel's Walnut server ${dir} is the default Walnut server dir`
  if (resolved === path.resolve(replicaDaemonDir)) return `the dir of the tunnel's Walnut server ${dir} is this companion's own Walnut server dir`
  return null
}

/** What the tunnel daemon is started with, on top of the replica's own env. */
export function tunnelDaemonEnv(dir: string): Record<string, string | undefined> {
  return {
    // Its CLIs work for the Mac: nothing in them may believe it is the replica,
    // so every role fact of the box goes (a cloud placement without the cloud
    // flag would even refuse to boot).
    WALNUT_CLOUD_MODE: undefined,
    WALNUT_ROLE: undefined,
    WALNUT_PLACEMENT: undefined,
    WALNUT_CAPABILITIES: undefined,
    // An explicit streams dir: an inherited WALNUT_STREAMS_DIR (the replica's
    // own daemon's, in tests) must not be shared.
    WALNUT_STREAMS_DIR: tunnelStreamsDir(dir),
    // Exiting (a replacement on a new build) leaves the CLIs to the successor.
    WALNUT_DAEMON_KEEP_SESSIONS: '1',
  }
}

const instances = new Map<string, LocalDaemon>()

/** The tunnel daemon for one owner, created on first use (that owner's first tunnel connect). */
export function getTunnelDaemon(owner?: string): LocalDaemon {
  const dir = tunnelDaemonDir(process.env, os.homedir(), owner)
  const existing = instances.get(dir)
  if (existing) return existing
  const refusal = tunnelDaemonDirRefusal(dir, localDaemonDirChoice().dir)
  if (refusal) throw new Error(refusal)
  // A named binary (tests) is a program by definition.
  const binaryPath = process.env.WALNUT_TUNNEL_DAEMON_BINARY || undefined
  const daemon = new LocalDaemon({
    daemonDir: dir,
    persistent: true,
    binaryPath,
    inProcess: binaryPath ? undefined : inProcessDaemonWanted,
    beside: true,
    envOverrides: tunnelDaemonEnv(dir),
    // Its record names the Mac, whose pushes come through this replica: never a reason to
    // keep an old build here (daemon-shared.ts). A replica on a new build replaces it.
    soleManager: true,
  })
  instances.set(dir, daemon)
  return daemon
}

/** Start it if needed; resolves to its loopback ws URL. */
export async function ensureTunnelDaemon(owner?: string): Promise<string> {
  const daemon = getTunnelDaemon(owner)
  await daemon.ensureRunning()
  const url = daemon.wsUrl
  if (!url) throw new Error('the tunnel\'s Walnut server has no port after starting')
  return url
}

/**
 * The server's boot: the paired Mac's runtime starts with the server when it ran here before (its
 * dir exists), so the Mac's sessions have it while the Mac is away. As a program it outlived the
 * server and needs no start. Never throws: the Mac's next connect starts it again.
 */
export async function startTunnelDaemonAtBoot(): Promise<void> {
  try {
    if (process.env.WALNUT_TUNNEL_DAEMON_BINARY || !(await inProcessDaemonWanted())) return
    const { primaryMachineCredential } = await import('../core/machine-credentials.js')
    const cred = await primaryMachineCredential()
    if (!cred || !fs.existsSync(tunnelDaemonDir(process.env, os.homedir(), cred.daemonKey))) return
    await ensureTunnelDaemon(cred.daemonKey)
  } catch (err) {
    log.session.warn('the paired Mac\'s session runtime did not start with the server; its next connect starts it', { error: err instanceof Error ? err.message : String(err) })
  }
}

export function resetTunnelDaemonForTest(): void {
  instances.clear()
}
