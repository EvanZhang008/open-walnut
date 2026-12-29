import crypto from 'node:crypto'
import nodeFs from 'node:fs'
import nodeNet from 'node:net'
import path from 'node:path'

export const DAEMON_LOCK_MAGIC = 'walnut-daemon-lock/1'
export const DAEMON_LOCK_HOST = '127.0.0.1'
export const DAEMON_LOCK_PORT_BASE = 17000
export const DAEMON_LOCK_PORT_SPAN = 12000
export const DAEMON_LOCK_DEADLINE_MS = 2000
/** How long a lock port held by no answering owner is retried (acquireDaemonInstanceLock). */
export const DAEMON_LOCK_LINGER_BUDGET_MS = 1000
const HOLDER_CLOSED_UNANSWERED = 'holder closed without a complete banner line'
export const DAEMON_LOCK_MAX_BANNER_BYTES = 4096
export const DAEMON_LOCK_MAX_PORT = 65535

export interface DaemonLockBanner {
  magic: string
  uid: number
  dir: string
  pid: number
  instanceId: string
  wsPort: number | null
  /** The runtime runs inside a Walnut server's process (experiment in_process_daemon): no door. */
  inProcess?: true
  /** With inProcess: that server is a host's one Walnut service, run by the service launcher (src/binary/service-entry.ts). */
  service?: true
  /** With inProcess: that server's data dir, so a second server's refusal can say which one runs (an older banner has none). */
  home?: string
  /**
   * The holder's own runtime dir, when it is not `dir`: a daemon in the home dir also holds the
   * shared dir's lock, so that a release from before its files moved gives way there
   * (daemon-older-release-door.ts). Such a holder keeps a second daemon out of `dir` but is no
   * daemon OF it: nothing of it is in `dir`, and nothing that manages `dir`'s daemon may take it
   * for one (readDaemonInstanceOwner). A release that does not know the field sees a plain owner.
   */
  daemonDir?: string
}

export interface DaemonLockOwnerInfo {
  uid: number
  dir: string
  pid: number
  instanceId: string
  wsPort: number | null
  inProcess?: true
  service?: true
  home?: string
  /** Set when the holder's own runtime dir is another one (DaemonLockBanner.daemonDir). */
  daemonDir?: string
}

export type DaemonLockConflictReason = 'foreign' | 'timeout' | 'malformed' | 'oversize' | 'unreachable' | 'listen'

export class DaemonLockOptionsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DaemonLockOptionsError'
  }
}

export class DaemonLockConflictError extends Error {
  readonly reason: DaemonLockConflictReason
  readonly port: number
  readonly detail: string | undefined

  constructor(reason: DaemonLockConflictReason, port: number, detail?: string) {
    super(
      `the instance lock ${DAEMON_LOCK_HOST}:${port} of the Walnut server is unavailable (${reason})`
      + (detail ? `: ${detail}` : '')
      + '. Refusing to start a second Walnut server for this runtime dir.',
    )
    this.name = 'DaemonLockConflictError'
    this.reason = reason
    this.port = port
    this.detail = detail
  }
}

type LockListener = (...args: unknown[]) => void

export interface LockSocketLike {
  on(event: string, listener: LockListener): unknown
  end(data?: string): unknown
  destroy(): unknown
}

export interface LockServerLike {
  on(event: string, listener: LockListener): unknown
  listen(options: { port: number; host: string; exclusive: boolean }): unknown
  close(callback?: (err?: Error | null) => void): unknown
  address(): { port: number } | string | null
}

export interface LockNetLike {
  createServer(handler: (socket: LockSocketLike) => void): LockServerLike
  createConnection(options: { host: string; port: number }): LockSocketLike
}

export interface LockFsLike {
  realpathSync(target: string): string
}

export interface AcquireDaemonInstanceLockOptions {
  runtimeDir: string
  uid: number
  pid: number
  instanceId: string
  port?: number
  deadlineMs?: number
  net?: LockNetLike
  fs?: LockFsLike
  /** Says in the banner that the runtime runs inside a server's process (DaemonLockBanner.inProcess). */
  inProcess?: boolean
  /** And that the server is the launcher's service (DaemonLockBanner.service). */
  service?: boolean
  /** And that server's data dir (DaemonLockBanner.home). */
  home?: string
  /** The holder's own runtime dir, when it holds this lock for another dir's sake (DaemonLockBanner.daemonDir). */
  daemonDir?: string
}

export interface DaemonInstanceLockOwner {
  kind: 'owner'
  port: number
  publish(wsPort: number | null): void
  release(): Promise<void>
}

export interface DaemonInstanceLockExisting {
  kind: 'existing'
  owner: DaemonLockOwnerInfo
}

export type DaemonInstanceLockResult = DaemonInstanceLockOwner | DaemonInstanceLockExisting

function isUid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 1
}

function isInstanceId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function normalizeWsPort(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= DAEMON_LOCK_MAX_PORT
    ? value
    : null
}

export function lockDirFor(runtimeDir: string, fsApi: LockFsLike = nodeFs): string {
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir)) {
    throw new DaemonLockOptionsError(`runtimeDir must be an absolute path, got ${JSON.stringify(runtimeDir)}`)
  }
  return fsApi.realpathSync(runtimeDir)
}

export function daemonLockPort(uid: number, dir: string): number {
  const digest = crypto.createHash('sha256').update(`${uid}\0${dir}`).digest()
  return DAEMON_LOCK_PORT_BASE + (digest.readUInt32BE(0) % DAEMON_LOCK_PORT_SPAN)
}

export function buildDaemonLockBanner(info: DaemonLockOwnerInfo): DaemonLockBanner {
  return {
    magic: DAEMON_LOCK_MAGIC,
    uid: info.uid,
    dir: info.dir,
    pid: info.pid,
    instanceId: info.instanceId,
    wsPort: normalizeWsPort(info.wsPort),
    ...(info.inProcess ? { inProcess: true as const } : {}),
    ...(info.inProcess && info.service ? { service: true as const } : {}),
    ...(info.inProcess && bannerHome(info.home) ? { home: info.home } : {}),
    ...(bannerHome(info.daemonDir) && info.daemonDir !== info.dir ? { daemonDir: info.daemonDir } : {}),
  }
}

/** A data dir a banner may name: absolute, bounded, no control characters. */
function bannerHome(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('/') && value.length <= 1024 && !/[\u0000-\u001f]/.test(value)
}

export function parseDaemonLockBanner(line: string): DaemonLockBanner | null {
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Record<string, unknown>
  if (candidate.magic !== DAEMON_LOCK_MAGIC) return null
  if (!isUid(candidate.uid) || !isPid(candidate.pid) || !isInstanceId(candidate.instanceId)) return null
  if (typeof candidate.dir !== 'string' || candidate.dir.length === 0) return null
  return {
    magic: DAEMON_LOCK_MAGIC,
    uid: candidate.uid,
    dir: candidate.dir,
    pid: candidate.pid,
    instanceId: candidate.instanceId,
    wsPort: normalizeWsPort(candidate.wsPort),
    ...(candidate.inProcess === true ? { inProcess: true as const } : {}),
    ...(candidate.inProcess === true && candidate.service === true ? { service: true as const } : {}),
    ...(candidate.inProcess === true && bannerHome(candidate.home) ? { home: candidate.home } : {}),
    ...(bannerHome(candidate.daemonDir) && candidate.daemonDir !== candidate.dir ? { daemonDir: candidate.daemonDir } : {}),
  }
}

function toBuffer(chunk: unknown): Buffer {
  if (Buffer.isBuffer(chunk)) return chunk
  return Buffer.from(typeof chunk === 'string' ? chunk : String(chunk), 'utf8')
}

function readBannerLine(netApi: LockNetLike, port: number, deadlineMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const socket = netApi.createConnection({ host: DAEMON_LOCK_HOST, port })
    let accumulated = Buffer.alloc(0)
    let settled = false
    const settle = (err: Error | null, line?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { socket.destroy() } catch {}
      if (err) reject(err)
      else resolve(line as string)
    }
    const timer = setTimeout(
      () => settle(new DaemonLockConflictError('timeout', port, `no banner within ${deadlineMs}ms`)),
      deadlineMs,
    )
    timer.unref?.()
    const closedEarly = () => settle(
      new DaemonLockConflictError('malformed', port, HOLDER_CLOSED_UNANSWERED),
    )
    socket.on('data', (chunk: unknown) => {
      accumulated = Buffer.concat([accumulated, toBuffer(chunk)])
      const newline = accumulated.indexOf(0x0a)
      if (newline >= 0 && newline <= DAEMON_LOCK_MAX_BANNER_BYTES) {
        settle(null, accumulated.subarray(0, newline).toString('utf8'))
        return
      }
      if (accumulated.length > DAEMON_LOCK_MAX_BANNER_BYTES) {
        settle(new DaemonLockConflictError('oversize', port, `banner exceeded ${DAEMON_LOCK_MAX_BANNER_BYTES} bytes`))
      }
    })
    socket.on('end', closedEarly)
    socket.on('close', closedEarly)
    socket.on('error', (err: unknown) => {
      settle(new DaemonLockConflictError('unreachable', port, (err as Error)?.message ?? 'connect failed'))
    })
  })
}

async function probeExistingOwner(
  netApi: LockNetLike,
  port: number,
  uid: number,
  dir: string,
  deadlineMs: number,
): Promise<DaemonLockOwnerInfo> {
  const banner = parseDaemonLockBanner(await readBannerLine(netApi, port, deadlineMs))
  if (!banner) throw new DaemonLockConflictError('malformed', port, 'holder is not a Walnut server lock')
  if (banner.uid !== uid || banner.dir !== dir) {
    throw new DaemonLockConflictError('foreign', port, `holder uid=${banner.uid} dir=${banner.dir}`)
  }
  return {
    uid: banner.uid, dir: banner.dir, pid: banner.pid, instanceId: banner.instanceId, wsPort: banner.wsPort,
    ...(banner.inProcess ? { inProcess: true as const } : {}),
    ...(banner.service ? { service: true as const } : {}),
    ...(banner.home ? { home: banner.home } : {}),
    ...(banner.daemonDir ? { daemonDir: banner.daemonDir } : {}),
  }
}

/**
 * Read only: the daemon holding `runtimeDir`'s instance lock (its pid, ws port
 * and instance id), or null when none holds it, or the holder is no daemon of
 * this uid and dir: another user's, or one whose own dir is another one and that
 * only keeps this dir (DaemonLockBanner.daemonDir; stopping it, writing its door
 * files here or handing this dir's service over to it would act on the wrong
 * daemon). Never takes the lock, so it cannot make a starting daemon yield.
 */
export async function readDaemonInstanceOwner(options: ReadDaemonLockOptions): Promise<DaemonLockOwnerInfo | null> {
  const holder = await readDaemonInstanceHolder(options)
  return holder && !holder.daemonDir ? holder : null
}

interface ReadDaemonLockOptions {
  runtimeDir: string
  uid: number
  deadlineMs?: number
  net?: LockNetLike
  fs?: LockFsLike
}

/**
 * Read only: whoever holds `runtimeDir`'s instance lock, a daemon whose own dir is another one
 * included (`daemonDir` set). Only for a caller that asks whether the dir is held, to refuse or to
 * say why nothing starts there; whatever acts on the dir's daemon reads readDaemonInstanceOwner.
 */
export async function readDaemonInstanceHolder(options: ReadDaemonLockOptions): Promise<DaemonLockOwnerInfo | null> {
  let dir: string
  try { dir = lockDirFor(options.runtimeDir, options.fs ?? nodeFs) } catch { return null }
  const netApi = options.net ?? (nodeNet as unknown as LockNetLike)
  try {
    return await probeExistingOwner(netApi, daemonLockPort(options.uid, dir), options.uid, dir, options.deadlineMs ?? DAEMON_LOCK_DEADLINE_MS)
  } catch {
    return null
  }
}

/**
 * Read only: some process has `runtimeDir`'s lock port open, whether or not it says who it is. A holder
 * that hangs still takes connections there (the kernel does), so this tells it from a dir nobody holds.
 */
export async function daemonLockTaken(runtimeDir: string, uid: number, deadlineMs = 1_000): Promise<boolean> {
  let port: number
  try { port = daemonLockPort(uid, lockDirFor(runtimeDir)) } catch { return false }
  return new Promise((resolve) => {
    const socket = nodeNet.createConnection({ host: DAEMON_LOCK_HOST, port })
    const done = (open: boolean) => { socket.destroy(); resolve(open) }
    socket.setTimeout(deadlineMs, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

/** Probe only this one deterministic port: any fallback candidate would let a third party take the port a dead owner freed, causing two instances. */
export async function acquireDaemonInstanceLock(
  options: AcquireDaemonInstanceLockOptions,
): Promise<DaemonInstanceLockResult> {
  if (!isUid(options.uid)) throw new DaemonLockOptionsError(`uid must be a non-negative safe integer, got ${options.uid}`)
  if (!isPid(options.pid)) throw new DaemonLockOptionsError(`pid must be a safe integer greater than 1, got ${options.pid}`)
  if (!isInstanceId(options.instanceId)) throw new DaemonLockOptionsError('instanceId must be a non-empty string')
  if (options.port !== undefined && !(Number.isSafeInteger(options.port) && options.port >= 0 && options.port <= DAEMON_LOCK_MAX_PORT)) {
    throw new DaemonLockOptionsError(`port must be an integer in 0..${DAEMON_LOCK_MAX_PORT}, got ${options.port}`)
  }

  const netApi = options.net ?? (nodeNet as unknown as LockNetLike)
  const dir = lockDirFor(options.runtimeDir, options.fs ?? nodeFs)
  const requestedPort = options.port ?? daemonLockPort(options.uid, dir)
  const deadlineMs = options.deadlineMs ?? DAEMON_LOCK_DEADLINE_MS

  let wsPort: number | null = null
  const server = netApi.createServer((socket) => {
    const timer = setTimeout(() => { try { socket.destroy() } catch {} }, deadlineMs)
    timer.unref?.()
    const clear = () => clearTimeout(timer)
    socket.on('error', clear)
    socket.on('close', clear)
    const banner = buildDaemonLockBanner({ uid: options.uid, dir, pid: options.pid, instanceId: options.instanceId, wsPort, inProcess: options.inProcess ? true : undefined, service: options.service ? true : undefined, home: options.home, daemonDir: options.daemonDir })
    try { socket.end(JSON.stringify(banner) + '\n') } catch { clear() }
  })

  // One 'error' and one 'listening' listener for every pass: the lingering retry below listens up
  // to ~40 times, and a pair added per pass piled up past the emitter's limit (Bun warned
  // MaxListenersExceeded). Each event settles the pass in flight, if any; an error after the lock
  // is held settles nothing and is ignored, as before.
  let passInFlight: ((err: NodeJS.ErrnoException | null) => void) | null = null
  const settlePass = (err: NodeJS.ErrnoException | null) => {
    const settle = passInFlight
    passInFlight = null
    settle?.(err)
  }
  server.on('error', (err: unknown) => settlePass(err as NodeJS.ErrnoException))
  server.on('listening', () => settlePass(null))
  const listenOnce = () => new Promise<NodeJS.ErrnoException | null>((resolve) => {
    passInFlight = resolve
    server.listen({ port: requestedPort, host: DAEMON_LOCK_HOST, exclusive: true })
  })

  // A holder that answers no banner and then is gone (it refused the connection, or closed it
  // unanswered) was no owner: a child another thread of this process was starting held a copy of
  // a lock this process released, until it exec'd (spawn-pool.ts; listenAfterHold in
  // src/web/port-hold.ts is the same case for the server's port). Retried for LINGER_BUDGET_MS;
  // a holder that answers anything else, or is still there after it, decides as before.
  const lingerUntil = Date.now() + DAEMON_LOCK_LINGER_BUDGET_MS
  for (;;) {
    const listenError = await listenOnce()
    if (!listenError) break
    if (listenError.code !== 'EADDRINUSE') throw new DaemonLockConflictError('listen', requestedPort, listenError.message)
    try {
      return { kind: 'existing', owner: await probeExistingOwner(netApi, requestedPort, options.uid, dir, deadlineMs) }
    } catch (err) {
      const gone = err instanceof DaemonLockConflictError && (err.reason === 'unreachable' || (err.reason === 'malformed' && err.detail === HOLDER_CLOSED_UNANSWERED))
      if (!gone || Date.now() >= lingerUntil) throw err
      await new Promise((r) => setTimeout(r, 25))
    }
  }

  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : requestedPort
  let releasing: Promise<void> | null = null

  return {
    kind: 'owner',
    port,
    publish(next: number | null) {
      wsPort = normalizeWsPort(next)
    },
    release() {
      if (!releasing) {
        releasing = new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()))
        })
      }
      return releasing
    },
  }
}
