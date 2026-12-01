/**
 * The one shape of a host's Walnut service as a daemon runs it (`server.configure`): the environment
 * every host server gets, and the replica program (`web --replica`) with the plain host server as its
 * crash-loop fallback. The leader's host-server manager (manager.ts) sends it to each host; the leader
 * switch sends the same thing to the old leader's own daemon at a handover, so the old machine goes
 * on as an ordinary host of the new leader (core/leader/switch/host-follow.ts).
 */
import { copylessEnv } from './copyless.js'

export interface HostServerEnvInput {
  /** The service's own data dir on that machine (never a leader's home). */
  dataDir: string
  /** Its run dir (logs, scratch): never the daemon's own dir. */
  runDir: string
  port: number
  /** The leader's data dir the service follows (the `home` the daemon keeps the spec under). */
  leaderHome: string
  walnutId: string
  label: string
}

/** The environment of a host server, replica or plain. */
export function hostServerEnvOf(i: HostServerEnvInput): Record<string, string> {
  return {
    OPEN_WALNUT_HOME: i.dataDir,
    // Its own run dir (logs, scratch): never the host daemon's /tmp/open-walnut.
    WALNUT_DAEMON_DIR: i.runDir,
    WALNUT_HOST_SERVER: '1',
    WALNUT_HOST_SERVER_PORT: String(i.port),
    WALNUT_LEADER_HOME: i.leaderHome,
    WALNUT_WALNUT_ID: i.walnutId,
    WALNUT_HOST_LABEL: i.label,
    WALNUT_NO_AUTO_UPDATE: '1',
  }
}

export interface ProgramRun { args: string[]; env: Record<string, string>; fallback?: { args: string[]; env: Record<string, string> } }

/**
 * What runs: the replica (`web --replica`) with the plain host server as its fallback, or the plain
 * host server alone. `prefix`: the program's own leading args (the CLI entry, for a Node).
 */
export function hostProgramRun(o: { prefix: readonly string[]; env: Record<string, string>; replica: boolean; hostKey: string; gateway: boolean; copyless?: boolean }): ProgramRun {
  const hostServerArgs = [...o.prefix, 'host-server']
  if (!o.replica) return { args: hostServerArgs, env: o.env }
  return {
    args: [...o.prefix, 'web', '--replica'],
    // Its own run dir (hostServerEnvOf): a replica never writes the daemon's dir or /tmp/open-walnut.
    // WALNUT_HOST_KEY: this leader's name for the host, the `host` of the sessions that run there:
    // the replica reads them and their files itself (replica/self-host.ts, WP6), and the
    // console tells a session here from one on the leader (WP7).
    // WALNUT_CAPABILITIES: the replica answers this host's own `walnut` calls while the leader
    // is away (capabilities/host-local-calls.ts), when the daemon can hand them over.
    env: {
      ...o.env, WALNUT_ROLE: 'replica', WALNUT_PLACEMENT: 'host', WALNUT_HOST_KEY: o.hostKey,
      ...(o.gateway ? { WALNUT_CAPABILITIES: 'host-local-calls' } : {}),
      // A host that keeps no copy of the leader's data (copyless.ts, kinds/gate.ts keepsNoCopy).
      ...copylessEnv(o.copyless === true),
    },
    // The daemon runs this by itself after a crash loop (it works while the leader sleeps).
    fallback: { args: hostServerArgs, env: o.env },
  }
}

/** The capability a host replica runs placed plugin backends with (capabilities/plugin-backends.ts). */
export const PLUGIN_BACKENDS_CAPABILITY = 'plugin-backends'

/** `env` with `cap` in its WALNUT_CAPABILITIES list: merged, sorted and deduplicated, never overwritten. */
export function withCapability(env: Record<string, string>, cap: string): Record<string, string> {
  const names = new Set((env.WALNUT_CAPABILITIES ?? '').split(/[\s,]+/).filter(Boolean))
  names.add(cap)
  return { ...env, WALNUT_CAPABILITIES: [...names].sort().join(',') }
}

/**
 * A replica's env with its machine's witness door kept (capability witness-door, capabilities/witness-door.ts): the
 * host service a leader switch leaves on the old machine serves that machine's console on the port its standby held,
 * and with it the witness door that port served, over the same witness root (machine-id.ts witnessRoot, beside
 * WALNUT_MACHINE_ID_FILE when that machine's server set it). Set by the switch (leader/switch/host-follow.ts) and kept
 * by the new leader's manager in its own program for that host (manager.ts, the record's `witnessDoor`). No door: the
 * env as it is.
 */
export function withMachineWitnessDoor(env: Record<string, string>, o: { door: boolean; idFile?: string }): Record<string, string> {
  if (!o.door) return env
  return { ...withCapability(env, 'witness-door'), ...(o.idFile ? { WALNUT_MACHINE_ID_FILE: o.idFile } : {}) }
}

/** The witness door a replica's env opens (withMachineWitnessDoor), as its record keeps it; null: none. */
export function witnessDoorOf(env: Record<string, string>): { idFile?: string } | null {
  if (!(env.WALNUT_CAPABILITIES ?? '').split(/[\s,]+/).includes('witness-door')) return null
  return env.WALNUT_MACHINE_ID_FILE ? { idFile: env.WALNUT_MACHINE_ID_FILE } : {}
}

/** Whether this program is the replica, the only one that runs a plugin's backend (the plain host server and the fallback load none). */
export function runsPluginBackends(p: { args: readonly string[] }): boolean {
  return p.args.includes('--replica')
}

/**
 * A replica program as it runs the plugin backends `ids` names (the leader's placement,
 * plugins/backend-placement.ts): its env takes the capability. The program itself, the same
 * object, when nothing is placed or it is not the replica (the plain host server and the
 * daemon's fallback load no plugin): a spec without a placed plugin is the bytes it was before.
 */
export function withPluginBackends<P extends { args: readonly string[]; env: Record<string, string> }>(p: P, ids: readonly string[]): P {
  if (ids.length === 0 || !runsPluginBackends(p)) return p
  return { ...p, env: withCapability(p.env, PLUGIN_BACKENDS_CAPABILITY) }
}
