/**
 * The causes a node's combined words give that no reply gave (src/core/org/thread-compact-causes.ts
 * causesNoReplyGave): the route refuses them, and the readback hook leaves this op's causes to it.
 * 2026-12-18, QA on made-up threads: a cause with no "because" went by both checks, a cause the replies
 * gave was refused for what followed it in its sentence, and a date ("due to arrive") read as a cause.
 * Invented data only.
 */
import { describe, expect, it } from 'vitest'
import { causesNoReplyGave } from '../../../src/core/org/thread-compact-causes.js'

const PUMP = [{ text: 'The pump stopped.' }, { text: 'It stopped because its filter was clogged with leaves.' }, { text: 'Cleaned the filter; it runs again.' }]
const ROSE = [{ text: 'The rose looks weak.' }, { text: 'The soil was dry.' }, { text: 'Aphids were on the stems too; soap spray on them.' }]
const HOSE = [{ text: 'Ordered a new hose.' }, { text: 'It ships on 2 May and is due to arrive on 9 May.' }]

/** Every way of giving a cause the check reads, each before a cause no reply gave: one missed is a new member of the class. */
const MARKS = ['because', 'because of', 'due to', 'caused by', 'owing to', 'as a result of', 'the root cause is', 'the cause was', 'Cause:', 'the reason was', 'for two reasons:', 'the cause of it:']

describe('a cause no reply gave', () => {
  it.each(MARKS)('after "%s" is refused', (mark) => {
    expect(causesNoReplyGave(`The pump stopped ${mark} a blown fuse and a cut cable.`, PUMP)).toHaveLength(1)
  })
  it.each([
    ['one before "which is why"', 'A cable was cut, which is why it stopped.', ['A cable was cut, which is why']],
    ['one of two', 'It stopped due to a power cut; the filter was clogged because of leaves.', ['due to a power cut']],
    ['two reasons, neither said', 'The rose wilted for two reasons: frost and mice.', ['reasons: frost and mice']],
    ['the noun, then what it names', 'The cause of the stop: a blown fuse.', ['cause of the stop: a blown fuse']],
  ])('%s is named as written', (_name, text, facts) => {
    expect(causesNoReplyGave(text, _name.startsWith('two') ? ROSE : PUMP)).toEqual(facts)
  })
  it('in Chinese too (yin wei: because)', () => {
    const replies = [{ text: '\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u6ee4\u7f51\u5835\u4e86\u3002' }]
    expect(causesNoReplyGave('\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u6ee4\u7f51\u5835\u4e86\u3002', replies)).toEqual([])
    expect(causesNoReplyGave('\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u7535\u7ebf\u65ad\u4e86\u3002', replies)).toHaveLength(1)
  })
})

describe('a cause the replies gave, or none', () => {
  it.each([
    ['as a reply said it', 'The pump stopped because its filter was clogged with leaves.', PUMP],
    ['with more after it in its sentence', 'The pump stopped because its filter was clogged with leaves, and I cleaned the filter.', PUMP],
    ['with no "because"', 'Cause: its filter was clogged with leaves.', PUMP],
    ['in other words', 'The cause was a filter clogged with leaves.', PUMP],
    ['before "which is why"', 'The filter clogged with leaves, which is why it stopped.', PUMP],
    ['two reasons, both said', 'The rose wilted for two reasons: dry soil and aphids.', ROSE],
    ['from the title', 'It stopped because of leaves in the filter.', [{ text: 'Cleaned; it runs.' }]],
    ['a date, not a cause', 'The new hose is due to arrive on 9 May.', HOSE],
    ['said not known', 'The cause is not known yet.', PUMP],
    ['no cause word', 'The pump runs again.', PUMP],
  ])('%s passes', (name, text, replies) => {
    expect(causesNoReplyGave(text, replies, name === 'from the title' ? ['Pump: leaves in the filter'] : [])).toEqual([])
  })
})

describe('random and repeated input', () => {
  // A small seeded generator, so a failure names the case it met.
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const SAID = ['its filter was clogged with leaves', 'leaves clogged its filter', 'a clogged filter']
  const UNSAID = ['a blown fuse', 'a cut cable', 'the frost last night', 'a power cut']
  const AFTER = ['', ', and I cleaned the filter', '; it runs again', ', so it runs now', ' and it runs again']
  const OPEN = ['because', 'because of', 'due to', 'Cause:', 'The cause was', 'for one reason:', 'caused by']
  it('a cause the replies gave always passes and one they did not is always caught, in any order and repeated', () => {
    const r = rng(7)
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
    for (let i = 0; i < 400; i++) {
      const said = Array.from({ length: 1 + Math.floor(r() * 3) }, () => `It stopped ${pick(OPEN)} ${pick(SAID)}${pick(AFTER)}.`)
      expect(causesNoReplyGave(said.join(' '), PUMP), said.join(' ')).toEqual([])
      const made = `It stopped ${pick(OPEN)} ${pick(UNSAID)}${pick(AFTER)}.`
      const mixed = [...said.slice(0, 1), made, ...said.slice(1)].join(r() < 0.5 ? ' ' : '\n')
      expect(causesNoReplyGave(mixed, PUMP), mixed).toHaveLength(1)
    }
  })
})
