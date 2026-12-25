/**
 * WALNUT_REHEARSAL_OFFLINE=1: a leader-switch rehearsal's machine B, nothing else.
 *
 * Only the rehearsal sets it (scripts/leader-switch/mac-dial.ts agentEnvFor, which real-world.ts passes on to B's daemon and
 * servers). B runs in a sandbox that refuses the keychain program and every outward connection (run c7a0ba: B's daemon was
 * denied /usr/bin/security and *:443). With it set, Walnut asks no keychain and probes nothing outside the host:
 *  - the Claude Code sign-in check (providers/claude-check-core.ts keychainHas) and the subscription probe
 *    (core/claude-cli-detect.ts probeKeychain) give no keychain answer and run no program;
 *  - host.facts runs as `{network:false}`, and host.endpoint answers without connecting: it ASSUMES the model endpoint is
 *    reachable (`reachable: true` with `notProbed`), which is what a rehearsal's stand-in sessions need (providers/host-facts-core.ts).
 *  - a boot guard compares the account's own Walnut folders by name, without looking at them (rehearsalOutside).
 * The self-contained factories (the *-core.ts files) test the same name on their own `deps.env`. A real user never has it set,
 * so nothing changes for them. tests/utils/rehearsal-offline-ratchet.test.ts keeps every keychain program call of src behind it.
 */
import path from 'node:path'

export const REHEARSAL_OFFLINE_ENV = 'WALNUT_REHEARSAL_OFFLINE'

export function rehearsalOffline(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[REHEARSAL_OFFLINE_ENV] === '1'
}

/**
 * What a program of B started with an environment made afresh keeps of the rehearsal: the daemon starts a host server with a
 * short list of names (daemon-standalone.ts baseEnv), and without these it was an ordinary Walnut server inside the sandbox
 * (run 3c7e5e on a Mac: during the switch back it read the account's own data folders and ran /usr/bin/security). Nothing
 * outside a rehearsal.
 */
export const REHEARSAL_KEPT_ENV = [
  REHEARSAL_OFFLINE_ENV, 'WALNUT_REHEARSAL_ROOT', 'WALNUT_REHEARSAL_PIDS', 'WALNUT_REHEARSAL_TRAP', 'WALNUT_REHEARSAL_TRAP_RULES', 'BUN_OPTIONS',
  'WALNUT_PS_PROGRAM', 'WALNUT_LSOF_PROGRAM', 'WALNUT_STALL_RECORDER', 'WALNUT_NO_UPDATE_CHECK', 'WALNUT_PRICE_REFRESH',
] as const

export function rehearsalChildEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!rehearsalOffline(env)) return {}
  return Object.fromEntries(REHEARSAL_KEPT_ENV.flatMap((k) => (env[k] === undefined ? [] : [[k, env[k]!]])))
}

/**
 * Whether `p` is a path a rehearsal's B may not look at on disk: outside the run's root (WALNUT_REHEARSAL_ROOT). A guard that asks
 * "is this the account's own Walnut?" compares such a path by its name there: resolving it opens the folder, which the sandbox
 * refuses (run 3c7e5e: a host replica's start resolved /tmp/open-walnut, ~/.open-walnut and ~/.cache/open-walnut). False outside a rehearsal.
 */
export function rehearsalOutside(p: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!rehearsalOffline(env)) return false
  const plain = (x: string) => path.resolve(x).replace(/^\/private\/tmp(?=\/|$)/, '/tmp')
  const root = env.WALNUT_REHEARSAL_ROOT
  if (!root) return true
  const rel = path.relative(plain(root), plain(p))
  return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
}
