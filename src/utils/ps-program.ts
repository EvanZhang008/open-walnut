/**
 * The `ps` program a caller that names it by path runs: `/bin/ps`, unless WALNUT_PS_PROGRAM names another one.
 *
 * Only the leader-switch rehearsal on a Mac sets it (scripts/leader-switch/mac-dial.ts agentEnvFor): its processes run under
 * `sandbox-exec`, where macOS refuses to run a setuid program (`deny(1) forbidden-exec-sugid`), and `/bin/ps` is setuid root
 * there. The rehearsal's root holds its own ps in a folder of its own (real/mac/prepare.sh: `<root>/psbin/ps`, a script that asks
 * a ps broker outside the sandbox: scripts/leader-switch/mac-ps-broker.ts; no system program is copied). A caller that
 * pins `/bin/ps` (or a PATH of `/bin:/usr/bin`) asks here; a bare `ps` finds it because the daemon puts its folder first
 * on its PATH (psFolderFirst). A value that is not an absolute path is ignored. tests/utils/ps-program-ratchet.test.ts keeps
 * every absolute `/bin/ps` of src behind this.
 */
export const PS_PROGRAM_ENV = 'WALNUT_PS_PROGRAM'

export function psProgram(env: NodeJS.ProcessEnv = process.env): string {
  return psProgramOr('/bin/ps', env)
}

/**
 * WALNUT_PS_PROGRAM when it names one, else `fallback` exactly as the caller ran it before: a caller that ran a bare `ps` on a
 * PATH it pins (`/bin:/usr/bin`) keeps that bare `ps`, and so finds it wherever that machine keeps it, as before.
 */
export function psProgramOr(fallback: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[PS_PROGRAM_ENV]
  return v && v.startsWith('/') ? v : fallback
}

/**
 * `pathValue` with WALNUT_PS_PROGRAM's folder first, so a bare `ps` finds the same program (the daemon's PATH, which it builds
 * with the system folders, and so the setuid /bin/ps, ahead of what it inherited). Unchanged when the override is not set.
 * The folder must hold nothing but that ps and the rehearsal's lsof (`<root>/psbin`): every other name is still looked up as before.
 */
export function psFolderFirst(pathValue: string, env: NodeJS.ProcessEnv = process.env): string {
  const v = env[PS_PROGRAM_ENV]
  if (!v || !v.startsWith('/')) return pathValue
  const dir = v.slice(0, v.lastIndexOf('/')) || '/'
  return [dir, ...pathValue.split(':').filter((d) => d && d !== dir)].join(':')
}
