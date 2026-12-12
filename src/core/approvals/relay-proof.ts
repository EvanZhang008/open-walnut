/**
 * A host daemon's word about the process on its gateway socket (caller-proof-v1, gateway-core.ts),
 * carried from the relay (capability-router.ts) to the approvals route the op calls. The route
 * reads it only by a token this process made and keeps in memory for a minute, so no other
 * process can hand the route a proof by naming one in a header.
 */
import type { CallerProof } from '../../providers/gateway-core.js'
import { createRelayHold } from '../../lib/relay-hold.js'

export const CALLER_PROOF_HEADER = 'x-walnut-caller-proof'

interface Held {
  proof: CallerProof; sid: string; host: string
  /**
   * Set only by holdLedAsk: the backup gateway took this call from `host`'s link while it led it at
   * this epoch. `hostNames`: the task the host's Walnut server named for the caller in its own frame,
   * kept only for a session this box's copy of the sessions does not hold (led-asks-gateway.ts
   * hostNamesOf). Read by the asker resolution of a led ask alone (web/routes/approvals-led.ts ledAsker).
   */
  led?: { epoch: number; hostNames?: { taskId: string } }
}
const held = createRelayHold<Held>({ ttlMs: 60_000, max: 500 })

/** The daemon's proof with only the fields the route reads, or undefined for anything that is not one. */
function cleanProof(proof: unknown): CallerProof | undefined {
  if (!proof || typeof proof !== 'object' || (proof as CallerProof).v !== 1) return undefined
  const p = proof as CallerProof
  return {
    v: 1, verified: p.verified === true,
    ...(p.unchecked === true ? { unchecked: true } : {}),
    ...(typeof p.pid === 'number' ? { pid: p.pid } : {}),
    ...(typeof p.process === 'string' ? { process: p.process.slice(0, 80) } : {}),
    ...(typeof p.ranBy === 'string' ? { ranBy: p.ranBy.slice(0, 300) } : {}),
  }
}

/** Keep a relayed proof for the op's own calls; returns the token its self-calls carry. */
export function holdRelayProof(proof: unknown, sid: string, host: string, now = Date.now()): string | undefined {
  const clean = cleanProof(proof)
  if (!clean || !sid || sid === 'external') return undefined
  // Full of live ones, it holds none and the ask reads not checked (relay-hold.ts).
  return held.hold({ proof: clean, sid, host }, now)
}

/**
 * A led ask's hold (core/leader/led-asks-gateway.ts): the backup gateway's word, for the op's own
 * calls, that it took this session's call from `host`'s link while it led that host at `epoch`.
 * The approvals routes of a box that keeps led asks name an asker only by this token
 * (web/routes/approvals-led.ts), so no other caller can make or spend a led ask. The daemon's
 * proof rides with it (the gateway hands it over only from a link that says caller-proof-v1);
 * with none, the asker reads not checked. `hostNames`: what the frame named of a session this box's
 * copy lacks (see Held.led); it rides in this hold and nowhere else, so no header can name it.
 */
export function holdLedAsk(proof: unknown, sid: string, host: string, epoch: number, hostNames?: { taskId: string }, now = Date.now()): string | undefined {
  if (!sid || sid === 'external' || !host || !Number.isInteger(epoch)) return undefined
  const named = hostNames && typeof hostNames.taskId === 'string' && hostNames.taskId ? { hostNames: { taskId: hostNames.taskId.slice(0, 200) } } : {}
  return held.hold({ proof: cleanProof(proof) ?? { v: 1, verified: false, unchecked: true }, sid, host, led: { epoch, ...named } }, now)
}

/** The proof a self-call's token names, while it is held. */
export function relayProofOf(token: string | undefined, now = Date.now()): Held | undefined {
  return held.get(token, now)
}

export function _clearRelayProofsForTesting(): void { held.clear() }
