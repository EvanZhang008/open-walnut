/**
 * Which relay still unanswered at a leader that went away goes to the cloud companion that leads
 * (src/providers/wait-hand-core.ts), and the guard on that table: a call that may have run on one
 * box is never run on another, so an op moves only with a written reason and its own row here.
 *
 * The behaviour on a real process manager is tests/integration/wait-hand-twins.test.ts; on real
 * servers, tests/e2e/led-asks-mac-away-live-e2e.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { GATEWAY_MIN_RELAY_MS } from '../../src/providers/gateway-core.js'
import { ASK_AGAIN_CAPABILITY } from '../../src/providers/follower-gateway-core.js'
import { MOVES_WITH_THE_LEAD, WAIT_HANDED_LINE, claimLiveLimit, claimTakesWaits, movesWithTheLead, type OpenWait } from '../../src/providers/wait-hand-core.js'
import { LED_ASK_OPS, answersWaitsOnMacAsks } from '../../src/core/leader/led-asks-gateway.js'
import { readTwinText } from '../helpers/standalone-twin-text.js'

const root = path.join(import.meta.dirname, '..', '..')
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf-8')
const daemon = readTwinText('src/providers/daemon-standalone.ts')

function fnBody(name: string): string {
  const start = daemon.search(new RegExp(`\\n(async )?function ${name}\\(`))
  expect(start, name).toBeGreaterThan(-1)
  return daemon.slice(start, daemon.indexOf('\n}', start + 1))
}

/** The top-level functions that call `name`. */
function callersOf(name: string): string[] {
  const out = new Set<string>()
  for (const m of daemon.matchAll(new RegExp(`(?<!function )\\b${name}\\(`, 'g'))) {
    const fns = [...daemon.slice(0, m.index).matchAll(/\n(?:async )?function (\w+)\(/g)]
    out.add(fns.length ? fns.at(-1)![1]! : '<top>')
  }
  return [...out].sort()
}

/**
 * Every op that moves, with the proof its reason rests on: text of the code that makes a second
 * run of it on another box harmless. A new op in the table fails here until it has a row.
 */
const PROVEN: Record<string, Array<{ file: string; has: RegExp; why: string }>> = {
  approval_wait: [
    { file: 'src/core/approvals/cli-core.ts', has: /while \(!interrupted\) \{\n\s+const r = await Promise\.race\(\[io\.call\('approval_wait', \{ id: ask\.id, token: ask\.token, wait_ms: 12_000, \.\.\.\(reader \? \{ reader \} : \{\}\) \}\), interruptedP\]\)/, why: 'its own command sends the same call again in a loop, under one reader id' },
    { file: 'src/core/approvals/store.ts', has: /const mine = !!by && r\.consumedBy === by/, why: 'a second read by the same reader is answered as the first was' },
    { file: 'src/core/leader/led-asks-gateway.ts', has: /if \(ownerOfApprovalId\(c\.args\.id\) !== 'companion'\) \{[\s\S]{0,400}return askAgain \? \{ \.\.\.no\(ASK_ON_MAC\), askAgain: true \} : no\('mac_id'\)/, why: 'the companion never reads or spends an ask the Mac keeps' },
  ],
}

const wait: OpenWait = { capability: 'tools.call', op: 'approval_wait', pluginJob: false, callerLeft: false, leftMs: 60_000, minRelayMs: GATEWAY_MIN_RELAY_MS }

describe('the table of calls that move with the lead', () => {
  it('holds only ops with a written reason and a proven row: a second op fails here until someone says why it is safe on both boxes', () => {
    expect(Object.keys(MOVES_WITH_THE_LEAD).sort(), 'a new op moves with the lead: add its reason to the table and its proof to PROVEN').toEqual(Object.keys(PROVEN).sort())
    for (const [op, reason] of Object.entries(MOVES_WITH_THE_LEAD)) {
      expect(reason.length, `${op}: say why a second run on another box changes nothing`).toBeGreaterThan(120)
      expect(PROVEN[op]!.length, op).toBeGreaterThan(0)
      for (const p of PROVEN[op]!) expect(read(p.file), `${op}: ${p.why} (${p.file})`).toMatch(p.has)
    }
    expect(Object.isFrozen(MOVES_WITH_THE_LEAD)).toBe(true)
  })

  it('the other asker ops of an approval, and any op not in the table, never move', () => {
    for (const op of LED_ASK_OPS.filter((o) => o !== 'approval_wait')) expect(movesWithTheLead({ ...wait, op }), op).toBe(false)
    for (const op of ['task_send', 'task_get', 'host_exec', 'password_wait', 'approval_wait ', 'APPROVAL_WAIT', '', 'toString', 'constructor', '__proto__', 'hasOwnProperty', undefined, null, 7, ['approval_wait']]) {
      expect(movesWithTheLead({ ...wait, op }), String(op)).toBe(false)
    }
    expect(LED_ASK_OPS).toContain('approval_wait')
  })

  it('a wait moves only as a session\'s tools.call with time left to ask the companion with', () => {
    expect(movesWithTheLead(wait)).toBe(true)
    expect(movesWithTheLead({ ...wait, leftMs: GATEWAY_MIN_RELAY_MS })).toBe(true)
    // Too little of the call's time left: it stays the primary's relay and ends as before.
    expect(movesWithTheLead({ ...wait, leftMs: GATEWAY_MIN_RELAY_MS - 1 })).toBe(false)
    expect(movesWithTheLead({ ...wait, leftMs: -5 })).toBe(false)
    // A plugin job's call keeps its own route.
    expect(movesWithTheLead({ ...wait, pluginJob: true })).toBe(false)
    // Its caller hung up: an answer the companion keeps is not spent for a run that ended.
    expect(movesWithTheLead({ ...wait, callerLeft: true })).toBe(false)
    for (const capability of ['tools.list', 'peers.send', 'leader.deliverText', '']) expect(movesWithTheLead({ ...wait, capability }), capability).toBe(false)
  })

  it('the claim says it takes waits only with the one word, as true', () => {
    expect(claimTakesWaits({ takesWaits: true })).toBe(true)
    for (const takesWaits of [undefined, false, 'true', 1, {}, null]) expect(claimTakesWaits({ takesWaits }), String(takesWaits)).toBe(false)
    expect(claimTakesWaits({})).toBe(false)
  })
})

describe('the process manager hands a wait over only by the table, only at a granted claim that says so', () => {
  it('the hand asks the table and names no op itself', () => {
    const hand = fnBody('handWaitsToBackup')
    expect(hand).toMatch(/const callerLeft = gatewayCallerLeft\.get\(entry\.respond\)\?\.\(\) === true/)
    expect(hand).toMatch(/if \(!movesWithTheLead\(\{ capability: call\.capability, op: call\.payload\.name, pluginJob: !!call\.caller, callerLeft, leftMs, minRelayMs: GATEWAY_MIN_RELAY_MS \}\)\) continue/)
    expect(hand).not.toMatch(/['"`]approval_/)
    expect(hand).not.toMatch(/payload\.name ===/)
    // Only the relays of the Walnut the companion came to lead, and none while this process manager pauses or stops.
    expect(hand).toMatch(/if \(!call \|\| call\.home !== home\) continue/)
    expect(hand).toMatch(/if \(daemonCommands\.closed\) return/)
    expect(hand).toMatch(/logMsg\('info', WAIT_HANDED_LINE, /)
    expect(WAIT_HANDED_LINE).toBe('gateway: the cloud companion leads; a wait in flight to the primary goes to it')
  })

  it('it runs in one place: the bridge\'s claim, after the grant is answered, when the claim says it takes waits', () => {
    expect(callersOf('handWaitsToBackup')).toEqual(['cmdLeaderClaim'])
    const claim = fnBody('cmdLeaderClaim')
    const bridge = claim.slice(claim.indexOf("if (ws.data?.origin === 'bridge') {"), claim.indexOf("if (typeof cmd.home !== 'string'"))
    const refused = bridge.indexOf('if (!r.ok) return sendFrame(')
    const granted = bridge.indexOf('sendOk(ws, id, { epoch: r.record.epoch, holder: r.record.holder })')
    const hand = bridge.indexOf('if (claimTakesWaits(cmd)) handWaitsToBackup(r.record.home)')
    expect(refused).toBeGreaterThan(-1)
    expect(granted).toBeGreaterThan(refused)
    expect(hand).toBeGreaterThan(granted)
    // The primary's own claim hands nothing.
    expect(claim.slice(claim.indexOf("if (typeof cmd.home !== 'string'"))).not.toContain('handWaitsToBackup')
  })

  it('a relay that leaves its server is out of the book before its call goes anywhere, so a late answer finds nothing: one shape for all leavers', () => {
    // The three statements as they stand, in this order (a commented-out line does not count).
    expect(fnBody('relayRoutedAfresh')).toContain([
      '  if (!entry || !call) return',
      '  gatewayRelayPending.delete(relayId)',
      '  clearTimeout(entry.timer)',
      '  // A plugin job\'s call goes by its own route, which carries who it is.',
      '  if (call.caller && call.home) return sendPluginJobGatewayRequest(call.home, call.capability, call.payload, entry.respond, call.caller, call.deadline, true, plan)',
      '  sendGatewayRequest(call.capability, call.callerSid, call.payload, entry.respond, { deadline: call.deadline, waits: true, home: call.home, ...plan })',
    ].join('\n'))
    // The read that falls to the host's service, the read at a silent leader on the companion's own machine, and
    // the wait handed to the companion, and nobody else.
    expect(callersOf('relayRoutedAfresh')).toEqual(['handWaitsToBackup', 'relayFellToService', 'relayLeavesSilentLeader'])
    // The hand sends nothing to a server itself: its call takes the rules a new call meets.
    const hand = fnBody('handWaitsToBackup')
    for (const direct of ['sendRelayAttempt(', 'relayToPrimary(', 'forwardToBackup(', 'sendEvent(']) expect(hand, direct).not.toContain(direct)
    // An answer for a relay that is no longer in the book is acknowledged as stale and goes to nobody.
    const result = fnBody('cmdGatewayResult')
    expect(result).toMatch(/if \(!pending\) \{[\s\S]{0,1600}return sendOk\(ws, id, \{ stale: true \}\)\n  \}/)
  })
})

describe('the companion says it takes waits only when it would tell such a wait to ask again', () => {
  const deps = (takes: boolean, link: boolean, mac: boolean) => ({
    takes: async () => takes,
    linkHas: (_h: string, capability: string) => link && capability === ASK_AGAIN_CAPABILITY,
    macTakesBack: async () => mac,
  })

  it('it keeps led asks, the host\'s link passes "ask again" on, and the Mac takes the asks back', async () => {
    expect(await answersWaitsOnMacAsks(deps(true, true, true), 'build-box')).toBe(true)
    // The experiment off or no capability, an older Walnut server on the host, a Mac that does not take the asks back.
    expect(await answersWaitsOnMacAsks(deps(false, true, true), 'build-box')).toBe(false)
    expect(await answersWaitsOnMacAsks(deps(true, false, true), 'build-box')).toBe(false)
    expect(await answersWaitsOnMacAsks(deps(true, true, false), 'build-box')).toBe(false)
  })

  it('the one rule is what the answer to the wait itself reads', () => {
    const src = read('src/core/leader/led-asks-gateway.ts')
    expect(src).toMatch(/const askAgain = c\.name === 'approval_wait' && isApprovalId\(c\.args\.id\) && session && c\.leadEpoch !== undefined\n\s+&& await asksAgainFor\(deps, c\.host\)/)
    expect(src).toMatch(/return await deps\.takes\(\) && await asksAgainFor\(deps, host\)/)
    // The cloud box's claim asks it of the same wiring its gateway answers with.
    const leader = read('src/core/leader/backup-leader.ts')
    expect(leader).toMatch(/return answersWaitsOnMacAsks\(await ledAskDeps\(\), host\)/)
    expect(read('src/core/leader/backup-gateway.ts')).toMatch(/ledAsks: await ledAskDeps\(\),/)
  })
})

it('a claim gives a live session limit only for the companion\'s own machine, 0 included, and only a whole number', () => {
  expect(claimLiveLimit({ ownServer: true, liveLimit: 2 })).toBe(2)
  expect(claimLiveLimit({ ownServer: true, liveLimit: 0 })).toBe(0)
  for (const cmd of [{ liveLimit: 2 }, { ownServer: true }, { ownServer: true, liveLimit: -1 }, { ownServer: true, liveLimit: 1.5 }, { ownServer: true, liveLimit: '2' }]) {
    expect(claimLiveLimit(cmd)).toBeUndefined()
  }
})
