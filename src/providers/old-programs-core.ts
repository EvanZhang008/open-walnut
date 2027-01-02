/**
 * What an earlier setup left running on this machine ('old-programs-v1', `host.oldPrograms`), found by the machine's
 * own Walnut server and told to the Walnut it works for (core/hosts/old-programs-health.ts puts it in Walnut Health).
 *
 * Why: a machine changed over to one Walnut server twice kept an old one running for weeks and nobody was told. On a
 * companion the session program stayed beside the server that had taken its work in. On a shared computer the
 * machine's own server, rightly another Walnut's, still dialled the companion and the relay for the Walnut that had
 * moved out. Each start cleans up what it knows of; only a look at the running machine finds what was missed.
 *
 * Two findings:
 *   - `program`: a second process manager for the same Walnut. One Walnut has one on a machine, so a machine that
 *     was never changed over, with its one program, has nothing to report.
 *   - `duty`: another Walnut's process manager that still does something for this one: a leaving duty
 *     (daemon-leave.ts LEAVING_DUTIES, so a new duty is looked for with no change here), or the host network.
 *
 * Whose a program is comes from records, never a guess: a service set's dir is its Walnut's; beside a set the
 * machine's own server is always another Walnut's (service-set.ts); else the served-walnuts file and the dir's owner
 * record. A program in no production dir (a test's, a sandbox's) is counted in `elsewhere`, never reported.
 *
 * Read only: it lists this account's processes, asks each dir's instance lock who holds it, and reads the small files
 * above. It signals nothing. `togetherMs` says how long both have run, so a version change under way (the old program
 * ending as the new one starts) is told from one that stayed; the asker decides how long is too long.
 */
import fsp from 'node:fs/promises'
import fs from 'node:fs'
import path from 'node:path'
import { DAEMON_BINARY_NAMES } from './daemon-live-sh.js'
import { readDaemonInstanceOwner, type DaemonLockOwnerInfo } from './daemon-instance-lock.js'
import { readOwnerHome } from './daemon-dir-owner.js'
import { LEAVING_DUTIES, type LeavingDutyId } from './daemon-leave.js'
import { parseServes, SERVES_FILE, walnutKeyOf } from './daemon-serves.js'
import { netStateDir } from './net-config-core.js'
import { readSetOwner } from './service-set-choice.js'
import { serviceModeOwner } from '../binary/service-mode.js'
import { isServiceSetId, serviceSet, SERVICE_SETS_SUBDIR, type ServicePlatform } from './service-set.js'
import { SHARED_DAEMON_DIR, USER_DAEMON_SUBDIR } from '../lib/daemon-dir.js'
import { tunnelDaemonDirs } from '../lib/tunnel-daemon-dir.js'
import { psProgram } from '../utils/ps-program.js'

export interface OldProgram {
  kind: 'program' | 'duty'
  pid: number
  /** When that program started, epoch ms; null when it could not be read. */
  startedAt: number | null
  /** Where its files are. */
  dir: string
  /** How long it has run beside the Walnut server that replaced it. */
  togetherMs: number
  /** `duty` only: what it still does for this Walnut. */
  duty?: LeavingDutyId | 'net'
  /** `program` only: the answering server is itself the old one. */
  self?: true
}

export type OldProgramsAnswer =
  | {
    checked: true
    found: OldProgram[]
    /** Another Walnut's process managers here, rightly running: named, so one taken for another's by mistake can be seen. */
    others: Array<{ pid: number; dir: string }>
    elsewhere: number
  }
  /** Not a look that found nothing: this runtime cannot say. */
  | { checked: false; why: string }

/** A dir a production process manager runs from, and where a service there keeps its state. */
export interface ManagerPlace { dir: string; kind: 'machine' | 'set' | 'tunnel'; setId: string; installRoot: string }

/** Every production dir of this account. `shared`: whether the machine-wide dir in /tmp is this process's to look at. */
export function managerPlaces(o: { home: string; uid: number; platform: ServicePlatform; shared: boolean; env?: NodeJS.ProcessEnv }): ManagerPlace[] {
  const installRoot = serviceSet(o.platform, o.home).installRoot
  const at = (dir: string, kind: ManagerPlace['kind']): ManagerPlace => ({ dir, kind, setId: '', installRoot })
  let ids: string[] = []
  try { ids = fs.readdirSync(path.join(o.home, SERVICE_SETS_SUBDIR)).filter(isServiceSetId) } catch { /* no set */ }
  return [
    ...(o.shared ? [at(SHARED_DAEMON_DIR, 'machine')] : []),
    at(path.join(o.home, USER_DAEMON_SUBDIR), 'machine'),
    ...ids.map((id): ManagerPlace => {
      const set = serviceSet(o.platform, o.home, id, { uid: o.uid })
      return { dir: set.runtimeDir, kind: 'set', setId: id, installRoot: set.installRoot }
    }),
    ...tunnelDaemonDirs(o.env ?? {}, o.home).map((dir) => at(dir, 'tunnel')),
  ]
}

/** How long the served record keeps a Walnut it has not seen (served-walnuts-core.ts KEEP_MS). */
const SERVES_KEEP_MS = 7 * 24 * 3600_000

export interface ProcessLine { pid: number; args: string; startedAt: number | null }

const NAMES = [...DAEMON_BINARY_NAMES, 'daemon.cjs', 'daemon-standalone.ts', 'daemon-standalone.js', 'daemon', 'walnut-core', 'walnut']
  .map((n) => n.replace(/\./g, '\\.')).join('|')
/** The program itself (a runtime before it at most), never a shell or an editor whose arguments name one. A path may hold a space. */
const MANAGER = new RegExp(`^(?:\\S*(?:bun|node)\\S* )?((?:/(?:(?! -).)*)?/)?(?:${NAMES}) (?:__daemon )?--(start|service)(?: |$)`)

/** A process manager that is a program of its own, by its command line: the dir it was started from and how. */
export function managerProgram(args: string): { from: string; service: boolean } | null {
  const m = MANAGER.exec(args)
  return m ? { from: (m[1] ?? '').replace(/\/+$/, ''), service: m[2] === 'service' } : null
}

/** One running process manager. `program`: on its own, not inside a Walnut server. */
interface Manager { pid: number; program: boolean; service: boolean; startedAt: number | null; places: ManagerPlace[] }

export interface OldProgramsDeps {
  home: string
  uid: number
  platform: ServicePlatform
  env: NodeJS.ProcessEnv
  /** This runtime: its dir, its set ('' the default), when it started, whether a Walnut server holds it. */
  self: { pid: number; dir: string; setId: string; startedAt: number; inServer: boolean; service?: boolean }
  /** Whether the machine-wide dir is this account's own process's (daemon-shared-places.ts). */
  shared: () => Promise<boolean>
  /** child_process.execFile (ps, where there is no /proc). */
  execFile: (file: string, args: string[], opts: { timeout: number; maxBuffer: number }, cb: (err: Error | null, stdout: string | Buffer) => void) => unknown
  now?: () => number
  /** Tests: the process list and who holds a dir's lock. */
  processes?: (also: ReadonlySet<number>) => Promise<ProcessLine[]>
  holder?: (dir: string) => Promise<DaemonLockOwnerInfo | null>
}

/** `[[dd-]hh:]mm:ss` (ps etime) in ms. */
export function etimeMs(text: string): number | null {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim())
  return m ? (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : null
}

const real = (dir: string): Promise<string> => fsp.realpath(dir).catch(() => path.resolve(dir))

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const v = JSON.parse(await fsp.readFile(file, 'utf8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
  } catch { return null }
}

const list = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [])

/** Another Walnut's host network still lets this Walnut in, or is this one's alone: nobody on it, and only this one's relays. */
export function netStillOurs(theirs: Record<string, unknown> | null, ours: Record<string, unknown> | null): boolean {
  if (!theirs || !ours) return false
  const lead = new Set(list(ours.members).filter((m) => m.accept === true).map((m) => m.id))
  if (list(theirs.members).some((m) => m.accept === true && lead.has(m.id))) return true
  const urls = (v: unknown): string[] => (Array.isArray(v) ? v.map((r) => String(r).replace(/\/+$/, '')) : [])
  const own = new Set(urls(ours.relays))
  const relays = urls(theirs.relays)
  return list(theirs.members).length === 0 && list(theirs.phones).length === 0 && relays.length > 0 && relays.every((r) => own.has(r))
}

export function createOldPrograms(deps: OldProgramsDeps) {
  const now = deps.now ?? (() => Date.now())

  /** This account's process managers by command line, and the processes of `also` (a server that holds one inside). Throws when the processes cannot be read: no list is not an empty one. */
  async function processes(also: ReadonlySet<number>): Promise<ProcessLine[]> {
    const names = await fsp.readdir('/proc').catch(() => null)
    if (names) {
      const pids = names.filter((n) => /^\d+$/.test(n))
      const up = Number((await fsp.readFile('/proc/uptime', 'utf8')).split(' ')[0]) * 1000
      const out: ProcessLine[] = []
      for (let i = 0; i < pids.length; i += 64) {
        await Promise.all(pids.slice(i, i + 64).map(async (n) => {
          try {
            if ((await fsp.stat(`/proc/${n}`)).uid !== deps.uid) return
            const args = (await fsp.readFile(`/proc/${n}/cmdline`, 'utf8')).replace(/\0+$/, '').replace(/\0/g, ' ')
            if (!managerProgram(args) && !also.has(Number(n))) return
            const stat = await fsp.readFile(`/proc/${n}/stat`, 'utf8')
            // Field 22, in hundredths of a second since boot; the name in parentheses before it may hold spaces.
            const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19])
            out.push({ pid: Number(n), args, startedAt: Number.isFinite(ticks) && Number.isFinite(up) ? now() - (up - ticks * 10) : null })
          } catch { /* gone meanwhile */ }
        }))
      }
      return out
    }
    return new Promise((resolve, reject) => {
      deps.execFile(psProgram(), ['-axww', '-o', 'pid=', '-o', 'uid=', '-o', 'etime=', '-o', 'args='], { timeout: 15_000, maxBuffer: 16 << 20 }, (err, stdout) => {
        if (err) { reject(err); return }
        const out: ProcessLine[] = []
        for (const line of String(stdout).split('\n')) {
          const m = /^\s*(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(line)
          if (!m || Number(m[2]) !== deps.uid || (!managerProgram(m[4]!) && !also.has(Number(m[1])))) continue
          const age = etimeMs(m[3]!)
          out.push({ pid: Number(m[1]), args: m[4]!, startedAt: age === null ? null : now() - age })
        }
        resolve(out)
      })
    })
  }

  async function managers(places: ManagerPlace[]): Promise<{ all: Manager[]; elsewhere: number }> {
    const holder = deps.holder ?? ((dir: string) => readDaemonInstanceOwner({ runtimeDir: dir, uid: deps.uid }))
    const held = await Promise.all(places.map(async (place) => ({
      place, realDir: await real(place.dir), by: await holder(place.dir),
      pidFile: Number((await fsp.readFile(path.join(place.dir, 'daemon.pid'), 'utf8').catch(() => '')).trim() || 0),
    })))
    const lines = await (deps.processes ?? processes)(new Set(held.flatMap((h) => (h.by ? [h.by.pid] : []))))
    const byPid = new Map<number, Manager>()
    const lineOf = new Map(lines.map((l) => [l.pid, l]))
    for (const { place, by } of held) {
      // (One that only keeps the dir from an older release is no answer here: it runs from another dir, where it is found.)
      if (!by) continue
      const line = lineOf.get(by.pid)
      const m = byPid.get(by.pid) ?? {
        pid: by.pid, program: !by.inProcess, service: by.service === true || (!!line && managerProgram(line.args)?.service === true),
        startedAt: line?.startedAt ?? null, places: [],
      }
      m.places.push(place)
      byPid.set(by.pid, m)
    }
    const started = await Promise.all(lines.map(async (l) => {
      const p = managerProgram(l.args)
      return { l, p, from: p?.from ? await real(p.from) : null }
    }))
    let elsewhere = 0
    // A program whose lock does not answer (it hangs, or is from before the lock) is placed by where it was started from.
    for (const { l, p, from } of started) {
      if (!p || byPid.has(l.pid) || l.pid === deps.self.pid) continue
      const place = held.find((h) => h.pidFile === l.pid)?.place
        ?? held.find((h) => h.realDir === from)?.place
        ?? (p.service ? places.find((x) => x.kind !== 'tunnel' && p.from.startsWith(`${x.installRoot}/`)) : undefined)
      if (!place) { elsewhere++; continue }
      byPid.set(l.pid, { pid: l.pid, program: true, service: p.service, startedAt: l.startedAt, places: [place] })
    }
    return { all: [...byPid.values()], elsewhere }
  }

  /**
   * A Walnut other than `ours` uses the dir, by its records. Seen over a week ago counts as no more (the served
   * record's own rule; a program nobody uses never rewrites its file, so the age is judged here).
   */
  async function servesAnother(dir: string, ours: ReadonlySet<string>, keepMs = SERVES_KEEP_MS): Promise<boolean> {
    const owner = readOwnerHome(dir)
    // A host's service records its follower's own data dir there, which names no Walnut: the served ones then say.
    const follower = !!owner && path.resolve(owner.home).startsWith(path.join(deps.home, path.dirname(SERVICE_SETS_SUBDIR)) + path.sep)
    if (owner && !follower && !ours.has(walnutKeyOf(owner.home))) return true
    const serves = parseServes(await fsp.readFile(path.join(dir, SERVES_FILE), 'utf8').catch(() => ''))
    return Object.entries(serves?.walnuts ?? {}).some(([k, seen]) => !ours.has(k) && seen > now() - keepMs)
  }

  /**
   * The machine's own server is another Walnut's, seen from one that also has a set here. Its install's record says
   * whose it is; with none, a Walnut it ever served does, however long ago: a set is made only for a Walnut that came
   * later (service-set-choice.ts), so the one that was there first may just be away.
   */
  async function defaultIsAnothers(dir: string, walnutId: string | null | undefined, ours: ReadonlySet<string>): Promise<boolean> {
    const root = serviceSet(deps.platform, deps.home).installRoot
    const mode = serviceModeOwner(root)
    const owner = await readSetOwner(root) ?? (mode === 'none' ? null : mode.owner)
    return owner !== null ? owner !== walnutId : servesAnother(dir, ours, Infinity)
  }

  /** What `m`, another Walnut's, still does for the Walnut of `keys`. */
  async function duties(m: Manager, keys: readonly string[]): Promise<Array<LeavingDutyId | 'net'>> {
    const found = new Set<LeavingDutyId | 'net'>()
    for (const place of m.places) {
      const state = m.service ? place.installRoot : place.dir
      const bases = { dir: place.dir, state, tmp: m.service ? state : path.join(deps.home, '.open-walnut', 'tmp') }
      for (const [id, duty] of Object.entries(LEAVING_DUTIES) as Array<[LeavingDutyId, (typeof LEAVING_DUTIES)[LeavingDutyId]]>) {
        for (const key of keys) {
          const kept = await readJson(path.join(bases[duty.kept.base], duty.kept.file(key)))
          if (kept && duty.kept.on(kept)) found.add(id)
        }
      }
      // Only a set has a host network of its own; without one the machine's is this Walnut's to use.
      if (deps.self.setId && place.setId !== deps.self.setId && place.kind !== 'tunnel') {
        const net = (setId: string) => readJson(path.join(netStateDir({ serviceStateDir: '/', prodDaemon: true, daemonDir: '/', home: deps.home, setId }), 'config.json'))
        if (netStillOurs(await net(place.setId), await net(deps.self.setId))) found.add('net')
      }
    }
    return [...found]
  }

  /**
   * What is left over here, for the Walnut whose state this server keeps under `keys` and which `walnutId` names.
   * `alsoOurs`: the keys of data dirs of this Walnut's own servers here, which an older build filed as Walnuts of their own.
   */
  async function look(asker: { keys: readonly string[]; alsoOurs?: readonly string[]; walnutId?: string | null }): Promise<OldProgramsAnswer> {
    const places = managerPlaces({ home: deps.home, uid: deps.uid, platform: deps.platform, shared: await deps.shared(), env: deps.env })
    const own = await real(deps.self.dir)
    const here = (await Promise.all(places.map(async (p) => ((await real(p.dir)) === own ? p : null)))).find((p) => p !== null)
    if (!here) return { checked: false, why: 'this Walnut server runs in a dir of its own (a test or a sandbox), so the machine is not its to look at' }
    if (asker.keys.length === 0) return { checked: false, why: 'no Walnut is named on this link' }
    const { all, elsewhere } = await managers(places)
    const ours = new Set([...asker.keys, ...(asker.alsoOurs ?? [])])
    const at = now()
    const together = (m: Manager) => Math.max(0, at - Math.max(m.startedAt ?? 0, deps.self.startedAt))
    const found: OldProgram[] = []
    const others: Array<{ pid: number; dir: string }> = []
    const program = (m: Manager, self: boolean) => found.push(self
      ? { kind: 'program', pid: deps.self.pid, startedAt: deps.self.startedAt, dir: deps.self.dir, togetherMs: together(m), self: true }
      : { kind: 'program', pid: m.pid, startedAt: m.startedAt, dir: m.places[0]!.dir, togetherMs: together(m) })
    for (const m of all) {
      if (m.pid === deps.self.pid) continue
      const place = m.places[0]!
      if (here.kind === 'tunnel' || place.kind === 'tunnel') {
        // Only a companion has a tunnel dir, and its one server runs both the runtime of its own sessions and that of
        // each paired Walnut, all in its process or all as programs: once one is in the server, a program is left over.
        if (deps.self.inServer && m.program) program(m, false)
        else if (!deps.self.inServer && !m.program) program(m, true)
        continue
      }
      const theirs = here.setId
        ? place.setId !== here.setId
        : place.setId ? !asker.walnutId || asker.walnutId.slice(0, 16) !== place.setId : await servesAnother(place.dir, ours)
      if (theirs) {
        others.push({ pid: m.pid, dir: place.dir })
        for (const duty of await duties(m, asker.keys)) found.push({ kind: 'duty', duty, pid: m.pid, startedAt: m.startedAt, dir: place.dir, togetherMs: together(m) })
      } else if (!here.setId && place.setId && await defaultIsAnothers(here.dir, asker.walnutId, ours)) {
        // This Walnut has a set of its own here, and this link (a second name of the machine) reached the server it
        // moved off, another Walnut's: that one is never an old program of ours, only what it still does for us is.
        const self: Manager = { pid: deps.self.pid, program: !deps.self.inServer, service: deps.self.service === true, startedAt: deps.self.startedAt, places: [here] }
        for (const duty of await duties(self, asker.keys)) found.push({ kind: 'duty', duty, pid: self.pid, startedAt: self.startedAt, dir: here.dir, togetherMs: together(m) })
      // Two for one Walnut: the one on its own is the old one; of two alike, the one this Walnut is not linked to.
      } else program(m, !deps.self.inServer && !m.program)
    }
    return { checked: true, found, others, elsewhere }
  }

  return { look }
}
