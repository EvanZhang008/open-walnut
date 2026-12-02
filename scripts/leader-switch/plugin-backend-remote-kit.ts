/**
 * What the placed plugin backend scenario between two machines (plugin-backend-remote.ts) is made of: its heartbeat
 * readers (every file read where the file is, through the machine's io: machine-io.ts ioAt), the sampler of both
 * machines' runners, the words the "Runs on" row shows, and the leader's restart with the test knobs that let its
 * host-server manager run a follower on the other machine, and back as it was.
 */
import path from 'node:path'
import YAML from 'yaml'
import { ioAt } from './machine-io.js'
import { status, waitFor } from './rehearsal.js'
import { clockOf } from './clocks.js'
import { RELAY_ID, recordVia, relayCodeFiles, reportVia, sleep, type LeaderApi, type StandIns } from './plugin-backend-world.js'
import { foldBeat, onThisClock, pushChange, type Run } from './plugin-backend-remote-timing.js'
import type { RemoteWorld } from './remote-world.js'
import type { Machine } from './world.js'
import type { Checks } from './rehearsal.js'

export const text = (p: string) => ioAt(p).op('text', p)
export const exists = (p: string) => ioAt(p).op('exists', p)
export const ls = (p: string) => ioAt(p).op('ls', p)
export const write = (p: string, content: string) => ioAt(p).op('write', p, content)

export const leaderApi = (w: RemoteWorld, m: Machine): LeaderApi => (method, p, body) => w.api(m, method, p, body)

/** The heartbeat file of the relay in a data dir (the leader's home, or the replica's data dir), and the runs read from it. */
export const beatFile = (dataDir: string): string => path.join(dataDir, 'plugin-data', RELAY_ID, 'beat.json')

/** One machine's heartbeat file: every read is made where the file is, and each run it shows is kept. */
export class BeatWatch {
  readonly runs = new Map<string, Run>()
  /** This computer's clock at the last read that saw the plugin beat (0: never). */
  movedAt = 0
  private last: { gen: string; n: number } | null = null
  constructor(readonly file: string) {}

  /** Reads the file now; whether the plugin beat since the last read (the first read says no: it may be an old file). */
  async poll(): Promise<boolean> {
    const raw = await text(this.file).catch(() => null)
    let beat: { gen?: string; n?: number; pid?: number; firstAt?: number; at?: number } | null = null
    try { beat = raw ? JSON.parse(raw) : null } catch { beat = null }
    foldBeat(this.runs, beat)
    if (!beat || typeof beat.gen !== 'string' || typeof beat.n !== 'number') return false
    const moved = !!this.last && (this.last.gen !== beat.gen || this.last.n !== beat.n)
    this.last = { gen: beat.gen, n: beat.n }
    if (moved) this.movedAt = Date.now()
    return moved
  }
}

/** Both machines' runners, read on each machine every `everyMs`: how many samples saw the plugin beat on both (it must be none). */
export function sampleRunners(here: BeatWatch, there: BeatWatch, everyMs = 1_000) {
  let on = true
  let samples = 0
  let both = 0
  const states: string[] = []
  const loop = (async () => {
    // The first read only sets the baseline: "beat since the last read" is meant over one sampling second, never over the gap since an earlier sampler.
    await Promise.all([here.poll().catch(() => false), there.poll().catch(() => false)])
    await sleep(everyMs)
    while (on) {
      const [h, t] = await Promise.all([here.poll().catch(() => false), there.poll().catch(() => false)])
      samples++
      if (h && t) both++
      pushChange(states, `${h ? 'leader' : '-'}/${t ? 'other' : '-'}`)
      await sleep(everyMs)
    }
  })()
  return { async stop() { on = false; await loop; return { samples, both, states } } }
}

/** What the "Runs on" row says (its button and the line under it), for the stage words of a handover. */
export async function rowWords(api: LeaderApi, id: string): Promise<string> {
  const r = await api('GET', `/api/plugin-runtime/${id}/runs-on`)
  const v = r.json as { state?: string; runsOn?: string | null; button?: { label?: string }; help?: { text?: string } } | null
  return `${v?.button?.label ?? '?'} | ${v?.help?.text ?? ''} [${v?.state}, runs on ${v?.runsOn ?? 'nowhere'}]`
}

/** The stage words the row shows, each change once, every `everyMs` until stopped. */
export function watchRow(api: LeaderApi, id: string, everyMs = 500) {
  let on = true
  const words: string[] = []
  const loop = (async () => {
    while (on) {
      pushChange(words, await rowWords(api, id).catch(() => ''))
      await sleep(everyMs)
    }
  })()
  return { async stop() { on = false; await loop; return words } }
}

/** The replica's data dir on `m` (`<its host root>/walnuts/<id>/data`), or null before the leader's manager made it. */
export async function replicaDataDir(m: Machine): Promise<string | null> {
  const walnuts = path.join(m.dir, 'host-root', 'walnuts')
  for (const name of (await ls(walnuts)) ?? []) {
    const dir = path.join(walnuts, name, 'data')
    if (await exists(dir)) return dir
  }
  return null
}

/** The relay's code in `<dir>/plugins/acme-relay`: what a person installs on a machine by hand. */
export async function installRelayCode(dir: string): Promise<void> {
  for (const f of relayCodeFiles()) await write(path.join(dir, 'plugins', RELAY_ID, f.rel), f.content)
}

const KNOBS = ['WALNUT_HOST_SERVER_APP_DIR', 'WALNUT_HOST_SERVER_APP_COMMAND', 'WALNUT_HOST_SERVER_ROOT'] as const

/**
 * The leader started again with what its host-server manager needs to run a follower on `other` (a tree of that
 * machine's own in place of an installed build, and a root of its own there), the relay plugin installed in its home
 * and its settings, with the heartbeat on. `restore()` puts every one back, as the world had it: the leader stopped,
 * its config's keys this made undone (the rest as the server wrote them since), its environment and files as before.
 */
export interface Hosting {
  /** The tree the manager runs on `other`, and the program that runs it there. */
  appDir: string
  appCommand: string
  restore(): Promise<void>
}

export async function hostingOn(w: RemoteWorld, leader: Machine, other: Machine, settings: { service_url: string }): Promise<Hosting> {
  const io = ioAt(other.dir)
  const runtime = await io.op('runtime')
  const appDir = path.join(other.dir, 'follower-app')
  await write(path.join(appDir, 'dist', 'cli.js'), `await import(${JSON.stringify(`file://${path.join(runtime.repo, 'src', 'cli.ts')}`)})\n`)
  await write(path.join(appDir, 'package.json'), JSON.stringify({ name: 'plugin-backend-remote-app', type: 'module', private: true }))
  const cfgFile = path.join(leader.home, 'config.yaml')
  const before = (await text(cfgFile)) ?? ''
  const row = (YAML.parse(before) as { hosts?: Record<string, unknown> } | null)?.hosts?.[other.id]
  const env = { WALNUT_HOST_SERVER_APP_DIR: appDir, WALNUT_HOST_SERVER_APP_COMMAND: runtime.bun, WALNUT_HOST_SERVER_ROOT: path.join(other.dir, 'host-root') }
  const savedEnv = Object.fromEntries(KNOBS.map((k) => [k, leader.env?.[k]]))
  const secret = path.join(leader.home, 'secrets', 'plugins', `${RELAY_ID}.json`)
  const side = w.side(leader)
  const start = async () => {
    const r = await side.startServer('leader', 300_000)
    if (!r.ok) throw new Error(`the leader did not start again: ${r.why ?? 'no reason'}`)
    await waitFor(`${leader.id} to lead`, async () => (await status(w, leader))?.mayAct, 300_000, 1_000)
  }
  await side.stopServer()
  const doc = YAML.parseDocument(before)
  doc.setIn(['plugins', RELAY_ID], doc.createNode({ enabled: true, service_url: settings.service_url, beat: true }))
  await write(cfgFile, String(doc))
  await installRelayCode(leader.home)
  await write(secret, JSON.stringify({ token: 'fake-relay-token' }))
  await ioAt(secret).op('chmod', secret, 0o600)
  leader.env = { ...leader.env, ...env }
  await start()
  return {
    appDir, appCommand: runtime.bun,
    async restore() {
      await side.stopServer()
      const now = YAML.parseDocument((await text(cfgFile)) ?? '')
      now.deleteIn(['plugins', RELAY_ID])
      now.deleteIn(['experimental', 'plugin_backend_on_host'])
      if (row === undefined) now.deleteIn(['hosts', other.id, 'server'])
      else now.setIn(['hosts', other.id], now.createNode(row))
      await write(cfgFile, String(now))
      for (const rel of [`plugins/${RELAY_ID}`, `plugin-data/${RELAY_ID}`, `secrets/plugins/${RELAY_ID}.json`]) await ioAt(leader.home).op('rm', path.join(leader.home, rel))
      const next = { ...leader.env }
      for (const k of KNOBS) { if (savedEnv[k] === undefined) delete next[k]; else next[k] = savedEnv[k]! }
      leader.env = next
      await start()
    },
  }
}

/** What every phase reads: the two machines, the leader's API, the stand-in service, each machine's heartbeat. */
export interface Scene {
  c: Checks
  w: RemoteWorld
  L: Machine
  O: Machine
  api: LeaderApi
  stand: StandIns
  here: BeatWatch
  there: BeatWatch
  times: Record<string, string>
  log: (s: string) => void
  relay(method: string, p: string, body?: unknown): ReturnType<RemoteWorld['api']>
  runOn(plugin: string, host: string): ReturnType<RemoteWorld['api']>
  leaderPid(): Promise<number | null>
}

export const ms = (n: number) => `${(n / 1000).toFixed(1)} s`
export const json = (v: unknown, n = 300) => JSON.stringify(v ?? null).slice(0, n)

/** Both machines' runs on this computer's clock, and how far apart the clocks can be (the bounds of both). */
export async function runsOnOneClock(s: Pick<Scene, 'L' | 'O' | 'here' | 'there'>): Promise<{ here: Run[]; there: Run[]; boundMs: number; said: string[] }> {
  const [ch, ct] = await Promise.all([clockOf(ioAt(s.L.home)), clockOf(ioAt(s.O.dir))])
  return { here: onThisClock([...s.here.runs.values()], ch.offsetMs), there: onThisClock([...s.there.runs.values()], ct.offsetMs), boundMs: ch.boundMs + ct.boundMs, said: [ch.said, ct.said] }
}

/** The leader's own record of the plugin (state, why), and what its replica on the other machine reports of it. */
export const placementNow = async (s: Scene) => ({ rec: await recordVia(s.api, RELAY_ID), report: await reportVia(s.api, s.O.id) })
/** Held on the leader because the other machine runs it. */
export const heldOnOther = (s: Scene, rec: { state?: string; reason?: string } | null) => rec?.state === 'disabled' && new RegExp(`^Its backend runs on ${s.O.id}`).test(rec.reason ?? '')


export async function hostView(s: Pick<Scene, 'api' | 'O'>): Promise<{ phase?: string; program?: string; daemon?: { pid?: number }; applied?: string[] | null; lastReportAt?: number; message?: string } | null> {
  const r = await s.api('GET', '/api/host-servers')
  const view = ((r.json?.hosts ?? []) as Array<{ hostKey?: string; view?: { phase?: string; program?: string; message?: string; lastReportAt?: number; daemon?: { pid?: number }; server?: { pluginBackendsApplied?: string[] | null } | null } | null }>).find((h) => h.hostKey === s.O.id)?.view
  return view ? { phase: view.phase, program: view.program, ...(view.message ? { message: view.message } : {}), daemon: view.daemon, applied: view.server?.pluginBackendsApplied ?? null, ...(typeof view.lastReportAt === 'number' ? { lastReportAt: view.lastReportAt } : {}) } : null
}
