/**
 * An ask asked again in place of an earlier one (src/core/approvals/supersedes.ts): the earlier
 * ask is withdrawn only on a claim that holds. The class this guards: "a box that carries an ask's
 * state, or a host that names one, withdraws an ask of the leader's it never held".
 *
 *   - the good claim: the same asker, the same step, a proof made from the earlier ask's own token;
 *   - each forged one changes nothing: a wrong proof, the token's stored hash itself, another
 *     task, another session of a host's word, another step, another kind of ask, an ask that is not
 *     the one named. The claim is judged before the state of either ask is read, so an ask he
 *     already answered is no cover for a forged one;
 *   - which of the two asks stays (settleOf), every state of both: the earlier ask is withdrawn
 *     only for a new ask its command waits on (or one he denied), the new ask only when the command
 *     is known to wait on the earlier one (or he denied that one), and an answer is never undone;
 *   - the claim's shape: only an id of the leader's shape with a 64 hex proof is a claim.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { claimProblem, settleOf, supersedesOf, type AskedAgain, type SupersedingAsk } from '../../../src/core/approvals/supersedes.js'
import { sha256Hex, supersedesProofOf, supersedesProofOfHash } from '../../../src/core/approvals/cli-token.js'
import { askKeyHashOf } from '../../../src/core/approvals/ask-again.js'
import type { ApprovalRecord, ApprovalView } from '../../../src/core/approvals/types.js'

const TOKEN = 'wait-token-of-the-earlier-ask'
const X_ID = 'apr-AAAAAAAAAAAA'
const Y_ID = 'apr-C1BBBBBBBBBBBBBBBB'
const asker = { host: 'build-box', taskId: 'task-marina', sessionId: 'sess-build', identity: 'verified' as const }
const envelope = (context: string, nonce: string) => JSON.stringify({ version: 'walnut-single-use-v1', sessionId: asker.sessionId, taskId: asker.taskId, host: asker.host, nonce, context })

const earlier = (over: Partial<ApprovalRecord> = {}): ApprovalRecord => ({
  id: X_ID, what: 'Push the marina release', detail: envelope('git push origin main', 'a'.repeat(64)), digest: 'd', mode: 'tap', requester: asker,
  singleUse: true, untilBack: true, createdAt: new Date(1_000_000).toISOString(), expiresAt: new Date(9_000_000_000).toISOString(),
  status: 'pending', waitTokenHash: sha256Hex(TOKEN), ...over,
})
/** The new ask: its own envelope (another nonce) around the same context. */
const again = (over: Partial<SupersedingAsk> = {}): SupersedingAsk => ({
  id: Y_ID, what: 'Push the marina release', detail: envelope('git push origin main', 'b'.repeat(64)), singleUse: true, requester: asker, ...over,
})
const claim = (proof = supersedesProofOf(TOKEN)) => ({ id: X_ID, proof })

describe('the proof', () => {
  it('is made from the token through the hash the store keeps, and is neither of them', () => {
    expect(supersedesProofOf(TOKEN)).toBe(supersedesProofOfHash(sha256Hex(TOKEN)))
    expect(supersedesProofOf(TOKEN)).toMatch(/^[0-9a-f]{64}$/)
    expect(supersedesProofOf(TOKEN)).not.toBe(sha256Hex(TOKEN))
    expect(supersedesProofOf(TOKEN)).not.toBe(supersedesProofOf(`${TOKEN}x`))
  })
})

describe('only a claim that holds withdraws the earlier ask', () => {
  it('the same asker, the same step and a proof from the earlier ask\'s own token: withdrawn', () => {
    expect(claimProblem(earlier(), claim(), again())).toBeNull()
    // A plain ask too, by its own detail.
    expect(claimProblem(earlier({ singleUse: undefined, detail: 'make publish' }), claim(), again({ singleUse: undefined, detail: 'make publish' }))).toBeNull()
    // Another session of the task, as this leader's own records place it: the task speaks, and the proof says it held the token.
    expect(claimProblem(earlier(), claim(), again({ requester: { ...asker, sessionId: 'sess-next' } }))).toBeNull()
    // A token a copy of the asking write got (ask-again.ts) proves it as the first one does.
    const copy = 'the-copy-token'
    expect(claimProblem(earlier({ moreWaitTokenHashes: [sha256Hex(copy)] }), claim(supersedesProofOf(copy)), again())).toBeNull()
  })

  const forged: Array<[string, Parameters<typeof claimProblem>, string]> = [
    ['a proof made from another token', [earlier(), claim(supersedesProofOf('another-token')), again()], 'wrong_proof'],
    ['the stored hash itself in place of the proof', [earlier(), claim(sha256Hex(TOKEN)), again()], 'wrong_proof'],
    ['random bytes', [earlier(), claim(crypto.randomBytes(32).toString('hex')), again()], 'wrong_proof'],
    ['a proof that is no hash', [earlier(), claim('zz'), again()], 'wrong_proof'],
    ['another task, with the right proof', [earlier(), claim(), again({ requester: { ...asker, taskId: 'task-acme' } })], 'another_asker'],
    ['no task at all', [earlier(), claim(), again({ requester: { host: 'build-box', identity: 'none' } })], 'another_asker'],
    ['another session of the task that only its host named', [earlier(), claim(), again({ requester: { ...asker, sessionId: 'sess-new', hostWord: true } })], 'another_asker'],
    ['the same session named by another host', [earlier(), claim(), again({ requester: { ...asker, host: 'plain-box', hostWord: true } })], 'another_asker'],
    ['another request line', [earlier(), claim(), again({ what: 'Rotate the marina key' })], 'another_step'],
    ['another context', [earlier(), claim(), again({ detail: envelope('git push --force origin main', 'b'.repeat(64)) })], 'another_step'],
    ['a plain ask for a single-use one', [earlier(), claim(), again({ singleUse: undefined, detail: 'git push origin main' })], 'another_step'],
    ['a test run\'s ask for the person\'s', [earlier(), claim(), again({ testRun: 'a-test-run' })], 'another_step'],
    // The state of the earlier ask hides no forged claim: the claim is judged first.
    ['a wrong proof for an ask he already denied', [earlier({ status: 'denied' }), claim(supersedesProofOf('another-token')), again()], 'wrong_proof'],
    ['another task for an ask he already approved', [earlier({ status: 'approved' }), claim(), again({ requester: { ...asker, taskId: 'task-acme' } })], 'another_asker'],
    ['no such ask', [undefined, claim(), again()], 'unknown'],
    ['an ask that is not the one named', [earlier({ id: 'apr-CCCCCCCCCCCC' }), claim(), again()], 'unknown'],
    ['the ask itself', [earlier(), claim(), again({ id: X_ID })], 'unknown'],
    ['an ask another box keeps', [earlier({ owner: 'companion' }), claim(), again()], 'unknown'],
  ]
  it.each(forged)('%s: nothing is withdrawn', (_name, input, why) => {
    expect(claimProblem(...input)).toBe(why)
    // And nothing is done about either ask, whatever the leader saw of its own.
    const [x, c, by] = input
    expect(settleOf(x, { id: by.id, view: { ...by, status: 'pending', askerWaitedAt: 'now' } as unknown as ApprovalView, supersedes: c }, { waited: true })).toEqual({ do: 'nothing', why })
  })

  it('an ask in any state still proves its claim: the state decides only what is done about it', () => {
    for (const status of ['approved', 'denied', 'canceled', 'expired'] as const) expect(claimProblem(earlier({ status }), claim(), again()), status).toBeNull()
  })

  it('a request that names an earlier ask is judged by its own context, with no envelope around it yet', () => {
    const { detail: _envelope, ...asked } = again()
    expect(claimProblem(earlier(), claim(), { ...asked, id: '' }, 'git push origin main')).toBeNull()
    expect(claimProblem(earlier(), claim(), { ...asked, id: '' }, 'git push --force origin main')).toBe('another_step')
  })

  it('a session its host alone named asks again for its own earlier ask: that very session on that host only', () => {
    const named = { ...asker, sessionId: 'sess-new', hostWord: true as const }
    const own = earlier({ requester: { ...asker, sessionId: 'sess-new' }, detail: envelope('git push origin main', 'a'.repeat(64)).replace('sess-build', 'sess-new') })
    expect(claimProblem(own, claim(), again({ requester: named, detail: envelope('git push origin main', 'b'.repeat(64)).replace('sess-build', 'sess-new') }))).toBeNull()
  })
})

describe('which of the two asks stays: the one its command waits on', () => {
  const KEY = askKeyHashOf('oc-the-asking-write_0001')
  /** The companion's ask as the leader's mirror holds it. */
  const y = (over: Partial<ApprovalView> = {}, more: Partial<AskedAgain> = {}): AskedAgain => ({
    id: Y_ID, supersedes: claim(), ...more,
    view: { ...again(), digest: 'd', mode: 'tap', createdAt: 'c', expiresAt: 'e', status: 'pending', owner: 'companion', ...over } as ApprovalView,
  })
  const waited = { askerWaitedAt: '2026-12-12T00:00:00.000Z' }
  const nothing = (why: string) => ({ do: 'nothing', why })
  const KEPT = { do: 'withdraw_again', how: 'kept' }
  const table: Array<[string, ApprovalRecord, AskedAgain, { waited?: boolean }, unknown]> = [
    // The earlier ask still waits.
    ['the new ask is waited on by its command: the earlier ask goes, bound to it', earlier(), y(waited), {}, { do: 'withdraw_earlier' }],
    ['the same once the new ask was answered and spent', earlier(), y({ ...waited, status: 'approved', consumedAt: 'x' }), {}, { do: 'withdraw_earlier' }],
    ['the same for a new ask its command took and then withdrew', earlier(), y({ ...waited, status: 'canceled' }), {}, { do: 'withdraw_earlier' }],
    ['nobody waits on the new ask, and nothing says where the command waits: both stay', earlier(), y(), {}, nothing('not_taken')],
    ['its own asker withdrew the new ask without ever waiting on it: the earlier ask stays', earlier(), y({ status: 'canceled' }), {}, nothing('ended')],
    ['the same with a wait on the earlier ask seen: nothing is left to withdraw', earlier(), y({ status: 'canceled' }), { waited: true }, nothing('ended')],
    ['the new ask expired unwaited: the earlier ask stays', earlier(), y({ status: 'expired' }), {}, nothing('ended')],
    ['he approved a new ask nobody waits on: the earlier ask stays for its command', earlier(), y({ status: 'approved' }), { waited: true }, nothing('ended')],
    ['he denied a new ask nobody waits on: the earlier ask goes, as denied', earlier(), y({ status: 'denied' }), {}, { do: 'withdraw_earlier', denied: true }],
    ['a wait on the earlier ask reached the leader: the new ask nobody waits on goes', earlier(), y(), { waited: true }, KEPT],
    ['the leader told the asking write the earlier ask is kept here: the new ask of that write goes', earlier({ hereKeyHashes: [KEY] }), y({}, { askKeyHash: KEY }), {}, KEPT],
    ['a new ask of another write is not known by that', earlier({ hereKeyHashes: [KEY] }), y({}, { askKeyHash: askKeyHashOf('oc-another-write_0001') }), {}, nothing('not_taken')],
    ['a new ask the companion lost is not withdrawn again', earlier(), y({}, { lost: { at: 'x' } }), { waited: true }, nothing('ended')],
    // He denied the earlier ask.
    ['he denied the earlier ask: an open new ask goes, as denied', earlier({ status: 'denied' }), y(), {}, { do: 'withdraw_again', how: 'denied' }],
    ['the same when its command waits on the new ask', earlier({ status: 'denied' }), y(waited), {}, { do: 'withdraw_again', how: 'denied' }],
    ['he denied the earlier ask and already answered the new one: no answer is undone', earlier({ status: 'denied' }), y({ ...waited, status: 'approved' }), {}, nothing('ended')],
    // He approved the earlier ask.
    ['he approved the earlier ask and the command waits on the new one: it stays, and the earlier ask names it', earlier({ status: 'approved' }), y(waited), {}, { do: 'name_again' }],
    ['named once', earlier({ status: 'approved', askedAgainAs: Y_ID }), y(waited), {}, nothing('ended')],
    ['he approved the earlier ask, nobody waits on the new one yet: nothing is done in his place', earlier({ status: 'approved' }), y(), {}, nothing('not_taken')],
    ['the command read his yes to the earlier ask: the new ask nobody waits on goes', earlier({ status: 'approved', consumedAt: 'x' }), y(), {}, KEPT],
    ['the command waits on the approved earlier ask: the same', earlier({ status: 'approved' }), y(), { waited: true }, KEPT],
    // The earlier ask ended another way.
    ['the earlier ask is already withdrawn for the new one: nothing more', earlier({ status: 'canceled', supersededBy: Y_ID }), y(waited), {}, nothing('ended')],
    ['its own asker withdrew the earlier ask: a new ask nobody waits on goes too', earlier({ status: 'canceled' }), y(), {}, KEPT],
    ['its own asker withdrew the earlier ask, and the command waits on the new one: it stays', earlier({ status: 'canceled' }), y(waited), {}, nothing('ended')],
    ['the earlier ask expired: the new ask stays', earlier({ status: 'expired' }), y(), {}, nothing('ended')],
  ]
  it.each(table)('%s', (_name, x, asked, seen, want) => {
    expect(settleOf(x, asked, seen)).toEqual(want)
  })

  it('no claim, no ask: nothing', () => {
    expect(settleOf(earlier(), { ...y(waited), supersedes: undefined })).toEqual(nothing('unknown'))
    expect(settleOf(undefined, y(waited))).toEqual(nothing('unknown'))
  })
})

describe('the claim as an asker sends it', () => {
  it('none sent is none; a whole one is read; anything else is refused', () => {
    expect(supersedesOf(undefined, undefined)).toBeUndefined()
    expect(supersedesOf(X_ID, supersedesProofOf(TOKEN))).toEqual({ id: X_ID, proof: supersedesProofOf(TOKEN) })
    for (const [id, proof] of [
      [X_ID, undefined], [undefined, supersedesProofOf(TOKEN)], [X_ID, 'abc'], ['not-an-id', supersedesProofOf(TOKEN)],
      // An ask the companion keeps is answered by its owner whoever leads: never asked again this way.
      [Y_ID, supersedesProofOf(TOKEN)], [42, supersedesProofOf(TOKEN)], [X_ID, supersedesProofOf(TOKEN).toUpperCase()],
    ] as const) expect(supersedesOf(id, proof), JSON.stringify([id, proof])).toBe('bad')
  })
})
