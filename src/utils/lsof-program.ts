/**
 * The `lsof` program: on a Mac by its path, /usr/sbin/lsof, because a server's PATH need not hold /usr/sbin (2026-12-25, a leader
 * switch rehearsal on a Mac: the switch back asked which sessions still run in the data home, found no `lsof`, and refused); by its
 * name elsewhere, where distributions keep it in different folders.
 *
 * WALNUT_LSOF_PROGRAM names another one: only the leader-switch rehearsal on a Mac sets it (scripts/leader-switch/mac-dial.ts), to a
 * script that records its pid and runs the system's. A value that is not an absolute path is ignored.
 * tests/utils/lsof-program-ratchet.test.ts keeps every bare `lsof` of src behind this.
 */
export const LSOF_PROGRAM_ENV = 'WALNUT_LSOF_PROGRAM'
export const MAC_LSOF = '/usr/sbin/lsof'

export function lsofProgram(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const v = env[LSOF_PROGRAM_ENV]
  if (v && v.startsWith('/')) return v
  return platform === 'darwin' ? MAC_LSOF : 'lsof'
}
