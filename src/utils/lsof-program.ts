/**
 * The `lsof` program: on a Mac by its path, /usr/sbin/lsof, because a server's PATH need not hold /usr/sbin (2026-12-25, a leader
 * switch rehearsal on a Mac: the switch back asked which sessions still run in the data home, found no `lsof`, and refused); by its
 * name elsewhere, where distributions keep it in different folders.
 *
 * WALNUT_LSOF_PROGRAM names another one: only the leader-switch rehearsal on a Mac sets it (scripts/leader-switch/mac-dial.ts), to a
 * script that records its pid and runs the system's. A value that is not an absolute path, or one outside a rehearsal, is ignored.
 * tests/utils/lsof-program-ratchet.test.ts keeps every bare `lsof` of src behind this.
 */
import { rehearsalOffline } from './rehearsal-offline.js'

export const LSOF_PROGRAM_ENV = 'WALNUT_LSOF_PROGRAM'
export const MAC_LSOF = '/usr/sbin/lsof'

/** The lsof a rehearsal names, or null: outside a rehearsal (WALNUT_REHEARSAL_OFFLINE) the name is ignored. */
export function lsofNamed(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env[LSOF_PROGRAM_ENV]
  return rehearsalOffline(env) && v && v.startsWith('/') ? v : null
}

export function lsofProgram(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  return lsofNamed(env) ?? (platform === 'darwin' ? MAC_LSOF : 'lsof')
}
