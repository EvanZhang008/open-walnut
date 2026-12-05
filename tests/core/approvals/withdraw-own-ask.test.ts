/**
 * An asker takes back its own ask (src/core/approvals/withdraw.ts, store.ts cancelApproval).
 * 2026-12-05: a task's two browser clicks Walnut held as payments stayed on the person's devices
 * after the task finished another way; it could not withdraw them: the agent holds only the
 * request id, no wait token. The asking task's own session now withdraws by id; nobody else does,
 * and a withdrawal is never an answer.
 *
 * The class: every place that asks the person (createApproval), enumerated from the source. Each
 * says how its asker takes the ask back; one whose agent gets no token tells the agent how
 * (WITHDRAW_WORDS) and, asked again after a withdrawal, asks anew. A new creator fails here until
 * it is classified. Real store on a temp data dir; nothing reaches a device. The route, with real
 * processes inside and outside a session, is in tests/e2e/approvals.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-withdraw-own-ask'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { ApprovalError, answerApproval, cancelApproval, createApproval, getApproval, _resetApprovalTimersForTesting } from '../../../src/core/approvals/store.js'
import { notAskerWhy, WITHDRAW_WORDS, type WithdrawCaller } from '../../../src/core/approvals/withdraw.js'
import { _resetOutwardAsksForTesting, answerOutward, askOutward, type Hold } from '../../../src/core/browser-control/outward-asks.js'
import { _resetFreshSignInForTesting, answerFreshSignIn, askFreshSignIn } from '../../../src/core/browser-control/fresh-sign-in.js'
import { _resetUploadGrantsForTesting, answerUpload, askUpload } from '../../../src/core/browser-control/upload-grants.js'
import { ROOT, approvalCreatorCalls, code } from '../../helpers/approval-creators.js'

const requester = { host: 'build-box', taskId: 't-bill', taskTitle: 'Pay the power bill', sessionId: 's-bill', identity: 'verified' as const }
const own: WithdrawCaller = { taskId: 't-bill', sessionId: 's-bill', identity: 'verified' }
const PAY: Hold = { kind: 'buy', why: '"Pay $30.00" buys or pays', what: 'click button "Pay $30.00"', url: 'https://pay.example.test/bill', sig: 'buy|pay|https://pay.example.test/bill' }

beforeEach(async () => {
  _resetApprovalTimersForTesting()
  _resetOutwardAsksForTesting()
  _resetFreshSignInForTesting()
  _resetUploadGrantsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as ApprovalError)

describe('who withdraws an ask with no token', () => {
  it('the asking task\'s own session, seen inside it; also a later session of the same task', async () => {
    const a = await createApproval({ what: 'Pay the bill', untilBack: true, requester })
    expect((await cancelApproval(a.approval.id, undefined, 'went another way', own)).status).toBe('canceled')
    const rec = await getApproval(a.approval.id)
    expect(rec).toMatchObject({ status: 'canceled', canceledReason: 'went another way' })
    expect(rec?.answer).toBeUndefined()
    const b = await createApproval({ what: 'Pay the bill again', untilBack: true, requester })
    expect((await cancelApproval(b.approval.id, undefined, 'r', { ...own, sessionId: 's-bill-2' })).status).toBe('canceled')
  })

  it('nobody else: another task, a caller not seen inside its session, no session, an ask of no task', async () => {
    const a = await createApproval({ what: 'Pay the bill', untilBack: true, requester })
    const cases: Array<[WithdrawCaller | undefined, RegExp]> = [
      [undefined, /names no task session/],
      [{ taskId: 't-other', sessionId: 's-other', identity: 'verified' }, /another task asked it/],
      [{ ...own, identity: 'unverified', check: 'outside' }, /not inside the session it names/],
      [{ ...own, identity: 'unverified', check: 'unchecked' }, /could not check/],
      [{ taskId: 't-bill', identity: 'none' }, /names no session/],
    ]
    for (const [caller, why] of cases) {
      const err = await refusal(cancelApproval(a.approval.id, undefined, 'r', caller))
      expect(err, JSON.stringify(caller)).toMatchObject({ status: 403, code: 'not_asker' })
      expect(err!.message).toMatch(why)
    }
    const script = await createApproval({ what: 'Deploy', requester: { host: 'build-box' } })
    expect(await refusal(cancelApproval(script.approval.id, undefined, 'r', own))).toMatchObject({ code: 'not_asker' })
    expect(notAskerWhy({ requester: { host: 'x' } }, own)).toMatch(/outside any task/)
    // The token still works, and a wrong one is refused even from the asking session.
    expect(await refusal(cancelApproval(a.approval.id, 'wrong', 'r', own))).toMatchObject({ code: 'bad_token' })
    expect((await cancelApproval(script.approval.id, script.waitToken, 'r')).status).toBe('canceled')
    expect((await getApproval(a.approval.id))?.status).toBe('pending')
  })

  it('a withdrawal is never an answer: an answered ask stays as the person answered it', async () => {
    const a = await createApproval({ what: 'Pay the bill', untilBack: true, requester })
    await answerApproval(a.approval.id, { decision: 'approve', digest: a.approval.digest, device: { name: 'Phone', kind: 'iphone' } })
    expect(await refusal(cancelApproval(a.approval.id, undefined, 'r', own))).toMatchObject({ status: 409, code: 'already_answered' })
    expect((await getApproval(a.approval.id))?.status).toBe('approved')
    // Withdrawn twice: the second reads the same withdrawal.
    const b = await createApproval({ what: 'Pay twice', untilBack: true, requester })
    await cancelApproval(b.approval.id, undefined, 'r', own)
    expect((await cancelApproval(b.approval.id, undefined, 'again', own)).status).toBe('canceled')
  })
})

describe('an ask Walnut made for a task\'s step: withdrawn, the agent reads it so, and the same step asks anew', () => {
  it('a browser click that buys, sends or deletes', async () => {
    const step = { owner: 'agent:t-bill', tab: 3, action: 'click', args: { ref: 'e1' }, hold: PAY }
    const asked = await askOutward({ ...step, requester })
    const id = String(asked.request)
    expect(asked.error).toContain(WITHDRAW_WORDS(id))
    await cancelApproval(id, undefined, 'went another way', own)
    expect(await answerOutward({ id, owner: step.owner, tab: step.tab, action: step.action, args: step.args, holdMs: 0 }))
      .toMatchObject({ ok: false, status: 409, body: { code: 'outward_withdrawn' } })
    // Asked again before reading it too: a new ask, never the withdrawn one.
    const again = await askOutward({ ...step, requester })
    await cancelApproval(String(again.request), undefined, 'r', own)
    const third = await askOutward({ ...step, requester })
    expect(new Set([id, again.request, third.request]).size).toBe(3)
    expect((await getApproval(String(third.request)))?.status).toBe('pending')
  })

  it('a new sign-in on a site the person has open', async () => {
    const scope = { owner: 'agent:t-bill', device: 'dev-1', tab: 4, site: 'pay.example.test' }
    const asked = await askFreshSignIn({ ...scope, theirs: [{ id: 9, title: 'Billing' }], requester })
    const id = String(asked.request)
    expect(asked.error).toContain(WITHDRAW_WORDS(id))
    await cancelApproval(id, undefined, 'r', own)
    const again = await askFreshSignIn({ ...scope, theirs: [{ id: 9 }], requester })
    expect(again.request).not.toBe(id)
    await cancelApproval(String(again.request), undefined, 'r', own)
    expect(await answerFreshSignIn({ ...scope, id: String(again.request), holdMs: 0 })).toMatchObject({ ok: false, status: 409, body: { code: 'fresh_sign_in_withdrawn' } })
  })

  it('an upload of files from the person\'s computer', async () => {
    const input = { taskId: 't-bill', paths: ['/Users/me/bill.pdf'], site: 'pay.example.test', requester }
    const asked = await askUpload(input)
    await cancelApproval(asked.id, undefined, 'r', own)
    expect(await answerUpload({ id: asked.id, taskId: 't-bill', site: input.site, paths: input.paths, holdMs: 0 })).toBe('withdrawn')
    const again = await askUpload(input)
    expect(again).toMatchObject({ reused: false })
    expect(again.id).not.toBe(asked.id)
  })
})

/**
 * How each creator's asker takes its ask back. `token`: the asking agent or process is handed the
 * wait token (approval_cancel with it, or its own cancel route). `session`: the agent gets only
 * the request id; its task's session withdraws it (withdraw.ts), the waiting answer says how, and
 * the step asked again after a withdrawal asks anew (tested above, or in the file named).
 * `walnut`: Walnut's own ask, which it withdraws itself. `none`: nothing is left waiting.
 */
const WITHDRAW: Record<string, { by: 'token' | 'session' | 'walnut' | 'none'; why: string }> = {
  'src/web/routes/approvals-v1.ts': { by: 'token', why: 'approval_request and `walnut approve` return the waitToken' },
  'src/web/routes/vault-agent-v1.ts': { by: 'token', why: 'a password ask returns its waitToken, and agent access changing withdraws it' },
  'src/web/routes/vault-notes-v1.ts': { by: 'token', why: 'a locked note ask returns its waitToken (locked_note_cancel)' },
  'src/core/vault/agent.ts': { by: 'token', why: 'password_use returns the waitToken; fill_login keeps it (fill-login.ts) and its agent withdraws by session' },
  'src/core/vault/agent-save.ts': { by: 'token', why: 'password_save returns the waitToken' },
  'src/core/vault/agent-trash.ts': { by: 'token', why: 'password_trash returns the waitToken' },
  'src/core/vault/bitwarden-switch-ask.ts': { by: 'token', why: 'password_bitwarden_ask returns the waitToken' },
  'src/core/browser-control/outward-asks.ts': { by: 'session', why: 'a browser click that buys, sends or deletes' },
  'src/core/browser-control/fresh-sign-in.ts': { by: 'session', why: 'a new sign-in on a site the person has open' },
  'src/core/browser-control/upload-grants.ts': { by: 'session', why: 'a trusted upload (its waiting answer is browser-v1.ts uploadGranted, its re-ask checks the approval is still pending)' },
  'src/web/routes/browser-v1.ts': { by: 'session', why: 'a new site for agents (its re-ask asks anew unless the ask is pending or answered)' },
  'src/core/browser-control/sign-in-ring.ts': { by: 'walnut', why: 'Walnut rings the person for a sign-in and withdraws the ask when the sign-in ends' },
  'src/core/approvals/ask-me.ts': { by: 'none', why: 'records a step that went ahead unasked (approvals off): nothing waits' },
  'src/web/routes/test-host-fixture.ts': { by: 'none', why: 'the fixture server\'s own dialogs for browser tests' },
}

describe('approval-withdraw-guard: every creator of an ask says how its asker takes it back', () => {
  const files = [...new Set(approvalCreatorCalls().map((c) => c.file))]

  it('finds the creators, and each is classified (a new one fails until it says how)', () => {
    for (const f of ['src/core/browser-control/outward-asks.ts', 'src/core/vault/agent.ts', 'src/web/routes/approvals-v1.ts']) expect(files).toContain(f)
    expect(files.filter((f) => !WITHDRAW[f]), 'add the file to WITHDRAW with how its asker withdraws its ask').toEqual([])
    expect(Object.keys(WITHDRAW).filter((f) => !files.includes(f)), 'no longer creates approvals: drop it from WITHDRAW').toEqual([])
  })

  it('an ask whose agent gets no token tells the agent how to withdraw it', () => {
    const tellers = [
      ...Object.entries(WITHDRAW).filter(([, w]) => w.by === 'session').map(([f]) => f),
      // fill_login's ask is made by agent.ts, and its agent reads fill-login.ts's waiting answer.
      'src/core/browser-control/fill-login.ts',
    ]
    for (const f of tellers) {
      const file = f === 'src/core/browser-control/upload-grants.ts' ? 'src/web/routes/browser-v1.ts' : f
      expect(code(fs.readFileSync(path.join(ROOT, file), 'utf8')), file).toMatch(/\bWITHDRAW_WORDS\(/)
    }
  })

  it('approval_cancel takes no token for such an ask, and says so', async () => {
    await import('../../../src/ops/index.js')
    const { getOp } = await import('../../../src/ops/registry.js')
    const op = getOp('approval_cancel')!
    expect(op.input.token.safeParse(undefined).success).toBe(true)
    expect(op.description).toMatch(/no token/)
  })
})
