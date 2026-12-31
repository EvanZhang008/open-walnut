/**
 * A task left its decision to another, which asks him another question by now. 2026-12-24, a review: he
 * answered that other question, and the waiting task was told "answered there, do not ask again", so its
 * own decision was gone for good.
 *
 * The guard: while the owner asks something else, only an answer recorded to the pointed decision
 * (RECORDS) answers the task that named it, and with none its own ask is before him. Words of his in that
 * chat are none (he may have asked back), and neither is any evidence added later, until it is put in
 * RECORDS: the evidence is every function of FoldContext, by a proxy, so a new one is asked here too.
 */
import { describe, it, expect } from 'vitest'
import { exactWords, foldSameAsk, type FoldContext, type RelativeAsk, type SameAskFold } from '../../src/core/same-ask.js'
import type { UserStatus } from '../../src/core/user-status.js'

const MINE = 'The seedlings cannot be watered before you renew the permit.'
const FIRST = 'Renew the water permit for the north plot and the south plot, please.'
const OTHER = 'Shall the old shed roof be tarred before the frost?'
const AT = '2026-12-24T09:00:00.000Z'
const LATER = '2026-12-24T12:00:00.000Z'

const derived: UserStatus = { state: 'needs', source: 'session', ask: MINE }
const report = (names: string) => ({ at: AT, decision_owner: { taskId: 'keeper', askKey: exactWords(names) } })
const fold = (over: Record<string, unknown>): UserStatus => ({
  state: 'waiting', kind: 'task',
  sameAsk: { id: 'keeper', title: 'Keeper', ask: OTHER, key: exactWords(MINE), stamp: `report:${AT}`, at: AT, team: true, ...over } as SameAskFold,
})
/** Every function the fold may ask says yes, now or later; `not`: the ones that say the question still stands, or that an answer was taken back. */
const yes = (over: Partial<FoldContext>): FoldContext => new Proxy(over as FoldContext, {
  get: (o, k: string) => {
    if (k in o) return o[k as keyof FoldContext]
    if (['stillAsks', 'withdrawnAt', 'declared'].includes(k)) return () => null
    if (['decisionOwner', 'ownerAsksOther', 'toldAnswered', 'cardPointer', 'foldsDecision', 'relatives', 'selfCreatedAt', 'nowIso'].includes(k)) return undefined
    return () => LATER
  },
})

/** The evidence that names the pointed ask itself: an answer recorded to it, his reply on the thread that carries it. */
const RECORDS = ['answeredAt', 'repliedThere']
const wordsOnly = Object.fromEntries(RECORDS.map((k) => [k, () => null])) as Partial<FoldContext>

describe('another question of the owner never answers the task behind it', () => {
  it('the evidence itself works: a fold under the decision the pointer names reads answered', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(FIRST), prev: fold({ ask: FIRST }) })).sameAsk).toMatchObject({ answered: true })
  })

  it('while the owner asks something else, every evidence but a record leaves the task its own ask', () => {
    expect(foldSameAsk('follower', derived, [], yes({ ...wordsOnly, ownerAsksOther: true, report: report(FIRST), prev: fold({ ask: FIRST }) } as Partial<FoldContext>))).toBe(derived)
  })

  it('a record of an answer to the pointed ask counts all the same, each one', () => {
    for (const k of RECORDS) {
      const s = foldSameAsk('follower', derived, [], { ...wordsOnly, ownerAsksOther: true, [k]: () => LATER, report: report(FIRST), prev: fold({ ask: FIRST }) } as FoldContext)
      expect(s.sameAsk, k).toMatchObject({ ask: FIRST, answered: true })
    }
  })

  it('once the task was told his answer there, that stands with no fold left, whatever the owner asks since, but for the pointed decision asked again', () => {
    const keeper = { id: 'keeper', title: 'Keeper' }
    const told = { report: report(FIRST), prev: null, toldAnswered: { ...keeper, ask: MINE, answered: true as const } }
    for (const ownerAsksOther of [false, true]) expect(foldSameAsk('follower', derived, [], { ...told, ownerAsksOther }).sameAsk).toMatchObject({ id: 'keeper', answered: true })
    expect(foldSameAsk('follower', derived, [], { ...told, decisionOwner: { ...keeper, ask: FIRST } }).sameAsk?.answered).toBeUndefined()
  })

  it('a wait an older Walnut stored on such a question (`unread`) is dropped, with every evidence there is', () => {
    expect(foldSameAsk('follower', derived, [], yes({ report: report(FIRST), prev: fold({ unread: true }) }))).toBe(derived)
  })

  it('a teammate that shows its own other question as answered is no answer either', () => {
    const relatives: RelativeAsk[] = [{ id: 'keeper', title: 'Keeper', ask: OTHER, answered: true, decision: { id: 'ask-0000beef', key: 'k' } } as RelativeAsk]
    const named = { ...report(FIRST), same_as: 'keeper' }
    for (const prev of [null, fold({ unread: true })]) expect(foldSameAsk('follower', derived, [], { report: named, prev, relatives } as FoldContext), JSON.stringify(prev)).toBe(derived)
  })
})
