/**
 * Where a cloud companion keeps the runtime its paired Walnut drives (providers/cloud-tunnel-daemon.ts):
 * its own module, so the process manager that looks for programs left over on a machine
 * (providers/old-programs-core.ts) names the same dirs without the server code around them.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Device ids (and the names an earlier build keyed by): anything else never names a dir. */
const OWNER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

function baseDir(env: NodeJS.ProcessEnv, home: string): string {
  return env.WALNUT_TUNNEL_DAEMON_DIR || path.join(home, '.local', 'state', 'open-walnut', 'primary-daemon')
}

/** The dir of `owner`'s runtime, or the unkeyed one of a credential from before owners were recorded. */
export function tunnelDaemonDir(env: NodeJS.ProcessEnv, home: string, owner?: string): string {
  const base = baseDir(env, home)
  if (owner === undefined) return base
  if (!OWNER.test(owner)) throw new Error(`the key of the tunnel's Walnut server ${JSON.stringify(owner)} is not a device id`)
  return path.join(`${base}.by-device`, owner, 'daemon')
}

/** Every such dir this account may hold: the unkeyed one, and each owner's that exists. */
export function tunnelDaemonDirs(env: NodeJS.ProcessEnv, home: string): string[] {
  let owners: string[] = []
  try { owners = fs.readdirSync(`${baseDir(env, home)}.by-device`).filter((n) => OWNER.test(n)) } catch { /* none */ }
  return [tunnelDaemonDir(env, home), ...owners.map((o) => tunnelDaemonDir(env, home, o))]
}
