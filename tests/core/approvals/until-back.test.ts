/**
 * An ask of a task or a session stays open until the person answers, while they are away too, with
 * no clock of its own (src/core/approvals/store.ts `untilBack`, only OPEN_MS as a keep limit).
 * 2026-11-26: a $30 payment's ask in the browser expired in 10 minutes twice while the person was
 * away. 2026-11-29, the user: "这个 approval 老自己去 expire，我觉得能不能他不要有 expiration 啊"
 * (a Git gate's single-use ask had expired in 5 minutes while Walnut restarted, and he never saw it).
 * Real store on a temp data dir; nothing reaches a device.
 *
 * The class: every place that asks the person through createApproval (a browser step that buys,
 * sends or deletes; a new site; a new sign-in; an upload; a password; a locked note;
 * approval_request and `walnut approve`, single-use ones too), and every map those places keep their
 * asks in. The guards below enumerate both from the source, so a new creator or a new fixed-clock
 * map fails here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-until-back'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  OPEN_MS, TASK_PENDING_MAX, answerApproval, consumeApproval, createApproval, getApproval, heldSweepDeps, taskDoneOf, waitApproval, withdrawTaskAsks, _resetApprovalTimersForTesting,
} from '../../../src/core/approvals/store.js'
import type { HeldAsk } from '../../../src/core/approvals/held-asks.js'
import { EventNames } from '../../../src/core/event-bus.js'
import { RING_MS, _setFenceDepsForTest } from '../../../src/core/approvals/single-use-fence.js'
import { ANSWER_TAKE_MS, askExpiredWords, askOpenWords } from '../../../src/core/approvals/types.js'
import { askerNoticeFor } from '../../../src/core/approvals/tell-asker.js'
import { TOKEN_MAX_AGE_MS } from '../../../src/core/approvals/cli-token.js'
import { APPROVE_EXIT, runApprove } from '../../../src/core/approvals/cli-core.js'
import { NO_ANSWER_NOW_CODES, definiteRefusal, opFailure } from '../../../src/lib/wait-through-restart.js'
import type { OpCallResult } from '../../../src/core/approvals/cli-core.js'
import { TAKE_MS, _resetOutwardAsksForTesting, answerOutward, askOutward, type Hold } from '../../../src/core/browser-control/outward-asks.js'
import { _resetFreshSignInForTesting, askFreshSignIn } from '../../../src/core/browser-control/fresh-sign-in.js'
import { _resetUploadGrantsForTesting, askUpload } from '../../../src/core/browser-control/upload-grants.js'
import { approvalCreatorCalls, argsAt, code, rel, srcFiles } from '../../helpers/approval-creators.js'

const ROOT = path.resolve(__dirname, '../../..')
const MIN = 60_000
const requester = { host: 'build-box', taskId: 't-bill', taskTitle: 'Pay the power bill', sessionId: 's-bill' }
const PAY: Hold = { kind: 'buy', why: '"Pay $30.00" buys or pays', what: 'click button "Pay $30.00"', url: 'https://pay.example.test/bill', sig: 'buy|click button "Pay $30.00"|https://pay.example.test/bill||$30.00', total: '$30.00' }
const tap = (id: string, digest: string, decision: 'approve' | 'deny' = 'approve') =>
  answerApproval(id, { decision, digest, device: { name: 'Phone', kind: 'iphone' } })

let t = Date.parse('2026-11-26T16:14:00Z')
const at = (ms: number) => { t += ms; vi.setSystemTime(t) }

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  t = Date.parse('2026-11-26T16:14:00Z')
  vi.setSystemTime(t)
  _resetApprovalTimersForTesting()
  _resetOutwardAsksForTesting()
  _resetFreshSignInForTesting()
  _resetUploadGrantsForTesting()
  // The person is at hand (single-use-fence.ts): a single-use ask goes to the devices.
  _setFenceDepsForTest({ activity: async () => ({ lastSeenAt: Date.now(), streaming: false }) })
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})
afterEach(() => { vi.useRealTimers(); _setFenceDepsForTest(null) })

describe('the store: an ask of a task or a session has no clock of its own', () => {
  it('open OPEN_MS whatever the asker\'s timeout, and says so; untilBack:false keeps its own clock', async () => {
    for (const untilBack of [true, undefined]) {
      const long = await createApproval({ what: `Pay the bill ${untilBack}`, timeoutMs: 10 * MIN, ...(untilBack ? { untilBack } : {}), requester })
      expect(long.approval.untilBack).toBe(true)
      expect(Date.parse(long.approval.expiresAt) - t).toBe(OPEN_MS)
    }
    const short = await createApproval({ what: 'Run the deploy', timeoutMs: 10 * MIN, untilBack: false, requester })
    expect(short.approval.untilBack).toBeUndefined()
    expect(Date.parse(short.approval.expiresAt) - t).toBe(10 * MIN)
  })

  it('never for a step that went ahead unasked, nor for an asker that is no task or session', async () => {
    const unasked = await createApproval({ what: 'Went ahead', timeoutMs: 10 * MIN, untilBack: true, unasked: 'browserOutward', requester })
    expect(unasked.approval.untilBack).toBeUndefined()
    const script = await createApproval({ what: 'A bare script', timeoutMs: 10 * MIN, untilBack: true, requester: { host: 'build-box' } })
    expect(script.approval.untilBack).toBeUndefined()
    expect(Date.parse(script.approval.expiresAt) - t).toBe(10 * MIN)
  })

  it('a single-use ask (the Git gate\'s) stays open past its five minutes, through hours away, and is used once after the tap', async () => {
    const made = await createApproval({ what: 'Push commit ab12cd3 to origin main', detail: 'push ab12cd3', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    expect(made.approval.untilBack).toBe(true)
    at(6 * 60 * MIN)
    expect((await getApproval(made.approval.id))?.status).toBe('pending')
    await tap(made.approval.id, made.approval.digest)
    at(30 * MIN)
    const used = await consumeApproval(made.approval.id, { token: made.waitToken, digest: made.approval.digest, detail: 'push ab12cd3', requester })
    expect(used.used).toBe(true)
  })

  it(`a yes is taken within ${ANSWER_TAKE_MS / MIN} minutes of the tap, never days after`, async () => {
    const made = await createApproval({ what: 'Push commit ab12cd3 to origin main', detail: 'push ab12cd3', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    await tap(made.approval.id, made.approval.digest)
    at(ANSWER_TAKE_MS + MIN)
    const err = await consumeApproval(made.approval.id, { token: made.waitToken, digest: made.approval.digest, detail: 'push ab12cd3', requester }).then(() => null, (e) => e)
    expect(err?.code).toBe('approval_expired')
    expect(String(err?.message)).toMatch(/not used then; ask again/)
  })

  it('a yes read long after the tap is stale and not used; a re-read is told it used it only by the same run', async () => {
    const late = await createApproval({ what: 'Deploy', timeoutMs: 10 * MIN, untilBack: true, requester })
    await tap(late.approval.id, late.approval.digest)
    at(ANSWER_TAKE_MS + MIN)
    expect(await waitApproval(late.approval.id, late.waitToken, 0, 'reader-one')).toMatchObject({ used: false, stale: true })
    // An old no is a no: read and used as ever.
    const no = await createApproval({ what: 'Drop the table', timeoutMs: 10 * MIN, untilBack: true, requester })
    await tap(no.approval.id, no.approval.digest, 'deny')
    at(ANSWER_TAKE_MS + MIN)
    expect(await waitApproval(no.approval.id, no.waitToken, 0, 'reader-one')).toMatchObject({ used: true, approval: { status: 'denied' } })
    const fresh = await createApproval({ what: 'Deploy again', timeoutMs: 10 * MIN, untilBack: true, requester })
    await tap(fresh.approval.id, fresh.approval.digest)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-one')).used).toBe(true)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-one')).used).toBe(true)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-two')).used).toBe(false)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0)).used).toBe(false)
    // Its link back after minutes (a restart): the same run still reads it used; any other is refused.
    at(5 * MIN)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-one')).used).toBe(true)
    expect((await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-two').then(() => null, (e) => e))?.code).toBe('approval_used')
    // Kept as a hash, and never in what a view or the reader is shown.
    expect((await getApproval(fresh.approval.id))?.consumedBy).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(await waitApproval(fresh.approval.id, fresh.waitToken, 0, 'reader-one'))).not.toMatch(/consumedBy/)
  })

  it('a task that finished takes back its single-use ask without tripping the retry fence for the next one', async () => {
    await createApproval({ what: 'Push 1', detail: 'sha 1', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    expect(await withdrawTaskAsks('t-bill', 'Its task finished')).toBe(1)
    // Nothing he did since: the next task's step still goes to his devices (he is at hand).
    _setFenceDepsForTest({ activity: async () => ({ lastSeenAt: Date.now() - MIN, streaming: false }) })
    const next = await createApproval({ what: 'Push 2', detail: 'sha 2', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester: { ...requester, taskId: 't-other', sessionId: 's-other' } })
    expect(next.approval.status).toBe('pending')
  })

  it('a held ask of a task goes when its own older single-use ask is all that waits: that one is replaced, never a block', async () => {
    await createApproval({ what: 'Push 1', detail: 'sha 1', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    const verdict = await heldSweepDeps(async () => true).verdict()
    expect(verdict({ requester: { taskId: 't-bill' }, what: 'Push 2' } as unknown as HeldAsk)).toBe('go')
    expect(verdict({ requester: { taskId: 't-other' }, what: 'Push 2' } as unknown as HeldAsk)).toBe('wait')
  })

  it('a newer single-use ask of the same task replaces its older one, and the person sees one; another task\'s still waits behind it', async () => {
    const old = await createApproval({ what: 'Publish a leak gate change: ci', detail: 'sha 1', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    at(MIN)
    const fresh = await createApproval({ what: 'Publish a leak gate change: ci', detail: 'sha 2', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester })
    const was = await getApproval(old.approval.id)
    expect(was).toMatchObject({ status: 'canceled', supersededBy: fresh.approval.id })
    expect((await getApproval(fresh.approval.id))?.status).toBe('pending')
    const other = { ...requester, taskId: 't-other', sessionId: 's-other' }
    const err = await createApproval({ what: 'Push', detail: 'other', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester: other }).then(() => null, (e) => e)
    expect(err?.code).toBe('biometric_pending')
    // Left unanswered past RING_MS, it holds no other task's step back: both wait on his devices.
    at(RING_MS)
    const next = await createApproval({ what: 'Push', detail: 'other', singleUse: true, timeoutMs: 5 * MIN, untilBack: true, requester: other })
    expect((await getApproval(next.approval.id))?.status).toBe('pending')
    expect((await getApproval(fresh.approval.id))?.status).toBe('pending')
  })

  it(`at most ${TASK_PENDING_MAX} waiting per task: the next is refused, never given a clock; another task is not held back`, async () => {
    for (let i = 0; i < TASK_PENDING_MAX; i++) await createApproval({ what: `Step ${i}`, untilBack: true, requester })
    const err = await createApproval({ what: 'One more', untilBack: true, requester }).then(() => null, (e) => e)
    expect(err?.code).toBe('too_many_pending')
    expect(String(err?.message)).toMatch(/Wait for those answers/)
    const other = await createApproval({ what: 'Step 0', untilBack: true, requester: { ...requester, taskId: 't-other', sessionId: 's-other' } })
    expect(other.approval.untilBack).toBe(true)
  })

  it('answered after days away, it is the same ask, and one tap approves it', async () => {
    const { approval } = await createApproval({ what: 'Pay the bill', timeoutMs: 10 * MIN, untilBack: true, requester })
    at(4 * 24 * 60 * MIN)
    expect((await getApproval(approval.id))?.status).toBe('pending')
    await tap(approval.id, approval.digest)
    expect((await getApproval(approval.id))?.status).toBe('approved')
  })

  it('a task that finished, or was deleted, takes back its asks still waiting', async () => {
    const mine = await createApproval({ what: 'Pay', untilBack: true, requester })
    const theirs = await createApproval({ what: 'Pay', untilBack: true, requester: { ...requester, taskId: 't-other', sessionId: 's-other' } })
    const done = { name: EventNames.TASK_PHASE_CHANGED, data: { task: { id: 't-bill' }, oldPhase: 'IN_PROGRESS', newPhase: 'COMPLETE' } }
    expect(taskDoneOf(done)).toBe('t-bill')
    expect(taskDoneOf({ ...done, data: { ...done.data, oldPhase: 'COMPLETE' } })).toBeNull()
    expect(taskDoneOf({ ...done, data: { ...done.data, newPhase: 'NEED_ACTION' } })).toBeNull()
    expect(taskDoneOf({ name: EventNames.TASK_DELETED, data: { task: { id: 't-x' } } })).toBe('t-x')
    expect(await withdrawTaskAsks('t-bill', 'Its task finished')).toBe(1)
    expect(await getApproval(mine.approval.id)).toMatchObject({ status: 'canceled', canceledReason: 'Its task finished' })
    expect((await getApproval(theirs.approval.id))?.status).toBe('pending')
  })

  it('it runs out only at its keep limit, and the asker is told not to ask again by itself', async () => {
    const { approval } = await createApproval({ what: 'Pay the bill', timeoutMs: 10 * MIN, untilBack: true, requester })
    at(OPEN_MS - MIN)
    expect((await getApproval(approval.id))?.status).toBe('pending')
    at(2 * MIN)
    const rec = await getApproval(approval.id)
    expect(rec?.status).toBe('expired')
    const notice = askerNoticeFor(rec!)
    expect(notice?.body).toMatch(/do not ask again by yourself/)
    expect(notice?.body).not.toMatch(/Ask again \(approval_request\)/)
  })

  it('approved: Walnut\'s own ask says to make the same call again; a script\'s ask says to run its command again as it was', async () => {
    const own = await createApproval({ what: 'Pay', detail: 'The task wants to pay.', detailRole: 'summary', timeoutMs: 10 * MIN, untilBack: true, requester })
    await tap(own.approval.id, own.approval.digest)
    expect(askerNoticeFor((await getApproval(own.approval.id))!)?.body).toMatch(new RegExp(`request "${own.approval.id}"[^]*password_wait[^]*locked_note_wait`))
    const script = await createApproval({ what: 'Deploy', detail: 'diff', timeoutMs: 10 * MIN, untilBack: true, requester })
    await tap(script.approval.id, script.approval.digest)
    const body = askerNoticeFor((await getApproval(script.approval.id))!)?.body
    expect(body).not.toMatch(/password_wait/)
    expect(body).toMatch(/run that same command again as it was: it picks this approval up/)
  })
})

describe('an op failure as every CLI loop reads it', () => {
  it('no code that says "Walnut cannot answer now" is a refusal; a refusal keeps its code', () => {
    for (const code of NO_ANSWER_NOW_CODES) {
      const f = opFailure(`Walnut API error (${code}): not now`)
      expect(f, code).toEqual({ ok: false, message: `Walnut API error (${code}): not now`, noAnswerNow: code })
      expect(definiteRefusal(f), code).toBe(false)
    }
    expect(NO_ANSWER_NOW_CODES).toContain('needs_leader')
    expect(opFailure('Walnut API error (approval_used): used')).toEqual({ ok: false, message: 'Walnut API error (approval_used): used', status: 400, code: 'approval_used' })
    expect(opFailure('socket hang up')).toEqual({ ok: false, message: 'socket hang up' })
  })

  it('a host\'s gateway code says it as well as the words: its own server refuses for want of a leader with the code alone', () => {
    expect(opFailure('that task is kept local on your Mac', { gatewayCode: 'needs_leader' })).toEqual({ ok: false, message: 'that task is kept local on your Mac', noAnswerNow: 'needs_leader' })
    // A refusal the leader gave stands whatever the gateway's code; a gateway code that is no "not now" changes nothing.
    expect(opFailure('Walnut API error (approval_used): used', { gatewayCode: 'needs_leader' })).toMatchObject({ status: 400, code: 'approval_used' })
    expect(opFailure('socket hang up', { gatewayCode: 'hub_timeout' })).toEqual({ ok: false, message: 'socket hang up' })
    // The refusals a host's own server gives for want of a leader carry that code (the words are theirs).
    for (const f of ['src/replica/kept-local-calls.ts', 'src/replica/local-calls.ts']) expect(fs.readFileSync(f, 'utf8'), f).toMatch(/errorCode: 'needs_leader'/)
    expect(fs.readFileSync('src/providers/wn-cli.ts', 'utf8')).toContain('opFailure(resp.error.message, { gatewayCode: resp.error.code })')
  })

  it('a code that is final where the caller runs ends the wait at once (the vault on a server that is not the leader\'s)', async () => {
    const { opFailure: onServer } = await import('../../../src/commands/approve.js')
    expect(onServer('Walnut API error (vault_not_here): Passwords are kept on the Mac')).toMatchObject({ status: 400, code: 'vault_not_here' })
    expect(onServer('Walnut API error (needs_leader): not now')).toMatchObject({ noAnswerNow: 'needs_leader' })
    expect(onServer('Walnut API error (needs_leader): not now').status).toBeUndefined()
  })
})

describe('walnut approve: a run that stops waiting leaves the ask open, and the same command run again picks it up', () => {
  const pending = (id: string) => ({ id, status: 'pending', what: 'Publish', mode: 'tap', createdAt: new Date(t).toISOString(), expiresAt: new Date(t + OPEN_MS).toISOString(), untilBack: true })
  const setup = () => {
    const dir = fs.mkdtempSync(path.join(WALNUT_HOME, '..', 'until-back-cli-'))
    let clock = t
    const says: string[] = []
    const names: string[] = []
    const io = { say: (l: string) => { says.push(l) }, out: () => undefined, sleep: async () => undefined, tokenDir: dir, now: () => (clock += 20_000) }
    return { dir, says, names, io, done: () => fs.rmSync(dir, { recursive: true, force: true }) }
  }
  const args = { what: 'Publish', timeoutMs: 60_000, json: false, askerSession: 's-bill' }
  const answered = (ms: number, decision = 'approve') => ({ decision, mode: 'tap', at: new Date(ms).toISOString(), device: { name: 'Phone', kind: 'iphone' } })

  // 2026-12-11: the leader went silent while a push's ask waited on it. The host's own server
  // answered the wait needs_leader, the CLI read it as a refusal and said "not approved".
  const AWAY = 'Walnut API error (needs_leader): This needs your Mac, which is not answering right now.'
  // As a host's gateway answers it: the code beside the words, which carry no "Walnut API error (...)"
  // (replica/kept-local-calls.ts refusal, errorCode needs_leader).
  const KEPT_LOCAL = { code: 'needs_leader', message: 'that task is kept local on your Mac, so this host keeps no copy of it and your Mac answers this call. Nothing was done or saved; run it again once your Mac is back.' }

  it('the leader away while the ask waits: the ask is neither refused nor withdrawn, it stays open, and the rerun takes the yes', async () => {
    const { dir, says, names, io, done } = setup()
    let state: 'away' | 'approved' = 'away'
    const call = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-away1'), waitToken: 'tok' } }
      if (state === 'away') return opFailure(AWAY)
      return { ok: true, result: { approval: { ...pending('apr-away1'), status: 'approved', answer: answered(t) }, used: true } }
    }
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(names).not.toContain('approval_cancel')
    expect(names.filter((n) => n === 'approval_wait').length).toBeGreaterThan(1)
    expect(says.join('\n')).not.toMatch(/not approved/)
    expect(says.at(-1)).toMatch(/stays open until the person answers/)
    expect(fs.existsSync(path.join(dir, 'apr-away1.json'))).toBe(true)
    // The leader is back and the person said yes: the same command picks that ask up, asking nothing again.
    state = 'approved'
    names.length = 0
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.approved)
    expect(names).not.toContain('approval_request')
    done()
  })

  it('the leader away before the ask could be made: asked again as the same call for its time, then "not asked", never "not approved"', async () => {
    for (const refusal of [opFailure(AWAY), opFailure(KEPT_LOCAL.message, { gatewayCode: KEPT_LOCAL.code })]) {
      const { says, names, io, done } = setup()
      const ids = new Set<unknown>()
      const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
        names.push(name)
        ids.add(a._call_id)
        return refusal
      }
      expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.error)
      expect(names.length).toBeGreaterThan(1)
      expect(new Set(names)).toEqual(new Set(['approval_request']))
      expect(ids.size, 'every copy is the one call').toBe(1)
      expect(says.at(-1)).toMatch(/not asked: Walnut cannot take the ask now[^]*Nobody approved or denied it: run this command again later/)
      expect(says.join('\n')).not.toMatch(/not approved/)
      done()
    }
  })

  it('an earlier run\'s ask approved long ago (the server says stale), or whose yes another run took, is asked anew; an old no stays a no', async () => {
    for (const how of ['stale', 'taken', 'old-no'] as const) {
      const { names, io, done } = setup()
      let n = 0
      let first = true
      const call = async (name: string): Promise<OpCallResult> => {
        names.push(name)
        if (name === 'approval_request') return { ok: true, result: { approval: pending(`apr-x${++n}`), waitToken: `tok${n}` } }
        if (first) return { ok: true, result: { approval: pending(`apr-x${n}`), used: false } }
        if (how === 'old-no') return { ok: true, result: { approval: { ...pending(`apr-x${n}`), status: 'denied', answer: answered(t - 5 * ANSWER_TAKE_MS, 'deny') }, used: true } }
        const approval = { ...pending(`apr-x${n}`), status: 'approved', answer: answered(t) }
        return { ok: true, result: how === 'stale' ? { approval, used: false, stale: true } : { approval, used: false } }
      }
      expect(await runApprove(args, { ...io, call }), how).toBe(APPROVE_EXIT.pending)
      first = false
      names.length = 0
      // The rerun finds the saved ask; it will not take a stale or taken yes, and asks anew (that one waits).
      const again = await runApprove(args, { ...io, call: async (name, a) => {
        const r = await call(name, a)
        if (name === 'approval_request') first = true
        return r
      } })
      expect(again, how).toBe(how === 'old-no' ? APPROVE_EXIT.denied : APPROVE_EXIT.pending)
      expect(names.filter((x) => x === 'approval_request'), how).toHaveLength(how === 'old-no' ? 0 : 1)
      done()
    }
  })

  it('each read names this run: a re-read after a lost answer is told it used it, a second run never', async () => {
    const readers = new Set<string>()
    const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-rd'), waitToken: 'tok' } }
      readers.add(String(a.reader))
      return { ok: true, result: { approval: { ...pending('apr-rd'), status: 'approved', answer: answered(t) }, used: true } }
    }
    const { io, done } = setup()
    expect(await runApprove({ ...args, askerSession: 's-one' }, { ...io, call })).toBe(APPROVE_EXIT.approved)
    expect(await runApprove({ ...args, askerSession: 's-two' }, { ...io, call })).toBe(APPROVE_EXIT.approved)
    expect([...readers].every((r) => /^[0-9a-f]{32}$/.test(r))).toBe(true)
    expect(readers.size).toBe(2)
    done()
  })

  it('a Walnut that takes no reader (older than this CLI) is read without it; a refusal withdraws the run\'s own new ask', async () => {
    const { names, io, done } = setup()
    const sent: unknown[] = []
    const call = async (name: string, a: Record<string, unknown>): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-old'), waitToken: 'tok' } }
      if (name === 'approval_cancel') return { ok: true, result: {} }
      sent.push(a.reader)
      if (a.reader) return { ok: false, status: 400, code: 'bad_request', message: 'Unknown argument: reader' }
      return { ok: true, result: { approval: { ...pending('apr-old'), status: 'approved', answer: answered(t) }, used: true } }
    }
    expect(await runApprove({ ...args, askerSession: 's-old' }, { ...io, call })).toBe(APPROVE_EXIT.approved)
    expect(sent.map((r) => typeof r)).toEqual(['string', 'undefined'])
    names.length = 0
    const refuse = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-ref'), waitToken: 'tok' } }
      if (name === 'approval_cancel') return { ok: true, result: {} }
      return { ok: false, status: 403, code: 'bad_token', message: 'no' }
    }
    expect(await runApprove({ ...args, askerSession: 's-ref' }, { ...io, call: refuse })).toBe(APPROVE_EXIT.error)
    expect(names).toEqual(['approval_request', 'approval_wait', 'approval_cancel'])
    done()
  })

  it('a run in no session (nor a task terminal) saves nothing and takes nothing up: it withdraws its ask when it stops waiting', async () => {
    const { dir, names, io, done } = setup()
    const call = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-bare'), waitToken: 'tok' } }
      return { ok: true, result: { approval: pending('apr-bare'), used: false } }
    }
    const bare = { what: 'Publish', timeoutMs: 60_000, json: false }
    expect(await runApprove(bare, { ...io, call })).toBe(APPROVE_EXIT.timeout)
    expect(names).toContain('approval_cancel')
    expect(fs.readdirSync(dir)).toEqual([])
    // A task terminal is a scope of its own.
    names.length = 0
    expect(await runApprove({ ...bare, terminalSession: 'term-1' }, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(fs.existsSync(path.join(dir, 'apr-bare.json'))).toBe(true)
    done()
  })

  it('a blocking run past its --timeout: exit 4, the ask saved; run again it asks nothing new and goes on at the tap', async () => {
    const { dir, says, names, io, done } = setup()
    let state = 'pending'
    const call = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-long1'), waitToken: 'tok' } }
      return { ok: true, result: { approval: { ...pending('apr-long1'), status: state, ...(state === 'approved' ? { answer: answered(t) } : {}) }, used: state === 'approved' } }
    }
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(says.at(-1)).toMatch(/stays open until the person answers[^]*end your turn[^]*never the agent-ack line[^]*run this same command again/)
    expect(names).not.toContain('approval_cancel')
    expect(fs.existsSync(path.join(dir, 'apr-long1.json'))).toBe(true)
    names.length = 0
    state = 'approved'
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.approved)
    expect(names).not.toContain('approval_request')
    expect(fs.existsSync(path.join(dir, 'apr-long1.json'))).toBe(false)
    done()
  })

  it('a tool\'s timeout (SIGTERM) leaves its own ask open; Ctrl-C withdraws it', async () => {
    for (const [signal, code] of [['SIGTERM', APPROVE_EXIT.pending], ['SIGINT', APPROVE_EXIT.interrupted]] as const) {
      const { dir, names, io, done } = setup()
      let interrupt: (s?: 'SIGINT' | 'SIGTERM') => void = () => undefined
      const call = async (name: string): Promise<OpCallResult> => {
        names.push(name)
        if (name === 'approval_request') return { ok: true, result: { approval: pending('apr-sig'), waitToken: 'tok' } }
        if (name === 'approval_wait') { setTimeout(() => interrupt(signal), 5); return new Promise(() => undefined) }
        return { ok: true, result: {} }
      }
      expect(await runApprove(args, { ...io, call, onInterrupt: (fn) => { interrupt = fn; return () => undefined } }), signal).toBe(code)
      expect(names.includes('approval_cancel'), signal).toBe(signal === 'SIGINT')
      expect(fs.existsSync(path.join(dir, 'apr-sig.json')), signal).toBe(signal === 'SIGTERM')
      done()
    }
  })

  it('a saved ask that ended (withdrawn) is asked anew; another session\'s saved ask is never picked up', async () => {
    const { names, io, done } = setup()
    let n = 0
    let ended = false
    const call = async (name: string): Promise<OpCallResult> => {
      names.push(name)
      if (name === 'approval_request') return { ok: true, result: { approval: pending(`apr-n${++n}`), waitToken: `tok${n}` } }
      return { ok: true, result: { approval: { ...pending(`apr-n${n}`), status: ended ? 'canceled' : 'pending' }, used: false } }
    }
    expect(await runApprove(args, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(await runApprove({ ...args, askerSession: 's-elsewhere' }, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(names.filter((x) => x === 'approval_request')).toHaveLength(2)
    ended = true
    names.length = 0
    await runApprove(args, { ...io, call })
    expect(names.filter((x) => x === 'approval_request')).toHaveLength(1)
    done()
  })

  it('--approval on an ask still open gives up after its own --timeout and keeps it; its saved request outlives the longest ask', async () => {
    const { dir, says, io, done } = setup()
    const call = async (name: string): Promise<OpCallResult> => name === 'approval_request'
      ? { ok: true, result: { approval: pending('apr-ro'), waitToken: 'tok' } }
      : { ok: true, result: { approval: pending('apr-ro'), used: false } }
    expect(await runApprove({ ...args, requestOnly: true }, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(await runApprove({ ...args, approvalId: 'apr-ro' }, { ...io, call })).toBe(APPROVE_EXIT.pending)
    expect(says.at(-1)).toMatch(/stays open until the person answers[^]*with --approval apr-ro/)
    expect(fs.existsSync(path.join(dir, 'apr-ro.json'))).toBe(true)
    expect(TOKEN_MAX_AGE_MS).toBeGreaterThan(OPEN_MS)
    done()
  })
})

describe('the words the asking agent reads', () => {
  it('a long ask: no clock, end the turn, Walnut tells the answer, never ask again; a short one: its minutes', () => {
    const words = askOpenWords({ until: t + OPEN_MS, untilBack: true }, t)
    expect(words).toMatch(/until they answer/)
    expect(words).toMatch(/never expires on a clock/)
    expect(words).not.toMatch(/\d{4}-\d{2}-\d{2}T/)
    expect(words).toMatch(/end your turn/)
    expect(words).toMatch(/Do not ask again/)
    expect(askOpenWords({ until: t + 10 * MIN }, t)).toBe('The ask stays open 10 minutes.')
    expect(askExpiredWords({ until: t, untilBack: true })).toMatch(/Do not ask again by yourself/)
  })
})

describe('the browser\'s asks keep a long ask, one per step, past their old 10 minutes', () => {
  const owner = 'task:t-bill'
  const args = (ref: string) => ({ ref })

  it('Pay: open until answered; the same button after 11 minutes (a new ref, another tab) is the same ask; one tap lets it through', async () => {
    const first = await askOutward({ owner, tab: 7, action: 'click', args: args('e12'), hold: PAY, requester })
    expect(first).toMatchObject({ status: 'needs_ok', untilBack: true })
    expect(Date.parse(String(first.expiresAt)) - t).toBe(OPEN_MS)
    expect(String(first.error)).toMatch(/until they answer/)
    const id = String(first.request)
    at(11 * MIN)
    const again = await askOutward({ owner, tab: 9, action: 'click', args: args('e31'), hold: PAY, requester })
    expect(again.request).toBe(id)
    // The ask follows the newest call: its tab and ref answer.
    expect(await answerOutward({ id, owner, tab: 9, action: 'click', args: args('e31'), holdMs: 0 })).toMatchObject({ ok: false, status: 202 })
    const rec = await getApproval(id)
    await tap(id, rec!.digest)
    expect(await answerOutward({ id, owner, tab: 9, action: 'click', args: args('e31'), holdMs: 0 })).toEqual({ ok: true, sig: PAY.sig })
  })

  it('one yes, one step: a waiter on the tab the ask moved from gets nothing, and two waiters never both get it', async () => {
    const first = await askOutward({ owner, tab: 7, action: 'click', args: args('e12'), hold: PAY, requester })
    const id = String(first.request)
    const oldTab = answerOutward({ id, owner, tab: 7, action: 'click', args: args('e12'), holdMs: 2_000 })
    await askOutward({ owner, tab: 9, action: 'click', args: args('e31'), hold: PAY, requester })
    const newTab = answerOutward({ id, owner, tab: 9, action: 'click', args: args('e31'), holdMs: 2_000 })
    const twin = answerOutward({ id, owner, tab: 9, action: 'click', args: args('e31'), holdMs: 2_000 })
    await tap(id, (await getApproval(id))!.digest)
    const settled = await Promise.allSettled([oldTab, newTab, twin])
    const through = settled.filter((s) => s.status === 'fulfilled' && (s.value as { ok: boolean }).ok)
    expect(through).toHaveLength(1)
    expect(settled.filter((s) => s.status === 'rejected').map((s) => ((s as PromiseRejectedResult).reason as { code?: string }).code)).toEqual(['no_such_request', 'no_such_request'])
  })

  it('another page (another invoice) is another ask; a yes nobody took within TAKE_MS is not spent later', async () => {
    const first = await askOutward({ owner, tab: 7, action: 'click', args: args('e12'), hold: PAY, requester })
    const other = await askOutward({ owner, tab: 8, action: 'click', args: args('e12'), hold: { ...PAY, url: 'https://pay.example.test/bill?invoice=2' }, requester })
    expect(other.request).not.toBe(first.request)
    const id = String(first.request)
    await tap(id, (await getApproval(id))!.digest)
    at(TAKE_MS + MIN)
    expect(await answerOutward({ id, owner, tab: 7, action: 'click', args: args('e12'), holdMs: 0 })).toMatchObject({ ok: false, status: 409 })
  })

  it('a no stays a no: the same step asked again finds the denied ask, never a new one', async () => {
    const first = await askOutward({ owner, tab: 7, action: 'click', args: args('e12'), hold: PAY, requester })
    const id = String(first.request)
    await tap(id, (await getApproval(id))!.digest, 'deny')
    const again = await askOutward({ owner, tab: 7, action: 'click', args: args('e12'), hold: PAY, requester })
    expect(again.request).toBe(id)
    expect(await answerOutward({ id, owner, tab: 7, action: 'click', args: args('e12'), holdMs: 0 })).toMatchObject({ ok: false, status: 403 })
  })

  it('a new sign-in and an upload: the same ask after 11 minutes', async () => {
    const scope = { owner, device: 'mac', tab: 7, site: 'pay.example.test' }
    const s1 = await askFreshSignIn({ ...scope, theirs: [{ id: 3 }], requester })
    expect(s1).toMatchObject({ untilBack: true })
    at(11 * MIN)
    expect((await askFreshSignIn({ ...scope, theirs: [{ id: 3 }], requester })).request).toBe(s1.request)
    const u1 = await askUpload({ taskId: 't-bill', paths: ['/Users/someone/bill.pdf'], site: 'pay.example.test', requester })
    expect(u1.end.untilBack).toBe(true)
    at(11 * MIN)
    expect(await askUpload({ taskId: 't-bill', paths: ['/Users/someone/bill.pdf'], site: 'pay.example.test', requester })).toMatchObject({ id: u1.id, reused: true })
  })
})

// ── guards: the class, enumerated from the source ──

/** Creators that never make an ask an agent waits on, and why. */
const EXEMPT: Record<string, string> = {
  'src/core/approvals/ask-me.ts': 'records a step that went ahead unasked (approvals off): nobody is asked, nothing waits',
  'src/web/routes/test-host-fixture.ts': 'the fixture server\'s own dialogs for browser tests, never an agent\'s ask',
}

describe('approval-until-back-guard: every creator of an ask says whether it waits until the person answers', () => {
  const calls = approvalCreatorCalls(ROOT)

  it('finds the creators (a guard that finds none guards nothing)', () => {
    const files = new Set(calls.map((c) => c.file))
    for (const f of ['src/core/browser-control/outward-asks.ts', 'src/core/vault/agent.ts', 'src/web/routes/approvals-v1.ts', 'src/web/routes/vault-agent-v1.ts']) expect(files, f).toContain(f)
  })

  it('each call names untilBack, or its file is exempt with a reason', () => {
    const missing = calls.filter((c) => !EXEMPT[c.file] && !/\buntilBack\b/.test(c.args)).map((c) => `${c.file}:${c.line}`)
    expect(missing, 'An ask an agent waits on must say untilBack (store.ts CreateInput); one that never waits goes in EXEMPT with why').toEqual([])
    for (const f of Object.keys(EXEMPT)) expect(calls.some((c) => c.file === f), `${f} no longer creates approvals: drop it from EXEMPT`).toBe(true)
  })

  it('the locked-note ask passes it through its own creator', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/core/notes/locked-note-ask.ts'), 'utf8')
    expect(argsAt(text, text.indexOf('deps.askPerson(') + 'deps.askPerson'.length)).toMatch(/\buntilBack:\s*true\b/)
  })
})

/** Files that keep asks with no approval behind them, and why their own clock stands. */
const OWN_CLOCK: Record<string, string> = {
  'src/core/browser-control/sign-in-ask.ts': 'not an approval: the person signs in with their own hands on the task\'s Browser view card, and the agent\'s call holds for it',
}

describe('approval-until-back-guard: no map of asks forgets one on a fixed clock while its approval is open', () => {
  // A map kept by an asker that prunes "asked longer ago than its ask's old clock" drops an ask its
  // approval still holds open: the agent's next call finds nothing and asks the person a second time.
  const CLOCK = String.raw`[A-Z_]*(?:ASK|PENDING|TIMEOUT|WAIT)[A-Z_]*\b|\d[\d_]*\s*\*\s*60_?000\b`
  const FIXED = [
    // now - a.at > ASK_MS
    new RegExp(String.raw`(?:\bnow\b|Date\.now\(\))\s*-\s*[\w.]+\.(?:at|askedAt|createdAt)\s*[<>]=?\s*\(?\s*(?:\d+\s*\*\s*)?(?:${CLOCK})`),
    // now > a.at + ASK_MS
    new RegExp(String.raw`(?:\bnow\b|Date\.now\(\))\s*[<>]=?\s*[\w.]+\.(?:at|askedAt|createdAt)\s*\+\s*(?:\d+\s*\*\s*)?(?:${CLOCK})`),
  ]
  it('every file that asks the person, or keeps asks across a restart, reads its asks\' ends from the approval', () => {
    const offenders: string[] = []
    let scanned = 0
    for (const f of srcFiles(path.join(ROOT, 'src'))) {
      const text = code(fs.readFileSync(f, 'utf8'))
      if (!/createApproval|agentUse\(|deps\.askPerson\(|\bkeptMap\s*[<(]/.test(text) || OWN_CLOCK[rel(f)]) continue
      scanned++
      text.split('\n').forEach((l, i) => { if (FIXED.some((re) => re.test(l))) offenders.push(`${rel(f)}:${i + 1}: ${l.trim()}`) })
    }
    expect(scanned).toBeGreaterThanOrEqual(8)
    expect(offenders, 'prune an ask by its approval\'s end (types.ts askEndOf), or put the file in OWN_CLOCK with why').toEqual([])
  })

  it('the fixed-clock patterns still catch the old forms', () => {
    for (const l of ['for (const [id, a] of asks) if (now - a.at > ASK_MS) asks.delete(id)', 'if (Date.now() - a.at < ASK_MS) return', 'if (now > p.at + PENDING_MS) x()', 'if (now - a.at > 10 * 60_000) y()']) {
      expect(FIXED.some((re) => re.test(l)), l).toBe(true)
    }
  })
})
