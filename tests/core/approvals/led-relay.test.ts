/**
 * The leader's relay of a led ask (src/core/approvals/led-relay.ts): what the asker hears for
 * everything the relay can meet. The rule under test: an answer that did not come is never a 404
 * (the asker's command would withdraw), "nothing ran" is said only when it is proven, and only the
 * companion's own "no such ask" is the definite `ask_lost`.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  ASK_LOST_CODE, LED_RELAY_NAME_MS, LED_RELAY_OP_MS, LED_RELAY_OPS, LED_RELAY_WAIT_MARGIN_MS, OWNER_UNREACHABLE_CODE,
  _resetLedOwnerReachForTesting, ledOwnerReach, ledRelayDeadlineMs, noteLedOwnerAnswered, readRelayReply, relayLedAsk, type LedRelayCall,
} from '../../../src/core/approvals/led-relay.js'
import { LED_ASKER_CALL_MIN_MS, LED_ASKER_CHAIN_MS, chainLeftMs, forPerson } from '../../../src/web/routes/approvals-relay.js'
import { APPROVAL_WAIT_MAX_MS } from '../../../src/core/approvals/types.js'
import type { CloudApprovalsReply } from '../../../src/core/cloud-ingest.js'
import { NO_ANSWER_NOW_CODES, definiteRefusal, opFailure } from '../../../src/lib/wait-through-restart.js'
import { GATEWAY_HUB_TIMEOUT_MS } from '../../../src/providers/gateway-core.js'

const ROOT = path.resolve(__dirname, '../../..')
const ID = 'apr-C1Ab3_xYz09-QwErTy'
const read = (reply: CloudApprovalsReply) => readRelayReply({ id: ID }, reply)

describe('what the asker hears for what the relay met', () => {
  it('nothing left this Mac: 503 owner_unreachable, proven not run', () => {
    for (const why of ['no cloud companion is set up', 'ECONNREFUSED', 'this machine does not hold the write permission']) {
      expect(read({ sent: false, why })).toMatchObject({ status: 503, body: { code: OWNER_UNREACHABLE_CODE, notRun: true } })
    }
  })

  it('the call left and no answer came: 503 owner_unreachable, and never "nothing ran"', () => {
    const out = read({ sent: true, lost: 'The operation timed out' })
    expect(out.status).toBe(503)
    expect(out.body.code).toBe(OWNER_UNREACHABLE_CODE)
    expect(out.body.notRun).toBeUndefined()
    expect(String(out.body.error)).toContain('may or may not have reached it')
  })

  it('the door refused before its store was touched: proven not run, whatever its status', () => {
    for (const status of [400, 503]) {
      expect(read({ sent: true, status, body: { error: 'x', code: 'bad_request', notRun: true } })).toMatchObject({ status: 503, body: { code: OWNER_UNREACHABLE_CODE, notRun: true } })
    }
  })

  it('not the door\'s own answer: below 500 nothing ran (an older companion, the experiment off there); a 5xx page may hide a call that ran', () => {
    for (const reply of [
      { sent: true as const, status: 404, body: null },
      { sent: true as const, status: 404, body: { error: 'Not found' } },
      { sent: true as const, status: 405, body: null },
      { sent: true as const, status: 429, body: { error: 'rate_limited' } },
    ]) expect(read(reply), JSON.stringify(reply)).toMatchObject({ status: 503, body: { code: OWNER_UNREACHABLE_CODE, notRun: true } })
    for (const reply of [
      // A 2xx is the door's own answer: one whose body was cut on the way ran, or may have (a consume may be spent).
      { sent: true as const, status: 200, body: null },
      { sent: true as const, status: 201, body: null },
      { sent: true as const, status: 502, body: null },
      { sent: true as const, status: 504, body: { error: 'gateway timeout' } },
      { sent: true as const, status: 500, body: { error: 'boom', code: 'internal' } },
    ]) {
      const out = read(reply)
      expect(out, JSON.stringify(reply)).toMatchObject({ status: 503, body: { code: OWNER_UNREACHABLE_CODE } })
      expect(out.body.notRun).toBeUndefined()
    }
  })

  it('the companion\'s store has no such ask: 410 ask_lost, definite, with the id named', () => {
    const out = read({ sent: true, status: 404, body: { error: 'No such approval.', code: 'not_found' } })
    expect(out.status).toBe(410)
    expect(out.body.code).toBe(ASK_LOST_CODE)
    expect(String(out.body.error)).toContain(ID)
    expect(out.body.notRun).toBeUndefined()
    // The CLI reads it as a refusal (it stops waiting, exit 3), never as "Walnut cannot answer now".
    expect(NO_ANSWER_NOW_CODES).not.toContain(ASK_LOST_CODE)
    expect(definiteRefusal({ ok: false, status: 410 })).toBe(true)
    expect(opFailure(`Walnut API error (${ASK_LOST_CODE}): gone`).noAnswerNow).toBeUndefined()
  })

  it('a test run\'s view of an ask that is not its own: the store\'s 404 as it is, never "lost" (the person\'s ask is still there)', () => {
    const reply = { sent: true as const, status: 404, body: { error: 'No such approval.', code: 'not_found' } }
    expect(readRelayReply({ id: ID, viewer: 'probe-run' }, reply)).toEqual({ status: 404, body: reply.body })
    expect(readRelayReply({ id: ID }, reply).status).toBe(410)
  })

  it('what the store answered goes back as it is: its view, and its own refusals', () => {
    const ok = { approval: { id: ID, status: 'approved' }, used: false }
    expect(read({ sent: true, status: 200, body: ok })).toEqual({ status: 200, body: ok })
    for (const [status, code] of [[403, 'bad_token'], [403, 'wrong_asker'], [409, 'approval_used'], [409, 'changed'], [409, 'already_approved'], [403, 'not_approved']] as const) {
      expect(read({ sent: true, status, body: { error: 'x', code } })).toEqual({ status, body: { error: 'x', code } })
    }
  })

  it('an unreachable owner is waited out by the CLI, never read as a refusal', () => {
    expect(NO_ANSWER_NOW_CODES).toContain(OWNER_UNREACHABLE_CODE)
    expect(opFailure(`Walnut API error (${OWNER_UNREACHABLE_CODE}): asked on the cloud companion`)).toMatchObject({ ok: false, noAnswerNow: OWNER_UNREACHABLE_CODE })
  })
})

describe('every relayed call has a deadline', () => {
  it('a wait holds at most as long as the companion\'s own wait, plus a margin; every other op a few seconds', () => {
    expect(ledRelayDeadlineMs({ op: 'wait' })).toBe(APPROVAL_WAIT_MAX_MS + LED_RELAY_WAIT_MARGIN_MS)
    expect(ledRelayDeadlineMs({ op: 'wait', wait_ms: 3_600_000 })).toBe(APPROVAL_WAIT_MAX_MS + LED_RELAY_WAIT_MARGIN_MS)
    expect(ledRelayDeadlineMs({ op: 'wait', wait_ms: 0 })).toBe(LED_RELAY_WAIT_MARGIN_MS)
    for (const op of LED_RELAY_OPS.filter((o) => o !== 'wait')) expect(ledRelayDeadlineMs({ op, wait_ms: 3_600_000 })).toBe(LED_RELAY_OP_MS)
    // Inside what a host's caller gives one call (providers/gateway-core.ts GATEWAY_HUB_TIMEOUT_MS).
    expect(APPROVAL_WAIT_MAX_MS + LED_RELAY_WAIT_MARGIN_MS).toBeLessThan(GATEWAY_HUB_TIMEOUT_MS)
    // A consume reads the ask's host first, then spends: two calls, still inside it.
    expect(2 * LED_RELAY_OP_MS).toBeLessThan(GATEWAY_HUB_TIMEOUT_MS)
  })

  it('the sender gets the call as it is and that deadline; a sender that throws is a lost answer, never "nothing ran"', async () => {
    const seen: Array<{ call: Record<string, unknown>; timeoutMs: number }> = []
    const call: LedRelayCall = { op: 'wait', id: ID, token: 't', wait_ms: 5_000 }
    const out = await relayLedAsk(call, async (c, o) => { seen.push({ call: c, timeoutMs: o.timeoutMs }); return { sent: true, status: 200, body: { approval: { id: ID }, used: false } } })
    expect(out.status).toBe(200)
    expect(seen).toEqual([{ call, timeoutMs: 5_000 + LED_RELAY_WAIT_MARGIN_MS }])
    const thrown = await relayLedAsk(call, async () => { throw new Error('boom') })
    expect(thrown.status).toBe(503)
    expect(thrown.body.notRun).toBeUndefined()
    // A caller inside an asker's chain may give less, never more than the op's own.
    seen.length = 0
    const ok = async (c: Record<string, unknown>, o: { timeoutMs: number }) => { seen.push({ call: c, timeoutMs: o.timeoutMs }); return { sent: true as const, status: 200, body: {} } }
    await relayLedAsk({ op: 'get', id: ID }, ok, LED_RELAY_NAME_MS)
    await relayLedAsk({ op: 'consume', id: ID }, ok, 60_000)
    expect(seen.map((s) => s.timeoutMs)).toEqual([LED_RELAY_NAME_MS, LED_RELAY_OP_MS])
  })

  it('a consume and a withdrawal, the leader\'s own checks included, fit inside what the asking command gives one call', () => {
    const executor = fs.readFileSync(path.join(ROOT, 'src/ops/executor.ts'), 'utf8')
    const commandWaits = Number(/export const REQUEST_TIMEOUT_MS = ([\d_]+)/.exec(executor)![1]!.replace(/_/g, ''))
    expect(commandWaits).toBe(10_000)
    // The two ops name no deadline of their own: the command's default is theirs.
    const ops = fs.readFileSync(path.join(ROOT, 'src/ops/approvals.ts'), 'utf8').split(/^defineOp\(\{/m)
    for (const name of ['approval_consume', 'approval_cancel']) {
      const op = ops.find((o) => o.includes(`name: '${name}'`))!
      expect(op, name).toBeTruthy()
      expect(op, name).not.toMatch(/timeoutMs/)
    }
    // The whole chain, with room for the way there and back.
    expect(LED_ASKER_CHAIN_MS).toBeLessThanOrEqual(commandWaits - 2_000)
    // The read of the host's name, the question whether two names are one machine (3 s at most,
    // hosts/session-host-origin.ts oneHost) and the least the call itself gets: inside the chain.
    expect(LED_RELAY_NAME_MS + 3_000 + LED_ASKER_CALL_MIN_MS).toBeLessThanOrEqual(LED_ASKER_CHAIN_MS)
    expect(fs.readFileSync(path.join(ROOT, 'src/core/hosts/session-host-origin.ts'), 'utf8')).toMatch(/onLate\?\.\(\); r\(false\) \}, 3000\)/)
    // The relayed call gets what is left of the chain.
    expect(chainLeftMs(1_000, 1_000)).toBe(LED_ASKER_CHAIN_MS)
    expect(chainLeftMs(1_000, 6_000)).toBe(LED_ASKER_CHAIN_MS - 5_000)
    expect(chainLeftMs(1_000, 60_000)).toBe(LED_ASKER_CALL_MIN_MS)
    const relay = fs.readFileSync(path.join(ROOT, 'src/web/routes/approvals-relay.ts'), 'utf8')
    for (const fn of ['relayConsume', 'relayCancel']) {
      const body = relay.slice(relay.indexOf(`export async function ${fn}(`), relay.indexOf('\n}\n', relay.indexOf(`export async function ${fn}(`)))
      expect(body, fn).toMatch(/^  const startedAt = Date\.now\(\)$/m)
      expect(body, fn).toMatch(/timeoutMs: chainLeftMs\(startedAt\) \}$/m)
    }
    expect(relay).toContain('await relayLedAsk(p.call, undefined, p.timeoutMs)')
    // The name is read from the mirror; the companion is asked only without one, with the short deadline.
    expect(relay).toContain("relay({ op: 'get', id, ...viewer() }, undefined, LED_RELAY_NAME_MS)")
  })
})

describe('whether the companion answers now', () => {
  beforeEach(() => { _resetLedOwnerReachForTesting() })
  const send = (reply: CloudApprovalsReply) => async () => reply

  it('nothing is known until the first contact; every relay says what it met', async () => {
    expect(ledOwnerReach()).toEqual({ unreachable: false, knownMsAgo: null })
    // No answer, proven not run or not: unreachable.
    for (const reply of [{ sent: false as const, why: 'ECONNREFUSED' }, { sent: true as const, lost: 'The operation timed out' }, { sent: true as const, status: 200, body: null }, { sent: true as const, status: 404, body: null }]) {
      noteLedOwnerAnswered()
      expect((await relayLedAsk({ op: 'get', id: ID }, send(reply))).body.code).toBe(OWNER_UNREACHABLE_CODE)
      expect(ledOwnerReach().unreachable, JSON.stringify(reply)).toBe(true)
    }
    // Its store answered, a yes or a refusal of its own or "no such ask": it is there.
    for (const reply of [
      { sent: true as const, status: 200, body: { approval: { id: ID } } },
      { sent: true as const, status: 403, body: { error: 'x', code: 'bad_token' } },
      { sent: true as const, status: 404, body: { error: 'No such approval.', code: 'not_found' } },
    ]) {
      await relayLedAsk({ op: 'get', id: ID }, send({ sent: false, why: 'ECONNREFUSED' }))
      expect(ledOwnerReach().unreachable).toBe(true)
      await relayLedAsk({ op: 'get', id: ID }, send(reply))
      expect(ledOwnerReach().unreachable, JSON.stringify(reply)).toBe(false)
    }
  })

  it('the newest contact decides, also two in one millisecond; a drain that went through says it answers', () => {
    const now = Date.now()
    noteLedOwnerAnswered(now)
    expect(ledOwnerReach(now + 5_000)).toEqual({ unreachable: false, knownMsAgo: 5_000 })
    const down = fs.readFileSync(path.join(ROOT, 'src/core/companion-journal-drain.ts'), 'utf8')
    expect(down).toMatch(/const result = await runOfflineHandover\(companionHandoverConnection\(\)\);\n[^\n]*\n\s*if \(!result\.held\) \(await import\('\.\/approvals\/led-relay\.js'\)\)\.noteLedOwnerAnswered\(\);/)
  })
})

describe('a person\'s click that meets a companion that does not answer', () => {
  const plan = (op: LedRelayCall['op']) => ({ call: { op, id: ID } })
  it('reads words for a person, with the same code; a command\'s call and every other answer stay as they are', () => {
    const notRun = read({ sent: false, why: 'ECONNREFUSED' })
    const maybe = read({ sent: true, lost: 'The operation timed out' })
    const told = forPerson(plan('answer'), notRun)
    expect(told).toMatchObject({ status: 503, body: { code: OWNER_UNREACHABLE_CODE, notRun: true } })
    expect(told.body.error).toMatch(/cannot be reached right now\. Nothing was decided\. Try again in a little while\.$/)
    const unsure = forPerson(plan('answer'), maybe)
    expect(unsure.body.notRun).toBeUndefined()
    expect(unsure.body.error).toMatch(/may or may not have reached it/)
    for (const words of [told.body.error, unsure.body.error]) expect(words).not.toMatch(/Do not make a new ask|read this one again|asking host|\u2014|\u2013/)
    // The command's words for a command.
    for (const op of ['get', 'wait', 'consume', 'cancel', 'tell'] as const) expect(forPerson(plan(op), notRun)).toBe(notRun)
    // An answer of the store's own is never reworded.
    const refused = { status: 409, body: { error: 'This approval is already approved.', code: 'already_approved' } }
    expect(forPerson(plan('answer'), refused)).toBe(refused)
  })
})
