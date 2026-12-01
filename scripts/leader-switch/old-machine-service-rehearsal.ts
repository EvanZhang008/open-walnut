/**
 * The scenario `old-machine-service` (remote-rehearsal.ts; docs/reference/leader-switch.md, "The new leader keeps that
 * service on" and "takes that service over as it runs"): the machine that leads keeps its Walnut service under the new
 * leader, not stopped and started at the switch. As a daemon's child (this scenario) it restarts once at the end of the
 * new leader's first quiet window, a fixed time (about 30 minutes after the switch), past what this scenario watches.
 *
 *   1. its own row turned off in the config the new leader would hold (`server.enabled: false`): the switch's preflight
 *      refuses with the sentence that names the machine, what would break and the switch to turn on
 *      (old-machine-service.ts), and nothing changes: no switch state, no marker, no switch file at the standby, it
 *      still leads;
 *   2. its row as a carried config holds it (no `server` field: on by default): the switch completes, and from the
 *      commit to 30 s after it and until the console stands that service is one process (its pid file under the old
 *      machine's daemon, sampled every half second from the switch's start), its relay socket is there, the new
 *      leader reads it running, and the old machine's address answers as the new leader's console, served by it.
 *      Here it is a child of a daemon program, so it runs no session side and dials no door (host-boot.ts
 *      hostCanRunSessions; the machine's sessions stay on the new leader's link to its daemon): the door link of a
 *      machine whose one service it is, is tests/core/host-server-switch-held.test.ts.
 *
 * 2026-11-30: the one-box world held A's row with its server turned off, and the new leader took the switch's host
 * service down 11 s after every A -> B commit; with the row on, the new leader's manager replaced it with its own spec,
 * a stop and a start (its relay socket and follower link gone a moment, and the door link of a machine whose one
 * service it is). A row the scenario changes is put back as it found it (on the new leader after the switch: the old
 * home stands handed over and is never written).
 */
import path from 'node:path'
import YAML from 'yaml'
import type { SwitchState, TargetState } from '../../src/core/leader/switch/flow.js'
import { status, type Checks } from './rehearsal.js'
import type { RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'

type SwitchRun = { code: number | null; out: string; state: SwitchState | null; target: TargetState | null }

/** What the scenario takes from remote-rehearsal.ts (its helpers, passed in: no import cycle). */
export interface ServiceKit {
  c: Checks
  w: RemoteWorld
  roles: { leader: Machine; other: Machine }
  /** The switch command on `from`, as it is: its exit, output and states. */
  switchCmd(from: Machine, args: string[]): Promise<SwitchRun>
  /** A few writes on the leader, then its standby caught up (the switch's catch-up wants it). */
  writeAndBatch(label: string): Promise<void>
  /** The switch leader -> other; the roles turn round when it completes. */
  runSwitch(label: string): Promise<SwitchRun>
  text(p: string): Promise<string | null>
  write(p: string, content: string): Promise<void>
  ls(p: string): Promise<string[] | null>
  exists(p: string): Promise<boolean>
  marker(home: string): Promise<unknown>
  switchState(home: string): Promise<SwitchState | null>
  /** A machine's daemon dir (its host-server specs are under it). */
  daemonDir(m: Machine): string
  relaySocket(m: Machine): string
  oneLeader(label: string, m: Machine): Promise<boolean>
}

const LABEL = 'old-machine-service'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const last = (out: string, n = 2) => out.trim().split('\n').slice(-n).join(' | ')

type Row = Record<string, unknown>
const hostsOf = (text: string): Record<string, Row> => ((YAML.parse(text) ?? {}) as { hosts?: Record<string, Row> }).hosts ?? {}

/** The config `text` with `key`'s row changed by `edit` (the rest as it was). */
function withRow(text: string, key: string, edit: (row: Row) => void): string {
  const doc = YAML.parseDocument(text)
  const row = { ...(hostsOf(text)[key] ?? {}) }
  edit(row)
  doc.setIn(['hosts', key], doc.createNode(row))
  return String(doc)
}

/** The host service the daemon of `m` keeps for `home` (host-server-core.ts: `server-<key>.json`, its `.pid` beside it). */
interface Service { pid: number | null; startTime: string | null }
async function serviceOn(k: ServiceKit, m: Machine, home: string): Promise<Service | null> {
  const dir = path.join(k.daemonDir(m), 'host-server')
  for (const name of (await k.ls(dir)) ?? []) {
    if (!/^server-.*\.json$/.test(name)) continue
    const parse = async (f: string) => { try { return JSON.parse((await k.text(path.join(dir, f))) ?? 'null') } catch { return null } }
    const file = await parse(name) as { spec?: { home?: string } } | null
    if (file?.spec?.home !== home) continue
    const p = await parse(name.replace(/\.json$/, '.pid')) as { pid?: number; startTime?: string | null } | null
    return { pid: p?.pid ?? null, startTime: p?.startTime ?? null }
  }
  return null
}

export async function oldMachineService(k: ServiceKit): Promise<void> {
  const { c, w } = k
  const L = k.roles.leader
  const O = k.roles.other
  const cfgFile = path.join(L.home, 'config.yaml')
  const saved = (await k.text(cfgFile)) ?? ''
  const own = hostsOf(saved)[L.id]
  if (!c.add(`${LABEL}: ${L.id}'s config has a row for ${L.id} (the row ${O.id} will hold for it)`, !!own, JSON.stringify(Object.keys(hostsOf(saved))))) return

  // 1. Its row turned off: refused at the preflight, nothing changes.
  await k.writeAndBatch(`${LABEL}-refused`)
  const stateBefore = (await k.switchState(L.home))?.id ?? null
  const switchFiles = async () => ((await k.ls(path.join(O.standbyDir, 'switch'))) ?? []).sort().join(',')
  const filesBefore = await switchFiles()
  await k.write(cfgFile, withRow(saved, L.id, (row) => { row.server = { ...(row.server as object | undefined), enabled: false } }))
  const refused = await k.switchCmd(L, ['--to', O.id]).finally(() => k.write(cfgFile, saved))
  // In the words of the screen that turns it on (Run Walnut on <label>), never the daemon's row's name or a config path.
  c.add(`${LABEL}: with Run Walnut on ${L.id} off in its row, the switch's preflight refuses, naming ${L.id}, what would break and the switch to turn on`,
    refused.code === 1 && refused.out.includes(`${L.id} would be left with no Walnut running there for ${O.id}: `)
      && refused.out.includes('could not switch back from there or reach its sessions') && refused.out.includes(`turn on Run Walnut on ${L.id} in Settings > Remote Hosts`)
      && !refused.out.includes('Walnut service') && !refused.out.includes('server.enabled'),
    `exit ${refused.code}: ${last(refused.out)}`)
  c.add(`${LABEL}: the refusal changes nothing (no switch state on ${L.id}, no marker, no switch file at ${O.id}'s standby, ${L.id} still leads, its config as before)`,
    ((await k.switchState(L.home))?.id ?? null) === stateBefore && !(await k.marker(L.home)) && (await switchFiles()) === filesBefore
      && !!(await status(w, L))?.mayAct && (await k.text(cfgFile)) === saved)

  // 2. Its row as a carried config holds it (no server switch): the switch, and the host service it leaves there.
  const unset = own.server !== undefined
  if (unset) await k.write(cfgFile, withRow(saved, L.id, (row) => { delete row.server }))
  let switched = false
  // Every half second from the switch's start: which process the daemon of L runs for O's home.
  const samples: Array<{ t: number; s: Service | null }> = []
  let sampling = true
  const sampler = (async () => { while (sampling) { samples.push({ t: Date.now(), s: await serviceOn(k, L, O.home).catch(() => null) }); await sleep(500) } })()
  try {
    await k.writeAndBatch(LABEL)
    const sw = await k.runSwitch(`${LABEL}: switch ${L.id} -> ${O.id}`)
    switched = sw.state?.step === 'done' && sw.target?.step === 'done'
    if (!c.add(`${LABEL}: the switch ${L.id} -> ${O.id} completes with ${L.id}'s row on by default`, switched, `exit ${sw.code}; source ${sw.state?.step}; target ${sw.target?.step}; ${last(sw.out, 3)}`)) return
    const commit = Date.parse(sw.target?.commitStartedAt ?? sw.target?.readyAt ?? '') || Date.now()
    // Until 30 s after the commit, and until the old machine's console stands on its address (the service took the
    // port from the standby: the console answers with the leader's status), at most 4 minutes.
    await sleep(Math.max(0, commit + 30_000 - Date.now()))
    const consoleAt = await (async () => { for (let i = 0; i < 240; i++) { if ((await status(w, L))?.state === `console of ${O.id}`) return Date.now(); await sleep(1_000) } return null })()
    sampling = false
    await sampler
    const end = Date.now()
    // From the commit on: one process, never gone (a stop and a start is a new pid, and no pid file between).
    const since = samples.filter((x) => x.t >= commit)
    const pids = [...new Set(since.map((x) => (x.s?.pid ? `${x.s.pid}@${x.s.startTime}` : 'none')))]
    const socket = await k.exists(k.relaySocket(L))
    const view = (((await w.api(O, 'GET', '/api/replicas/status').catch(() => null))?.json?.hosts ?? []) as Array<{ hostKey?: string; phase?: string }>).find((x) => x.hostKey === L.id)
    c.add(`${LABEL}: from the commit to 30 s after it and on, the host service the switch left on ${L.id} is one process (never stopped and started), its relay socket there, and ${O.id} reads it running`,
      since.length > 0 && pids.length === 1 && pids[0] !== 'none' && socket && view?.phase === 'running',
      `${since.length} samples over ${((end - commit) / 1000).toFixed(0)} s from the commit: ${pids.join(' -> ')}; relay socket ${socket}; ${O.id}'s view ${view?.phase ?? 'none'}`)
    // The service serves the old machine's console (the address its leader served) and the witness door that address
    // served: the witnesses all hold the new leader's record afterwards (the runner's check after each scenario).
    c.add(`${LABEL}: ${L.id}'s address answers as ${O.id}'s console, served by that same service`, consoleAt !== null,
      consoleAt ? `${((consoleAt - commit) / 1000).toFixed(0)} s after the commit` : 'no console answer within 4 minutes')
    await k.oneLeader(LABEL, O)
  } finally {
    sampling = false
    await sampler.catch(() => {})
    if (!switched) { if (unset) await k.write(cfgFile, saved).catch(() => {}) }
    else if (unset) {
      // The row as the scenario found it, in the config the new leader holds now (the old home is never written).
      const now = path.join(O.home, 'config.yaml')
      const t = await k.text(now)
      if (t) await k.write(now, withRow(t, L.id, (row) => { row.server = own.server })).catch(() => {})
    }
  }
}
