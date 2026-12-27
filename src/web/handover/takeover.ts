/**
 * The new server's side of a handover (protocol.ts), run by startServer before it takes the
 * instance lock: hello, bind the port beside the old server (its gate closed), go, then wait for
 * `released`. An old one that prepares first (a host's one Walnut service) is asked to before the port
 * is bound: a connection that reached this gate meanwhile would wait there for its whole drain.
 * Nothing of the home is written here. Every wait has a deadline; a handover that
 * cannot finish throws before this server took anything, so the old one keeps serving (or, once
 * it let go, the launcher puts the good version back).
 */
import fsp from 'node:fs/promises'
import net from 'node:net'
import { isProcessAlive } from '../../utils/process.js'
import { bindFront, bindFrontWhenFree, type PortFront } from './front.js'
import { encode, EXIT_AFTER_RELEASED_MS, handoverSocketPath, handoverTokenFile, lineReader, OK_WAIT_MS, PREPARE_MAX_MS, RELEASED_WAIT_MS, type HandoverMessage } from './protocol.js'

export class HandoverError extends Error {
  constructor(message: string) { super(message); this.name = 'HandoverError' }
}

export interface Takeover {
  /** The front, bound (its gate closed): attach it to the http server and open it once ready. */
  front: PortFront
  /** The old server's pid (to exempt from the task-db guard: it may still be ending). */
  peerPid: number
  /** The new server bound beside the old one (false: it bound after the old let go). */
  coBound: boolean
  /** From hello to released (ms). */
  waitedMs: number
}

export interface TakeoverOptions {
  home: string
  port: number
  host?: string
  build?: string
  releasedWaitMs?: number
  /** After `released`, the longest wait for the old process to exit (tests). */
  exitWaitMs?: number
  log(level: 'info' | 'warn' | 'error', msg: string, data?: Record<string, unknown>): void
}

const alive = (pid: number): boolean => pid > 0 && isProcessAlive(pid)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function takeOverFromPeer(o: TakeoverOptions): Promise<Takeover> {
  const t0 = Date.now()
  const token = (await fsp.readFile(handoverTokenFile(o.home), 'utf8').catch(() => '')).trim()
  if (!token) throw new HandoverError('handover: the old server opened no door (no token)')
  const socket = net.connect(handoverSocketPath(o.home))
  socket.on('error', () => {})
  const inbox: HandoverMessage[] = []
  let wake: (() => void) | null = null
  let ended = false
  socket.on('data', lineReader((m) => { inbox.push(m); wake?.() }))
  socket.on('close', () => { ended = true; wake?.() })
  /** The next message, or null when the socket ended or the deadline passed. */
  const next = async (deadline: number): Promise<HandoverMessage | null> => {
    while (inbox.length === 0 && !ended && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, Math.max(1, deadline - Date.now()))
        wake = () => { clearTimeout(t); resolve() }
      })
      wake = null
    }
    return inbox.shift() ?? null
  }
  const connected = await new Promise<boolean>((resolve) => {
    const t = setTimeout(() => resolve(false), OK_WAIT_MS)
    socket.once('connect', () => { clearTimeout(t); resolve(true) })
    socket.once('error', () => { clearTimeout(t); resolve(false) })
  })
  if (!connected) { socket.destroy(); throw new HandoverError('handover: the old server\'s door did not answer') }
  socket.write(encode({ t: 'hello', token, pid: process.pid, ...(o.build ? { build: o.build } : {}) }))
  const ok = await next(Date.now() + OK_WAIT_MS)
  if (!ok || ok.t !== 'ok') {
    socket.destroy()
    throw new HandoverError(`handover: the old server did not accept (${ok?.t === 'refused' ? ok.why : 'no answer'})`)
  }
  const peerPid = ok.pid

  if (ok.prepares) {
    socket.write(encode({ t: 'prepare' }))
    let until = Date.now() + OK_WAIT_MS
    let said = await next(until)
    if (said?.t === 'preparing') {
      until += Math.min(Math.max(0, Number(said.ms) || 0), PREPARE_MAX_MS)
      said = await next(until)
    }
    if (said?.t !== 'prepared') {
      // Closing the connection is the word that this server goes: the old one takes commands again.
      socket.destroy()
      throw new HandoverError(`handover: the old server serves on (${said?.t === 'refused' ? said.why : 'it did not say it was prepared'})`)
    }
  }

  // Beside the old one: from here new connections wait at this gate instead of being refused.
  let front: PortFront | null = null
  try {
    front = await bindFront({ port: o.port, host: o.host, shared: true, log: o.log })
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'EADDRINUSE') { socket.destroy(); throw err }
    o.log('warn', 'handover: the port could not be bound beside the old server (it did not open it); binding once it let go', { port: o.port })
  }
  const coBound = front !== null
  socket.write(encode({ t: 'go', bound: coBound }))
  const deadline = Date.now() + (o.releasedWaitMs ?? RELEASED_WAIT_MS)
  let released = await next(deadline)
  while (released && released.t !== 'released' && released.t !== 'refused') released = await next(deadline)
  socket.destroy()
  const giveUp = async (why: string): Promise<never> => {
    await front?.closeListener()
    front?.turnAwayHeld()
    throw new HandoverError(why)
  }
  // Refused after go (it began a stop of another kind, a leader switch's): it is not ours to take.
  if (released?.t === 'refused') await giveUp(`handover: the old server refused after go (${released.why})`)
  if (!released) {
    // No word (its bail, or a stop step still running there): it has let go once its process ended.
    while (alive(peerPid) && Date.now() < deadline) await pause(50)
    if (alive(peerPid)) await giveUp(`handover: the old server (pid ${peerPid}) did not let go within ${Math.round((o.releasedWaitMs ?? RELEASED_WAIT_MS) / 1000)} s`)
    o.log('warn', 'handover: the old server ended without saying released; taking over', { peerPid })
  } else {
    // Released: every step of its stop finished. Its exit follows at once; nothing of it may run beside this one.
    const until = Date.now() + (o.exitWaitMs ?? EXIT_AFTER_RELEASED_MS)
    while (alive(peerPid) && Date.now() < until) await pause(20)
    if (alive(peerPid)) o.log('warn', 'handover: the old server said released and still runs; taking over (its stop had finished)', { peerPid })
  }
  let exclusive = true
  if (!front) {
    // Option 1: the old let go of the port at its stop; bind now, retrying the moment it takes.
    front = await bindFrontWhenFree({ port: o.port, host: o.host, log: o.log })
  } else {
    // The window ends: the old one closed its listener at its stop, so no other socket may bind the port again.
    exclusive = await front.unshare()
    if (!exclusive) o.log('warn', 'handover: another socket still holds the port beside this server; it stays shared', { port: o.port })
  }
  const waitedMs = Date.now() - t0
  o.log('info', 'handover: the old server let go', { peerPid, waitedMs, coBound, exclusive })
  return { front, peerPid, coBound, waitedMs }
}
