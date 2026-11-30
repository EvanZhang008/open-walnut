/**
 * A draft a card quotes is not the card's own words (org/thread-summary-content.ts unquoted; 2026-11-30,
 * real use: a card asking him to approve a comment draft was refused as "sends him to another card for
 * the choices", because the draft it quoted held "... already on the task"; its node got past the rule
 * with an invisible character). The class: every rule that reads a summary for another card
 * (ELSEWHERE_RULES) reads the unquoted text, a place alone ("in the X task") counts only beside a
 * decision, and a card that carries its own choices is refused only for a card it NAMES.
 *
 * The guard: each rule of ELSEWHERE_RULES has a sample here (a new rule fails until it has one), the
 * sample alone is refused, and the same sample set apart as a draft, in every way a summary sets text
 * apart, is not. Chinese test data is written with \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { asksHimNow, asksHimToDecide, ELSEWHERE_RULES, sendsHimElsewhere, summaryPointsElsewhere, unquoted } from '../../../src/core/org/thread-summary-content.js'

const ELSEWHERE = /sends him to another card/

/** One sample per rule, by the rule's own source: words of the card itself that the rule must catch. */
const SAMPLES: Record<string, string> = {
  // "put on the ... card"
  [ELSEWHERE_RULES[0]!.re.source]: '\u4e09\u4e2a\u65b9\u6848\u5df2\u653e\u5230\u6311\u65b9\u6848\u5361\u4e0a',
  // "another card"
  [ELSEWHERE_RULES[1]!.re.source]: '\u9009\u9879\u5728\u53e6\u4e00\u5f20\u5361',
  // a card named by its short quoted title
  [ELSEWHERE_RULES[2]!.re.source]: '\u89c1\u300c\u6311\u65b9\u6848\u300d\u5361',
  [ELSEWHERE_RULES[3]!.re.source]: 'The designs are on the pick card',
  // "waiting for your decision in the queue task"
  [ELSEWHERE_RULES[4]!.re.source]: '\u5728\u6e05\u961f\u5217\u4efb\u52a1\u91cc\u7b49\u4f60\u51b3\u5b9a',
  [ELSEWHERE_RULES[5]!.re.source]: 'Your decision waits in the hedge task',
  [ELSEWHERE_RULES[6]!.re.source]: 'The choices are on th-0a1b2c3d4e',
  // "in thread <quoted title>"
  [ELSEWHERE_RULES[7]!.re.source]: '\u8981\u4f60\u6279\u7684\u90a3\u4e00\u6b65\u5728\u7ebf\u7a0b\u300c\u82b1\u56ed\uff1a\u6279\u51c6\u5220\u6d4b\u8bd5\u94a5\u5319\u300d',
  [ELSEWHERE_RULES[8]!.re.source]: 'The step to approve is in thread "Garden: approve removing the test key"',
}

/** Every way a summary sets someone else's words apart; a wrapper is used where the sample holds none of its marks. */
const WRAPPERS: ReadonlyArray<{ name: string; marks: string; wrap: (s: string) => string }> = [
  { name: 'straight quotes', marks: '"', wrap: (s) => `Draft: "${s}"` },
  { name: 'curly quotes', marks: '\u201c\u201d', wrap: (s) => `Draft: \u201c${s}\u201d` },
  { name: 'corner brackets', marks: '\u300c\u300d', wrap: (s) => `Draft: \u300c${s}\u300d` },
  { name: 'white corner brackets', marks: '\u300e\u300f', wrap: (s) => `Draft: \u300e${s}\u300f` },
  { name: 'a quoted line', marks: '\n', wrap: (s) => `Draft:\n> ${s}\nEnd of the draft.` },
  { name: 'a code span', marks: '`', wrap: (s) => `Draft: \`${s}\`` },
  { name: 'a fenced block', marks: '`', wrap: (s) => `Draft:\n\`\`\`\n${s}\n\`\`\`\nEnd of the draft.` },
]
const CARD = 'Post this reply to the forum question? I recommend posting it from your account.'

describe('the rules that read a summary for another card', () => {
  it('each has a sample here: a new rule fails until it gets one', () => {
    expect(ELSEWHERE_RULES.length).toBeGreaterThanOrEqual(9)
    for (const rule of ELSEWHERE_RULES) expect(SAMPLES[rule.re.source], `add a sample for the rule ${rule.re.source} to SAMPLES, so its quoted form is checked`).toBeTruthy()
  })

  it.each(ELSEWHERE_RULES.map((rule) => [rule.re.source.slice(0, 48), rule] as const))('%s: its sample is caught as the card\'s own words, and by this rule', (_name, rule) => {
    const sample = SAMPLES[rule.re.source]!
    expect(rule.re.test(sample)).toBe(true)
    expect(summaryPointsElsewhere(`${CARD} ${sample}.`, { needs: true })).toMatch(ELSEWHERE)
  })

  it.each(ELSEWHERE_RULES.filter((rule) => !rule.anywhere).flatMap((rule) => WRAPPERS
    .filter((w) => ![...w.marks].some((m) => SAMPLES[rule.re.source]!.includes(m)))
    .map((w) => [rule.re.source.slice(0, 40), w.name, w.wrap(SAMPLES[rule.re.source]!)] as const)))('%s, set apart in %s: not the card\'s words', (_rule, _wrapper, draft) => {
    expect(summaryPointsElsewhere(`${CARD} ${draft}`, { needs: true })).toBeNull()
    expect(sendsHimElsewhere(`${CARD} ${draft}`)).toBe(false)
  })
})

describe('a thread id names a card wherever it stands', () => {
  it('only the id rule is read on the text as written', () => {
    expect(ELSEWHERE_RULES.filter((rule) => rule.anywhere).map((rule) => rule.re.source)).toEqual([ELSEWHERE_RULES[6]!.re.source])
  })
  it.each([
    ['a code span', 'Please pick the plan. The step to approve is in thread `th-0a1b2c3d4e` for you to decide.'],
    ['straight quotes', 'Please pick the plan. The choices are on "th-0a1b2c3d4e".'],
    ['a quoted line', 'Please pick the plan.\n> the choices: th-0a1b2c3d4e'],
  ])('in %s it is still refused, with its own choices on the card too', (_name, summary) => {
    expect(summaryPointsElsewhere(summary, { needs: true })).toMatch(ELSEWHERE)
    expect(summaryPointsElsewhere(summary, { needs: true, holdsChoices: true })).toMatch(ELSEWHERE)
  })
})

describe('quote marks that do not pair', () => {
  it.each([
    ['a stray quote before the pointer', 'He said "ok. Please decide, the choices are on another card. Then he said "no".'],
    ['an inch mark before a card named in quotes', 'Use a 5" pipe. The step to approve is in thread "Garden: approve the pipe".'],
    ['a quote left open on the line before', 'The note starts "water the beds\nPlease decide, the choices are on another card.'],
  ])('%s: the card\'s own words are still read', (_name, summary) => {
    expect(summaryPointsElsewhere(summary, { needs: true })).toMatch(ELSEWHERE)
  })
  it('keeps a line with an odd number of straight quotes as written', () => {
    expect(unquoted('a 5" pipe and "the note"')).toBe('a 5" pipe and "the note"')
    expect(unquoted('one "two\nthree" four')).toBe('one "two\nthree" four')
  })
})

describe('a place alone says nothing', () => {
  it.each([
    ['English: who is on the task', 'The helper already on the task will prune the hedge on Friday. Approve the plan?'],
    ['English: what was done in a task', 'The leak was fixed in the hedge task and is live. Keep the old hose or buy a new one?'],
    // "The leak was fixed in the hedge task. Keep the old hose?"
    ['Chinese: what was done in a task', '\u6f0f\u6c34\u5df2\u5728\u7bf1\u7b06\u4efb\u52a1\u91cc\u4fee\u597d\u3002\u65e7\u6c34\u7ba1\u8981\u4e0d\u8981\u7559\uff1f'],
  ])('%s passes on a card waiting on him', (_name, summary) => {
    expect(summaryPointsElsewhere(summary, { needs: true })).toBeNull()
  })

  it.each([
    ['English', 'The hose leaks again. Your decision waits in the hedge task.'],
    // "Whether to restart is for you to decide over in the memory task."
    ['Chinese', '\u8981\u4e0d\u8981\u91cd\u542f\uff0c\u5728\u7ba1\u5185\u5b58\u7684\u4efb\u52a1\u90a3\u91cc\u7531\u4f60\u51b3\u5b9a\u3002'],
  ])('%s: a place beside a decision is still refused', (_name, summary) => {
    expect(summaryPointsElsewhere(summary, { needs: true })).toMatch(ELSEWHERE)
  })
})

describe('a card that carries its own choices', () => {
  const options = { needs: true, holdsChoices: true }
  it('is not told to put its choices on this card: only a card it names refuses it', () => {
    expect(summaryPointsElsewhere('Three designs are ready on the design card; pick one.', { needs: true })).toMatch(ELSEWHERE)
    expect(summaryPointsElsewhere('Three designs are ready on the design card; pick one.', options)).toBeNull()
    // "another card" with no name
    expect(summaryPointsElsewhere('\u65b9\u6848\u8bf4\u660e\u5728\u53e6\u4e00\u5f20\u5361\uff0c\u8bf7\u6311\u4e00\u4e2a\u3002', options)).toBeNull()
  })
  it.each([
    ['its quoted title', 'The step to approve is in thread "Garden: approve removing the test key".'],
    ['its id', 'The choices are on th-0a1b2c3d4e.'],
    // "see the <quoted title> card"
    ['its short quoted title', '\u89c1\u300c\u6311\u65b9\u6848\u300d\u5361\u3002'],
  ])('naming another card by %s is still refused', (_name, summary) => {
    expect(summaryPointsElsewhere(summary, options)).toMatch(ELSEWHERE)
  })
})

describe('unquoted', () => {
  it('keeps the marks and the length, and blanks the words', () => {
    expect(unquoted('See "the pick" card')).toBe('See "________" card')
    expect(unquoted('a `b c` d')).toBe('a _____ d')
    expect(unquoted('one\n> two three\nfour')).toBe('one\n___________\nfour')
    expect(unquoted(null)).toBe('')
  })
  it('an ask inside a draft is not his to answer; one of the card is', () => {
    expect(asksHimNow('The reply reads: "Should I ship it?" It went out at 10:30.')).toBe(false)
    expect(asksHimNow('Draft:\n> Please confirm the order.\nIt went out at 10:30.')).toBe(false)
    expect(asksHimToDecide('The draft says "your call: A or B". It went out at 10:30.')).toBe(false)
    expect(asksHimNow('The reply is drafted. Should I ship it?')).toBe(true)
  })
})
