/**
 * The host network on THIS host (capability 'net-v1'): the daemon starts and watches
 * walnut-net (native/walnut-net, Rust, iroh), which holds this host's network identity
 * and carries Walnut daemon links between the user's own machines, direct or through
 * the user's own relay (docs/reference/host-network.md).
 *
 * The daemon owns its lifecycle: it runs walnut-net while `<state>/config.json` exists,
 * restarts it when it exits (exit 75 = "the config changed what I am": at once; else
 * with a backoff; exit 78 = "I cannot read this config": back to the last one it came
 * up on), and walnut-net exits when the daemon's pipe to it closes, so a dead
 * daemon never leaves one behind. With the experiment `net_survives_restart` it runs on
 * a lease instead and outlives a restart of the daemon, whose successor takes it over
 * (net-adopt.ts). The server only writes the config (`net.configure`)
 * and asks for links (`net.forward`): a 127.0.0.1 port whose every connection is a
 * stream to another member's daemon.
 *
 * Security lives in walnut-net: a connection is closed before any stream unless its
 * endpoint id (its key, proven by the handshake) is a member with `accept: true`, the
 * machines that drive this daemon (the Mac, the cloud companion). The key file is 0600
 * and never leaves this host; the config holds no secret.
 *
 * Bundled into the binary daemon and shipped as the net-core.cjs sidecar for the source
 * twin; 'net-v1' is advertised only where it loads. It never signals a process group:
 * it ends its own child with SIGTERM, then SIGKILL (one it took over: `stop` on its socket,
 * then its pid after a start-time check). One that keeps its pid STUCK_AFTER_KILL_MS after the
 * SIGKILL (it never runs again) is not waited for: the next starts beside it (watchExit 'stuck',
 * net-end.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { fetchNetBinary } from './net-binary.js'
import { createNetCommands } from './net-core-commands.js'
import { createNetFetch } from './net-fetch.js'
import { netChildEnv, netConfigTextHere, previousNetBinary, pruneNetBinaries } from './net-config-core.js'
import { controlInode, ensurePrivateDir, LEASE_PROTOCOL, NetConfigRefused, netControlCall, netControlPath, netKeyId, unlinkControlSocket, writeFileAtomic, type NetStatus } from './net-control.js'
import { defaultAdoptIo, holdNet, isAdoptedNet, NET_HOLD_MS, NET_LEASE_SECS, NET_SILENT_END_MS, netLogTail, RESTART_EXIT_MS, rotateNetLog, runningFile, sha256Text, STUCK_AFTER_KILL_MS, type AdoptedNet, type AdoptIo, type NetFound } from './net-adopt.js'
import { createLingering, endChild } from './net-end.js'
import { takeOverRunning } from './net-takeover.js'

export { netControlCall, netControlPath, type NetStatus } from './net-control.js'

export { NET_CONFIG_VERSION, netStateDir, parseNetConfig, resolveNetBinary, type NetConfigureRequest, type NetMember } from './net-config-core.js'

/** walnut-net's "start me again" exit code. */
const EXIT_RESTART = 75
/** walnut-net's "this config cannot be read" exit code (EX_CONFIG). */
const EXIT_CONFIG = 78
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000]
/** A run this long counts as healthy: the next failure starts the backoff over. */
const HEALTHY_MS = 60_000
const LOG_MAX_BYTES = 1024 * 1024
/** Why the look after a wake or a network change ended a walnut-net (endHung). */
const HUNG_WHY = 'did not answer two looks on its control socket after this machine woke or its network changed, so it was ended'
/** Why a walnut-net ended was not waited for (watchExit 'stuck'). */
const STUCK_WHY = `did not exit ${STUCK_AFTER_KILL_MS / 1000} s after SIGKILL, so a new one starts beside it`

export interface NetDeps {
  spawn: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  /** This host's net state dir (0700): key, config, log. Never under a synced data dir. */
  stateDir: string
  /** The daemon's port file (walnut-net pipes each accepted stream to the port it holds). */
  portFile: string
  /** The walnut-net executable, or null when this install has none. */
  bin: () => string | null
  /** Get one when `bin` has none (default: the pinned release build, net-binary.ts; off with WALNUT_NET_NO_DOWNLOAD=1). */
  fetchBin?: () => Promise<string>
  /** An older walnut-net to run while `fetchBin` gets this version (default: an older download in `<state>/bin`). */
  previousBin?: () => string | null
  log?: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void
  now?: () => number
  /**
   * The experiment `net_survives_restart`: start walnut-net on a lease, detached, so it outlives
   * this daemon, and take over the one a previous daemon left running (net-adopt.ts). Off (the
   * default): it runs as before, ending with this daemon.
   */
  survivesRestart?: boolean
  /** The lease walnut-net is started on (default 45 s) and how often it is held (default 5 s). */
  leaseSecs?: number
  holdMs?: number
  /** How long walnut-net answers nothing before it is ended as hung (default NET_SILENT_END_MS). */
  silentEndMs?: number
  /** Process reads and signals for a walnut-net this daemon did not start (tests stand in). */
  adoptIo?: AdoptIo
}

export function createNetSupervisor(deps: NetDeps) {
  const now = deps.now ?? Date.now
  const log = deps.log ?? (() => {})
  const stateDir = deps.stateDir
  const configFile = path.join(stateDir, 'config.json')
  const keyFile = path.join(stateDir, 'net.key')
  const logFile = path.join(stateDir, 'walnut-net.log')
  const control = netControlPath(stateDir)
  let child: ChildProcess | null = null
  let childStartedAt = 0
  let ready = false
  let id: string | null = null
  // The running walnut-net's control protocol (its ready line): 2 takes invites and joins.
  let protocol = 0
  let restarts = 0
  let failures = 0
  let lastExit: NetStatus['lastExit'] = null
  let lastError: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopping = false
  let readyWaiters: Array<(ok: boolean) => void> = []
  // The config text the current child was started on, and the one it is known to run
  // (it said ready on it, or took it in a reload). The file is what the server asked for.
  let spawnedWith: string | null = null
  let applied: string | null = null
  // The last config a child came up on: put back when a new one never comes up.
  const goodFile = path.join(stateDir, 'config.last-good.json')
  let rolledBack = false
  // The child runs an older walnut-net while this version downloads.
  let onPrevious = false
  // The reload in flight, and the text it asks for: one at a time.
  let catching: { want: string; run: Promise<void> } | null = null
  const binDir = path.join(stateDir, 'bin')
  const leaseSecs = deps.leaseSecs ?? NET_LEASE_SECS
  // Held at least three times a lease, so one late hold never ends it (a 5 s lease in a test too).
  const holdMs = deps.holdMs ?? Math.min(NET_HOLD_MS, Math.floor((leaseSecs * 1000) / 3))
  const silentEndMs = deps.silentEndMs ?? NET_SILENT_END_MS
  const io = deps.adoptIo ?? defaultAdoptIo
  // The experiment for this host: the runtime's own word (the Mac's server, an env), or the one the
  // leader last sent in net.configure (`survivesRestart`), kept beside the config for the next start.
  const survivesFile = path.join(stateDir, 'survives-restart')
  let chosen: boolean | null = (() => { try { return fs.readFileSync(survivesFile, 'utf8').trim() === '1' } catch { return null } })()
  const survives = (): boolean => deps.survivesRestart === true || chosen === true
  // The child runs on a lease (started so, or taken over): it may outlive this daemon.
  let leased = false
  let adopted = false
  let stopHolding: (() => void) | null = null
  // A walnut-net that refused --lease-secs (older than 0.4.0): every later start is as before.
  let leaseRefused = false
  // The child ended to be started again at once (it ignored the lease).
  let startAgain: ChildProcess | null = null
  // A look at what runs on the control socket before the first start: nothing starts meanwhile.
  let taking: Promise<void> | null = null
  // The child two looks after a wake or network change found hung (endHung): its end is a failure (backoff).
  let endedHung: ChildProcess | null = null
  // Children of this server ended that did not exit after SIGKILL ('stuck'): a new one runs beside
  // each; their real exit, heard as their parent, is only logged. Others are watched by pid (lingering).
  const superseded = new Set<ChildProcess>()
  const lingering = createLingering(io, log)
  // The inode of the control socket each child listens on (its ready line, or taken over): the only
  // socket a 'stuck' one's end unlinks, never a successor's.
  const boundIno = new WeakMap<ChildProcess, number>()
  // stop() or release() ran: nothing more is watched.
  let closed = false
  // Children that said they restart (a reload's `restart: true`): one that is stuck on its way out restarts at once too.
  const askedRestart = new WeakSet<ChildProcess>()
  const previousBin = deps.previousBin ?? (() => previousNetBinary(binDir))
  const { haveBin, fetchThenSpawn, cancel: cancelFetch } = createNetFetch({
    bin: deps.bin, fetchBin: deps.fetchBin ?? (() => fetchNetBinary({ dir: binDir, log })), log,
    child: () => child, onPrevious: () => onPrevious, stopping: () => stopping, stopChild, spawnChild,
    noteError: (why) => { lastError = why }, nothingRuns: (why) => { lastError = why; settleReady(false) },
  })

  function ensureState(): void {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    try { fs.chmodSync(stateDir, 0o700) } catch { /* best effort */ }
    if (path.dirname(control) !== stateDir) ensurePrivateDir(path.dirname(control))
  }

  function appendLog(line: string): void {
    try {
      try { if (fs.statSync(logFile).size > LOG_MAX_BYTES) fs.renameSync(logFile, logFile + '.1') } catch { /* absent */ }
      fs.appendFileSync(logFile, line.endsWith('\n') ? line : line + '\n', { mode: 0o600 })
    } catch { /* logging never breaks the network */ }
  }

  function settleReady(ok: boolean): void {
    const w = readyWaiters
    readyWaiters = []
    for (const f of w) f(ok)
  }

  function readText(file: string): string | null {
    try { return fs.readFileSync(file, 'utf8') } catch { return null }
  }

  /**
   * The config, and the copy a rollback puts back, name this server's own places before a walnut-net
   * starts on them (netConfigTextHere). Whether the config named others.
   */
  function pointConfigHere(): boolean {
    let moved = false
    for (const file of [configFile, goodFile]) {
      const text = readText(file)
      const here = text === null ? null : netConfigTextHere(text, { keyFile, portFile: deps.portFile, control })
      if (here === null) continue
      try {
        writeFileAtomic(file, here)
        if (file === configFile) { moved = true; log('info', 'walnut-net: its config names where this Walnut server is now', { portFile: deps.portFile }) }
      } catch (err) { log('warn', 'walnut-net: its config still names an earlier place of this Walnut server', { file, error: (err as Error).message }) }
    }
    return moved
  }

  /** A child that never came up on a new config: the last one that did goes back in place. */
  function rollBack(): void {
    const good = readText(goodFile)
    const cur = readText(configFile)
    if (!good || !cur || good === cur || spawnedWith !== cur) return
    writeFileAtomic(configFile, good)
    rolledBack = true
    lastError = `walnut-net did not start on its new config, so it runs the previous one (${lastError ?? 'it exited'})`
    log('warn', 'walnut-net: back to the last config that worked', { error: lastError })
  }

  /**
   * The file holds a config the running child does not: have it read it. Throws when it
   * refuses. One reload at a time: a caller asking for the same text shares the one in
   * flight (and its answer); another waits for it, then looks again.
   */
  function catchUp(): Promise<void> {
    const want = readText(configFile)
    if (!child || !ready || !want || want === applied) return Promise.resolve()
    if (catching) {
      if (catching.want === want) return catching.run
      return catching.run.then(() => catchUp(), () => catchUp())
    }
    const run = reload(want).finally(() => { if (catching?.run === run) catching = null })
    catching = { want, run }
    return run
  }

  async function reload(want: string): Promise<void> {
    const res = await netControlCall(control, { op: 'reload' }, 10_000)
    if (res.ok !== true) {
      // Going away already (a restart it asked for): the next child reads the file.
      if (res.error === 'shutting down') { ready = false; return }
      // Refused: the one it runs stays, on disk too, so a restart does not crash on it
      // (unless a newer config was written meanwhile: that one is the next to try).
      if (applied && readText(configFile) === want) writeFileAtomic(configFile, applied)
      throw new NetConfigRefused(typeof res.error === 'string' ? res.error : 'invalid')
    }
    // A new key, relay or root: it exits 75 and the next one starts on the file.
    if (res.restart === true) {
      ready = false
      if (child) askedRestart.add(child)
      if (adopted) (child as AdoptedNet | null)?.expectRestart()
      else {
        // Still there RESTART_EXIT_MS on: ended as any other (its 'stuck' too, net-end.ts).
        const proc = child
        const t = setTimeout(() => { if (proc && child === proc && proc.exitCode == null && proc.signalCode == null) void endChild(proc, false) }, RESTART_EXIT_MS)
        t.unref?.()
      }
      return
    }
    applied = want
    try { writeFileAtomic(goodFile, want) } catch { /* best effort */ }
  }

  function spawnChild(): void {
    timer = null
    if (stopping || child || taking || !fs.existsSync(configFile)) return
    let bin = deps.bin()
    onPrevious = false
    if (!bin) {
      fetchThenSpawn()
      bin = previousBin()
      if (!bin) { lastError = 'walnut-net is not installed on this host yet'; return }
      onPrevious = true
      log('info', 'walnut-net: running an older version while this one downloads', { bin })
    }
    const runsPrevious = onPrevious
    ensureState()
    ready = false
    applied = null
    pointConfigHere()
    spawnedWith = readText(configFile)
    let cameUp = false
    childStartedAt = now()
    // On a lease (net_survives_restart): its own session, stdin closed, its log written by itself;
    // an older download run while this version downloads knows no lease and starts as before.
    const onLease = survives() && !runsPrevious && !leaseRefused
    let logFd: number | null = null
    let proc: ChildProcess
    try {
      if (onLease) logFd = fs.openSync(logFile, 'a', 0o600)
      proc = onLease
        ? deps.spawn(bin, ['run', '--config', configFile, '--lease-secs', String(leaseSecs)], { stdio: ['ignore', 'pipe', logFd ?? 'ignore'], detached: true, env: netChildEnv() })
        : deps.spawn(bin, ['run', '--config', configFile, '--exit-on-stdin-eof'], { stdio: ['pipe', 'pipe', 'pipe'], detached: false, env: netChildEnv() })
    } catch (err) {
      lastError = `walnut-net did not start: ${(err as Error).message}`
      scheduleRestart()
      return
    } finally {
      // The child has its own copy of the descriptor.
      if (logFd !== null) { try { fs.closeSync(logFd) } catch { /* closed */ } }
    }
    child = proc
    leased = false
    adopted = false
    let out = ''
    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (d: string) => {
      out += d
      let nl: number
      while ((nl = out.indexOf('\n')) >= 0) {
        const line = out.slice(0, nl)
        out = out.slice(nl + 1)
        try {
          const ev = JSON.parse(line) as { event?: string; id?: string; protocol?: number }
          if (ev.event === 'ready' && typeof ev.id === 'string') {
            protocol = typeof ev.protocol === 'number' ? ev.protocol : 1
            // One older than 0.4.0 ignores --lease-secs: no lease and no pipe would end it, so it is
            // started again as before (and every later start too).
            if (onLease && protocol < LEASE_PROTOCOL) {
              leaseRefused = true
              log('warn', 'walnut-net does not take a lease; it runs as before, ending with this Walnut server', { protocol })
              startAgain = proc
              try { proc.kill('SIGTERM') } catch { /* gone */ }
              return
            }
            ready = true
            cameUp = true
            const ino = controlInode(control)
            if (ino !== null) boundIno.set(proc, ino)
            id = ev.id
            lastError = null
            applied = spawnedWith
            if (spawnedWith) { try { writeFileAtomic(goodFile, spawnedWith) } catch { /* best effort */ } }
            if (!runsPrevious && bin && path.dirname(bin) === binDir) pruneNetBinaries(binDir)
            if (onLease && protocol >= LEASE_PROTOCOL) { leased = true; stopHolding?.(); stopHolding = holdNet(control, holdMs, () => { void rotateNetLog(logFile, LOG_MAX_BYTES) }) }
            log('info', 'walnut-net ready', { id: ev.id, pid: proc.pid, previous: runsPrevious, ...(onLease ? { leaseSecs } : {}) })
            settleReady(true)
            // The config may have changed while it was starting (it reads it once, before ready).
            catchUp().catch((err: Error) => { if (child === proc) lastError = err.message; log('warn', 'walnut-net did not take its new config', { error: err.message }) })
          }
        } catch { /* not ours */ }
      }
    })
    let errTail = ''
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (d: string) => { appendLog(d); errTail = (errTail + d).slice(-2000) })
    proc.stdin?.on('error', () => { /* it exited */ })
    proc.on('error', (err) => { if (child === proc) lastError = `walnut-net: ${err.message}` })
    watchExit(proc, { cameUp: () => cameUp, runsPrevious, errTail: () => errTail, onLease })
  }

  /** The child's end, started or taken over: restart it, at once (75) or with the backoff. */
  function watchExit(proc: ChildProcess, at: { cameUp: () => boolean; runsPrevious: boolean; errTail: () => string; onLease: boolean }): void {
    const since = { at: 0 }
    // Ended, SIGKILLed and still there STUCK_AFTER_KILL_MS on (net-adopt.ts adoptNet, net-end.ts endChild):
    // it never runs again, so it never answers again. Its socket is unlinked (its listener still takes
    // connections, and a new walnut-net refuses to bind where one does) and its end is told now.
    proc.on('stuck', () => {
      if (proc !== child || superseded.has(proc)) return
      // Still the child, so no successor bound yet: one held before its ready line has the inode read now.
      const freed = unlinkControlSocket(control, boundIno.get(proc) ?? controlInode(control))
      log('warn', 'walnut-net did not exit after SIGKILL; a new one starts beside it', { pid: proc.pid, adopted, freed, afterKillMs: STUCK_AFTER_KILL_MS })
      if (isAdoptedNet(proc)) { if (!closed && proc.pid) lingering.watch(proc.pid, proc.startedAs) } else { superseded.add(proc); since.at = now() }
      ended(null, 'SIGKILL', true)
    })
    proc.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      // Its end was told when it was found stuck: its exit now changes nothing of the one beside it.
      if (superseded.delete(proc)) {
        log('info', 'walnut-net that did not exit after SIGKILL has now exited', { pid: proc.pid, code, signal, afterKillMs: now() - since.at + STUCK_AFTER_KILL_MS })
        return
      }
      ended(code, signal, false)
    })
    function ended(code: number | null, signal: NodeJS.Signals | null, stuck: boolean): void {
      if (child === proc) {
        child = null
        stopHolding?.()
        stopHolding = null
        leased = false
        adopted = false
      }
      ready = false
      applied = null
      // A reload in flight was asked of this one: the next reads the file, and a reload asks it afresh.
      catching = null
      lastExit = { code, signal, at: now() }
      if (stopping) { settleReady(false); return }
      const hung = endedHung === proc
      if (hung) endedHung = null
      // A restart for a new config (or as before, see leaseRefused): whoever waits for it waits for the next child.
      if (code === EXIT_RESTART || startAgain === proc || (stuck && askedRestart.has(proc))) {
        log('info', code === EXIT_RESTART || stuck ? 'walnut-net restarts for a new config' : leaseRefused ? 'walnut-net starts again with no lease' : 'walnut-net starts again where this Walnut server is now')
        startAgain = null
        restarts++
        spawnChild()
        return
      }
      settleReady(false)
      const tail = at.errTail().trim().split('\n').slice(-3).join(' | ')
      const endedWhy = (proc as Partial<AdoptedNet>).endedWhy
      lastError = endedWhy ? `walnut-net (taken over from the previous Walnut server) ended: ${endedWhy}` : `walnut-net exited (${signal ?? code})${tail ? `: ${tail.slice(-400)}` : ''}`
      if (hung && !endedWhy) lastError = `walnut-net ${HUNG_WHY}`
      if (stuck) lastError = `walnut-net ${STUCK_WHY}`
      if (!stuck) log('warn', 'walnut-net exited', { code, signal, ...(endedWhy || hung ? { why: endedWhy ?? HUNG_WHY } : {}), tail: tail.slice(-400) })
      // On a lease its stderr is its own log file: the error gets its last lines once read.
      if (at.onLease) {
        const said = lastError
        void netLogTail(logFile).then((t) => {
          const last = t.trim().split('\n').slice(-3).join(' | ')
          if (last && lastError === said) lastError = `${said}: ${last.slice(-400)}`
        })
      }
      // Only a config it cannot read goes back (an older version may not read a newer one).
      if (!at.cameUp() && code === EXIT_CONFIG && !at.runsPrevious) rollBack()
      if (now() - childStartedAt > HEALTHY_MS) failures = 0
      scheduleRestart()
    }
  }

  /** The first start's look at what runs on the control socket (net-takeover.ts). */
  function takeOver(): Promise<void> {
    const bin = deps.bin()
    return takeOverRunning({
      control, stateDir, io, holdMs, silentEndMs, survives: survives(), bin, previousBin, identity, log,
      stopping: () => stopping, hasConfig: () => fs.existsSync(configFile),
      onTick: () => { void rotateNetLog(logFile, LOG_MAX_BYTES) }, fetchNew: fetchThenSpawn, backoff: scheduleRestart, install,
      linger: (pid, start) => {
        log('warn', 'walnut-net: the one running did not exit after SIGKILL; a new one starts beside it', { pid, afterKillMs: STUCK_AFTER_KILL_MS })
        if (!closed) lingering.watch(pid, start)
      },
    })
  }

  /** The one taken over becomes the child: ready on it, its exit watched, its config caught up. */
  function install(proc: AdoptedNet, found: Extract<NetFound, { kind: 'adopt' }>, me: string): void {
    ensureState()
    child = proc
    childStartedAt = now()
    protocol = found.hello.protocol
    id = me
    leased = true
    adopted = true
    onPrevious = found.previous
    lastError = null
    // The text it runs is known by its hash: the same as the file needs no reload.
    spawnedWith = readText(configFile)
    applied = spawnedWith && found.hello.configSha === sha256Text(spawnedWith) ? spawnedWith : null
    ready = true
    const ino = controlInode(control)
    if (ino !== null) boundIno.set(proc, ino)
    watchExit(proc, { cameUp: () => true, runsPrevious: false, errTail: () => '', onLease: true })
    log('info', 'walnut-net taken over from the previous Walnut server', { pid: found.hello.pid, version: found.hello.version, protocol, reload: applied === null })
    settleReady(true)
    catchUp().catch((err: Error) => { if (child === proc) lastError = err.message; log('warn', 'walnut-net did not take its new config', { error: err.message }) })
  }

  function scheduleRestart(): void {
    if (stopping || timer) return
    const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length - 1)]
    failures++
    restarts++
    timer = setTimeout(spawnChild, wait)
    timer.unref?.()
  }

  function waitReady(timeoutMs: number): Promise<boolean> {
    if (ready) return Promise.resolve(true)
    return new Promise((resolve) => {
      const t = setTimeout(() => { readyWaiters = readyWaiters.filter((f) => f !== done); resolve(false) }, timeoutMs)
      const done = (ok: boolean) => { clearTimeout(t); resolve(ok) }
      readyWaiters.push(done)
    })
  }

  /** This host's endpoint id, making the key on first use (no network needed). */
  async function identity(): Promise<string> {
    if (id) return id
    const bin = deps.bin() ?? previousBin() ?? await haveBin()
    ensureState()
    id = await netKeyId(deps.spawn, bin, keyFile)
    return id
  }

  /**
   * `proc`, the child two looks after a wake or a network change got no answer from, is hung: ended now
   * by its own pid (one taken over: after the start check, net-adopt.ts endHung). Nothing when it is no
   * longer the child (a restart swapped in another during the looks), already ending, or the supervisor
   * stops. Its end is a failure: the next starts after the backoff (watchExit). Whether it was ended.
   */
  function endHung(proc: ChildProcess): boolean {
    if (proc !== child || endedHung === proc || stopping) return false
    endedHung = proc
    ready = false
    lastError = `walnut-net ${HUNG_WHY}`
    log('warn', 'walnut-net did not answer two looks after a wake or a network change; it is ended', { pid: proc.pid, adopted })
    if (adopted) (proc as AdoptedNet).endHung(HUNG_WHY)
    else void endChild(proc, false)
    return true
  }

  /** End the child and wait for it; the supervisor keeps running. */
  async function stopChild(): Promise<void> {
    if (timer) { clearTimeout(timer); timer = null }
    const proc = child
    if (!proc) return
    const was = stopping
    stopping = true
    await endChild(proc, true)
    stopping = was
  }

  /** This supervisor stops: the ones that outlived their SIGKILL are no longer watched. */
  function forgetLingering(): void {
    closed = true
    lingering.stopAll()
  }

  async function stop(): Promise<void> {
    stopping = true
    if (timer) { clearTimeout(timer); timer = null }
    cancelFetch()
    forgetLingering()
    if (taking) await taking
    if (child) await endChild(child, false)
  }

  /** The running walnut-net is on a lease: it may be left running. */
  function onLeaseNow(): boolean {
    return !!child && ready && leased && protocol >= LEASE_PROTOCOL
  }

  function release(): void {
    stopping = true
    if (timer) { clearTimeout(timer); timer = null }
    cancelFetch()
    forgetLingering()
    stopHolding?.()
    stopHolding = null
    const proc = child
    if (!proc) return
    log('info', 'walnut-net left running for the next Walnut server', { pid: proc.pid, leaseSecs })
    if (adopted) (proc as AdoptedNet).release()
    else { proc.stdout?.destroy(); proc.unref() }
  }

  // The net.* commands (net-core-commands.ts) see the supervisor through this.
  const commands = createNetCommands({
    configFile, goodFile, keyFile, portFile: deps.portFile, control,
    get child() { return child }, get ready() { return ready }, get protocol() { return protocol }, get id() { return id },
    get restarts() { return restarts }, get lastExit() { return lastExit }, get startedAt() { return childStartedAt }, now, silentEndMs, get leased() { return leased }, get adopted() { return adopted },
    get lastError() { return lastError }, set lastError(v) { lastError = v },
    get rolledBack() { return rolledBack }, set rolledBack(v) { rolledBack = v },
    get taking() { return taking },
    bin: deps.bin, previousBin, haveBin, readText, ensureState, identity, waitReady, catchUp, stopChild, spawnChild,
    startFresh() { failures = 0; if (timer) { clearTimeout(timer); timer = null } spawnChild() },
    // One this server started tells its own exit; one taken over is looked at now (net-adopt.ts).
    lookNow() { if (adopted && child) (child as AdoptedNet).lookNow?.() },
    endHung,
    chooseSurvives(on) {
      if (on === chosen) return
      chosen = on
      try { ensureState(); writeFileAtomic(survivesFile, on ? '1\n' : '0\n') } catch { /* kept in memory */ }
    },
  })

  return {
    controlPath: control,
    /** `net.configure` takes `phones` and `webSocket` (Walnut Connect): what capability net-web-v1 says. */
    webDoor: true as const,
    /** At daemon start: run it when this host has a config (net_survives_restart: take over the one running first). */
    start(): void {
      if (survives() || fs.existsSync(runningFile(stateDir))) {
        taking = takeOver().catch((err: Error) => { log('warn', 'walnut-net: the look at the one running failed', { error: err.message }) })
          // walnut-net reads these places at its start alone: a reload answers ok and keeps the old ones. So the
          // config is changed only as that one is ended: changed before, a stop meanwhile left it running on
          // the old places with nothing to tell the next server so.
          .then(() => { if (stopping || !child || !pointConfigHere()) return undefined; startAgain = child; return endChild(child, true) })
          .finally(() => { taking = null; if (!child && !timer) spawnChild() })
        return
      }
      if (fs.existsSync(configFile)) spawnChild()
    },

    identity,

    ...commands,

    stopChild,

    /** walnut-net ends with the daemon (its stop, and a start that failed part way). */
    stop,

    /**
     * The daemon's shutdown drain. With net_survives_restart and a walnut-net on a lease (protocol 5
     * or later, started so or taken over), it is left running, unheld, for the next daemon to take
     * over within its lease (none comes: it ends by itself); otherwise it ends, as before.
     */
    async shutdown(): Promise<void> {
      // Set first, as stop() does: a takeover still looking stops looking and takes nothing on.
      stopping = true
      if (taking) await taking
      if (survives() && onLeaseNow()) return release()
      return stop()
    },
  }
}

export type NetSupervisor = ReturnType<typeof createNetSupervisor>
