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
 * then its pid after a start-time check).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { fetchNetBinary } from './net-binary.js'
import { netChildEnv, netConfigFileText, parseNetConfig, previousNetBinary, pruneNetBinaries, type NetConfigureRequest } from './net-config-core.js'
import {
  endpointArg, ensurePrivateDir, inviteList, JOIN_PROTOCOL, joinRequest, LEASE_PROTOCOL, NETWORK_CHANGE_PROTOCOL, NetConfigRefused, netControlCall, netControlPath, netKeyId,
  OLD_NET, OLD_NET_RELAY, OLD_NET_RELAY_RETRY, writeFileAtomic, type JoinAsk, type NetStatus,
} from './net-control.js'
import {
  adoptNet, clearRunning, defaultAdoptIo, holdNet, judgeRunning, NET_HOLD_MS, NET_LEASE_SECS, netHello, netLogTail, rotateNetLog, runningFile, sha256Text,
  type AdoptedNet, type AdoptIo, type NetFound,
} from './net-adopt.js'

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
  let fetching = false
  let fetchFailures = 0
  let fetchTimer: ReturnType<typeof setTimeout> | null = null
  // The child runs an older walnut-net while this version downloads.
  let onPrevious = false
  // The reload in flight, and the text it asks for: one at a time.
  let catching: { want: string; run: Promise<void> } | null = null
  let configChain: Promise<unknown> = Promise.resolve()
  const binDir = path.join(stateDir, 'bin')
  const leaseSecs = deps.leaseSecs ?? NET_LEASE_SECS
  // Held at least three times a lease, so one late hold never ends it (a 5 s lease in a test too).
  const holdMs = deps.holdMs ?? Math.min(NET_HOLD_MS, Math.floor((leaseSecs * 1000) / 3))
  const io = deps.adoptIo ?? defaultAdoptIo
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
  const fetchBin = deps.fetchBin ?? (() => fetchNetBinary({ dir: binDir, log }))
  const previousBin = deps.previousBin ?? (() => previousNetBinary(binDir))

  /** The executable, downloaded the first time this host needs one. */
  // One download at a time: two would write the same `.part` file.
  let downloading: Promise<string> | null = null
  async function haveBin(): Promise<string> {
    const found = deps.bin()
    if (found) return found
    if (process.env.WALNUT_NET_NO_DOWNLOAD === '1') throw new Error('walnut-net is not installed on this host')
    downloading ??= (async () => {
      try {
        await fetchBin()
      } catch (err) {
        lastError = `walnut-net is not installed on this host, and its download failed: ${(err as Error).message}`
        throw new Error(lastError)
      }
      const got = deps.bin()
      if (!got) throw new Error('walnut-net downloaded, but it is not where Walnut on this host looks')
      return got
    })().finally(() => { downloading = null })
    return downloading
  }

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
   * No walnut-net of this version here (a new install, or a daemon that moved to a newer
   * version): download it, then start on it. A machine that joined has a config and no
   * one else to ask, so this never waits for the server; a failed download is tried
   * again, at most every 30 minutes. An older download keeps running meanwhile.
   */
  function fetchThenSpawn(): void {
    if (fetching || stopping || fetchTimer) return
    fetching = true
    haveBin().then(() => {
      fetching = false
      fetchFailures = 0
      if (!child) { spawnChild(); return }
      if (onPrevious) {
        log('info', 'walnut-net: this version downloaded; moving to it')
        void stopChild().then(() => spawnChild())
      }
    }, (err: Error) => {
      fetching = false
      if (!child) { lastError = err.message; settleReady(false) }
      log('warn', 'walnut-net: download failed', { error: err.message })
      const wait = Math.min(60_000 * 2 ** fetchFailures++, 30 * 60_000)
      if (stopping) return
      fetchTimer = setTimeout(() => { fetchTimer = null; if (child) fetchThenSpawn(); else spawnChild() }, wait)
      fetchTimer.unref?.()
    })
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
    if (res.restart === true) { ready = false; if (adopted) (child as AdoptedNet | null)?.expectRestart(); return }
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
    spawnedWith = readText(configFile)
    let cameUp = false
    childStartedAt = now()
    // On a lease (net_survives_restart): its own session, stdin closed, its log written by itself;
    // an older download run while this version downloads knows no lease and starts as before.
    const onLease = !!deps.survivesRestart && !runsPrevious && !leaseRefused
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
            id = ev.id
            lastError = null
            applied = spawnedWith
            if (spawnedWith) { try { writeFileAtomic(goodFile, spawnedWith) } catch { /* best effort */ } }
            if (!runsPrevious && bin && path.dirname(bin) === binDir) pruneNetBinaries(binDir)
            if (onLease && protocol >= LEASE_PROTOCOL) { leased = true; stopHolding?.(); stopHolding = holdNet(control, holdMs, () => { void rotateNetLog(logFile, LOG_MAX_BYTES) }) }
            log('info', 'walnut-net ready', { id: ev.id, pid: proc.pid, previous: runsPrevious, ...(onLease ? { leaseSecs } : {}) })
            settleReady(true)
            // The config may have changed while it was starting (it reads it once, before ready).
            catchUp().catch((err: Error) => { lastError = err.message; log('warn', 'walnut-net did not take its new config', { error: err.message }) })
          }
        } catch { /* not ours */ }
      }
    })
    let errTail = ''
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (d: string) => { appendLog(d); errTail = (errTail + d).slice(-2000) })
    proc.stdin?.on('error', () => { /* it exited */ })
    proc.on('error', (err) => { lastError = `walnut-net: ${err.message}` })
    watchExit(proc, { cameUp: () => cameUp, runsPrevious, errTail: () => errTail, onLease })
  }

  /** The child's end, started or taken over: restart it, at once (75) or with the backoff. */
  function watchExit(proc: ChildProcess, at: { cameUp: () => boolean; runsPrevious: boolean; errTail: () => string; onLease: boolean }): void {
    proc.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      if (child === proc) {
        child = null
        stopHolding?.()
        stopHolding = null
        leased = false
        adopted = false
      }
      ready = false
      applied = null
      lastExit = { code, signal, at: now() }
      if (stopping) { settleReady(false); return }
      // A restart for a new config (or as before, see leaseRefused): whoever waits for it waits for the next child.
      if (code === EXIT_RESTART || startAgain === proc) {
        log('info', code === EXIT_RESTART ? 'walnut-net restarts for a new config' : 'walnut-net starts again with no lease')
        startAgain = null
        restarts++
        spawnChild()
        return
      }
      settleReady(false)
      const tail = at.errTail().trim().split('\n').slice(-3).join(' | ')
      lastError = `walnut-net exited (${signal ?? code})${tail ? `: ${tail.slice(-400)}` : ''}`
      log('warn', 'walnut-net exited', { code, signal, tail: tail.slice(-400) })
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
    })
  }

  /**
   * The first start of this daemon's network with net_survives_restart on: take over the
   * walnut-net a previous daemon left running when it is the one this daemon would start; else
   * end it (one on a lease) or wait for it to go, then start as before. Off: a walnut-net on a
   * lease (only an earlier daemon with it on starts one, and only such a one writes running.json)
   * is asked to stop first, so turning it off never leaves the network waiting out the lease.
   */
  async function takeOver(): Promise<void> {
    let found: NetFound
    try {
      if (deps.survivesRestart) found = await judgeRunning({ control, stateDir, bin: deps.bin(), io })
      else {
        // Off: only a walnut-net on a lease is asked to stop (one with none ends with its own daemon).
        const h = await netHello(control)
        found = h && h !== 'old' && h.leased ? { kind: 'replace', why: 'net_survives_restart is off', stop: true, pid: null, start: null } : { kind: 'none' }
      }
    } catch (err) {
      found = { kind: 'replace', why: (err as Error).message, stop: false, pid: null, start: null }
    }
    // A daemon stopping while it looks leaves what runs alone: its lease ends it, or the next daemon takes it.
    if (stopping) return
    if (found.kind === 'adopt' && fs.existsSync(configFile)) {
      try { await adopt(found); return } catch (err) {
        if (stopping) return
        log('warn', 'walnut-net: could not take over the one running', { error: (err as Error).message })
        found = { kind: 'replace', why: 'it could not be taken over', stop: true, pid: found.hello.pid, start: found.start }
      }
    }
    if (found.kind === 'none') return
    const replace = found.kind === 'replace' ? found : { kind: 'replace' as const, why: 'this host has no network config', stop: true, pid: found.hello.pid, start: found.start }
    log('info', 'walnut-net: the one running is not taken over', { why: replace.why })
    if (!(await clearRunning(replace, control, io, () => stopping)) && !stopping) {
      // Still answering: a start now would be refused, so the usual backoff tries again.
      log('warn', 'walnut-net: the one running did not go; starting a new one after the backoff')
      scheduleRestart()
    }
  }

  async function adopt(found: Extract<NetFound, { kind: 'adopt' }>): Promise<void> {
    const me = await identity()
    // Held first: the lease may be close to its end after a slow restart, and one that no longer
    // answers is not taken over.
    const held = await netControlCall(control, { op: 'hold' }, 3_000)
    if (held.ok !== true) throw new Error('it did not take a hold')
    if (stopping) throw new Error('the Walnut server is stopping')
    ensureState()
    const proc: AdoptedNet = adoptNet({ control, pid: found.hello.pid, start: found.start, holdMs, io, onTick: () => { void rotateNetLog(logFile, LOG_MAX_BYTES) } })
    child = proc
    childStartedAt = now()
    protocol = found.hello.protocol
    id = me
    leased = true
    adopted = true
    onPrevious = false
    lastError = null
    // The text it runs is known by its hash: the same as the file needs no reload.
    spawnedWith = readText(configFile)
    applied = spawnedWith && found.hello.configSha === sha256Text(spawnedWith) ? spawnedWith : null
    ready = true
    watchExit(proc, { cameUp: () => true, runsPrevious: false, errTail: () => '', onLease: true })
    log('info', 'walnut-net taken over from the previous Walnut server', { pid: found.hello.pid, version: found.hello.version, protocol, reload: applied === null })
    settleReady(true)
    catchUp().catch((err: Error) => { lastError = err.message; log('warn', 'walnut-net did not take its new config', { error: err.message }) })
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

  async function call(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!ready && !(await waitReady(10_000))) throw new Error(lastError ?? 'walnut-net is not running on this host')
    const res = await netControlCall(control, req)
    if (res.ok !== true) throw new Error(typeof res.error === 'string' ? res.error : 'walnut-net refused')
    return res
  }

  /** This host's endpoint id, making the key on first use (no network needed). */
  async function identity(): Promise<string> {
    if (id) return id
    const bin = deps.bin() ?? previousBin() ?? await haveBin()
    ensureState()
    id = await netKeyId(deps.spawn, bin, keyFile)
    return id
  }

  /** End the child: SIGTERM, then SIGKILL after 3 s; `waitExit` waits for its exit, else only for the kill. */
  function endChild(proc: ChildProcess, waitExit: boolean): Promise<void> {
    return new Promise<void>((resolve) => {
      const kill = setTimeout(() => { try { proc.kill('SIGKILL') } catch { /* gone */ } if (!waitExit) resolve() }, 3_000)
      proc.once('exit', () => { clearTimeout(kill); resolve() })
      try { proc.kill('SIGTERM') } catch { clearTimeout(kill); resolve() }
    })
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

  async function stop(): Promise<void> {
    stopping = true
    if (timer) { clearTimeout(timer); timer = null }
    if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null }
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
    if (fetchTimer) { clearTimeout(fetchTimer); fetchTimer = null }
    stopHolding?.()
    stopHolding = null
    const proc = child
    if (!proc) return
    log('info', 'walnut-net left running for the next Walnut server', { pid: proc.pid, leaseSecs })
    if (adopted) (proc as AdoptedNet).release()
    else { proc.stdout?.destroy(); proc.unref() }
  }

  async function applyConfig(req: NetConfigureRequest): Promise<{ endpointId: string; running: boolean }> {
    if (taking) await taking
    if (req.enabled === false) {
      // The config first: the server's link to this daemon may ride the child it stops.
      try { fs.rmSync(configFile, { force: true }) } catch { /* gone */ }
      try { fs.rmSync(goodFile, { force: true }) } catch { /* gone */ }
      await stopChild()
      return { endpointId: await identity(), running: false }
    }
    const parsed = parseNetConfig(req)
    // An older walnut-net reads no relay mode and would run with no relay at all. A host with
    // none at all fetches this version before it starts (a new machine joining waits for it);
    // one running, or starting, an older one is checked by the protocol it reports.
    if (parsed.relayMode && child) {
      if (!ready) await waitReady(15_000)
      // The protocol its ready line gave: an older download run while this one downloads may
      // well have relay modes (0.2.0 and on); only one without them is refused, and one that
      // has not said yet is not taken on trust. One that exited meanwhile starts below.
      if (child && !ready) throw new Error(`walnut-net is still starting on this host; try again in a minute${lastError ? ` (${lastError})` : ''}`)
      if (child && protocol < JOIN_PROTOCOL) throw new Error(OLD_NET_RELAY)
    }
    if (parsed.relayMode && !child && !deps.bin() && !previousBin()) await haveBin()
    const firstStart = !child
    const before = readText(configFile)
    ensureState()
    const me = await identity()
    const text = netConfigFileText(parsed, { self: me, keyFile, portFile: deps.portFile, control })
    if (readText(configFile) !== text) writeFileAtomic(configFile, text)
    rolledBack = false
    if (!child) {
      failures = 0
      if (timer) { clearTimeout(timer); timer = null }
      spawnChild()
    } else if (await waitReady(15_000)) {
      // Running: it reads the new text now. A child still starting reads it once ready.
      try {
        await catchUp()
      } catch (err) {
        if (err instanceof NetConfigRefused) throw new Error(`walnut-net refused the config: ${err.message}`)
        // No answer: the file holds the new text and the next configure, or the next
        // start, applies it (applied still names the old one).
        throw new Error(`walnut-net did not take the new config yet: ${(err as Error).message}`)
      }
    }
    const ok = await waitReady(15_000)
    if (!ok && rolledBack) throw new Error(lastError ?? 'walnut-net did not start on this config')
    if (ok && firstStart && parsed.relayMode && protocol < JOIN_PROTOCOL) {
      // It started an older one (an older download while this version downloads, or a build
      // with no version in its name), which ignored the mode: what ran before goes back.
      const downloading = !deps.bin()
      await stopChild()
      if (before !== null) { writeFileAtomic(configFile, before); spawnChild() } else fs.rmSync(configFile, { force: true })
      throw new Error(downloading ? OLD_NET_RELAY_RETRY : OLD_NET_RELAY)
    }
    return { endpointId: me, running: ok }
  }

  return {
    controlPath: control,
    /** `net.configure` takes `phones` and `webSocket` (Walnut Connect): what capability net-web-v1 says. */
    webDoor: true as const,
    /** At daemon start: run it when this host has a config (net_survives_restart: take over the one running first). */
    start(): void {
      if (deps.survivesRestart || fs.existsSync(runningFile(stateDir))) {
        taking = takeOver().catch((err: Error) => { log('warn', 'walnut-net: the look at the one running failed', { error: err.message }) })
          .finally(() => { taking = null; if (!child && !timer) spawnChild() })
        return
      }
      if (fs.existsSync(configFile)) spawnChild()
    },

    async status(): Promise<NetStatus> {
      const enabled = fs.existsSync(configFile)
      if (!id && (deps.bin() ?? previousBin()) && fs.existsSync(keyFile)) { try { await identity() } catch { /* reported below */ } }
      // Read after the awaits above: `running` and `node` describe the same moment.
      let node: Record<string, unknown> | null = null
      if (ready) {
        try { node = await netControlCall(control, { op: 'status' }, 5_000) } catch (err) { lastError = (err as Error).message }
      }
      return {
        available: !!(deps.bin() ?? previousBin()), enabled, running: !!child && ready, pid: child?.pid ?? null, endpointId: id, restarts,
        lastExit, lastError, node, ...(ready ? { protocol } : {}), ...(leased ? { leased, adopted } : {}),
      }
    },

    identity,

    /** Write the config the server sent and (re)start walnut-net; `enabled: false` stops and removes it. One at a time. */
    configure(req: NetConfigureRequest): Promise<{ endpointId: string; running: boolean }> {
      const run = configChain.then(() => applyConfig(req), () => applyConfig(req))
      configChain = run.catch(() => {})
      return run
    },

    async forward(req: { to?: unknown }): Promise<{ port: number }> {
      const res = await call({ op: 'forward', to: endpointArg(req.to) })
      return { port: Number(res.port) }
    },

    async probe(req: { to?: unknown }): Promise<Record<string, unknown>> {
      const res = await call({ op: 'probe', to: endpointArg(req.to) })
      return (res.link ?? {}) as Record<string, unknown>
    },

    /**
     * `net.recheck`: this machine's network changed (the server saw its addresses change,
     * host-wake-signal.ts), so walnut-net looks at the network again and dials every member
     * fresh at once, instead of riding a connection whose path is gone until QUIC's 30 s
     * idle timeout. Never waits for a walnut-net that is not up, and an older one (no
     * `network-change`) is left alone: either way `sent: false`.
     */
    async networkChange(): Promise<{ sent: boolean; refreshed?: number; why?: string }> {
      if (!child || !ready) return { sent: false, why: 'walnut-net is not running' }
      if (protocol < NETWORK_CHANGE_PROTOCOL) return { sent: false, why: 'walnut-net is older than the network-change op' }
      const res = await netControlCall(control, { op: 'network-change' }, 5_000)
      if (res.ok !== true) throw new Error(typeof res.error === 'string' ? res.error : 'walnut-net refused')
      return { sent: true, refreshed: typeof res.refreshed === 'number' ? res.refreshed : 0 }
    },

    /**
     * The invites walnut-net checks joins against (a Mac with no companion): replaces the
     * pending set. Only a hash of each code ever reaches walnut-net.
     */
    async invites(req: { invites?: unknown }): Promise<{ ok: true }> {
      const invites = inviteList(req.invites)
      if (!ready && !(await waitReady(10_000))) throw new Error(lastError ?? 'walnut-net is not running on this host')
      if (protocol < JOIN_PROTOCOL) throw new Error(OLD_NET)
      await call({ op: 'invites', invites })
      return { ok: true }
    },

    /**
     * On a new machine: let the Mac at `to` in on the ticket's relay (`relayMode`), ask it
     * to take this machine in with the code from its invite, and on a refusal put back the
     * network this machine had (none: off), so a second paste of the same command never
     * cuts off a machine that joined. Without `relayMode` it asks over the network as it
     * runs. `joined`, not `ok`: the daemon's reply already has an `ok` of its own.
     */
    async join(req: JoinAsk): Promise<{ joined: boolean; name?: string; error?: string }> {
      const { to, control: joinControl, relayMode } = joinRequest(req)
      const ask = async (): Promise<{ joined: boolean; name?: string; error?: string }> => {
        if (!ready && !(await waitReady(10_000))) throw new Error(lastError ?? 'walnut-net is not running on this host')
        if (protocol < JOIN_PROTOCOL) throw new Error(OLD_NET)
        const res = await netControlCall(control, joinControl, 40_000)
        if (res.ok === true) return { joined: true, name: typeof res.name === 'string' ? res.name : '' }
        return { joined: false, error: typeof res.error === 'string' ? res.error : 'refused' }
      }
      if (relayMode === undefined) return ask()
      const mode = relayMode
      // One at a time with every configure: nothing changes the network halfway through.
      const run = configChain.then(async () => {
        const before = readText(configFile)
        let res: { joined: boolean; name?: string; error?: string } | null = null
        try {
          await applyConfig({ relayMode: mode, members: [{ id: to, name: 'Mac', accept: true }] })
          res = await ask()
          return res
        } finally {
          // No answer on a machine that had no network: kept, so a Mac that took it in but whose
          // answer was lost still reaches it, and the same command can be run again.
          if (!res?.joined && !(res?.error === 'no_answer' && before === null)) {
            let previous: NetConfigureRequest | null = null
            try { previous = before ? JSON.parse(before) as NetConfigureRequest : null } catch { /* unreadable: off */ }
            await applyConfig(previous ?? { enabled: false }).catch((err: Error) => { lastError = `could not put back the network after a refused join: ${err.message}` })
          }
        }
      })
      configChain = run.catch(() => {})
      return run
    },

    stopChild,

    /** walnut-net ends with the daemon (its stop, and a start that failed part way). */
    stop,

    /**
     * The daemon's shutdown drain. With net_survives_restart and a walnut-net on a lease (protocol 5
     * or later, started so or taken over), it is left running, unheld, for the next daemon to take
     * over within its lease (none comes: it ends by itself); otherwise it ends, as before.
     */
    async shutdown(): Promise<void> {
      if (taking) await taking
      if (deps.survivesRestart && onLeaseNow()) return release()
      return stop()
    },
  }
}

export type NetSupervisor = ReturnType<typeof createNetSupervisor>
