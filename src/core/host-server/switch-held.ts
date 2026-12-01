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
 * server's first quiet window (switchHold): one that stops, restarts, falls back or stays silent over two looks 30 s
 * apart, the window's end, Retry, and a spec the manager would send differently all send the manager's own program, as
 * any update does, so the host heals by itself (review of 2026-12-01: held for good, a dead one waited for Retry).
 * The window is a fixed time (30 minutes by default from this server's start): a host that runs the service as its
 * daemon's child restarts once then, about 30 minutes after the switch; a host whose one Walnut service it is does not
 * (manager.ts serviceHolds keeps that one as it runs).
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
  /** Its daemon starts or runs it and it has not reported (yet, or for longer than a report's 20 s), nor fell back. */
  settingUp: boolean
  /** The status read itself failed (timed out, the link busy): it says nothing of the program. */
  readFailed: boolean
}

/**
 * Two looks that cannot tell it runs (a failed read, no fresh report while its daemon runs it), at least this far
 * apart, are a verdict; one is not (a busy link, a service catching up after the switch). The poll comes every 30 s.
 */
export const SWITCH_MISS_MS = 30_000

/** Whether a look cannot tell the program runs, though nothing says it stopped: a verdict only after SWITCH_MISS_MS. */
export function switchLookUnsure(l: SwitchProgramLook): boolean {
  return !l.reports && !l.held && (l.settingUp || l.readFailed)
}

/**
 * Whether the switch's program still counts as running there: it reports, or its daemon keeps it off while that
 * machine leads, or a look cannot tell (switchLookUnsure) within SWITCH_MISS_MS of the first such look in a row
 * (`unsureSince`; null: this is the first). A daemon that says it stopped (restarting, off, fallen back): no.
 */
export function switchRuns(look: SwitchProgramLook, unsureSince: number | null, now: number): boolean {
  return look.reports || look.held || (switchLookUnsure(look) && (unsureSince === null || now - unsureSince < SWITCH_MISS_MS))
}

/**
 * Whether a report's `<version>-<commit>` names build `id` (buildIdOf: sanitized the same way, and a dirty checkout's
 * `-d<6 hex>` after it, which no report carries).
 */
export function reportNamesBuild(reported: string, id: string): boolean {
  const named = reported.replace(/[^A-Za-z0-9._-]/g, '_')
  return id === named || (id.startsWith(named) && /^-d[0-9a-f]{6}$/.test(id.slice(named.length)))
}

/** Why a switch's program is not held: it does not run there, or the manager would send it otherwise. */
export type SwitchHold = UpdateHold | { hold: false; why: 'not-running' | 'sent-differently' }

/**
 * Whether the manager sends the switch's program as it runs, and until when. Only while it runs there (switchRuns: a
 * failed read, one still setting up or a stale report is no verdict until two looks SWITCH_MISS_MS apart find it so; a
 * daemon that says it stopped ends it at once). Only while the manager would send it as
 * it is (`sentAsIs`: a placed plugin backend or copies turned off change its env, and its daemon would restart it
 * anyway). Then as long as update-hold.ts holds any working program: until this server's first quiet window, at most
 * its cap. That window is a fixed time from this server's start (30 minutes by default), not a check for activity: a
 * host that runs it as a daemon child restarts once then, about 30 minutes after the switch; a host whose one Walnut
 * service it is keeps it as it runs (manager.ts serviceHolds) and does not.
 */
export function switchHold(i: { look: SwitchProgramLook; unsureSince: number | null; sentAsIs: boolean } & Omit<UpdateHoldInput, 'workingReports'>): SwitchHold {
  if (i.retry) return { hold: false, why: 'retry' }
  if (!switchRuns(i.look, i.unsureSince, i.now)) return { hold: false, why: 'not-running' }
  if (!i.sentAsIs) return { hold: false, why: 'sent-differently' }
  return updateHold({ ...i, workingReports: true })
}
