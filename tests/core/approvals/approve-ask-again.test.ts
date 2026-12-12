/**
 * `walnut approve` when the leader that keeps its ask goes away mid-wait
 * (src/core/approvals/cli-core.ts askAgainFor; 2026-12-11: the wait ended "not approved").
 *
 * Scripted op answers, as a host's CLI gets them through its own Walnut server:
 *   - the leader vanishes at the first wait and the box that leads meanwhile says "ask again": the
 *     run asks the same step again, naming the ask it stands in for with a proof made from its wait
 *     token, waits on the new ask alone, and exits 0 after the answer, in the same run;
 *   - a single-use ask the same way: checked and spent as the new ask, never as the old one;
 *   - without that word (the experiment or the capability off, an older companion or process
 *     manager): exactly as before, the run waits the outage out on the ask it has;
 *   - the seam with the host's note of an ask nobody can take: an ask made again that nothing took
 *     (either answer a host gives) leaves the run waiting on the one ask it has; asked again at
 *     most once in a run;
 *   - no server took the ask made again (a host with no Walnut server of its own to answer for the
 *     leader hears `hub_unreachable`): the run goes back to its wait at once, with no second copy;
 *   - the new ask withdrawn because the old one stands (the leader's word, `earlierStands`): the run
 *     goes back to the old ask in the same run and reads its answer, never "withdrawn";
 *   - an ask withdrawn because the person denied the same step as the other ask: "denied", exit 1,
 *     also for the new ask when it says both (the old one stands, and he denied it): the run that
 *     asked again and a rerun that holds only the new ask's saved request both end on his no, and
 *     neither asks the step anew.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APPROVE_EXIT, runApprove, type ApproveArgs, type OpCallResult } from '../../../src/core/approvals/cli-core.js'
import { approvalDigest } from '../../../src/core/approvals/digest.js'
import { loadToken, saveToken, sha256Hex, supersedesProofOf } from '../../../src/core/approvals/cli-token.js'
import { CALL_ID_ARG } from '../../../src/lib/op-call-id.js'
import { opFailure } from '../../../src/lib/wait-through-restart.js'

const X = 'apr-AAAAAAAAAAAA'
const Y = 'apr-C1BBBBBBBBBBBBBBBB'
const SESSION = 'sess-build'
const asker = { host: 'build-box', taskId: 'task-marina', sessionId: SESSION }
const DETAIL = 'git push origin main (2 commits)'
const tap = { decision: 'approve', mode: 'tap', at: new Date().toISOString(), device: { name: 'Test iPhone', kind: 'iphone' } }

/** This host's own server's refusal while its leader is away, as the CLI reads it (opFailure). */
const needsLeader = (): OpCallResult => opFailure('approval_wait needs your Mac, which does not answer', { gatewayCode: 'needs_leader' })
/** The same with the companion's word that it takes the step asked again (wn-cli.ts gatewayOpCall). */
const askAgain = (): OpCallResult => ({ ...opFailure('This approval was asked on your Mac, which is away', { gatewayCode: 'needs_leader' }), askAgain: true })

function ask(id: string, nonce: string, singleUse: boolean) {
  const createdAt = new Date().toISOString()
  const expiresAt = new Date(Date.now() + 30 * 86_400_000).toISOString()
  const detail = singleUse ? JSON.stringify({ version: 'walnut-single-use-v1', ...asker, nonce, context: DETAIL }) : DETAIL
  return {
    id, status: 'pending', what: 'Push the marina release', mode: 'tap', detail, createdAt, expiresAt, untilBack: true, requester: asker,
    ...(singleUse ? { singleUse: true } : {}),
    digest: approvalDigest({ id, mode: 'tap', createdAt, expiresAt, host: asker.host, taskId: asker.taskId, what: 'Push the marina release', detail }),
  }
}

let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-ask-again-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

interface World {
  singleUse?: boolean
  /** What the wait on X answers, in order; the last one repeats. */
  waitX: Array<OpCallResult | (() => OpCallResult)>
  /** What an ask made again answers: `made` makes Y. */
  again?: 'made' | (() => OpCallResult)
  /** What the wait on Y answers once it exists. */
  waitY?: (y: ReturnType<typeof ask>) => OpCallResult
}

function world(w: World) {
  const x = ask(X, 'a'.repeat(64), w.singleUse === true)
  const y = ask(Y, 'b'.repeat(64), w.singleUse === true)
  const calls: Array<{ name: string; args: Record<string, unknown> }> = []
  const said: string[] = []
  let waits = 0
  const call = async (name: string, args: Record<string, unknown>): Promise<OpCallResult> => {
    calls.push({ name, args })
    if (name === 'approval_request') {
      if (args.supersedes === undefined) return { ok: true, result: { approval: x, waitToken: 'tok-x' } }
      return w.again === 'made' ? { ok: true, result: { approval: y, waitToken: 'tok-y' } } : (w.again ?? needsLeader)()
    }
    if (name === 'approval_wait' && args.id === X) {
      const a = w.waitX[Math.min(waits++, w.waitX.length - 1)]!
      return typeof a === 'function' ? a() : a
    }
    if (name === 'approval_wait' && args.id === Y) return w.waitY!(y)
    if (name === 'approval_consume') return { ok: true, result: { approval: { ...(args.id === Y ? y : x), status: 'approved', answer: tap }, used: true } }
    if (name === 'approval_cancel') return { ok: true, result: { approval: { id: args.id, status: 'canceled' } } }
    return { ok: false, message: `unexpected ${name}` }
  }
  const args: ApproveArgs = { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION, command: 'git push', cwd: '/home/user/repo', ...(w.singleUse ? { singleUse: true } : {}) }
  const run = () => runApprove(args, { call, say: (l) => { said.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir })
  const names = () => calls.map((c) => `${c.name}${c.name === 'approval_request' ? (c.args.supersedes ? ':again' : '') : `:${String(c.args.id)}`}`)
  return { x, y, calls, said, run, names, call }
}

const approvedRead = (a: ReturnType<typeof ask>): OpCallResult => ({ ok: true, result: { approval: { ...a, status: 'approved', answer: tap }, used: true } })

describe('the leader vanishes at the first wait and the companion leads', () => {
  it('the run asks the same step again, waits on the new ask alone and exits 0 after the answer, in the same run', async () => {
    const w = world({ waitX: [askAgain], again: 'made', waitY: approvedRead })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${Y}`])
    const first = w.calls[0]!.args
    const again = w.calls[2]!.args
    // The same step: every word of the first ask, under a call id of its own, with the ask it stands in for and the proof.
    const { [CALL_ID_ARG]: firstCall, ...firstWords } = first
    const { [CALL_ID_ARG]: againCall, supersedes, supersedes_proof: proof, ...againWords } = again
    expect(againWords).toEqual(firstWords)
    expect(againCall).not.toBe(firstCall)
    expect(supersedes).toBe(X)
    expect(proof).toBe(supersedesProofOf('tok-x'))
    // Neither the token nor the hash a store keeps of it leaves the run.
    expect(JSON.stringify(again)).not.toContain('tok-x')
    expect(proof).not.toBe(sha256Hex('tok-x'))
    // The wait on the new ask is by its own token; the old one is never read again, and nothing is withdrawn.
    expect(w.calls[3]!.args).toMatchObject({ id: Y, token: 'tok-y' })
    expect(w.said.join('\n')).toContain(`asked again on the cloud companion (id ${Y}, in place of ${X})`)
    expect(w.said.join('\n')).not.toMatch(/not approved/)
  })

  it('a single-use ask: the new ask is checked and spent, never the old one', async () => {
    const w = world({ singleUse: true, waitX: [askAgain], again: 'made', waitY: (y) => ({ ok: true, result: { approval: { ...y, status: 'approved', answer: tap }, used: false } }) })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${Y}`, `approval_consume:${Y}`])
    expect(w.calls[4]!.args).toMatchObject({ id: Y, token: 'tok-y', digest: w.y.digest, detail: DETAIL })
    expect(w.calls[2]!.args).toMatchObject({ single_use: true, detail: DETAIL, supersedes: X })
  })

  it('the saved request follows: the old ask\'s is removed, the new one\'s is kept while it waits and removed at its end', async () => {
    let seen: { x: unknown; y: unknown } | undefined
    const w = world({
      waitX: [askAgain], again: 'made',
      waitY: (y) => { seen = { x: loadToken(X, dir), y: loadToken(Y, dir) }; return approvedRead(y) },
    })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(seen!.x).toBeUndefined()
    expect(seen!.y).toMatchObject({ id: Y, waitToken: 'tok-y', what: 'Push the marina release', untilBack: true, session: `s:${SESSION}` })
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('a run that gives up on the new ask leaves it open and saved; the same command run again picks the new one up, never the old', async () => {
    const pendingY = (y: ReturnType<typeof ask>): OpCallResult => ({ ok: true, result: { approval: y } })
    let now = Date.now()
    const w = world({ waitX: [askAgain], again: 'made', waitY: pendingY })
    const calls = w.calls
    const io = { say: () => undefined, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 20_000) }
    const args: ApproveArgs = { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION }
    const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
      calls.push({ name, args: a })
      if (name === 'approval_request') return a.supersedes ? { ok: true, result: { approval: w.y, waitToken: 'tok-y' } } : { ok: true, result: { approval: w.x, waitToken: 'tok-x' } }
      if (name === 'approval_wait' && a.id === X) return askAgain()
      return pendingY(w.y)
    }
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(fs.readdirSync(dir)).toEqual([`${Y}.json`])
    expect(calls.filter((c) => c.name === 'approval_cancel')).toEqual([])
    calls.length = 0
    expect(await runApprove(args, { ...io, call: async (name, a) => { calls.push({ name, args: a }); return approvedRead(w.y) } })).toBe(APPROVE_EXIT.approved)
    expect(calls.map((c) => `${c.name}:${String(c.args.id)}`)).toEqual([`approval_wait:${Y}`])
  })
})

describe('without the companion\'s word the run is as before', () => {
  it('the experiment or the capability off, an older companion or process manager: the outage is waited out on the same ask, and nothing is asked again', async () => {
    // The leader is away for three waits, then answers: he approved it there.
    const w = world({ waitX: [needsLeader, needsLeader, needsLeader, (): OpCallResult => approvedRead(ask(X, 'a'.repeat(64), false))] })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', ...Array(4).fill(`approval_wait:${X}`)])
    expect(w.said.filter((l) => l.includes('lost Walnut for a moment'))).toHaveLength(1)
  })

  it('and with the leader away for the whole wait: asked, answer pending, the ask stays open and saved (exit 4), never "not approved"', async () => {
    let now = Date.now()
    const w = world({ waitX: [needsLeader] })
    const code = await runApprove(
      { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION },
      { call: async (name, a) => { w.calls.push({ name, args: a }); return name === 'approval_request' ? { ok: true, result: { approval: w.x, waitToken: 'tok-x' } } : needsLeader() }, say: (l) => { w.said.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 20_000) },
    )
    expect(code).toBe(APPROVE_EXIT.pending)
    expect(w.calls.filter((c) => c.name === 'approval_request')).toHaveLength(1)
    expect(w.calls.filter((c) => c.name === 'approval_cancel')).toEqual([])
    expect(fs.readdirSync(dir)).toEqual([`${X}.json`])
    expect(w.said.join('\n')).not.toMatch(/not approved/)
  })
})

describe('the seam: one step, one ask', () => {
  const xApproved = (): OpCallResult => approvedRead(ask(X, 'a'.repeat(64), false))

  it('nothing took the ask made again (the lead moved on): the run goes on waiting on the ask it has, and asks again at most once', async () => {
    // "Ask again" three times over, the leader back on the fourth wait.
    const w = world({ waitX: [askAgain, askAgain, askAgain, xApproved], again: needsLeader })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${X}`, `approval_wait:${X}`, `approval_wait:${X}`])
    expect(w.calls.filter((c) => c.name === 'approval_cancel')).toEqual([])
    expect(loadToken(X, dir)).toBeUndefined()
  })

  it('the leader came back as the run asked again and holds the ask itself (ask_is_here): the run waits on that ask, which answers now', async () => {
    const here = (): OpCallResult => opFailure('Walnut API error (ask_is_here): The approval this asks again for is kept here')
    expect(here()).toMatchObject({ status: 400, code: 'ask_is_here' })
    const w = world({ waitX: [askAgain, xApproved], again: here })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${X}`])
  })

  it('a host that kept a note of the ask made again (none of this build does): never taken for an ask, the run waits on the one it has', async () => {
    const noted = (): OpCallResult => ({ ok: true, result: { held: true, op: 'approval_request', heldAsk: 'held-ask-1', asked: false } })
    const w = world({ waitX: [askAgain, xApproved], again: noted })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${X}`])
  })

  it('no server took the ask made again (hub_unreachable): the run is back on its wait at once, and the ask is not sent a second time', async () => {
    // What a host's CLI reads of `hub_unreachable` (wn-cli.ts gatewayOpCall): nothing was sent.
    const noServer = (): OpCallResult => ({ ok: false, message: '"approval_request" needs the Walnut server, which is not answering this host right now', unreachable: true })
    let now = Date.now()
    const w = world({ waitX: [askAgain, xApproved], again: noServer })
    // A clock that moves with every reading: a run that kept sending the ask would stop only at its deadline.
    const code = await runApprove(
      { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION },
      { call: w.call, say: (l) => { w.said.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 1_000) },
    )
    expect(code).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${X}`])
    expect(w.calls.filter((c) => c.name === 'approval_cancel')).toEqual([])
  })

  it('a new ask that fails its checks is withdrawn, and the run waits on the one it has', async () => {
    // Single-use, and the answer lost its envelope on the way.
    const cut = (): OpCallResult => ({ ok: true, result: { approval: { ...ask(Y, 'b'.repeat(64), true), detail: 'cut' }, waitToken: 'tok-y' } })
    const xUsed = (): OpCallResult => ({ ok: true, result: { approval: { ...ask(X, 'a'.repeat(64), true), status: 'denied', answer: { ...tap, decision: 'deny' } }, used: false } })
    const w = world({ singleUse: true, waitX: [askAgain, xUsed], again: cut })
    expect(await w.run()).toBe(APPROVE_EXIT.denied)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_cancel:${Y}`, `approval_wait:${X}`])
    expect(w.said.join('\n')).toContain(`Still waiting on ${X}`)
  })
})

describe('the leader says which of the two asks stays', () => {
  const yWithdrawn = (over: Record<string, unknown>) => (y: ReturnType<typeof ask>): OpCallResult => ({ ok: true, result: { approval: { ...y, status: 'canceled', ...over }, used: false } })

  it('the new ask is withdrawn because the old one stands: the run goes back to the old ask in the same run and reads its answer', async () => {
    let seen: { x: unknown; y: unknown } | undefined
    const xApproved = (): OpCallResult => { seen = { x: loadToken(X, dir), y: loadToken(Y, dir) }; return approvedRead(ask(X, 'a'.repeat(64), false)) }
    const w = world({ waitX: [askAgain, xApproved], again: 'made', waitY: yWithdrawn({ earlierStands: true }) })
    expect(await w.run()).toBe(APPROVE_EXIT.approved)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${Y}`, `approval_wait:${X}`])
    // By the old ask's own token, with its saved request back and the new one's gone; nothing is withdrawn by the run.
    expect(w.calls[4]!.args).toMatchObject({ id: X, token: 'tok-x' })
    expect(seen!.x).toMatchObject({ id: X, waitToken: 'tok-x' })
    expect(seen!.y).toBeUndefined()
    expect(w.calls.filter((c) => c.name === 'approval_cancel')).toEqual([])
    expect(w.said.join('\n')).toContain(`the ask made again (${Y}) was withdrawn: the one on your Mac (${X}) decides this step`)
    expect(w.said.join('\n')).not.toMatch(/not approved/)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  // What the companion's store writes on the new ask when he denied the old one on the Mac (store.ts withdrawAskedAgain).
  const deniedOnMac = { earlierStands: true, deniedElsewhere: true }

  it('he denied the old ask on the Mac: the run that asked again ends "denied" on the new ask\'s own record, with no further read of the old one', async () => {
    // The old ask is not read again: the Mac may be alive and out of the host's reach.
    const w = world({ waitX: [askAgain, needsLeader], again: 'made', waitY: yWithdrawn(deniedOnMac) })
    // A clock that moves with every reading: a run sent back to the old ask would wait its time out there.
    let now = Date.now()
    const code = await runApprove(
      { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION },
      { call: w.call, say: (l) => { w.said.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 1_000) },
    )
    expect(code).toBe(APPROVE_EXIT.denied)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${Y}`])
    expect(w.said.join('\n')).toContain('Denied: the person denied this same step, asked as another approval.')
    expect(w.said.join('\n')).not.toMatch(/not approved|withdrawn/)
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it.each([['an ordinary ask', false], ['a single-use ask', true]] as const)('he denied the old ask on the Mac, and the same command is run again with only the new ask saved (%s): "denied", and the step is not asked anew', async (_kind, singleUse) => {
    const w = world({ singleUse, waitX: [needsLeader], waitY: yWithdrawn(deniedOnMac) })
    // The run that asked again gave up waiting on the new ask and left it open and saved.
    saveToken({
      id: Y, waitToken: 'tok-y', what: w.y.what, detail: DETAIL, detailSha256: sha256Hex(DETAIL), singleUse,
      createdAt: w.y.createdAt, expiresAt: w.y.expiresAt, untilBack: true, session: `s:${SESSION}`, ...(singleUse ? { envelope: w.y.detail } : {}),
    }, dir)
    expect(await w.run()).toBe(APPROVE_EXIT.denied)
    expect(w.names()).toEqual([`approval_wait:${Y}`])
    expect(w.said.join('\n')).toContain('Denied: the person denied this same step, asked as another approval.')
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('a new ask that says only that the old one stands, read by a run that asked again: back to the old ask, whose own answer is his no', async () => {
    const xDenied = (): OpCallResult => ({ ok: true, result: { approval: { ...ask(X, 'a'.repeat(64), false), status: 'denied', answer: { ...tap, decision: 'deny', device: { name: 'Test Mac', kind: 'mac-app' } } }, used: true } })
    const w = world({ waitX: [askAgain, xDenied], again: 'made', waitY: yWithdrawn({ earlierStands: true }) })
    expect(await w.run()).toBe(APPROVE_EXIT.denied)
    expect(w.said.join('\n')).toContain('Denied on Test Mac.')
  })

  it('a new ask withdrawn any other way is the end, as before', async () => {
    const w = world({ waitX: [askAgain], again: 'made', waitY: yWithdrawn({}) })
    expect(await w.run()).toBe(APPROVE_EXIT.timeout)
    expect(w.names()).toEqual(['approval_request', `approval_wait:${X}`, 'approval_request:again', `approval_wait:${Y}`])
    expect(w.said.join('\n')).toContain('The approval was withdrawn: not approved.')
  })

  it('the ask the run waits on was withdrawn because he denied the same step as the other ask: "denied", for a rerun that found it too', async () => {
    const xDeniedElsewhere = (): OpCallResult => ({ ok: true, result: { approval: { ...ask(X, 'a'.repeat(64), false), status: 'canceled', deniedElsewhere: true }, used: false } })
    const w = world({ waitX: [xDeniedElsewhere] })
    expect(await w.run()).toBe(APPROVE_EXIT.denied)
    expect(w.said.join('\n')).toContain('Denied: the person denied this same step, asked as another approval.')
    // The same command run again, which finds the saved ask by itself: a no, never a new ask.
    const pending = (): OpCallResult => ({ ok: true, result: { approval: ask(X, 'a'.repeat(64), false) } })
    let now = Date.now()
    const first = world({ waitX: [pending] })
    const io = { say: () => undefined, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (now += 20_000) }
    const args: ApproveArgs = { what: 'Push the marina release', detail: DETAIL, timeoutMs: 60_000, json: false, askerSession: SESSION }
    expect(await runApprove(args, { ...io, call: first.call })).toBe(APPROVE_EXIT.pending)
    const rerun = world({ waitX: [xDeniedElsewhere] })
    expect(await runApprove(args, { ...io, call: rerun.call })).toBe(APPROVE_EXIT.denied)
    expect(rerun.names()).toEqual([`approval_wait:${X}`])
  })
})
