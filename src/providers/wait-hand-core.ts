/**
 * A wait in flight to a leader that went away goes to the cloud companion as soon as it leads
 * ('takesWaits' in `leader.claim`). Self-contained, no imports.
 *
 * The case (2026-12-13, measured on real processes): a command waits on an approval the Mac made
 * (`approval_wait`, a poll its CLI repeats), and the Mac's lid closes. The poll that was at the Mac
 * stayed in this host's relay book until the call's own time ran out (the CLI gives one call 90 s),
 * although the cloud companion led the host long before and would have answered it at once. Only
 * the command's NEXT poll reached the companion, so the ask was on the person's phone about 90 s
 * after the Mac went.
 *
 * Now the companion says in its claim of the lead that it takes such waits (only a box that would
 * answer them: core/leader/led-asks-gateway.ts answersWaitsOnMacAsks), and the host's process
 * manager hands it each one still unanswered at the Mac when it grants the claim: the relay leaves
 * the book, so a late answer of the Mac's finds nothing and is dropped as every stale answer is
 * (one answer per call), and the call is routed afresh, by the rules the command's next poll would
 * have met a moment later. A claim that does not say it (an older companion, one that keeps no
 * asks, its experiment off) moves nothing: the relay waits out its time as before.
 *
 * ONLY an op in MOVES_WITH_THE_LEAD moves. Any other call that may have run at the Mac stays the
 * Mac's until its own end: a call that may have run on one box is never run on another.
 * Guard: tests/providers/wait-hand-core.test.ts.
 */

/**
 * The ops whose relay moves, each with why sending it to a second leader runs nothing twice. A new
 * entry needs that reason and its own row in the guard test; "it only reads" is not enough when the
 * read spends something.
 */
export const MOVES_WITH_THE_LEAD: Readonly<Record<string, string>> = Object.freeze({
  approval_wait:
    'A poll: its own command sends this same call again after every answer that did not come, so the companion meets '
    + 'nothing it would not meet at the command\'s next poll. An ask the Mac keeps is never read or spent on the '
    + 'companion: it answers "ask again" or that the call needs the Mac. For an ask the companion keeps, the one thing a '
    + 'wait writes is the first read of an answer, under the reading run\'s own id, and a second read by that run is '
    + 'answered as the first was, however late (core/approvals/store.ts waitFor).',
})

/** What the hand reads of a relay still unanswered at the primary. */
export interface OpenWait {
  capability: string
  /** The op's name (`payload.name` of a tools.call). */
  op: unknown
  /** A plugin job's call: it keeps its own route, which the hand would not carry. */
  pluginJob: boolean
  /** Its caller hung up: nobody reads the answer, so the companion is not asked to spend one for it. */
  callerLeft: boolean
  /** What is left of the call's own time. */
  leftMs: number
  /** The least time worth asking the companion with (gateway-core.ts GATEWAY_MIN_RELAY_MS). */
  minRelayMs: number
}

/** Whether a relay still unanswered at the primary goes to the companion that came to lead. */
export function movesWithTheLead(o: OpenWait): boolean {
  return o.capability === 'tools.call' && typeof o.op === 'string' && Object.prototype.hasOwnProperty.call(MOVES_WITH_THE_LEAD, o.op)
    && !o.pluginJob && !o.callerLeft && o.leftMs >= o.minRelayMs
}

/** The companion's word in its `leader.claim`: it takes the waits in flight to the primary. */
export function claimTakesWaits(cmd: { takesWaits?: unknown }): boolean {
  return cmd.takesWaits === true
}

/**
 * The companion's word in its `leader.claim`: it is this very machine's own Walnut server
 * (core/leader/companion-own-server.ts), so what it holds whole is asked of it before the slice here answers.
 * An older companion says nothing: the slice answers, as before.
 */
export function claimIsOwnServer(cmd: { ownServer?: unknown }): boolean {
  return cmd.ownServer === true
}

/** The live session limit the companion's claim gives its own machine (start-places.ts counts against it); 0 is full. Undefined: none given (an older companion, or another machine). */
export function claimLiveLimit(cmd: { ownServer?: unknown; liveLimit?: unknown }): number | undefined {
  const n = cmd.liveLimit
  return claimIsOwnServer(cmd) && typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : undefined
}
/**
 * The gateway capability a process manager hands such a companion the task writes it kept while nobody led
 * with (`{ writes }`, answered `{ taken: seqs }`; core/leader/own-machine-writes.ts). A companion that does
 * not know it takes nothing, and the writes stay for the primary.
 */
export const OWN_TASK_WRITES_CAPABILITY = 'own.taskWrites'

/**
 * The gateway capability a process manager asks such a companion what it answers now with, for
 * `walnut_status` (`{}`, answered `{ answers, held, needsPrimary }`: op names; core/leader/companion-answers.ts).
 */
export const OWN_ANSWERS_CAPABILITY = 'own.answers'

/**
 * The companion's word, in its `leader.claim` and again with each `leader.witness`, whether messages reach a
 * session of any engine here without the primary (core/leader/companion-own-server.ts engineDirectOn).
 * Undefined: it says nothing (an older companion).
 */
export function claimEngineDirect(cmd: { engineDirect?: unknown }): boolean | undefined {
  return typeof cmd.engineDirect === 'boolean' ? cmd.engineDirect : undefined
}

/**
 * Beside that word: the mode each such session is in, by its record id (companion-own-server.ts engineModesOn),
 * so none is started here in an older one. With the claim, and with one message that may start its session.
 */
export function saidEngineModes(cmd: { engineModes?: unknown }): Record<string, string> | undefined {
  const said = cmd.engineModes
  if (!said || typeof said !== 'object' || Array.isArray(said)) return undefined
  return Object.fromEntries(Object.entries(said).filter((e): e is [string, string] => typeof e[1] === 'string'))
}

/** The process manager's log line for each wait it hands over (a test reads the order of events by it). */
export const WAIT_HANDED_LINE = 'gateway: the cloud companion leads; a wait in flight to the primary goes to it'
