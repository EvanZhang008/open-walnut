/**
 * Whose production dir this is: the one data dir (Walnut home) whose server may START the process
 * manager of a production Walnut server dir (lib/daemon-dir.ts isProductionDaemonDir), by taking its
 * instance lock, its registry and its triggers.
 *
 * 2026-12-28: a test script in a session set a data dir of its own and inherited WALNUT_DAEMON_DIR,
 * the production dir. It tried to start until a deploy let go of the lock for a moment, took it, and
 * ran production's sessions and triggers in its own process under a clock it had moved by days. The
 * new version and the one put back both found the dir taken: production was down for 10 minutes.
 * Every process a session starts inherits that dir, so the dir alone never says who may own it.
 *
 * The dir keeps the answer in a small file (OWNER_HOME_FILE), written by each start that was allowed.
 * A start by another data dir is refused while the recorded one still exists. A dir with no record
 * (an install from before it) takes the first server that is not a session's child, so an install
 * with a data dir of its own keeps working across the update. An isolated dir is never asked.
 *
 * Pure but for the record's own read and write; bundled into the process manager, so it imports no
 * constants.ts.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isMacGuarded } from '../core/hosts/mac-places.js'

export const OWNER_HOME_FILE = 'daemon.home'

export interface OwnerHomeRecord {
  /** The data dir whose server last started this dir's process manager. */
  home: string
  /** Written by a service the launcher runs: then it decides for a session's child with the default data dir too. */
  service?: true
}

export interface DirStart {
  dir: string
  /** The data dir of the server that wants to start here; '' when nothing names one (a host's own program). */
  home: string
  /** The dir is a production one. */
  production: boolean
  /** The service launcher runs this process: whatever data dir it serves (a leader switch changes it), it is the owner. */
  service?: boolean
  /** The account's default data dir (~/.open-walnut). */
  defaultHome: string
  /** This process was started inside a session, whose env names the dir. */
  fromSession: boolean
}

function real(p: string): string {
  const resolved = path.resolve(p)
  // A data dir in a place macOS guards: opening it may wait on a dialog, so it is compared as text.
  if (isMacGuarded(resolved, os.homedir())) return resolved
  try { return fs.realpathSync(resolved) } catch { return resolved }
}

/** The same dir, links followed. */
export function samePlace(a: string, b: string): boolean { return real(a) === real(b) }

export function readOwnerHome(dir: string): OwnerHomeRecord | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, OWNER_HOME_FILE), 'utf8')) as Partial<OwnerHomeRecord>
    if (typeof raw?.home !== 'string' || !path.isAbsolute(raw.home)) return null
    return { home: raw.home, ...(raw.service === true ? { service: true as const } : {}) }
  } catch { return null }
}

/** Why this process must not start the dir's process manager, or null when it may. */
export function dirStartRefusal(s: DirStart, recorded: OwnerHomeRecord | null = readOwnerHome(s.dir), exists: (p: string) => boolean = fs.existsSync): string | null {
  if (!s.production || s.service || !s.home) return null
  const mine = real(s.home)
  const owner = recorded && exists(recorded.home) ? recorded : null
  if (owner && mine === real(owner.home)) return null
  // A service's record outlives it (an uninstall), so only a session's child is held to it.
  if (mine === real(s.defaultHome) && !(owner?.service && s.fromSession)) return null
  if (!owner && !s.fromSession) return null
  const whose = owner ? `it belongs to the Walnut whose data dir is ${owner.home}` : `this process was started inside a session of the Walnut it belongs to`
  return `Refusing to start in the production Walnut server dir ${s.dir} with the data dir ${s.home}: ${whose}.`
    + ' Set WALNUT_DAEMON_DIR to a dir of its own for this one, as a test or sandbox server does.'
    + (owner ? ` If you moved your data here, rename or remove ${owner.home} first.` : '')
}

/** Records an allowed start. A visit by the default data dir leaves another one's record as it is. */
export function recordOwnerHome(s: DirStart, noteWrite?: (file: string, bytes: number) => void): void {
  if (!s.production || !s.home) return
  const had = readOwnerHome(s.dir)
  const home = path.resolve(s.home)
  if (had && had.home === home && !!had.service === !!s.service) return
  if (had && !s.service && real(home) === real(s.defaultHome) && real(had.home) !== real(home) && fs.existsSync(had.home)) return
  const file = path.join(s.dir, OWNER_HOME_FILE)
  const record: OwnerHomeRecord = { home, ...(s.service ? { service: true as const } : {}) }
  const text = `${JSON.stringify(record)}\n`
  try {
    fs.writeFileSync(`${file}.${process.pid}.tmp`, text, { mode: 0o600 })
    noteWrite?.(file, Buffer.byteLength(text))
    fs.renameSync(`${file}.${process.pid}.tmp`, file)
  } catch { /* the next start writes it; until then the dir reads as unrecorded */ }
}

/** A session's child: the env a session gives everything it starts. */
export function startedInSession(env: NodeJS.ProcessEnv): boolean {
  return !!(env.WALNUT_SESSION_ID || env.WALNUT_AGENT_SOCKET || env.WALNUT_TASK_DIR)
}
