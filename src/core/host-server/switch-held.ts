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
 * service has no config copy yet when the manager first configures it.
 *
 * It is the OLD leader's program (its checkout, its build), so it is held only while it runs there and only until this
 * server's first quiet window (switchHold): one that stops, restarts, falls back or goes quiet, the window's end, Retry,
 * and a spec the manager would send differently all send the manager's own program, as any update does, so the host
 * heals by itself (review of 2026-12-01: held for good, a dead one waited for Retry).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { HostRecord, WorkingProgram } from './manager-types.js'
import { updateHold, type UpdateHold, type UpdateHoldInput } from './update-hold.js'
import { witnessDoorOf } from './replica-run.js'

/** The words of the switch's settings its service follows with no config copy (replica/leader-switch-settings.ts). */
export const SWITCH_WORDS = ['leaderRelay', 'dialLeaderDoor'] as const

/** What the old leader set up on its own machine, as its ticket carries it: the program, its port, its settings. */
export interface SwitchServiceRun extends WorkingProgram {
  port: number
  settings: Record<string, unknown>
  /** The row of the new leader's config its manager acts through for that machine (leader/switch/old-machine-rows.ts). */
  rowKey?: string
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const env = (v: unknown): v is Record<string, string> => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string')

/** A ticket's `oldMachineService` that holds a program to send as it is (anything else is not taken over). */
export function validSwitchServiceRun(v: unknown): v is SwitchServiceRun {
  const r = v as Partial<SwitchServiceRun> | null
  return !!r && typeof r === 'object' && typeof r.id === 'string' && !!r.id && typeof r.command === 'string' && !!r.command && strings(r.args) && env(r.env)
    && typeof r.cwd === 'string' && typeof r.log === 'string' && Number.isInteger(r.port) && r.port! > 0 && r.port! <= 65_535
    && (r.fallback === undefined || (!!r.fallback && strings(r.fallback.args) && env(r.fallback.env)))
    && !!r.settings && typeof r.settings === 'object' && (r.rowKey === undefined || (typeof r.rowKey === 'string' && !!r.rowKey))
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
  const { port, settings, rowKey: _row, ...program } = run
  const door = witnessDoorOf(program.env)
  all[rowKey] = { publicPort: port, working: program, fromSwitch: { switchId, settings: switchWords(settings) }, ...(door ? { witnessDoor: door } : {}) }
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

/** What the manager reads of the switch's program on that host, from its daemon's status (manager.ts switchHeld). */
export interface SwitchProgramLook {
  /** It reports: fresh, from the process the daemon runs now, the switch's own build when the report names one. */
  reports: boolean
  /** Its daemon keeps it off while that machine still leads this Walnut (host-server-core.ts `held`). */
  held: boolean
  /** Its daemon starts or runs it and it has not reported (yet), nor fell back to the plain host server. */
  settingUp: boolean
}

/** Why a switch's program is not held: it does not run there, or the manager would send it otherwise. */
export type SwitchHold = UpdateHold | { hold: false; why: 'not-running' | 'sent-differently' }

/**
 * Whether the manager sends the switch's program as it runs, and until when. Only while it runs there: it reports, or
 * its daemon keeps it off while that machine still leads, or it is still setting up at the first look (`firstLook`:
 * once, so one that never answers is replaced at the next). Only while the manager would send it as it is
 * (`sentAsIs`: a placed plugin backend or copies turned off change its env, and its daemon would restart it anyway).
 * Then as long as update-hold.ts holds any working program: until this server's first quiet window, at most its cap.
 */
export function switchHold(i: { look: SwitchProgramLook; firstLook: boolean; sentAsIs: boolean } & Omit<UpdateHoldInput, 'workingReports'>): SwitchHold {
  if (i.retry) return { hold: false, why: 'retry' }
  if (!(i.look.reports || i.look.held || (i.look.settingUp && i.firstLook))) return { hold: false, why: 'not-running' }
  if (!i.sentAsIs) return { hold: false, why: 'sent-differently' }
  return updateHold({ ...i, workingReports: true })
}
