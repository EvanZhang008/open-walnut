/**
 * The host service a leader switch leaves on the old machine, taken over by the new leader as it runs
 * (docs/reference/leader-switch.md, "The new leader keeps that service on"). The old leader configures its own daemon
 * with it before its handover (leader/switch/host-follow.ts configureOldMachineHostService), under the new leader's
 * data dir, the home the new leader's manager manages there. That manager would send its own spec (its build, its port)
 * at its first connect, and the daemon would stop the service and start another (host-server-core.ts: a spec that runs
 * differently restarts it): the relay socket gone for a moment, and the sessions' link to the new leader's door cut.
 *
 * So the switch carries what it set up in its ticket (`oldMachineService`), the promotion writes it as the new
 * leader's record of that host (keepSwitchService, the manager's state file), and the manager sends that program as it
 * is (manager.ts switchHeld): the same command, arguments, environment, port, dirs and fallback, so the daemon keeps
 * the process and takes only the settings. The switch's own words in the settings ride along (SWITCH_WORDS): its
 * service has no config copy yet when the manager first configures it. It stays until this server's own build is due
 * there (a newer build waits for its quiet window as any held build does, update-hold.ts) or Retry; then the manager's
 * own program goes out, as any update does.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { HostRecord, WorkingProgram } from './manager-types.js'

/** The words of the switch's settings its service follows with no config copy (replica/leader-switch-settings.ts). */
export const SWITCH_WORDS = ['leaderRelay', 'dialLeaderDoor'] as const

/** What the old leader set up on its own machine, as its ticket carries it: the program, its port, its settings. */
export interface SwitchServiceRun extends WorkingProgram {
  port: number
  settings: Record<string, unknown>
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const env = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string')

/** A ticket's `oldMachineService` that holds a program to send as it is (anything else is not taken over). */
export function validSwitchServiceRun(v: unknown): v is SwitchServiceRun {
  const r = v as Partial<SwitchServiceRun> | null
  return !!r && typeof r === 'object' && typeof r.id === 'string' && !!r.id && typeof r.command === 'string' && !!r.command && strings(r.args) && env(r.env)
    && typeof r.cwd === 'string' && typeof r.log === 'string' && Number.isInteger(r.port) && r.port! > 0 && r.port! <= 65_535
    && (r.fallback === undefined || (!!r.fallback && strings(r.fallback.args) && env(r.fallback.env)))
    && !!r.settings && typeof r.settings === 'object'
}

/** The switch's own words of `settings` (SWITCH_WORDS), the rest dropped: the manager says its own. */
function switchWords(settings: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(SWITCH_WORDS.filter((k) => settings[k] !== undefined).map((k) => [k, settings[k]]))
}

/**
 * The new leader's record of the old machine's host service, under the row its config holds for that machine
 * (`rowKey`): what the switch set up there, kept as its working program (promote.ts, before this home's server starts).
 * Any record that row had goes: the switch's service is what runs there under this home now.
 */
export function keepSwitchService(stateFile: string, rowKey: string, switchId: string, run: SwitchServiceRun): void {
  let all: Record<string, HostRecord> = {}
  try { all = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as Record<string, HostRecord> } catch { /* none yet */ }
  const { port, settings, ...program } = run
  all[rowKey] = { publicPort: port, working: program, fromSwitch: { switchId, settings: switchWords(settings) } }
  fs.mkdirSync(path.dirname(stateFile), { recursive: true })
  const tmp = `${stateFile}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, stateFile)
}

/** The switch's words a spec of `p` carries: the held switch program's (its record's), else none. */
export function switchWordsFor(rec: HostRecord | undefined, p: Pick<WorkingProgram, 'id' | 'command'>): Record<string, unknown> {
  if (!rec?.fromSwitch || !rec.working || rec.working.id !== p.id || rec.working.command !== p.command) return {}
  return rec.fromSwitch.settings
}
