/**
 * A link of the leader's server run to a process manager under test, as a Walnut server opens one:
 * hello naming its run (its read-only ops, that it binds, that it keeps run ids), then whatever the
 * test sends (leader.configure, host.slice, leader.claim, the journal's drain).
 *
 * A relay it is sent is answered through the leader's real relay answer (core/peers/gateway-answer.ts
 * serveRelayedCall): one run per (daemon instance, relay id) across every link of this process, so a
 * relay that comes twice, on two links, runs once. The test mocks what runs it
 * (core/peers/capability-router.ts handleGatewayCapability) and counts the runs there.
 *
 * `answers(false)`: the link says nothing from then on (no frame and, opened with no automatic pong,
 * no pong), as a link left from before its server's sleep does; what it would have sent waits until
 * `answers(true)`. Relays it is sent are still read and run, as a server whose way back stalled does.
 *
 * Used by the leader-back twins (tests/providers/leader-back-*-twins-e2e.test.ts).
 */
import type { WebSocket } from 'ws'
import { relayedCallOf, serveRelayedCall } from '../../src/core/peers/gateway-answer.js'
import { cmd, connectWs } from './follower-twin-rig.js'

/** One relay frame as a link got it. */
export interface RelaySeen { relayId: number; op: string; at: number; link: string }

export interface LeaderLink {
  name: string
  ws: WebSocket
  /** Every relay frame this link got, in order. */
  seen: RelaySeen[]
  /** What the process manager said to each answer this link sent. */
  acks: Array<Promise<Record<string, any>>>
  /** Speak (and send what waited) or go silent. */
  answers: (on: boolean) => void
  cmd: (body: Record<string, unknown>) => Promise<Record<string, any>>
}

export async function leaderLink(o: { port: number; name: string; run: string; readOps: string[] }): Promise<LeaderLink> {
  const ws = await connectWs(o.port, false)
  let speaking = true
  const waiting: Array<() => void> = []
  const seen: RelaySeen[] = []
  const acks: Array<Promise<Record<string, any>>> = []
  const say = (body: Record<string, unknown>): Promise<boolean> => new Promise((resolve) => {
    const go = () => { const ack = cmd(ws, body); acks.push(ack); ack.then(() => resolve(true), () => resolve(false)) }
    if (speaking) go()
    else waiting.push(go)
  })
  ws.on('message', (d: Buffer) => {
    let m: Record<string, any>
    try { m = JSON.parse(d.toString()) } catch { return }
    if (m.ev !== 'gateway-request') return
    const call = relayedCallOf(m)
    if (!call) return
    seen.push({ relayId: call.relayId, op: String(m.payload?.name ?? ''), at: Date.now(), link: o.name })
    void serveRelayedCall(call, {
      hostKey: 'devbox', label: `leader link ${o.name}`, hasCapability: () => true,
      receivedAt: Date.now(), deadlineMs: call.callerWaitsMs ?? 60_000,
      send: (reply) => say({ cmd: 'gateway-result', ...reply }),
    })
  })
  const hello = await cmd(ws, { cmd: 'hello', run: o.run, readOps: o.readOps, binds: true, resendIds: true })
  if (hello.ok !== true) throw new Error(`${o.name}: hello: ${JSON.stringify(hello)}`)
  return {
    name: o.name, ws, seen, acks,
    cmd: (body) => cmd(ws, body),
    answers: (on) => {
      speaking = on
      if (on) for (const go of waiting.splice(0)) go()
    },
  }
}
