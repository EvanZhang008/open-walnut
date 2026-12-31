/**
 * A follower gateway (src/providers/follower-gateway-core.ts) on fake sockets, a fake clock and
 * hand-fired timers: the harness of tests/providers/follower-gateway-*.test.ts.
 */
import { GATEWAY_MIN_RELAY_MS } from '../../src/providers/gateway-core.js'
import { createFollowerGateway, type FollowerGatewayResponse, type HandOff, type HoldAbout } from '../../src/providers/follower-gateway-core.js'

export interface Sock { name: string; answersLocal: boolean; answersOnline?: boolean; sent: Array<{ ev: string; data: Record<string, unknown> }>; broken?: boolean }

/** `hold`: the hold the gateway asks (a test's real offlineHost.holdWrite); none: `state.held` for every call. */
export function setup(o: { linked?: Sock | null; hold?: (c: HandOff, about?: HoldAbout) => FollowerGatewayResponse | null } = {}) {
  const sock: Sock = { name: 'follower', answersLocal: true, sent: [] }
  /** The follower linked now (a test may unlink or relink it). */
  const link = { ws: o.linked === undefined ? sock : o.linked as Sock | null }
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const logs: Array<{ level: string; msg: string; data?: Record<string, unknown> }> = []
  let id = 100
  /** Whether the follower may write (the twin's followerMayWrite), and the clock. */
  const state = { mayWrite: true as boolean | ((sid?: string) => boolean), now: 1_000, companion: false, stopping: false, companionLinked: true, held: null as FollowerGatewayResponse | null }
  /** Calls relayed to the companion (the twins' forwardToBackup), each with its answer to give. */
  const relayed: Array<{ call: HandOff; answer: (r: FollowerGatewayResponse) => void; timeoutMs: number }> = []
  /** Calls the gateway asked to hold for the Mac (the twins' offlineHost.holdWrite). */
  const holds: HandOff[] = []
  /** What each hold was told of the refusal (`kept_local`: a call about a task the Mac keeps local). */
  const holdsWhy: Array<string | undefined> = []
  const g = createFollowerGateway<Sock>({
    follower: () => (link.ws && link.ws.answersLocal ? link.ws : null),
    mayWrite: (_home, sid) => (typeof state.mayWrite === 'function' ? state.mayWrite(sid) : state.mayWrite),
    leaderElsewhere: () => state.companion,
    relayElsewhere: (c, answer, timeoutMs) => { if (!state.companion || !state.companionLinked) return false; relayed.push({ call: c, answer, timeoutMs }); return true },
    holdForLeader: (c, about) => { holds.push(c); holdsWhy.push(about); return o.hold ? o.hold(c, about) : state.held },
    answersOnline: (ws) => ws.answersOnline === true,
    now: () => state.now,
    send: (ws, ev, data) => { if (ws.broken) return false; ws.sent.push({ ev, data }); return true },
    nextRelayId: () => ++id,
    instanceId: 'inst-1',
    attemptMs: (deadline) => deadline - state.now,
    minRelayMs: GATEWAY_MIN_RELAY_MS,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t },
    clearTimer: (t) => { (t as { cleared: boolean }).cleared = true },
    log: (level, msg, data) => { logs.push({ level, msg, ...(data ? { data } : {}) }) },
    stopping: () => state.stopping,
  })
  // The timers set so far only: one a fired timer sets fires on the next call.
  const fire = () => { for (const t of [...timers]) if (!t.cleared) { t.cleared = true; t.fn() } }
  return { g, sock, link, timers, fire, state, logs, relayed, holds, holdsWhy }
}

export const call = (over: Record<string, unknown> = {}) => ({ home: '/h', capability: 'tools.call', callerSid: 'sess-1', payload: { name: 'task_update', args: { id: 't1' } }, deadline: 31_000, ...over })
