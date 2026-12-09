/**
 * The servers a session started, and Stop for one: a thin relay to the daemon of the
 * session's host (ports.list / ports.stop, capability 'ports-v1').
 *
 * The scan and the signal are host work (port-scan-core.ts): the daemon reads its own
 * listening sockets and process table and attributes each listener to a session. The
 * server only picks the daemon, names the session's ids, keeps its own pid out of reach
 * when it runs on that host, and turns each server into the address the Web view opens:
 * `localhost:<port>` resolves to the session's host there (session-service-preview.ts),
 * through an SSH forward when that host is remote.
 *
 * Never dials: a host that is not connected answers `offline`, so a panel's poll does not
 * wake a sleeping machine.
 */
import type { SessionRecord } from './types.js'
import { log } from '../logging/index.js'
import { hostDisplayNameFor } from './hosts/host-display-name.js'
import { needCapability } from '../providers/daemon-capability-need.js'

const LIST_TIMEOUT_MS = 15_000
/**
 * How long a poll waits for a fresh read when a recent good answer can stand in: the host's
 * link can hold a reply for seconds (2026-12-02: reads of a dev host's servers took 4 to 20 s
 * while its scan took 0.2 s, behind the link's other traffic), and a panel polls every few seconds.
 */
export const SERVERS_FRESH_WAIT_MS = 1_200
/** The oldest good answer a poll may be given while a fresh read runs on. */
export const SERVERS_STALE_MAX_MS = 60_000
/**
 * The longest any poll waits, with or without a good answer to stand in. A host whose link holds
 * every reply (2026-12-09: clouddev's link stalled; each poll waited out the 15 s list timeout,
 * and one waited 75 s for the link itself) gets a `pending` answer: the read goes on, shared,
 * and answers the next poll. A panel polls every 4 to 20 s, so nothing is lost by not waiting.
 */
export const SERVERS_POLL_WAIT_MS = 3_000
/**
 * A poll that waited this long is logged (warn) with its host and what held the read. A read
 * this slow that no poll waited on (the last good answer stood in) is logged at info: on a Mac
 * whose endpoint security agents hold every process start for 1 to 2 s in bursts (2026-12-02:
 * `/usr/bin/true` took 7 ms at p50 and 1.7 s in a burst), the daemon's ps and lsof run long
 * though nobody sees it.
 */
const SLOW_LIST_MS = 2_000
const STOP_TIMEOUT_MS = 20_000
const LOCAL = '__local__'

/** One server, as the daemon reports it plus the URL the Web view opens. Mirrored in web/src/api/session-servers.ts. */
export interface SessionServer {
  port: number
  addresses: string[]
  loopbackOnly: boolean
  pid: number
  pgid: number
  name: string
  command: string
  ageSec: number | null
  via: 'env' | 'terminal' | 'tree'
  kind: 'http' | 'https' | 'other' | 'unknown'
  /** The page's `<title>`, when `/` is a web page that has one. */
  title?: string
  stopScope: 'group' | 'process' | 'none'
  url: string
}

export interface SessionServersResult {
  /** `unsupported`: the host's daemon predates ports-v1. `offline`: its daemon is not connected now. */
  state: 'ok' | 'unsupported' | 'offline' | 'error'
  host: string
  servers: SessionServer[]
  error?: string
  /** For `unsupported` and `offline`: the sentence a surface shows instead of the list (never hidden). */
  why?: string
  /** The last good answer, given because a fresh read is still on its way (it lands for the next poll). */
  stale?: boolean
  /** No answer yet: the host has not replied within the poll's wait, the read goes on. A surface keeps what it shows. */
  pending?: boolean
}

export class SessionServerStopError extends Error {
  constructor(message: string, readonly status: 400 | 403 | 404 | 409 | 502 | 503, readonly code: string) {
    super(message)
    this.name = 'SessionServerStopError'
  }
}

interface PortsConnection {
  hasCapability(cap: string): boolean
  send(cmd: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<{ ok: boolean; error?: string; [k: string]: unknown }>
}

export interface SessionServersDeps {
  connection?: (host: string) => Promise<PortsConnection | null>
  serverPid?: number
  /** How long a poll waits for a fresh read before it takes the last good answer (tests shorten it). */
  freshWaitMs?: number
  /** The longest a poll waits before it answers `pending` (tests shorten it). */
  pollWaitMs?: number
  /** A poll that waited this long is logged at warn (tests shorten it). */
  slowListMs?: number
}

/** The daemon that runs the host's sessions, connected now (owner-stop.ts: the same one a stop goes to). */
async function connectedDaemon(host: string): Promise<PortsConnection | null> {
  const { ownerConnection } = await import('./sessions/owner-stop.js')
  const conn = await ownerConnection(host)
  return conn && conn.connected ? conn as unknown as PortsConnection : null
}

/** Why the list cannot be read now, in the words every surface shows. */
export function serversUnavailableWhy(state: 'unsupported' | 'offline', host: string, name: string): string {
  const where = host === LOCAL ? 'this machine' : name
  if (state === 'unsupported') return `The Walnut server on ${where} needs an update before it can list the servers this session started`
  return host === LOCAL
    ? 'Walnut cannot reach the sessions on this machine right now, so the servers this session started cannot be listed; they show again once it can'
    : `${name} is not connected right now, so the servers this session started cannot be listed; they show again once it is back`
}

async function unavailable(state: 'unsupported' | 'offline', host: string): Promise<SessionServersResult> {
  const name = host === LOCAL ? 'this machine' : await hostDisplayNameFor(host)
  return { state, host, servers: [], why: serversUnavailableWhy(state, host, name) }
}

function hostOf(session: SessionRecord): string {
  return session.host && session.host !== 'local' ? session.host : LOCAL
}

/**
 * The ids a session's processes carry, the one its CLI or worker runs under first: an
 * ACP session's worker runs under its runtime id, its terminal under the thread id.
 */
export function sessionProcessIds(session: Pick<SessionRecord, 'claudeSessionId' | 'acpRuntimeId'>): string[] {
  const ids = [session.acpRuntimeId, session.claudeSessionId].filter((v): v is string => typeof v === 'string' && v.length > 0)
  return [...new Set(ids)]
}

/** The address the Web view opens for a server: loopback for one listening there or on every interface. */
export function serverUrl(s: { port: number; addresses: string[]; kind: string }): string {
  const scheme = s.kind === 'https' ? 'https' : 'http'
  const reachableAtLoopback = s.addresses.some((a) => a === '*' || a === '0.0.0.0' || a === '::' || a === '::1' || a.startsWith('127.'))
  if (reachableAtLoopback || s.addresses.length === 0) return `${scheme}://localhost:${s.port}/`
  const a = s.addresses[0]!
  return `${scheme}://${a.includes(':') ? `[${a}]` : a}:${s.port}/`
}

function toServer(raw: Record<string, unknown>): SessionServer | null {
  const port = Number(raw.port)
  const pid = Number(raw.pid)
  if (!Number.isInteger(port) || !Number.isInteger(pid)) return null
  const addresses = Array.isArray(raw.addresses) ? raw.addresses.filter((a): a is string => typeof a === 'string') : []
  const kind = (['http', 'https', 'other', 'unknown'] as const).find((k) => k === raw.kind) ?? 'unknown'
  return {
    port,
    addresses,
    loopbackOnly: raw.loopbackOnly === true,
    pid,
    pgid: Number(raw.pgid) || 0,
    name: typeof raw.name === 'string' ? raw.name : '',
    command: typeof raw.command === 'string' ? raw.command.slice(0, 4001) : '',
    ageSec: typeof raw.ageSec === 'number' ? raw.ageSec : null,
    via: (['env', 'terminal', 'tree'] as const).find((v) => v === raw.via) ?? 'env',
    kind,
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title.slice(0, 80) } : {}),
    stopScope: (['group', 'process', 'none'] as const).find((v) => v === raw.stopScope) ?? 'none',
    url: serverUrl({ port, addresses, kind }),
  }
}

/**
 * Pids the daemon must never list or signal: this server, when it runs on that host.
 * (Its launch environment can still name the session that started it, whatever it
 * deleted from process.env since. A Walnut an agent started on a REMOTE host is that
 * session's server like any other, and listed as one.)
 */
function guardPids(host: string, deps: SessionServersDeps): number[] {
  return host === LOCAL ? [deps.serverPid ?? process.pid] : []
}

// One read at a time per session, shared by every poll that arrives while it runs, and the last
// good answer per session. A session's epoch is bumped by a Stop: nothing read before or during
// it answers after it.
interface Read { epoch: number; result: Promise<SessionServersResult>; slow?: SlowRead }
const reads = new Map<string, Read>()
const good = new Map<string, { res: SessionServersResult; at: number }>()
const epochs = new Map<string, number>()
const epochOf = (key: string) => epochs.get(key) ?? 0

/** @internal Tests only: forget every read and answer. */
export function resetSessionServersCache(): void {
  reads.clear()
  good.clear()
  epochs.clear()
}

function readKey(session: SessionRecord): string {
  return `${hostOf(session)}\u0000${sessionProcessIds(session).join(',')}`
}

/** A good answer read from `at`, as of now: each server's age moved on with the clock. */
function aged(res: SessionServersResult, at: number): SessionServersResult {
  const sec = Math.max(0, Math.round((Date.now() - at) / 1000))
  return { ...res, stale: true, servers: res.servers.map((s) => (s.ageSec === null ? s : { ...s, ageSec: s.ageSec + sec })) }
}

function startRead(session: SessionRecord, key: string, deps: SessionServersDeps) {
  // Ages are the host's as the read began: a slow link does not make them younger.
  const startedAt = Date.now()
  const made = { epoch: epochOf(key) } as Read
  made.result = readSessionServers(session, deps).then(({ res, slow }) => {
    made.slow = slow
    return res
  })
  reads.set(key, made)
  made.result.then((res) => {
    if (reads.get(key) === made) reads.delete(key)
    if (made.epoch !== epochOf(key) || res.state !== 'ok') return
    good.set(key, { res, at: startedAt })
    // An answer past its use is dropped as answers are written: the map holds the sessions polled this minute.
    for (const [k, g] of good) if (Date.now() - g.at >= SERVERS_STALE_MAX_MS) good.delete(k)
  }, () => { if (reads.get(key) === made) reads.delete(key) })
  return made
}

/**
 * The session's servers. A poll that finds a good answer under SERVERS_STALE_MAX_MS old waits at
 * most SERVERS_FRESH_WAIT_MS for the fresh read, then takes that answer (`stale`); the read goes
 * on and answers the next poll. Without one it waits for the read, never past
 * SERVERS_POLL_WAIT_MS: then it answers `pending` and the read answers a later poll.
 */
export async function listSessionServers(session: SessionRecord, deps: SessionServersDeps = {}): Promise<SessionServersResult> {
  const t0 = Date.now()
  const { res, read } = await pollSessionServers(session, deps)
  const waitedMs = Date.now() - t0
  // Only a poll that waited is "list slow": the user's panel waited with it.
  if (waitedMs >= (deps.slowListMs ?? SLOW_LIST_MS)) {
    log.session.warn('session servers list slow', {
      sessionId: session.claudeSessionId, host: hostOf(session), waitedMs, state: res.state, stale: res.stale === true, pending: res.pending === true, ...read?.slow,
    })
  }
  return res
}

async function pollSessionServers(session: SessionRecord, deps: SessionServersDeps): Promise<{ res: SessionServersResult; read?: Read }> {
  const key = readKey(session)
  const hit = reads.get(key)
  const read = hit && hit.epoch === epochOf(key) ? hit : startRead(session, key, deps)
  const prev = good.get(key)
  const began = Date.now()
  const pollWait = deps.pollWaitMs ?? SERVERS_POLL_WAIT_MS
  // The read, or 'late' once `ms` has passed: a poll never waits on the host for longer.
  const within = async (ms: number): Promise<SessionServersResult | 'late'> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), Math.max(0, ms)) })
    try {
      return await Promise.race([read.result, late])
    } finally {
      clearTimeout(timer)
    }
  }
  const pending = (): { res: SessionServersResult } => ({
    res: { state: 'error', host: hostOf(session), servers: [], error: 'the host has not answered yet; still asking', pending: true },
  })
  let answer: SessionServersResult
  if (!prev || Date.now() - prev.at >= SERVERS_STALE_MAX_MS) {
    const first = await within(pollWait)
    if (first === 'late') return pending()
    answer = first
  } else {
    const first = await within(Math.min(deps.freshWaitMs ?? SERVERS_FRESH_WAIT_MS, pollWait))
    // A read that failed (the host timed out, the link dropped mid-read) is no better than the
    // last good answer; an offline or too-old daemon is said as it is.
    const still = good.get(key)
    if (first !== 'late' && first.state !== 'error') answer = first
    else if (still && read.epoch === epochOf(key)) return { res: aged(still.res, still.at) }
    else if (first !== 'late') answer = first
    else {
      // A Stop voided the good answer while this poll waited: wait out the rest of the poll's time.
      const rest = await within(pollWait - (Date.now() - began))
      if (rest === 'late') return pending()
      answer = rest
    }
  }
  // A Stop landed while this poll waited: what it read may list the stopped server; read again.
  return read.epoch === epochOf(key) ? { res: answer, read } : pollSessionServers(session, deps)
}

/** What held a slow read: its time, the host's scan time and the slowest command the host ran. */
interface SlowRead { ms: number; scanMs?: unknown; staleWhy?: unknown; slowest?: unknown; slowLook?: unknown }

async function readSessionServers(session: SessionRecord, deps: SessionServersDeps): Promise<{ res: SessionServersResult; slow?: SlowRead }> {
  const host = hostOf(session)
  const conn = await (deps.connection ?? connectedDaemon)(host).catch(() => null)
  if (!conn) return { res: await unavailable('offline', host) }
  if (!needCapability(conn, 'ports-v1')) return { res: await unavailable('unsupported', host) }
  const ids = sessionProcessIds(session)
  let slow: SlowRead | undefined
  const t0 = Date.now()
  try {
    const res = await conn.send('ports.list', { sids: ids, guardPids: guardPids(host, deps) }, LIST_TIMEOUT_MS)
    const ms = Date.now() - t0
    // Which host and which of its commands held a slow read, at info: the poll that waited on it
    // says so at warn (listSessionServers). An answer from the last good look because the one under way ran past the poll's short wait
    // (staleWhy 'running') is the designed answer, not a slow read: that look is told once, as a
    // later answer's slowLook, when it is slow. One that came back incomplete is told each time.
    const staleIncomplete = res.stale === true && res.staleWhy !== 'running'
    if (ms >= (deps.slowListMs ?? SLOW_LIST_MS) || staleIncomplete || typeof res.slowLook === 'string') {
      slow = { ms, scanMs: res.ms, staleWhy: res.stale === true ? (res.staleWhy ?? 'unknown') : undefined, slowest: res.slowest, slowLook: res.slowLook }
      log.session.info('session servers read slow', { sessionId: session.claudeSessionId, host, ...slow })
    }
    if (!res.ok) return { res: { state: 'error', host, servers: [], error: res.error ?? 'the host did not answer' }, slow }
    // No way to read the host's sockets (no ss, lsof or /proc): not "nothing listens".
    if (res.source === 'none') return { res: { state: 'error', host, servers: [], error: 'this host cannot list its listening ports (no ss, lsof or /proc)' }, slow }
    const all = Array.isArray(res.servers) ? res.servers as Array<Record<string, unknown>> : []
    const servers = all
      .filter((s) => typeof s.sid === 'string' && ids.includes(s.sid))
      .map(toServer)
      .filter((s): s is SessionServer => s !== null)
    return { res: { state: 'ok', host, servers }, slow }
  } catch (err) {
    const ms = Date.now() - t0
    if (ms >= (deps.slowListMs ?? SLOW_LIST_MS)) {
      slow = { ms }
      log.session.info('session servers read slow', { sessionId: session.claudeSessionId, host, ms, error: (err as Error).message })
    }
    return { res: { state: 'error', host, servers: [], error: (err as Error).message }, slow }
  }
}

export async function stopSessionServer(
  session: SessionRecord,
  req: { pid: unknown; port: unknown },
  deps: SessionServersDeps = {},
): Promise<{ stopped: true; scope: 'group' | 'process'; signal: string; confirmed: boolean }> {
  const pid = Number(req.pid)
  const port = Number(req.port)
  if (!Number.isSafeInteger(pid) || pid <= 1 || !Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new SessionServerStopError('pid and port are required', 400, 'bad_request')
  }
  const host = hostOf(session)
  // A read from before the Stop still lists the server it stops: none answers after it.
  const key = readKey(session)
  const forget = () => { epochs.set(key, epochOf(key) + 1); reads.delete(key); good.delete(key) }
  forget()
  try {
    return await stopOn(session, host, pid, port, deps)
  } finally {
    forget()
  }
}

async function stopOn(
  session: SessionRecord, host: string, pid: number, port: number, deps: SessionServersDeps,
): Promise<{ stopped: true; scope: 'group' | 'process'; signal: string; confirmed: boolean }> {
  const conn = await (deps.connection ?? connectedDaemon)(host).catch(() => null)
  if (!conn) throw new SessionServerStopError('the session\'s host is not connected', 503, 'offline')
  if (!needCapability(conn, 'ports-v1')) throw new SessionServerStopError('the session\'s host runs an older Walnut server', 503, 'unsupported')
  let res
  try {
    res = await conn.send('ports.stop', {
      sids: sessionProcessIds(session), pid, port, guardPids: guardPids(host, deps),
    }, STOP_TIMEOUT_MS)
  } catch (err) {
    const code = (err as { code?: unknown }).code
    if (code === 'inherited_session') throw new SessionServerStopError((err as Error).message, 403, 'inherited_session')
    throw new SessionServerStopError((err as Error).message, 502, 'unreachable')
  }
  if (!res.ok) throw new SessionServerStopError(res.error ?? 'the host did not answer', 502, 'failed')
  log.session.info('session server stop', {
    sessionId: session.claudeSessionId, host, pid, port, stopped: res.stopped, scope: res.scope, signal: res.signal, code: res.code,
  })
  if (res.stopped === true) {
    return { stopped: true, scope: res.scope === 'group' ? 'group' : 'process', signal: String(res.signal ?? 'SIGTERM'), confirmed: res.confirmed !== false }
  }
  const reason = typeof res.reason === 'string' ? res.reason : 'it could not be stopped'
  if (res.code === 'not_found') throw new SessionServerStopError(reason, 404, 'not_found')
  if (res.code === 'not_stoppable') throw new SessionServerStopError(reason, 409, 'not_stoppable')
  throw new SessionServerStopError(reason, 502, 'signal_failed')
}
