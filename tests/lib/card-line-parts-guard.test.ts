/**
 * Every wrong part a card line is read without has a kind from ONE table (src/lib/card-line-parts.ts LINE_PARTS), so a new one
 * must say whether he misses something by it; and a line that carries choices or a question for him never ends as a line that
 * asks nothing, whatever else it gets wrong: it is read as a decision, or it holds the turn. Made-up garden lines.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { LINE_PARTS, strayKind } from '../../src/lib/card-line-words.js'
import { readCardTags } from '../../src/lib/card-tag.js'
import { CARD_FILED_READ } from '../../src/lib/card-stream.js'
import { refusal } from '../../src/core/org/reply-card-told.js'

const READERS = ['src/lib/card-tag.ts', 'src/lib/card-merge-line.ts']
const T = 'th-a1b2c3d4e5f6', U = 'th-0f1e2d3c4b5a'

describe('each wrong part has a kind', () => {
  it('every part left out is pushed with a kind of the table', () => {
    for (const file of READERS) {
      const src = readFileSync(file, 'utf8')
      // A bare reason pushed to `left` would carry no kind; the two helpers that push take one typed as the table's.
      expect(src.match(/left\.push\((?!\{ kind(?:: '|, why \}))/g), file).toBeNull()
      for (const m of src.matchAll(/(?:\bwrong|\bwithout)\('(\w+)'|left\.push\(\{ kind: '(\w+)'/g)) expect(Object.keys(LINE_PARTS), `${file}: ${m[0]}`).toContain(m[1] ?? m[2])
    }
  })

  it('a part he needs is asked for by one call on the line\'s own thread, never the words again', () => {
    for (const [kind, need] of Object.entries(LINE_PARTS)) {
      if (!need) continue
      expect(need.call(T), kind).toMatch(new RegExp(`^thread_update \\{"id":"${T}",`))
      expect(need.call(T), kind).not.toMatch(/"reply"/)
    }
  })

  it('an attribute typed one or two letters off a needed one takes that one\'s kind', () => {
    expect(strayKind('option')).toBe('options')
    expect(strayKind('word')).toBe('words')
    expect(strayKind('colour')).toBe('stray')
    // Two letters off is no typo of it: user= is not under=, order= is not under=.
    expect([strayKind('user'), strayKind('order'), strayKind('at')]).toEqual(['stray', 'stray', 'stray'])
  })

  it('a typed-wrong ask= or options= counts only on a decision, and a state he would take for work going on is asked for', () => {
    const plain = (line: string) => readCardTags(`Done.\n<walnut-card thread="${T}" ${line}/>`, CARD_FILED_READ).left?.map((x) => x.part)
    expect(plain('state="done" task="Weed"')).toEqual(['stray'])
    expect(plain('state="doen"')).toEqual(['state'])
    expect(plain('state="done" state="wip"')).toEqual(['state'])
    expect(plain('state="doen" ask="Which wood?" options="Oak; Ash" kind="user_own" why="He picks."')).toEqual(['asDecision'])
    expect(plain('state="done" state="wip" ask="Which wood?" options="Oak; Ash" kind="user_own" why="He picks."')).toEqual(['stateBeside'])
    expect(refusal.part(T, [{ thread: T, error: `${T}: state is wip, snoozed, done, not "doen": read as wip`, part: 'state' }]).reason).toContain(`It reads as wip: ${LINE_PARTS.state.call(T)}.`)
  })

  it('the note tells a harmless part to write nothing, and a needed one its call alone', () => {
    const harmless = refusal.part(T, [{ thread: T, error: `${T}: "colour" is no attribute of a card line`, part: 'stray' }]).reason
    expect(harmless).toBe(`${T}: your line was read without this part: "colour" is no attribute of a card line. Write nothing again for it.`)
    const needed = refusal.part(T, [{ thread: T, error: `${T}: "option" is no attribute of a card line`, part: 'options' }]).reason
    expect(needed).toContain(`${LINE_PARTS.options.misses}: ${LINE_PARTS.options.call(T)}.`)
    expect(needed).not.toContain('Write nothing again')
  })
})

describe('a line with choices or a question never ends asking nothing', () => {
  const wrongs = [
    '', 'colour="green"', 'needs="yes"', 'needs="nothing"', 'state="finished"', 'state="done"', 'state="done" state="wip"',
    'until="soon"', 'seen="no"', 'covers="maybe"', 'decision="sometime"', `under="${T}"`, 'under="the shed"',
    'merge="the pond card" state="done"', `merge="${U}"`, 'option="Elm"', 'latest="Which wood for the gate?"',
  ]
  const carries = ['ask="Which wood for the gate?"', 'options="Oak; Ash"', 'ask="Which wood for the gate?" options="Oak; Ash"']
  for (const carry of carries) {
    for (const w of wrongs) {
      it(`${carry} ${w}`, () => {
        const line = `<walnut-card thread="${T}" ${carry} ${w} kind="user_own" why="He picks the wood."/>`.replace(/\s+/g, ' ')
        const read = readCardTags(line, CARD_FILED_READ)
        if (!read.cards.length) { expect(read.errors.length + read.unread.length, line).toBeGreaterThan(0); return }
        const asked = read.cards.filter((c) => c.state === 'needs' && c.ask)
        expect(asked.length, line).toBeGreaterThan(0)
        if (carry.includes('options=')) expect(asked.some((c) => c.options?.length), line).toBe(true)
      })
    }
  }
})
