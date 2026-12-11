/**
 * What web/server.ts asks of the handover (experiment restart_handover), in one place, so the
 * server's boot and stop each call one function at each point:
 *
 *   boot  takeHandoverEnv            at the start (the launcher's WALNUT_HANDOVER_FROM leaves the env)
 *         handoverBeforeLock         right before the instance lock: hello, bind beside, go, released
 *         handoverHoldsPort          the port hold is not used: the front holds the port
 *         listenThroughFront         the listen: through the front (handover, or the flag on), or not
 *         openHandoverDoorAfterListen  the door the next server's hello reaches, once this one serves
 *   stop  quiesceIfHandover          the stop's first step when the stop is a handover
 *         endHandoverStop            the stop's last: the door closes, the front is let go
 *         finishHandover             commands/web.ts, after the stop: `released`
 *
 * With the experiment off and no WALNUT_HANDOVER_FROM, each of them does nothing.
 */
import type { Server as HttpServer } from 'node:http'
import { bindFront, type PortFront } from './front.js'
import { HANDOVER_FROM_ENV } from './protocol.js'
import type { HandoverDoor, HandoverRequest } from './door.js'

type Log = (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void

let handoverFrom: string | null = null
let front: PortFront | null = null
let peerPid: number | null = null
let door: HandoverDoor | null = null
let pending: HandoverRequest | null = null
let stopper: ((req: HandoverRequest) => boolean) | null = null

/** commands/web.ts: how this process stops for a handover (null: it cannot, as a test's in-process server). */
export function onHandoverRequest(fn: ((req: HandoverRequest) => boolean) | null): void { stopper = fn }

/** Read and remove the launcher's request, so no child inherits it. */
export function takeHandoverEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = (env[HANDOVER_FROM_ENV] ?? '').trim()
  delete env[HANDOVER_FROM_ENV]
  handoverFrom = v || null
  return handoverFrom
}

/** This boot is a handover's new server. */
export function isHandoverBoot(): boolean { return handoverFrom !== null }

/**
 * A handover's new server, right before the instance lock: everything the old one owns is let go
 * when this returns. Answers the old server's pid (the task-db guard does not wait for it), or
 * null when this boot is no handover. Throws (HandoverError) before anything is taken.
 */
export async function handoverBeforeLock(o: { home: string; port: number; host?: string; build?: string; log: Log }): Promise<number | null> {
  if (!handoverFrom) return null
  const { takeOverFromPeer } = await import('./takeover.js')
  o.log('info', 'handover: taking over from the running server', { from: handoverFrom, port: o.port })
  const t = await takeOverFromPeer(o)
  front = t.front
  peerPid = t.peerPid
  return t.peerPid
}

export function handoverPeerPid(): number | null { return peerPid }

/** The front already holds the port (a handover): no port hold. */
export function handoverHoldsPort(): boolean { return front !== null }

/**
 * The listen. A handover's front opens its gate on this http server; with `wanted` (the experiment
 * on, a leader), a cold start binds a front of its own, open at once. False: listen as before.
 */
export async function listenThroughFront(o: { server: HttpServer; port: number; host?: string; wanted: boolean; log: Log }): Promise<boolean> {
  if (front) {
    front.attach(o.server)
    const held = front.heldCount()
    front.open()
    o.log('info', 'handover: the gate is open', { held, longestHoldMs: front.longestHoldMs() })
    return true
  }
  if (!o.wanted) return false
  const { listenAfterHold } = await import('../port-hold.js')
  const holder: { front?: PortFront } = {}
  await listenAfterHold(async () => { holder.front = await bindFront({ port: o.port, host: o.host, open: true }) })
  front = holder.front!
  front.attach(o.server)
  return true
}

/** This server serves through a front (the next one can bind beside it). */
export function servesThroughFront(): boolean { return front !== null }

/** Once this server serves through its front: the door the next server's hello reaches. True when open. */
export async function openHandoverDoorAfterListen(o: { home: string; accepting(): boolean; leavingMark(): void; log: Log }): Promise<boolean> {
  if (!front || door) return door !== null
  const { openHandoverDoor } = await import('./door.js')
  try {
    door = await openHandoverDoor({
      home: o.home,
      accepting: o.accepting,
      log: o.log,
      onGo: (req) => {
        if (!stopper || pending) return false
        pending = req
        // At go, before anything of the stop: the launcher must read this server as leaving from here on,
        // or a new one that dies now gets a stopping old one handed back as current (sync write).
        try { o.leavingMark() } catch { /* never the stop's problem */ }
        if (stopper(req)) return true
        pending = null
        return false
      },
    })
  } catch (err) {
    o.log('warn', 'handover: the door did not open; the next restart is a plain one', { error: err instanceof Error ? err.message : String(err) })
    door = null
  }
  return door !== null
}

export function handoverDoorOpen(): boolean { return door !== null }

/** The stop under way is a handover's (the new server said go). */
export function handoverStopPending(): boolean { return pending !== null }

/** The stop's first step when it is a handover's (quiesce.ts); nothing otherwise. */
export async function quiesceIfHandover(o: {
  http: HttpServer | null
  stopWatchdog(): void
  log: Log
}): Promise<void> {
  if (!pending) return
  const [{ quiesceForHandover }, { closeWssForHandover }] = await Promise.all([import('./quiesce.js'), import('../ws/handler.js')])
  const r = await quiesceForHandover({ front, http: o.http, stopWatchdog: o.stopWatchdog, closeSockets: closeWssForHandover })
  o.log('info', 'handover: this server let go of its port and its sockets', { peerPid: pending.peerPid, coBound: pending.bound, ...r })
}

/** The stop's end: the door closes (its open handover connection stays for `released`), the front goes. */
export async function endHandoverStop(): Promise<void> {
  const d = door
  door = null
  front = null
  peerPid = null
  handoverFrom = null
  await d?.close().catch(() => {})
}

/**
 * After the stop (commands/web.ts): tell the new server, then the process exits. A step of the stop
 * that overran still runs and may still write the home: no `released` then, and the new server waits
 * for this process to end instead (takeover.ts), which follows at once.
 */
export async function finishHandover(): Promise<void> {
  const p = pending
  pending = null
  if (!p) return
  const [{ shutdownStepsStillRunning }, { log }] = await Promise.all([import('../shutdown-steps.js'), import('../../logging/index.js')])
  const running = shutdownStepsStillRunning()
  if (running.length > 0) {
    log.web.warn('handover: a stop step still runs; no released, the new server waits for this exit', { steps: running })
    p.abandon()
    return
  }
  await p.released()
}
