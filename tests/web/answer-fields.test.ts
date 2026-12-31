/**
 * An option he presses goes with the words he typed for that decision, wherever it is answered
 * (web/src/components/org/answer-fields.tsx). In the browser: tests/e2e/browser/thread-keys-below.spec.ts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { optionOf } from '../../src/core/org/thread-repick.js'
import { picksChoice } from '../../src/core/org/thread-return.js'
import { pressOption, withOption, type AnswerFields, type WordsSend } from '../../web/src/components/org/answer-fields'
import { optionWithWords } from '../../web/src/components/org/option-words'

const taken = async () => true
/** A field that holds `text` and sends it by `send`, as a composer does. */
const field = (text: string, send: WordsSend, typedAt = 0) => ({ holds: () => !!text, press: () => { void send(text); return true }, typedAt: () => typedAt })

describe('an option and his words', () => {
  it('goes alone when no field holds words for the decision', () => {
    const answer = vi.fn(taken), words = vi.fn(taken)
    const at: AnswerFields = { fields: new Set(), option: null }
    at.fields.add(field('', withOption(at, words)))
    pressOption(at, answer)
    expect(answer).toHaveBeenCalledWith('')
    expect(words).not.toHaveBeenCalled()
  })

  it('goes once, with the words of the field he typed in last, and is spent by that send', () => {
    const answer = vi.fn(taken), words = vi.fn(taken)
    const at: AnswerFields = { fields: new Set(), option: null }
    const send = withOption(at, words)
    at.fields.add(field('older', send, 1)).add(field('only when dry', send, 2))
    pressOption(at, answer)
    expect(answer.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['only when dry'])
    expect(words).not.toHaveBeenCalled()
    void send('later words')
    expect(words).toHaveBeenCalledWith('later words', undefined, undefined)
  })

  it('sends nothing when the field cannot send (an upload that failed)', () => {
    const answer = vi.fn(taken)
    const at: AnswerFields = { fields: new Set([{ holds: () => true, press: () => false, typedAt: () => 0 }]), option: null }
    pressOption(at, answer)
    expect(answer).not.toHaveBeenCalled()
    expect(at.option).toBeNull()
  })

  it('decides by the option the send names, even when the words ask something; the text alone is a sentence of his', () => {
    const options = [{ label: 'After the rain' }, { label: 'No' }]
    const card = { options: options.map((o, i) => ({ id: `o${i + 1}`, ...o })) }
    for (const [pick, words] of [['After the rain', 'Why is Sunday not possible?'], ['No', 'can you explain it again?']] as const) {
      const text = optionWithWords(pick, words), labels = options.map((o) => o.label)
      expect([picksChoice(card, text), optionOf({ text }, labels, undefined), optionOf({ text, onQuestion: { askId: 'ask-rain', named: true, pick, by: 'press' } }, labels, undefined)]).toEqual([false, undefined, pick])
    }
    expect(picksChoice(card, 'No')).toBe(true)
    expect(picksChoice(card, 'Why is Sunday not possible?')).toBe(false)
  })
})

describe('every place an ask is answered', () => {
  const dir = join(__dirname, '../../web/src/components')
  const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'))
  it('takes his words with the option (or says it is no answer, or is one he made, off for good)', () => {
    const uses = files.flatMap((f) => [...readFileSync(join(dir, f), 'utf8').matchAll(/<AskOptions\b[\s\S]*?\/>\n/g)].map((m) => ({ f, tag: m[0] })))
    expect(uses.length).toBeGreaterThanOrEqual(4)
    expect(uses.filter(({ tag }) => !/\bwords\b/.test(tag) && !/\balone\b/.test(tag) && !/onPick=\{(pick|NO_PICK)\}/.test(tag)).map(({ f, tag }) => `${f}: ${tag.slice(0, 80)}`)).toEqual([])
  })
})
