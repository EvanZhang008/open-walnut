/**
 * Whether an answer was corrected since is asked by every card, badge and unread count on every draw. It is read off the
 * replies' records (their time, `replaces`), so no reply's words are folded or compared for it (thread-answer-replaced.ts):
 * a long thread under live traffic pays nothing for its length.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { answerReplacedInRequests, setAnswerReplacedRead } from '../../../src/core/org/thread-answer-replaced'
import { corrected, get } from '../../helpers/said-replaced-shapes'

beforeAll(() => { setAnswerReplacedRead(() => true) })
afterAll(() => { setAnswerReplacedRead(() => false) })
afterEach(() => { vi.restoreAllMocks() })

describe('a corrected answer', () => {
  it('is told by its records: no words are folded, from the first read on', () => {
    const t = get(corrected())
    const replace = RegExp.prototype[Symbol.replace]
    let folds = 0
    vi.spyOn(RegExp.prototype, Symbol.replace).mockImplementation(function (this: RegExp, ...a: [string, string]) {
      if (this.source === '\\s+') folds++
      return replace.apply(this, a)
    })
    const answers = [answerReplacedInRequests(t, t.messages[0]!), answerReplacedInRequests(t, t.messages[1]!)]
    expect(answers, 'the first answer was corrected, the correction is current').toEqual([true, false])
    expect(folds).toBe(0)
  })
})
