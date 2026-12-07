/**
 * A copy of the write that asked is the same ask (src/core/approvals/ask-again.ts). 2026-12-02: a
 * Git push's single-use ask was made (apr-KsFfHTKFbmCX), its answer was lost on the way (the
 * server's own call to its API gave up after 10.9 s), the asker asked again (apr-WxG0HfGNfLuo) and
 * the person approved the same push twice. Now the copy, under the same op id, is answered with
 * the first ask and a wait token of its own, whether that ask is still open, answered or used.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-approvals-ask-again'))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  answerApproval, cancelApproval, consumeApproval, createApproval, listApprovals, viewOf, waitApproval, waitApprovalByTokenHash,
  waitTokenHashOf, _resetApprovalTimersForTesting, getApproval,
} from '../../../src/core/approvals/store.js'
import { MORE_WAIT_TOKENS_MAX } from '../../../src/core/approvals/ask-again.js'
import { _setFenceDepsForTest } from '../../../src/core/approvals/single-use-fence.js'

const web = { name: 'Web console', kind: 'web' as const }
const owner = { host: 'build-box', taskId: 'task-1', sessionId: 'session-1', identity: 'verified' as const }
const OP_ID = 'oc-0123456789abcdef0123456789abcdef-a1b2c3-0'
const asksPath = () => path.join(WALNUT_HOME, 'approvals', 'approvals.json')

beforeEach(async () => {
  _resetApprovalTimersForTesting()
  _setFenceDepsForTest({ activity: async () => ({ lastSeenAt: Date.now(), streaming: false }) })
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

const ask = (over: Record<string, unknown> = {}) => createApproval({ what: 'Deploy the site', detail: 'v1.2.3 to prod', requester: owner, askKey: OP_ID, untilBack: true, ...over })

describe('a copy of the asking write', () => {
  it('is answered with the same ask and a token of its own; both tokens read it, the person sees one', async () => {
    const first = await ask()
    const copy = await ask()
    expect(copy.again).toBe(true)
    expect(first.again).toBeUndefined()
    expect(copy.approval.id).toBe(first.approval.id)
    expect(copy.waitToken).not.toBe(first.waitToken)
    expect(await listApprovals({ status: 'pending' })).toHaveLength(1)
    await answerApproval(first.approval.id, { decision: 'approve', digest: first.approval.digest, device: web })
    // The copy's token reads the answer (the asker that lost the first answer holds only it).
    expect((await waitApproval(first.approval.id, copy.waitToken, 0)).approval.status).toBe('approved')
    expect((await waitApprovalByTokenHash(first.approval.id, waitTokenHashOf(copy.waitToken), 0)).approval.status).toBe('approved')
    await expect(waitApproval(first.approval.id, 'not-a-token', 0)).rejects.toMatchObject({ code: 'bad_token' })
  })

  it('after the person answered and the copy comes later, it still gets that answer, never a second ask', async () => {
    const first = await ask()
    await answerApproval(first.approval.id, { decision: 'approve', digest: first.approval.digest, device: web })
    const copy = await ask()
    expect(copy.again).toBe(true)
    expect(copy.approval).toMatchObject({ id: first.approval.id, status: 'approved' })
    expect(await listApprovals({ status: 'all' })).toHaveLength(1)
  })

  it('two copies at once make one ask', async () => {
    const made = await Promise.all([ask(), ask(), ask()])
    expect(new Set(made.map((m) => m.approval.id)).size).toBe(1)
    expect(made.filter((m) => !m.again)).toHaveLength(1)
    expect(await listApprovals({ status: 'all' })).toHaveLength(1)
  })

  it('a single-use ask comes back with its own envelope, and the copy\'s token spends it once', async () => {
    const detail = JSON.stringify({ version: 'walnut-git-operation-v1', repository: '/work/repo', operation: 'push', commitSha: 'ab'.repeat(20) })
    const strict = { what: 'Push commit abababa to origin main in repo', detail, singleUse: true, timeoutMs: 300_000 }
    const first = await ask(strict)
    const copy = await ask(strict)
    expect(copy.approval.id).toBe(first.approval.id)
    expect(copy.approval.detail).toBe(first.approval.detail)
    await answerApproval(first.approval.id, { decision: 'approve', digest: first.approval.digest, device: web })
    expect((await consumeApproval(first.approval.id, { token: copy.waitToken, digest: first.approval.digest, detail, requester: owner })).used).toBe(true)
    await expect(consumeApproval(first.approval.id, { token: first.waitToken, digest: first.approval.digest, detail, requester: owner })).rejects.toMatchObject({ code: 'approval_used' })
  })

  it('either token withdraws it', async () => {
    const first = await ask()
    const copy = await ask()
    await cancelApproval(first.approval.id, copy.waitToken, 'the script was stopped')
    expect((await getApproval(first.approval.id))?.status).toBe('canceled')
  })

  it.each([
    ['another request', { what: 'Deploy something else' }],
    ['another detail', { detail: 'v9 to prod' }],
    ['another session', { requester: { ...owner, sessionId: 'session-2' } }],
    ['another task', { requester: { ...owner, taskId: 'task-2' } }],
    ['another host', { requester: { ...owner, host: 'other-box' } }],
    ['an unverified asker', { requester: { ...owner, identity: 'unverified' } }],
    ['a test run', { testRun: 'probe' }],
    ['no op id', { askKey: undefined }],
    ['another op id', { askKey: `${OP_ID}1` }],
  ])('%s under the same op id is no copy: it is its own ask, and gets no token of the first', async (_name, over) => {
    const first = await ask()
    const other = await ask(over)
    expect(other.again).toBeUndefined()
    expect(other.approval.id).not.toBe(first.approval.id)
    await expect(waitApproval(first.approval.id, other.waitToken, 0)).rejects.toMatchObject({ code: 'bad_token' })
  })

  it.each([
    ['in no session', { host: 'build-box', identity: 'none' as const }],
    ['only naming a session', { ...owner, identity: 'unverified' as const }],
  ])('an asker %s is not one asker across copies (an op id is no secret): each copy asks anew, as before', async (_name, requester) => {
    const first = await ask({ requester })
    const copy = await ask({ requester })
    expect(copy.again).toBeUndefined()
    expect(copy.approval.id).not.toBe(first.approval.id)
  })

  it('keeps the newest tokens only, and an ask an older Walnut wrote (no key, one token) works as before', async () => {
    const first = await ask()
    const copies = []
    for (let i = 0; i < MORE_WAIT_TOKENS_MAX + 2; i++) copies.push(await ask())
    const rec = await getApproval(first.approval.id)
    expect(rec?.moreWaitTokenHashes).toHaveLength(MORE_WAIT_TOKENS_MAX)
    expect((await waitApproval(first.approval.id, copies.at(-1)!.waitToken, 0)).approval.id).toBe(first.approval.id)
    await expect(waitApproval(first.approval.id, copies[0]!.waitToken, 0)).rejects.toMatchObject({ code: 'bad_token' })
    // The first token always reads it.
    expect((await waitApproval(first.approval.id, first.waitToken, 0)).approval.id).toBe(first.approval.id)
    const old = await createApproval({ what: 'An older ask', requester: owner, untilBack: true })
    const file = JSON.parse(await fs.readFile(asksPath(), 'utf8')) as { approvals: Array<Record<string, unknown>> }
    expect(file.approvals.find((a) => a.id === old.approval.id)).not.toHaveProperty('askKeyHash')
    expect((await waitApproval(old.approval.id, old.waitToken, 0)).approval.status).toBe('pending')
  })

  it('no view shows the key or the copies\' token hashes', async () => {
    const first = await ask()
    await ask()
    const rec = (await getApproval(first.approval.id))!
    expect(rec.askKeyHash).toMatch(/^[0-9a-f]{64}$/)
    expect(rec.askKeyHash).not.toContain(OP_ID)
    for (const v of [viewOf(rec), ...(await listApprovals({ status: 'all' })), (await ask()).approval]) {
      expect(v).not.toHaveProperty('askKeyHash')
      expect(v).not.toHaveProperty('moreWaitTokenHashes')
      expect(v).not.toHaveProperty('waitTokenHash')
    }
  })
})
