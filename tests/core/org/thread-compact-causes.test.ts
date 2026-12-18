/**
 * The causes a node's combined words give that no reply gave (src/core/org/thread-compact-causes.ts
 * causesNoReplyGave): the route refuses them, and the readback hook leaves this op's causes to it.
 * 2026-12-18, QA on made-up threads: a cause with no "because" went by both checks, a cause the replies
 * gave was refused for what followed it in its sentence, and a date ("due to arrive") read as a cause;
 * its review found lists, "that is why" a sentence later, "led to" and the hook's own cause words let
 * made causes by. Invented data only; Chinese as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { causesNoReplyGave } from '../../../src/core/org/thread-compact-causes.js'
import { growth } from '../../helpers/wall-clock-cures.js'

const PUMP = [{ text: 'The pump stopped.' }, { text: 'It stopped because its filter was clogged with leaves.' }, { text: 'Cleaned the filter; it runs again.' }]
const ROSE = [{ text: 'The rose looks weak.' }, { text: 'It wilts because the soil was dry.' }, { text: 'Aphids on the stems are another reason; soap spray on them.' }]
// Facts with no cause in any reply (QA 2026-12-18): a cause made of them is the node's own.
const LETTUCE = [{ text: 'The lettuce has holes.' }, { text: 'It rained every night this week.' }, { text: 'Slugs at dusk; beer traps are out.' }]
const FROST = [{ text: 'The beans are slow because of too much shade and cold nights.' }, { text: 'A frost on the night of 2 May turned the tips black.' }]
const HOSE = [{ text: 'Ordered a new hose.' }, { text: 'It ships on 2 May and is due to arrive on 9 May.' }]
// shui beng ting le, yin wei lv wang du le (the pump stopped because the filter clogged)
const ZH = [{ text: '\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u6ee4\u7f51\u5835\u4e86\u3002' }]

/** Every way of giving a cause the check reads, each with a cause no reply gave: one missed is a new member of the class. */
const SHAPES = [
  'The pump stopped because a fuse blew.', 'The pump stopped because of a blown fuse.', 'The pump stopped due to a blown fuse.',
  'It was caused by a blown fuse.', 'It stopped owing to a blown fuse.', 'It stopped as a result of a blown fuse.', 'It was triggered by a blown fuse.',
  'It stems from a blown fuse.', 'The root cause is a blown fuse.', 'The cause was a blown fuse.', 'Cause: a blown fuse.',
  'The reason was a blown fuse.', 'The reason it stopped was a blown fuse.', 'It stopped for two reasons: a blown fuse and a cut cable.',
  'The culprit was a blown fuse.', 'The problem was a blown fuse.', 'A blown fuse caused the stop.', 'A blown fuse causes the pump to stop.',
  'A fuse blew, which is why it stopped.', 'A fuse blew. That is why it stopped.', 'A blown fuse led to the stop.',
  'It stopped because of leaves in the filter, a blown fuse and a cut cable.', 'Causes:\n- leaves in the filter\n- a blown fuse',
  'It stopped because its filter was clogged with leaves and ice.', 'A blown fuse is to blame.',
  // Review round 2 (2026-12-18): a hedge elsewhere, a list cut by a semicolon or "and we", bold or blank-lined
  // or colon-less list heads, "Sam says that is why", "for this reason", "probably why", prefixes that collide.
  'The pump stopped because a squirrel chewed the cable; the repair cost is unknown.',
  'It stopped for two reasons: leaves in the filter; a chewed cable.', 'It stopped because of leaves and we also found a chewed cable.',
  'It stopped because of leaves; a cracked seal is to blame.',
  '**Causes:**\n- leaves in the filter\n- frost damage', 'Causes:\n\n- leaves in the filter\n- frost damage',
  'The causes were\n- leaves in the filter\n- frost damage', 'Why it stopped:\n- leaves in the filter\n- a chewed cable',
  'A squirrel chewed the cable. Sam says that is why it stopped.', 'A squirrel chewed the cable; for this reason the pump stopped.',
  'A squirrel chewed the cable. That is probably why the pump stopped.', 'A squirrel chewed the cable, so the pump stopped.',
  'It stopped because of interference.', 'It stopped because of power instability.', 'Problem: a broken sprinkler.',
  // Review 2026-12-18 (third): an -ing last item, a semicolon past a single cause word.
  'It stopped because of leaves and lightning.', 'It stopped because of leaves clogging the filter and blowing a fuse.',
  'One reason was leaves; another was a blown fuse.', 'It stopped because of leaves; frost also played a part.',
  // root cause: bao xian si shao le; zhi suo yi ting, shi bao xian si shao le; bao xian si shao le, dao zhi shui beng ting le
  '\u6839\u56e0\u662f\u4fdd\u9669\u4e1d\u70e7\u4e86\u3002', '\u4e4b\u6240\u4ee5\u505c\uff0c\u662f\u4fdd\u9669\u4e1d\u70e7\u4e86\u3002',
  '\u4fdd\u9669\u4e1d\u70e7\u4e86\uff0c\u5bfc\u81f4\u6c34\u6cf5\u505c\u4e86\u3002', '\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u7535\u7ebf\u65ad\u4e86\u3002',
]

describe('a cause no reply gave', () => {
  it.each(SHAPES)('%j is refused', (text) => {
    expect(causesNoReplyGave(text, [...PUMP, ...ZH]).length, text).toBeGreaterThan(0)
  })
  it('is named as written, with the words no reply has', () => {
    expect(causesNoReplyGave('The pump stopped because the fuse blew. It runs.', PUMP)).toEqual(['because the fuse blew (no reply says: fuse, blew)'])
    expect(causesNoReplyGave('It stopped due to a power cut; the filter was clogged because of leaves.', PUMP)).toEqual(['due to a power cut (no reply says: power, cut)'])
    expect(causesNoReplyGave('The rose wilted for two reasons: frost and mice.', ROSE)).toEqual(['reasons: frost and mice (no reply says: frost, mice)'])
  })
})

describe('a cause made of facts no reply gave as a cause', () => {
  it.each([
    'The holes come from slugs.', 'The holes are because of slugs, which come out after the rain.', 'Slugs are causing the holes.',
    'The nightly rain brought out the slugs that holed the lettuce.', 'Slugs are all over the bed because it rained every night.',
  ])('%j is refused', (text) => {
    expect(causesNoReplyGave(text, LETTUCE)).toEqual([expect.stringMatching(/\(no reply gives it as a cause\)$/)])
  })
})

describe('a cause the replies gave, or none', () => {
  it.each([
    ['as a reply said it', 'The pump stopped because its filter was clogged with leaves.', PUMP],
    ['then what the node did', 'The pump stopped because its filter was clogged with leaves, and I cleaned the filter.', PUMP],
    ['with no "because"', 'Cause: its filter was clogged with leaves.', PUMP],
    ['in other words', 'The cause was a filter clogged with leaves.', PUMP],
    ['before "which is why"', 'The filter clogged with leaves, which is why it stopped.', PUMP],
    ['a sentence before "that is why"', 'Leaves clogged the filter. That is why it stopped.', PUMP],
    ['two reasons, both said, other forms', 'The rose wilted for two reasons: the soil dried out and aphids.', ROSE],
    ['a list, all said', 'Causes:\n- dry soil\n- aphids on the stems', ROSE],
    ['from the title', 'It stopped because of leaves in the filter.', [{ text: 'Cleaned; it runs.' }]],
    ['a date, not a cause', 'The new hose is due to arrive on 9 May.', HOSE],
    ['no reason to', 'There is no reason to replace the pump.', PUMP],
    ['for that reason (a result)', 'For that reason I ordered a spare filter.', PUMP],
    ['said not known', 'The cause is not known yet.', PUMP],
    ['said still being checked', 'The cause is still being checked.', PUMP],
    ['no cause word', 'The pump runs again.', PUMP],
    ['in Chinese', '\u6c34\u6cf5\u505c\u4e86\uff0c\u56e0\u4e3a\u6ee4\u7f51\u5835\u4e86\u3002', ZH],
    ['in Chinese, other words', '\u56e0\u4e3a\u6ee4\u7f51\u88ab\u5835\u4e86\u3002', ZH],
    ['then whose words they are', 'The pump stopped because its filter was clogged with leaves, as Sam noted.', PUMP],
    ['then which reply said it', 'It stopped because its filter was clogged with leaves, which Sam found.', PUMP],
    ['due to be done', 'A new pump is due to be fitted next week.', PUMP],
    ['a problem said to be over', 'The issue is resolved now.', PUMP],
    ['a short form is no sentence end', 'It stopped because of leaves, e.g. in the filter.', PUMP],
    ['then a new sentence after a capital', 'It stopped because of leaves in the filter. OK. It runs.', PUMP],
    ['a list with "including" and other words for what a reply said', 'The beans are slow because of too much shade and cold nights, including frost on the night of 2 May that blackened the tips.', FROST],
    ['then a step told as a gerund', 'The pump stopped because its filter was clogged with leaves, and cleaning the filter fixed it.', PUMP],
    ['then, past a semicolon, a sentence of its own', 'It stopped because of leaves in the filter; the gardener ordered a new hose.', PUMP],
    ['"That is why" a sentence after its cause, in the replies', 'The pump stopped because the filter was full of leaves.', [{ text: 'The filter was full of leaves.' }, { text: 'That is why the pump stopped.' }]],
    ['a verb of harm in the replies', 'The beans died because of the frost.', [{ text: 'The frost killed the beans.' }]],
    ['found, then fixed, in the replies', 'The pump stopped because its filter was clogged.', [{ text: 'Found the filter clogged; cleaned it and the pump runs.' }]],
    ['where a fix came from', 'The fix came from Sam.', PUMP],
    ['where a count comes from', 'The count comes from the log.', PUMP],
    ['what a person brought out', 'Sam brought out the old hose.', PUMP],
    ['what is causing it, asked', 'Sam is checking what is causing the leak.', PUMP],
    ['in Chinese, not known (yuan yin bu ming)', '\u539f\u56e0\u4e0d\u660e\u3002', ZH],
  ])('%s passes', (name, text, replies) => {
    expect(causesNoReplyGave(text, replies, name === 'from the title' ? ['Pump stopped because of leaves in the filter'] : [])).toEqual([])
  })
})

describe('a long text', () => {
  // Review 2026-12-18: each cause word read to its sentence's end made one long sentence of them grow with its
  // square (4000 characters, 20 s). One text ten times longer takes about as long as ten short ones.
  it('grows with its length, not its square, even one sentence full of cause words', async () => {
    const replies = Array.from({ length: 50 }, (_, i) => ({ text: `Reply ${i}: the pump at bed ${i} stopped because its filter was clogged with leaves and twigs.` }))
    const input = (n: number): string => 'It stopped because of leaves because of twigs because of a filter '.repeat(Math.ceil(n / 66)).slice(0, n)
    expect(await growth(input, (text) => causesNoReplyGave(text, replies, ['Pump']), 400)).toBeLessThan(3)
  })
})

describe('random and repeated input', () => {
  // A small seeded generator, so a failure names the case it met.
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
  const SAID = ['its filter was clogged with leaves', 'leaves clogged its filter', 'a clogged filter', 'leaves in the filter']
  const UNSAID = ['a blown fuse', 'a cut cable', 'the frost last night', 'a power cut', 'leaves and a blown fuse']
  const AFTER = ['', ', and I cleaned the filter', '; it runs again', ', so I cleaned it', ', and now it runs again']
  const OPEN = ['because', 'because of', 'due to', 'Cause:', 'The cause was', 'for one reason:', 'caused by', 'The culprit was']
  it('a cause the replies gave always passes and one they did not is always caught, in any order and repeated', () => {
    const r = rng(7)
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!
    for (let i = 0; i < 500; i++) {
      const said = Array.from({ length: 1 + Math.floor(r() * 3) }, () => `It stopped ${pick(OPEN)} ${pick(SAID)}${pick(AFTER)}.`)
      expect(causesNoReplyGave(said.join(' '), PUMP), said.join(' ')).toEqual([])
      const made = `It stopped ${pick(OPEN)} ${pick(UNSAID)}${pick(AFTER)}.`
      const mixed = [...said.slice(0, 1), made, ...said.slice(1)].join(r() < 0.5 ? ' ' : '\n')
      expect(causesNoReplyGave(mixed, PUMP), mixed).toHaveLength(1)
    }
  })
})
