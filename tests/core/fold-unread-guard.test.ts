/**
 * A task left its decision to another, which asks him another question by now that nobody read yet
 * (SameAskFold.unread, src/core/sessions/owner-reask.ts). 2026-12-24, a review: he answered that other
 * question before the pass read it, and the waiting task was told "answered there, do not ask again", so
 * its own decision was gone for good.
 *
 * The guard: whatever evidence the fold can read says yes, and an unread fold still never reads
 * answered. The evidence is every function of FoldContext, by a proxy, so one added later is asked here
 * too, with no row to add. The ways he ends such a question on a real server: the ENDS table of
 * tests/e2e/ask-owner-asks-again.test.ts.
 */
import { describe, it, expect } from 'vitest'
import { askKey, foldSameAsk, foldWords, type FoldContext, type RelativeAsk, type SameAskFold } from '../../src/core/same-ask.js'
import type { UserStatus } from '../../src/core/user-status.js'

const MINE = 'The seedlings cannot be watered before you renew the permit.'
const FIRST = 'Renew the water permit for the north plot and the south plot, please.'
const OTHER = 'Shall the old shed roof be tarred before the frost?'
const AT = '2026-12-24T09:00:00.000Z'
const LATER = '2026-12-24T12:00:00.000Z'

const derived: UserStatus = { state: 'needs', source: 'session', ask: MINE }
const report = (names: string) => ({ at: AT, decision_owner: { taskId: 'keeper', askKey: askKey(names) } })
const fold = (over: Partial<SameAskFold>): UserStatus => ({
  state: 'waiting', kind: 'task',
  sameAsk: { id: 'keeper', title: 'Keeper', ask: OTHER, key: askKey(MINE), stamp: `report:${AT}`, at: AT, team: true, ...over },
})
/** Every function the fold may ask says yes, now or later; `not`: the ones that say the question still stands, or that an answer was taken back. */
const yes = (over: Partial<FoldContext>): FoldContext => new Proxy(over as FoldContext, {
  get: (o, k: string) => {
    if (k in o) return o[k as keyof FoldContext]
    if (['stillAsks', 'withdrawnAt', 'declared'].includes(k)) return () => null
    if (['decisionOwner', 'ownerNow', 'cardPointer', 'foldsDecision', 'relatives', 'selfCreatedAt', 'nowIso'].includes(k)) return undefined
    return () => LATER
  },
})
const owner = (over: Partial<RelativeAsk>): RelativeAsk => ({ id: 'keeper', title: 'Keeper', ask: OTHER, ...over })

describe('a question nobody read yet never answers the task behind it', () => {
  it('the evidence itself works: a fold under the decision the pointer names reads answered', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(FIRST), prev: fold({ ask: FIRST }) })).sameAsk).toMatchObject({ answered: true })
  })

  it('with every evidence there is, an unread one leaves the task\'s own ask before him', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(FIRST), prev: fold({ unread: true }) }))).toBe(derived)
  })

  it('an ask followed unread that was answered already is no place to wait on', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(FIRST), prev: null, ownerNow: owner({ unread: 'follower', answered: true }) }))).toBe(derived)
  })

  it('once the pointer names it, it was read as the same decision: then the evidence counts', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(OTHER), prev: fold({ unread: true }) })).sameAsk).toMatchObject({ answered: true })
  })

  it('a wait on an unread ask is not said to be the same decision, and its time starts with that ask', () => {
    const s = foldSameAsk('follower', derived, [], { report: report(FIRST), prev: fold({ ask: FIRST }), ownerNow: owner({ unread: 'follower' }), nowIso: LATER })
    expect(s.sameAsk).toMatchObject({ ask: OTHER, unread: true, at: LATER })
    expect(foldWords(s.sameAsk!)).not.toContain('the same decision')
    expect(s.waitingOn).toContain('Keeper')
  })
})
