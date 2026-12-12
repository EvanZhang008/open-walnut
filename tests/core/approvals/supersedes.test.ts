/**
 * An ask asked again in place of an earlier one (src/core/approvals/supersedes.ts): the earlier
 * ask is withdrawn only on a claim that holds. The class this guards: "a box that carries an ask's
 * state, or a host that names one, withdraws an ask of the leader's it never held".
 *
 *   - the good claim: the same asker, the same step, a proof made from the earlier ask's own token;
 *   - each forged one withdraws nothing: a wrong proof, the token's stored hash itself, another
 *     task, another session of a host's word, another step, another kind of ask, an ask that is not
 *     the one named, an ask already answered;
 *   - the claim's shape: only an id of the leader's shape with a 64 hex proof is a claim.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { notSupersededWhy, supersedesOf, type SupersedingAsk } from '../../../src/core/approvals/supersedes.js'
import { sha256Hex, supersedesProofOf, supersedesProofOfHash } from '../../../src/core/approvals/cli-token.js'
import type { ApprovalRecord } from '../../../src/core/approvals/types.js'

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
    expect(notSupersededWhy(earlier(), claim(), again())).toBeNull()
    // A plain ask too, by its own detail.
    expect(notSupersededWhy(earlier({ singleUse: undefined, detail: 'make publish' }), claim(), again({ singleUse: undefined, detail: 'make publish' }))).toBeNull()
    // Another session of the task, as this leader's own records place it: the task speaks, and the proof says it held the token.
    expect(notSupersededWhy(earlier(), claim(), again({ requester: { ...asker, sessionId: 'sess-next' } }))).toBeNull()
    // A token a copy of the asking write got (ask-again.ts) proves it as the first one does.
    const copy = 'the-copy-token'
    expect(notSupersededWhy(earlier({ moreWaitTokenHashes: [sha256Hex(copy)] }), claim(supersedesProofOf(copy)), again())).toBeNull()
  })

  const forged: Array<[string, Parameters<typeof notSupersededWhy>, string]> = [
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
    ['an ask already approved', [earlier({ status: 'approved' }), claim(), again()], 'ended'],
    ['an ask already withdrawn', [earlier({ status: 'canceled' }), claim(), again()], 'ended'],
    ['no such ask', [undefined, claim(), again()], 'unknown'],
    ['an ask that is not the one named', [earlier({ id: 'apr-CCCCCCCCCCCC' }), claim(), again()], 'unknown'],
    ['the ask itself', [earlier(), claim(), again({ id: X_ID })], 'unknown'],
    ['an ask another box keeps', [earlier({ owner: 'companion' }), claim(), again()], 'unknown'],
  ]
  it.each(forged)('%s: nothing is withdrawn', (_name, input, why) => {
    expect(notSupersededWhy(...input)).toBe(why)
  })

  it('a session its host alone named asks again for its own earlier ask: that very session on that host only', () => {
    const named = { ...asker, sessionId: 'sess-new', hostWord: true as const }
    const own = earlier({ requester: { ...asker, sessionId: 'sess-new' }, detail: envelope('git push origin main', 'a'.repeat(64)).replace('sess-build', 'sess-new') })
    expect(notSupersededWhy(own, claim(), again({ requester: named, detail: envelope('git push origin main', 'b'.repeat(64)).replace('sess-build', 'sess-new') }))).toBeNull()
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
