/**
 * The checker behind tests/replica/away-companion-class.test.ts: what the decision table
 * (src/replica/away-op-decisions.ts) says the cloud companion does with each call a host cannot
 * answer while the Mac is away, held against what the code does, and the same for the calls of a
 * `host` row this host still refuses for want of a leader (`companionPart`). Pure: the test passes
 * the facts read from the code, and a doctored table or fact proves each rule fails when it should.
 */
import type { AwayCompanionDecision, AwayOpDecision } from '../../src/replica/away-op-decisions.js'

export interface CompanionFacts {
  /** The companion's gateway takes the op at all (core/leader/backup-gateway.ts gatewayTakes). */
  gatewayTakes(op: string): boolean
  /** The daemon's real hold keeps the op when nothing took it (offline-host-core.ts HELD_WHEN nothing_took). */
  holdsWhenNothingTook(op: string): boolean
  /** The ops the Mac replays as held (offline-handover.ts HELD_OPS). */
  leaderReplays: readonly string[]
  /** The ops whose call about a task the Mac keeps local a host may hold or refuse (never the companion's to answer with task content). */
  keptLocalOps: readonly string[]
  /**
   * The ops whose call naming a task kept off the hosts the companion itself takes nothing for
   * (core/leader/companion-field-calls.ts): their answer may carry the content of the tasks they name.
   */
  companionRefusesKept: readonly string[]
  /** The ops the host answers itself and never relays (away-host-answers-core.ts HOST_ACTS_OPS). */
  hostActs: readonly string[]
  /** The ops this host's process manager answers itself while the companion leads (away-host-answers-core.ts CARD_RECORD_OP). */
  daemonAnswers: readonly string[]
  /** The commands a host's bridge lets the companion send (daemon-standalone.ts BRIDGE_ALLOWED_COMMANDS). */
  bridgeAllowed: readonly string[]
  /**
   * The `host` rows some of whose calls this host's server refuses finally for want of a leader, read
   * from the code (a route of the op that needs the leader, a `by` module that answers needs_leader,
   * a write whose routes cannot be listed): each must say what the companion does with them.
   */
  partOps: readonly string[]
  /**
   * Ops whose companion answer carries task content although a kept-local task's call reaches the op
   * on the host, kept from the companion by the host's gate alone (the companion does not check it
   * itself). A known gap, listed with its reason by the test; it only shrinks.
   */
  hostGateOnly: readonly string[]
}

/** Commands that run or write on a host, or read it unbounded: never the companion's (a security boundary). */
export const BRIDGE_NEVER = [/^exec\./, /^fs\.write/, /^fs\.readRange$/, /^fs\.read$/, /^fs\.(rm|rename|copy|mkdir)$/]

const WHY_MIN = 20

/** Rules 2 to 5 for one decision, `companion` of a leader or held row or `companionPart` of a host row (`what`). */
function decisionProblems(op: string, c: AwayCompanionDecision, facts: CompanionFacts, what: 'companion' | 'companionPart'): string[] {
  const out: string[] = []
  // 4. every decision says why
  if (typeof c.why !== 'string' || c.why.trim().length < WHY_MIN) out.push(`${op}: ${what} ${c.answer} with no reason`)
  // 2. the gateway takes what is marked answers, and only that
  const takes = facts.gatewayTakes(op)
  if (c.answer === 'answers' && !takes) out.push(`${op}: ${what} answers, but its gateway does not take it`)
  if (c.answer !== 'answers' && takes) out.push(`${op}: its gateway takes it, but the row says ${what} ${c.answer}`)
  // 3. held means the daemon holds what the companion did not take, and the Mac replays it
  if (c.answer === 'held') {
    if (!facts.holdsWhenNothingTook(op)) out.push(`${op}: ${what} held, but the daemon does not hold it when nothing took it (HELD_WHEN nothing_took)`)
    if (!facts.leaderReplays.includes(op)) out.push(`${op}: ${what} held, but the Mac does not replay it (offline-handover.ts HELD_OPS)`)
  }
  // 5. an answer about a kept-local task never carries task content back
  if (c.answer === 'answers') {
    if (typeof c.taskContent !== 'boolean') out.push(`${op}: ${what} answers, without saying whether its answer carries task content`)
    else if (c.taskContent && facts.keptLocalOps.includes(op) && !facts.companionRefusesKept.includes(op) && !facts.hostGateOnly.includes(op)) out.push(`${op}: ${what} answers with task content, for an op a kept-local task's call reaches`)
  }
  // the host-only refusals are exactly the host's never-relayed list
  if (c.onHost && (c.answer !== 'refused' || !facts.hostActs.includes(op))) out.push(`${op}: refused on the host, but not in HOST_ACTS_OPS (or not a refusal)`)
  // `daemon` exactly where the process manager answers the call itself
  if (c.answer === 'daemon' && !facts.daemonAnswers.includes(op)) out.push(`${op}: ${what} daemon, but the process manager does not answer it itself`)
  if (c.answer !== 'daemon' && facts.daemonAnswers.includes(op)) out.push(`${op}: the process manager answers it itself, but the row says ${what} ${c.answer}`)
  return out
}

export function companionClassProblems(table: Readonly<Record<string, AwayOpDecision>>, facts: CompanionFacts): string[] {
  const out: string[] = []
  for (const [op, d] of Object.entries(table)) {
    const inClass = d.answer === 'leader' || d.answer === 'held'
    const c = d.companion
    if (!inClass) {
      if (c) out.push(`${op}: a ${d.answer} row with a companion decision (only leader and held rows reach the companion)`)
      // 7. a host row whose calls this server can refuse for want of a leader says what the companion does with them
      const part = d.companionPart
      const refusesSome = facts.partOps.includes(op)
      if (refusesSome && !part) out.push(`${op}: a host row some of whose calls need the leader, with no companionPart`)
      else if (part && !refusesSome) out.push(`${op}: a companionPart, but none of its calls needs the leader (read from the code)`)
      if (part) out.push(...decisionProblems(op, part, facts, 'companionPart'))
      continue
    }
    if (d.companionPart) out.push(`${op}: a ${d.answer} row with a companionPart (its \`companion\` says it)`)
    // 1. a new op joining the class unhandled
    if (!c) { out.push(`${op}: a ${d.answer} row with no companion decision`); continue }
    out.push(...decisionProblems(op, c, facts, 'companion'))
    if (!c.onHost && facts.hostActs.includes(op)) out.push(`${op}: in HOST_ACTS_OPS, but its row does not say the host refuses it at once`)
  }
  for (const op of facts.hostGateOnly) {
    const p = table[op]?.companionPart ?? table[op]?.companion
    if (!(p?.answer === 'answers' && p.taskContent === true && facts.keptLocalOps.includes(op))) out.push(`${op}: listed as kept from the companion by the host's gate alone, but it no longer answers with task content for such an op: take it off the list`)
  }
  for (const op of facts.hostActs) if (!table[op]) out.push(`${op}: in HOST_ACTS_OPS with no row`)
  for (const op of facts.daemonAnswers) if (!table[op] || table[op]!.answer === 'host') out.push(`${op}: answered by the process manager while the companion leads, but its row is ${table[op] ? 'a host row (this server does not answer it)' : 'missing'}`)
  // 6. the bridge never gains a command that runs or writes on a host
  for (const cmd of facts.bridgeAllowed) if (BRIDGE_NEVER.some((re) => re.test(cmd))) out.push(`bridge allowlist: ${cmd} runs or writes on a host`)
  return out
}
