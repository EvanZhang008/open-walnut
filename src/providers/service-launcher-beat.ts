/**
 * The service's side of the launcher (service-launcher-script.ts): what a service started by it
 * (WALNUT_LAUNCHER_DIR set) writes and reads in that dir. Both daemon twins use it (the JS twin
 * through daemon-cron-runtime.cjs), and so will the merged service.
 *
 *  - `heartbeat`: `<epoch s> <busy until, epoch s> <pid>` every BEAT_MS, written whole (temp, rename),
 *    async to the disk, and at once to the folder in memory the launcher made (`beat-dir`): with the disk
 *    stuck for a minute the beat on it stood still and a service that answered was ended (2026-12-30). A blocked event loop writes none, which is what the launcher's stall check catches;
 *    busy(seconds) says one long thing is under way (a migration, a big adoption) so it waits.
 *  - `ready`: written once the service serves (sessions adopted, port listening): the launcher
 *    commits a trial only then.
 *  - `leaving`: written just before a planned exit (the service prepared for an update an older
 *    Walnut runs, which ends it with code 1 so a plain unit restarts it): the launcher counts it as
 *    no crash, so a new version in its probation is not put back for it.
 *  - versions: once a version is the good one, every staged version but the current, the good and
 *    the one a pending switch asks for goes (pruneDaemonServiceVersions keeps any a process runs and
 *    any staged in the last hour). The launcher's seed is not kept: it is only a fallback.
 *  - ready only after the core flow answers: the service asks itself, over its own port, hello (its
 *    instance and build) and status of a session it adopted (`ready(info, check)`); one that is up but
 *    answers wrong never writes ready, and the launcher puts the version before it back.
 *  - facts(): the launcher's state and its last put-back, for hello (the host's Settings row and
 *    Walnut Health on the server), read again every FACTS_MS; watchLauncherFacts tells the linked
 *    servers each change, so what they show follows the state file, not the hello they had.
 *
 * Nothing here throws into the service, and nothing blocks it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pruneDaemonServiceVersions, type ExecFileLike } from './daemon-service-artifact.js'
import { launcherEndDecided, leavingText, writeLeavingMarkSync } from './launcher-leaving.js'
import { BEAT_DIR_FILE, BEAT_MEMORY_ROOT } from './service-launcher-script.js'
import { serviceRolesFrom } from './service-roles.js'
import { parseServiceRoleFallback, SERVICE_ROLE_FALLBACK_FILE, type ServiceRole } from '../binary/service-mode.js'

export const BEAT_MS = 5_000
export const READY_RETRY_MS = 2_000
/** How often the beat reads the launcher's state again; a change reaches the servers within this and WATCH_MS. */
export const FACTS_MS = 10_000
export const LAUNCHER_FACTS_WATCH_MS = 5_000

export type LauncherPhase = 'committed' | 'trial' | 'probation'

export interface LauncherRollback { at: number; from: string; to: string; build?: string; reason: string }

/** What a host says of its launcher: the version it runs, the one it goes back to, where a switch stands. */
export interface LauncherFacts {
  current: string
  good: string
  phase: LauncherPhase
  /** When the phase began (epoch s): a probation ends PROBATION_SECONDS after it. */
  since: number
  build?: string
  goodBuild?: string
  /**
   * The service roles the good version can take (service-roles.ts, `<good> __daemon --service-roles`),
   * once the daemon asked it; absent until then and from a daemon that never asks.
   */
  goodRoles?: ServiceRole[]
  rollback?: LauncherRollback
  /**
   * The install root's fallback marker (service-mode.ts service-role.fallback): this machine's one
   * Walnut service did not come up in that role, and the version runs as the session daemon until
   * the next mode write or version. Its leader takes this build as unfit for the service there.
   */
  roleFallback?: { role: 'replica' | 'leader'; home: string; exe: string; at: number; why: string }
}

function keyValues(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const line of text.split('\n')) {
    const at = line.indexOf('=')
    if (at > 0 && !out.has(line.slice(0, at))) out.set(line.slice(0, at), line.slice(at + 1))
  }
  return out
}

const PHASES: readonly string[] = ['committed', 'trial', 'probation']

/** `launcher/state` and `launcher/rollback` as facts, or null when the state says nothing usable. */
export function parseLauncherFacts(stateText: string, rollbackText = ''): LauncherFacts | null {
  const s = keyValues(stateText)
  const current = s.get('current') ?? ''
  const phase = s.get('phase') ?? ''
  if (!current.startsWith('/') || !PHASES.includes(phase)) return null
  const facts: LauncherFacts = {
    current, good: s.get('good') ?? '', phase: phase as LauncherPhase, since: Number(s.get('since')) || 0,
    ...(s.get('build') ? { build: s.get('build') } : {}),
    ...(s.get('good_build') ? { goodBuild: s.get('good_build') } : {}),
  }
  const r = keyValues(rollbackText)
  const at = Number(r.get('at'))
  if (at > 0 && r.get('from') && r.get('reason')) {
    facts.rollback = { at, from: r.get('from')!, to: r.get('to') ?? '', reason: r.get('reason')!, ...(r.get('build') ? { build: r.get('build') } : {}) }
  }
  return facts
}

/** The launcher's facts in `dir`, read async; null when there is no launcher state there. */
export async function readLauncherFacts(dir: string): Promise<LauncherFacts | null> {
  const [state, rollback, fallback] = await Promise.all([
    ...['state', 'rollback'].map((name) => fs.promises.readFile(path.join(dir, name), 'utf8').catch(() => '')),
    // The marker lives in the install root, the launcher dir's parent.
    fs.promises.readFile(path.join(path.dirname(dir), SERVICE_ROLE_FALLBACK_FILE), 'utf8').catch(() => ''),
  ])
  const facts = parseLauncherFacts(state!, rollback)
  const marker = facts && fallback ? parseServiceRoleFallback(fallback) : null
  if (facts && marker) facts.roleFallback = { role: marker.role, home: marker.home, exe: marker.exe, at: marker.at, why: marker.why.slice(0, 500) }
  return facts
}

async function writeWhole(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.t`
  await fs.promises.writeFile(tmp, text, { mode: 0o600 })
  await fs.promises.rename(tmp, file)
}

/** The launcher's folder in memory for the beat (`beat-dir`), or null: none, or not a folder of this user's there. */
export async function beatMemoryDir(dir: string, root = BEAT_MEMORY_ROOT): Promise<string | null> {
  const named = (await fs.promises.readFile(path.join(dir, BEAT_DIR_FILE), 'utf8').catch(() => '')).trim()
  if (!named || path.dirname(named) !== root || !path.basename(named).startsWith('walnut-beat.')) return null
  const s = await fs.promises.lstat(named).catch(() => null)
  return s?.isDirectory() && s.uid === process.getuid?.() ? named : null
}

/** The beat of the service `pid`, the newer of the disk's and memory's; '' with none. */
export async function readBeat(dir: string, pid: number, root?: string): Promise<string> {
  const memory = await beatMemoryDir(dir, root)
  const texts = await Promise.all([dir, ...(memory ? [memory] : [])].map((d) => fs.promises.readFile(path.join(d, 'heartbeat'), 'utf8').catch(() => '')))
  const at = (text: string) => Number(text.split(' ')[0]) || 0
  return texts.filter((t) => Number(t.trim().split(' ')[2]) === pid).sort((a, b) => at(b) - at(a))[0] ?? ''
}

/** Sync on purpose: memory answers in microseconds, and an async write waits behind the ones stuck on the disk. */
function beatInMemory(memory: string | null, text: string): void {
  if (!memory) return
  try {
    const tmp = path.join(memory, `heartbeat.${process.pid}.t`)
    fs.writeFileSync(tmp, text, { mode: 0o600 })
    fs.renameSync(tmp, path.join(memory, 'heartbeat'))
  } catch { /* the folder went: the disk's beat stands, and refresh() finds the new one */ }
}

/**
 * Say for the service `pid` that its next exit is planned (a restart someone asked for): the launcher
 * in `dir` counts it as no crash. Async, for a caller that ends the service itself (walnut daemon restart).
 */
export async function markLauncherLeaving(dir: string, pid: number, reason: string): Promise<void> {
  await writeWhole(path.join(dir, 'leaving'), leavingText(pid, reason))
}

/** What a launcher must keep of the staged versions in `stateDir`: what it runs, goes back to and was asked for. */
export async function launcherKeeps(stateDir: string): Promise<string[]> {
  const dir = path.join(stateDir, 'launcher')
  const [facts, request] = await Promise.all([readLauncherFacts(dir), fs.promises.readFile(path.join(dir, 'request'), 'utf8').catch(() => '')])
  return [facts?.current, facts?.good, keyValues(request).get('exe')].filter((exe): exe is string => !!exe && exe.startsWith('/'))
}

/** A staged version younger than this is kept by the launcher's prune (an update may be about to ask for it). */
export const PRUNE_KEEP_NEWER_MS = 60 * 60 * 1000

/** One request to the service's own port, answered (a twin opens its socket the way it can). */
export type DaemonAsk = (cmd: Record<string, unknown>) => Promise<Record<string, unknown>>

interface SocketLike {
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: (() => void) | null
  onclose: (() => void) | null
  send(data: string): void
  close(): void
}
let askId = 900_000_000

/** One request to the daemon's own port over its own WebSocket client (bun's global one, or node's `ws`). */
export function askOwnPort(port: number, WS: new (url: string) => SocketLike, timeoutMs = 10_000): DaemonAsk {
  return (cmd) => new Promise((resolve, reject) => {
    const id = ++askId
    const ws = new WS(`ws://127.0.0.1:${port}`)
    const done = (err: Error | null, answer?: Record<string, unknown>) => {
      clearTimeout(timer)
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null
      try { ws.close() } catch { /* closed */ }
      if (err) reject(err); else resolve(answer!)
    }
    const timer = setTimeout(() => done(new Error(`no answer to ${String(cmd.cmd)} in ${timeoutMs} ms`)), timeoutMs)
    ws.onopen = () => ws.send(JSON.stringify({ id, ...cmd }))
    ws.onmessage = (event) => {
      let m: Record<string, unknown>
      try { m = JSON.parse(String(event.data)) as Record<string, unknown> } catch { return }
      if (m.id === id) done(null, m)
    }
    ws.onerror = () => done(new Error('the socket failed'))
    ws.onclose = () => done(new Error('the socket closed before the answer'))
  })
}

/**
 * The core flow answers right: hello as this very daemon (its instance, its build), then status of a
 * session it adopted (exists), or of an unknown one (exists: false). null when it does, else why not.
 */
export async function daemonServesCheck(ask: DaemonAsk, expect: { instanceId: string; version?: string; sid?: string }): Promise<string | null> {
  const hello = await ask({ cmd: 'hello' })
  if (hello.ok !== true) return `hello did not answer ok: ${String(hello.error ?? JSON.stringify(hello)).slice(0, 200)}`
  if (hello.instanceId !== expect.instanceId) return `hello answered as instance ${String(hello.instanceId)}, not ${expect.instanceId}`
  if (expect.version && hello.version !== expect.version) return `hello answered build ${String(hello.version)}, not ${expect.version}`
  const sid = expect.sid ?? `ready-check-${process.pid}-${Date.now()}`
  const status = await ask({ cmd: 'status', sid })
  if (status.ok !== true) return `status did not answer ok: ${String(status.error ?? JSON.stringify(status)).slice(0, 200)}`
  if (status.exists !== (expect.sid !== undefined)) return `status of ${expect.sid ? `the adopted session ${sid}` : 'an unknown session'} answered exists=${String(status.exists)}`
  return null
}

export interface LauncherBeat {
  /**
   * The service serves: the launcher may commit it. With `check`, only once it passes (asked again every
   * READY_RETRY_MS until it does; the launcher's trial time decides when it gave up).
   */
  ready(info: { exe: string; instance?: string; serves?: string; handover?: boolean }, check?: () => Promise<string | null>): Promise<void>
  /** One long thing for up to `seconds`: the launcher does not take a quiet heartbeat for a stall meanwhile. */
  busy(seconds: number): void
  /** The long thing is over. */
  idle(): void
  /** About to exit on purpose (sync: the exit follows at once). */
  leaving(reason: string): void
  facts(): LauncherFacts | null
  stop(): void
}

/** Start the heartbeat when this process runs under a launcher (`dir`, WALNUT_LAUNCHER_DIR); null otherwise. */
export function startLauncherBeat(opts: {
  dir: string | undefined; pid?: number; everyMs?: number; warn?: (message: string) => void; onPruned?: (removed: string[]) => void
  /** The runtime's child runner (its env and umask): on macOS the prune asks ps what runs (daemon-service-artifact.ts). */
  execFile?: ExecFileLike
  /** Where the launcher makes the beat's folder in memory (tests). */
  memoryRoot?: string
}): LauncherBeat | null {
  const dir = opts.dir
  if (!dir || !path.isAbsolute(dir)) return null
  const pid = opts.pid ?? process.pid
  const warn = opts.warn ?? (() => {})
  let busyUntil = 0
  let facts: LauncherFacts | null = null
  let warned = false
  let writing = false
  let memory: string | null = null
  const beat = async (): Promise<void> => {
    beatInMemory(memory, `${Math.floor(Date.now() / 1000)} ${busyUntil} ${pid}\n`)
    if (writing) return
    writing = true
    try {
      await writeWhole(path.join(dir, 'heartbeat'), `${Math.floor(Date.now() / 1000)} ${busyUntil} ${pid}\n`)
      warned = false
    } catch (err) {
      if (!warned) warn(`launcher heartbeat not written: ${(err as Error).message}`)
      warned = true
    } finally { writing = false }
  }
  let stopped = false
  let prunedFor = ''
  const refresh = async (): Promise<void> => {
    memory = await beatMemoryDir(dir, opts.memoryRoot)
    facts = await readLauncherFacts(dir).catch(() => facts)
    // A version became the good one: the staged versions it no longer needs go, once per good version.
    if (facts && facts.phase === 'committed' && facts.current === facts.good && prunedFor !== facts.good) {
      prunedFor = facts.good
      const root = path.dirname(dir)
      const removed = await launcherKeeps(root).then((keep) => pruneDaemonServiceVersions(root, keep, { keepNewerThanMs: PRUNE_KEEP_NEWER_MS, ...(opts.execFile ? { execFile: opts.execFile } : {}) })).catch((err: unknown) => {
        warn(`old daemon versions were not pruned: ${err instanceof Error ? err.message : String(err)}`)
        return []
      })
      if (removed.length) opts.onPruned?.(removed)
    }
  }
  void beat(); void refresh().then(() => { if (memory && !stopped) void beat() })
  const beats = setInterval(() => void beat(), opts.everyMs ?? BEAT_MS)
  const reads = setInterval(() => void refresh(), FACTS_MS)
  beats.unref?.(); reads.unref?.()
  return {
    async ready(info, check) {
      // Its adoption is over by now: a version that is up but answers wrong gets the plain trial time, not a busy one.
      if (check) { busyUntil = 0; void beat() }
      for (let warnedWhy = ''; check && !stopped;) {
        const why = await check().catch((err: unknown) => `the check failed: ${err instanceof Error ? err.message : String(err)}`)
        if (why === null) break
        if (why !== warnedWhy) warn(`not ready for the launcher yet: ${why}`)
        warnedWhy = why
        await new Promise<void>((resolve) => { const t = setTimeout(resolve, READY_RETRY_MS); t.unref?.() })
      }
      // A process that decided to end (launcher-leaving.ts decideLauncherEnd) never says it serves.
      const ending = () => stopped || launcherEndDecided()
      if (ending()) return
      const readyFile = path.join(dir, 'ready')
      try {
        // `serves`: what the process runs as, when it is not the session daemon (the boot proof's check, daemon-boot-proof.ts).
        // `handover=1`: the next version may start beside this one and take over (web/handover/, the launcher's mode=handover).
        await writeWhole(readyFile, `pid=${pid}\nexe=${info.exe}\ninstance=${info.instance ?? ''}\n${info.serves ? `serves=${info.serves}\n` : ''}${info.handover ? 'handover=1\n' : ''}at=${Math.floor(Date.now() / 1000)}\n`)
      } catch (err) { warn(`launcher ready mark not written: ${(err as Error).message}`) }
      // The end was decided while the mark was being written: take it back while it is still this process's.
      if (ending()) {
        const text = await fs.promises.readFile(readyFile, 'utf8').catch(() => '')
        if (text.split('\n').includes(`pid=${pid}`)) await fs.promises.rm(readyFile, { force: true }).catch(() => {})
        return
      }
      // The launcher commits within a tick: read its state again soon after.
      setTimeout(() => void refresh(), 2_000).unref?.()
    },
    busy(seconds) { busyUntil = Math.floor(Date.now() / 1000) + Math.max(0, Math.floor(seconds)); void beat() },
    idle() { busyUntil = 0; void beat() },
    leaving(reason) {
      // Sync on purpose: process.exit follows this call, so an async write would never land.
      try { writeLeavingMarkSync(dir, pid, reason) } catch (err) { warn(`launcher leaving mark not written: ${(err as Error).message}`) }
    },
    facts: () => facts,
    stop() { stopped = true; clearInterval(beats); clearInterval(reads) },
  }
}

const clean = (v: unknown, max = 1024): string | null =>
  typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v) ? v : null

/** Facts a host sent (hello `launcher`), checked field by field; null when they do not hold together. */
export function launcherFactsFrom(value: unknown): LauncherFacts | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const current = clean(v.current)
  const phase = clean(v.phase, 16)
  if (!current?.startsWith('/') || !phase || !PHASES.includes(phase)) return null
  const facts: LauncherFacts = { current, good: clean(v.good) ?? '', phase: phase as LauncherPhase, since: typeof v.since === 'number' && v.since > 0 ? v.since : 0 }
  const build = clean(v.build, 64); if (build) facts.build = build
  const goodBuild = clean(v.goodBuild, 64); if (goodBuild) facts.goodBuild = goodBuild
  if (Array.isArray(v.goodRoles)) facts.goodRoles = serviceRolesFrom(v.goodRoles)
  const r = v.rollback as Record<string, unknown> | undefined
  if (r && typeof r === 'object' && typeof r.at === 'number' && r.at > 0 && clean(r.from) && clean(r.reason, 2000)) {
    facts.rollback = { at: r.at, from: clean(r.from)!, to: clean(r.to) ?? '', reason: clean(r.reason, 2000)!, ...(clean(r.build, 64) ? { build: clean(r.build, 64)! } : {}) }
  }
  const f = v.roleFallback as Record<string, unknown> | undefined
  if (f && typeof f === 'object' && (f.role === 'replica' || f.role === 'leader') && clean(f.home)?.startsWith('/') && clean(f.exe)?.startsWith('/')) {
    facts.roleFallback = { role: f.role, home: clean(f.home)!, exe: clean(f.exe)!, at: typeof f.at === 'number' && f.at > 0 ? f.at : 0, why: clean(f.why, 500) ?? '' }
  }
  return facts
}

/**
 * The launcher's facts change while the service runs: a trial commits, a probation ends, the version
 * it goes back to becomes the new one, a put-back happens, the good version's roles become known. A
 * server keeps what its hello said (DaemonConnection.launcher, host_get's daemon.launcher), so each
 * change is sent to it (`send`, the `launcher-facts` event) instead of waiting for its next reconnect
 * (2026-12-16: host_get said probation and the old good build 30 minutes after both hosts committed).
 * `check()` compares now; the clock compares every `everyMs`. Facts that went away are sent as null.
 * The first read is usually null (the beat reads its files after the start), so a server linked in the
 * first seconds may hear the facts its hello had once more: a repeat, never a miss.
 */
export function watchLauncherFacts(opts: {
  read: () => LauncherFacts | null
  /** null: the facts went away (no launcher state any more); the server drops what it had. */
  send: (facts: LauncherFacts | null) => void
  everyMs?: number
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (timer: never) => void
}): { check(): void; stop(): void } {
  const key = (facts: LauncherFacts | null) => JSON.stringify(facts)
  let told = key(opts.read())
  const check = (): void => {
    let now: LauncherFacts | null
    try { now = opts.read() } catch { return }
    const k = key(now)
    if (k === told) return
    told = k
    try { opts.send(now) } catch { /* a closed socket: the next hello says it */ }
  }
  const every = opts.setInterval ?? setInterval
  const timer = every(check, opts.everyMs ?? LAUNCHER_FACTS_WATCH_MS) as { unref?: () => void } | undefined
  timer?.unref?.()
  return { check, stop: () => (opts.clearInterval ?? clearInterval)(timer as never) }
}
