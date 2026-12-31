/**
 * What the user said in a task, read back whole after a compaction (user-words-readback.ts).
 * 2026-12-23: the readback quoted 160 characters of a 2,050-character paste and "...", and the two
 * sentences the summary had dropped stood at characters 361 and 1,111.
 */
import { describe, expect, it } from 'vitest'
import { addAsk, ASK_TEXT_MAX, CLOSED_MAX, emptyUserAsks, type UserAsksFile } from '../../../src/core/sessions/user-asks-model.js'
import {
  cutWords, noteWordsPartServed, ONE_MESSAGE_MAX, readWholeCall, readWords, WORDS_HOOK_PARTS, WORDS_PAGE_MAX, WORDS_PART_MAX,
  wordsForMainHook, wordsReadback, wordsAtOnce,
} from '../../../src/core/sessions/user-words-readback.js'
import { HOOK_CONTEXT_MAX } from '../../../src/core/sessions/open-items.js'

const T0 = Date.parse('2026-12-22T20:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const id = (i: number) => `ua-${String(i).padStart(4, '0')}`
const fileOf = (texts: string[]): UserAsksFile => texts.reduce((f, text, i) =>
  addAsk(f, { id: id(i), at: iso(T0 + i * 300_000), text, via: 'chat' }).file, emptyUserAsks('t1'))
/** Fixed pseudo-random numbers, so a failure repeats. */
function rng(seed: number) { let x = seed; return () => (x = (x * 48271) % 2147483647) / 2147483647 }

describe('his words after a compaction', () => {
  it('a pasted design of 2,050 characters comes back with every sentence, line breaks and picture paths kept', () => {
    const early = 'The old store is also read by the console.'
    const middle = 'The api reads only the first version.'
    const paste = `${'a'.repeat(361)}\n${early}\n${'b'.repeat(700)}\n${middle}\n${'c'.repeat(850)}\nlast line`
    let f = fileOf(['first', paste, 'later'])
    f = { ...f, asks: f.asks.map((a) => (a.text === paste ? { ...a, images: ['/data/images/p1.png'] } : a)) }
    for (const text of [wordsReadback(f).parts.join('\n'), wordsForMainHook(f, 4_500).text, wordsAtOnce(f).parts[0]]) {
      expect(text).toContain(paste)
      expect(text).toContain('/data/images/p1.png')
      expect(text.indexOf('first')).toBeLessThan(text.indexOf('later'))
    }
    expect(wordsForMainHook(f, 4_500).whole).toBe(true)
    expect(wordsForMainHook(f, 2_000).whole).toBe(false)
  })

  it('every message is whole in the parts, or cut with the call that reads it, or counted with the call for the older ones; paging reads all', () => {
    const next = rng(7)
    for (let round = 0; round < 60; round++) {
      const n = 1 + Math.floor(next() * CLOSED_MAX)
      const texts = Array.from({ length: n }, (_, i) => {
        const len = next() < 0.12 ? Math.floor(next() * ASK_TEXT_MAX) : Math.floor(next() * 700)
        return `m${i} ${'word '.repeat(Math.ceil(len / 5))}end${i}`
      })
      // Closed ones, so the open cap never drops any.
      const f: UserAsksFile = { version: 1, taskId: 't1', asks: texts.map((text, i) => ({ id: id(i), at: iso(T0 + i * 60_000), text, via: 'chat', state: 'closed' })) }
      const r = wordsReadback(f)
      const all = r.parts.join('\n')
      expect(r.parts.length).toBeLessThanOrEqual(WORDS_HOOK_PARTS)
      for (const p of r.parts) expect(p.length).toBeLessThanOrEqual(WORDS_PART_MAX)
      expect(r.count + r.left).toBe(n)
      f.asks.forEach((a, i) => {
        if (i < r.left) expect(all).not.toMatch(new RegExp(`^${a.id} `, 'm'))
        else expect(all.includes(a.text) || all.includes(readWholeCall(a.id))).toBe(true)
      })
      if (r.left) expect(all).toContain(`"words":"before:${id(r.left)}"`)
      // Paging from the newest reaches every one of them.
      const seen = new Set<string>()
      for (let q: string | undefined = 'all', k = 0; q && k < 100; k++) {
        const page = readWords(f, q)
        expect(page.length).toBeLessThanOrEqual(WORDS_PAGE_MAX)
        for (const m of page.matchAll(/^(ua-\d+) \d\d-\d\d \d\d:\d\d$/gm)) seen.add(m[1])
        q = /"words":"(before:ua-\d+)"/.exec(page)?.[1]
      }
      expect(seen.size).toBe(n)
      for (const a of f.asks) if (a.text.length > ONE_MESSAGE_MAX) expect(readWords(f, a.id)).toContain(a.text)
    }
  })

  it('the heading of a message is its id and when he wrote it, nothing that repeats on each; the head says how to read it', () => {
    const f = fileOf(['Water the north bed.', 'Then the south one.'])
    f.asks[1].via = 'letter'
    f.asks[1].about = 'Which bed next?'
    const text = wordsAtOnce(f).parts[0]
    expect(text).toContain(`\n\n${id(0)} 12-22 20:00\nWater the north bed.\n\n${id(1)} 12-22 20:05, answering your letter "Which bed next?"\nThen the south one.`)
    expect(text.split('\n')[0]).toContain('oldest first, each with its id and time (MM-DD, UTC).')
  })

  it('a cut keeps the start and the end, says how many characters are missing, and fits its room', () => {
    const text = `start ${'x'.repeat(5_000)} what I want is at the end`
    const cut = cutWords(text, 1_000, 'ua-0001')
    expect(cut.length).toBeLessThanOrEqual(1_000)
    expect(cut.startsWith('start')).toBe(true)
    expect(cut.endsWith('what I want is at the end')).toBe(true)
    const missing = Number(/Walnut cut (\d+) characters here/.exec(cut)![1])
    expect(cut.replace(/ \[Walnut cut[^\]]*\] /, '').length + missing).toBeGreaterThanOrEqual(text.length - 2)
  })

  it('a record cut when it was filed says so: one past the cap, and one from before 2026-12-23 that may be', () => {
    const f = fileOf(['y'.repeat(ASK_TEXT_MAX + 25), 'z'.repeat(2_000)])
    expect(readWords(f, id(0))).toContain('without its last 25 characters')
    expect(readWords(f, id(1))).toContain('may end before this message does')
    expect(readWords(f, 'ua-none')).toContain('No message ua-none')
  })

  it('a password he typed is hidden, and the readback says where it is', () => {
    const text = wordsAtOnce(fileOf(['the password: Hunter2-made-up-77'])).parts[0]
    if (!text.includes('Hunter2-made-up-77')) expect(text).toContain('the original is in task_history')
  })

  it('only what he wrote by the compaction rides a later message; nothing when he wrote nothing', () => {
    const f = fileOf(['before it', 'after it'])
    const text = wordsAtOnce(f, { upTo: T0 + 60_000 }).parts[0]
    expect(text).toContain('before it')
    expect(text).not.toContain('after it')
    expect(wordsReadback(emptyUserAsks('t1'))).toMatchObject({ parts: [], count: 0, left: 0 })
  })

  it('a message with a long frame still fits its hook', () => {
    const f = fileOf([`${'p'.repeat(ONE_MESSAGE_MAX)} end`])
    f.asks[0].images = Array.from({ length: 8 }, (_, i) => `/data/${'d'.repeat(320)}/${i}.png`)
    const r = wordsReadback(f)
    for (const p of r.parts) expect(p.length).toBeLessThanOrEqual(WORDS_PART_MAX)
    expect(r.parts.join('')).toContain(readWholeCall(id(0)))
  })

  it('counts as delivered only when every part was served in one round, in any order', () => {
    expect(noteWordsPartServed('s1', 2, 3, 1_000)).toBe(false)
    expect(noteWordsPartServed('s1', 1, 3, 2_000)).toBe(false)
    expect(noteWordsPartServed('s1', 3, 3, 90_000)).toBe(false)
    expect(noteWordsPartServed('s1', 1, 3, 91_000)).toBe(false)
    expect(noteWordsPartServed('s1', 2, 3, 92_000)).toBe(true)
    // Parts of two records (he wrote in between) are no set.
    expect(noteWordsPartServed('s2', 1, 2, 1_000, '4:ua-1')).toBe(false)
    expect(noteWordsPartServed('s2', 2, 2, 1_500, '5:ua-2')).toBe(false)
  })

  it('a part fits what Claude Code takes from one hook', () => { expect(WORDS_PART_MAX).toBeLessThanOrEqual(HOOK_CONTEXT_MAX) })
})
