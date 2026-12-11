/**
 * The words of a thread's replies are folded once per text (thread-answer-replaced.ts `norm`), not
 * again for every answer of every card on every draw.
 *
 * 2026-12-11, his data under live traffic: 2 minutes of the Org page spent 3.2 s folding the spaces
 * of the same replies again (the unread count of each popped card, its badge and its sent words
 * each ask whether an answer was corrected since).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { answerReplacedInRequests, setAnswerReplacedRead } from '../../../src/core/org/thread-answer-replaced'
import { corrected, get } from '../../helpers/said-replaced-shapes'

beforeAll(() => { setAnswerReplacedRead(() => true) })
afterAll(() => { setAnswerReplacedRead(() => false) })
afterEach(() => { vi.restoreAllMocks() })

describe('a corrected answer read again', () => {
  it('folds each reply\'s words once, however often the card asks', () => {
    const t = get(corrected())
    const first = t.messages[0]!
    const second = t.messages[1]!
    const answers = () => [answerReplacedInRequests(t, first), answerReplacedInRequests(t, second)]
    const want = answers()
    expect(want, 'the first answer was corrected, the correction is current').toEqual([true, false])
    const replace = RegExp.prototype[Symbol.replace]
    let folds = 0
    vi.spyOn(RegExp.prototype, Symbol.replace).mockImplementation(function (this: RegExp, ...a: [string, string]) {
      if (this.source === '\\s+') folds++
      return replace.apply(this, a)
    })
    for (let i = 0; i < 50; i++) expect(answers()).toEqual(want)
    expect(folds, 'words folded again for 50 more reads of the same thread').toBe(0)
  })
})
