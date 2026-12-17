/**
 * Compact, rule 7: the model's words are checked (experiment threads_compact,
 * src/core/org/thread-compact-facts.ts). The combined reply may neither lose a fact of the newest
 * reply nor hold one that no reply gave; else the newest reply's own words stand in.
 *
 * After review round 1 (S1, S2), one test per hole the reviewer measured:
 *   (a) replies not written in Latin letters are checked: a number beside or onto words of another script;
 *   (b) a number is matched whole, never inside a longer one;
 *   (c) an ordinary word after a number is no unit, so a reworded sentence keeps the model's words;
 *       a port, a pull request number and a version are facts;
 *   (d) a path, a link or a number the model made up falls back;
 *   and a pasted run of 20,000 characters is read in a few milliseconds.
 * After review round 2 (C1 to C3), each hole in both directions (a fact of the newest reply changed,
 * and a fact of an older reply changed), with the reviewer's probe cases:
 *   C1  letters of another script after ONE space are the number's unit, as letters onto it are;
 *   C2  every number the model writes is in some reply, a lone digit too; a list marker is no number;
 *   C3  a path is compared with its line.
 * Invented garden data; the words not in Latin letters are written as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { COMPACT_TEXT_MAX, FACT_TOKEN_MAX, compactWords, factsOf } from '../../../src/core/org/thread-compact'
import { SAID } from './thread-compact-shapes'

const parts = [0, 1, 2].map((i) => ({ text: SAID[i]! }))
const newest = SAID[2]!
const good = 'Fixed: the pump now starts 10 minutes after the heater, and there was no trip last night. The log is in /garden/logs/heater.txt, the plan at https://example.org/greenhouse/plan.\n\nBefore that: the breaker tripped when the heater and the pump started together; the thermostat was first suspected and is fine.'
const one = (text: string) => [{ text }]

describe('rule 7: the model\'s words are checked', () => {
  it('an answer that keeps every fact of the newest reply is used', () => {
    expect(compactWords(parts, good)).toEqual({ text: good, model: true })
    expect(compactWords(parts, `  ${good}\n`)).toEqual({ text: good, model: true })
  })

  it.each([
    ['the file path', good.replace('/garden/logs/heater.txt', 'the log folder')],
    ['the link', good.replace('https://example.org/greenhouse/plan', 'the plan page')],
    ['the number with its unit', good.replace('10 minutes', 'a while')],
    ['the unit of the number', good.replace('10 minutes', '10')],
  ])('an answer that drops %s falls back to the newest reply, whole', (_what, answer) => {
    expect(compactWords(parts, answer)).toEqual({ text: newest, model: false })
  })

  it('no answer, an empty one, or one over the limit falls back too', () => {
    expect(COMPACT_TEXT_MAX).toBe(4000)
    expect(compactWords(parts, null)).toEqual({ text: newest, model: false })
    expect(compactWords(parts, '   ')).toEqual({ text: newest, model: false })
    expect(compactWords(parts, `${good} ${'x'.repeat(COMPACT_TEXT_MAX)}`)).toEqual({ text: newest, model: false })
  })

  it('only the newest reply\'s facts are required: what an older reply said may be left out, or kept', () => {
    const older = [{ text: 'The old log was /garden/logs/old.txt, 40 minutes long.' }, { text: 'The pump starts 10 minutes later now.' }]
    expect(compactWords(older, 'The pump starts 10 minutes later now.')).toEqual({ text: 'The pump starts 10 minutes later now.', model: true })
    const both = 'The pump starts 10 minutes later now. Before: the old log /garden/logs/old.txt was 40 minutes long.'
    expect(compactWords(older, both)).toEqual({ text: both, model: true })
  })

  it('spaces, case and the way a unit is written do not fail the check', () => {
    const p = one('It reads 18 C at night after 40 minutes; see /Garden/Logs/night.txt.')
    expect(compactWords(p, 'At night it reads 18C after 40 min (/garden/logs/night.txt).').model).toBe(true)
    expect(compactWords(p, 'At night it reads 18 °C after 40 mins, see /garden/logs/night.txt').model).toBe(true)
  })

  it('factsOf: links, paths and numbers with their units; never "and/or" or a lone count', () => {
    expect(factsOf('See https://example.org/a/b?x=1. Then ~/garden/plan.md, ./beds/north.csv and src/pump.ts:42.').sort())
      .toEqual(['./beds/north.csv', 'https://example.org/a/b?x=1', 'src/pump.ts:42', '~/garden/plan.md'])
    expect(factsOf('Water 2 l per bed, 12% more, at 18 °C, for $30, in 5-minute steps.').sort()).toEqual(['$30', '12%', '18c', '2l', '5min'])
    // A date and a fraction are numbers he would act on; "and/or", "3 of" and "2 are" are not facts.
    expect(factsOf('Prune and/or stake 1/2 of them on 12/09; 3 of the beds and 2 are done, the 2nd bed too.').sort()).toEqual(['1/2', '12/09'])
    expect(factsOf('No facts here at all.')).toEqual([])
  })
})

describe('S1 (a): replies not written in Latin letters are checked', () => {
  // "Repaired, it took 40 minutes, saved 12%, port 3456, PR #482", with spaces around the numbers.
  const spaced = '\u5df2\u4fee\u597d\uff0c\u7528\u4e86 40 \u5206\u949f\uff0c\u8282\u7701 12%\uff0c\u7aef\u53e3 3456\uff0cPR #482'
  // "It took 40 minutes and 5 hours", the unit written onto the number.
  const onto = '\u7528\u4e8640\u5206\u949f\u548c5\u5c0f\u65f6'

  it('every number of such a reply is a fact', () => {
    // A unit after one space is the number's unit, as one written onto it: both told by its first letter, or its first two after a letter that only begins one.
    expect(factsOf(spaced).sort()).toEqual(['12%', '3456', '40\u5206\u949f', '482'])
    // "Minutes" and "hours" are two letters, the first of which only begins a unit: both are kept.
    expect(factsOf(onto).sort()).toEqual(['40\u5206\u949f', '5\u5c0f\u65f6'])
  })

  it('words that keep them pass; words that change one fall back', () => {
    // "Done: 40 minutes, 12% saved, port 3456, see PR #482."
    const kept = '\u5b8c\u6210\uff1a40 \u5206\u949f\uff0c\u8282\u7701 12%\uff0c\u7aef\u53e3 3456\uff0c\u89c1 PR #482\u3002'
    expect(compactWords(one(spaced), kept)).toEqual({ text: kept, model: true })
    expect(compactWords(one(spaced), kept.replace('3456', '3457')).model).toBe(false)
    expect(compactWords(one(spaced), kept.replace(' 12%', ' 21%')).model).toBe(false)
    // The unit onto the number: 40 minutes is not 40 seconds.
    expect(compactWords(one(onto), onto).model).toBe(true)
    expect(compactWords(one(onto), onto.replace('\u5206\u949f', '\u79d2')).model).toBe(false)
  })
})

describe('S1 (b): a number is matched whole, never inside a longer one', () => {
  it.each([
    ['5 min in 15 min', 'It now takes 5 min.', 'It now takes 15 min.'],
    ['$30 in $300', 'Costs $30.', 'Costs $300 a month.'],
    ['3456 in 13456', 'The port is 3456.', 'The port is 13456.'],
    ['0.4.2 in 10.4.2', 'Version 0.4.2 is out.', 'Version 10.4.2 is out.'],
    ['a path in a deeper path', 'See src/pump.ts for it.', 'See src/core/src/pump.ts for it.'],
  ])('%s: falls back', (_what, said, answer) => {
    expect(compactWords(one(said), answer)).toEqual({ text: said, model: false })
    // The words as they are pass.
    expect(compactWords(one(said), said).model).toBe(true)
  })
})

describe('S1 (c): an ordinary word after a number is no unit; bare numbers are facts', () => {
  const said = 'Port 3456 is up, PR #482 merged, version 0.4.2 out, 3 tests fixed.'

  it('a port, a number after #, and a dotted version are facts; the word after each is not part of them', () => {
    expect(factsOf(said).sort()).toEqual(['0.4.2', '3456', '482'])
    expect(factsOf('Issue #7 is closed.')).toEqual(['7'])
  })

  it('the same facts in other words keep the model\'s words', () => {
    const reworded = 'Merged: PR #482. The server answers on port 3456 and version 0.4.2 is released; 3 tests are fixed.'
    expect(compactWords(one(said), reworded)).toEqual({ text: reworded, model: true })
    expect(compactWords(one('Issue #7 is closed.'), 'Closed: issue 7.').model).toBe(true)
  })

  it('a known unit after one space or a hyphen is the number\'s unit, however it is written', () => {
    expect(factsOf('It ran 40 minutes, then 2 hours, a 5-minute pause, 3 GB used.').sort()).toEqual(['2h', '3gb', '40min', '5min'])
    // "in" after a space is a word, never inches.
    expect(factsOf('There are 3 in the shed.')).toEqual([])
  })
})

describe('S1 (d): nothing invented', () => {
  const said = 'The pump starts 10 minutes after the heater.'
  it.each([
    ['a path', `${said} The log is in /garden/logs/pump.txt.`],
    ['a link', `${said} See https://example.org/pump.`],
    ['a number', `${said} It saves 30% of the power.`],
    ['a bare number', `${said} It was tried 12 times.`],
    ['a time of its own', `${said} Written at 03:05.`],
  ])('%s that no reply holds falls back', (_what, answer) => {
    expect(compactWords(one(said), answer)).toEqual({ text: said, model: false })
  })

  it('a fact of an OLDER reply is not invented', () => {
    const older = [{ text: 'It saves 30% of the power.' }, { text: said }]
    const answer = `${said} Earlier: it saves 30% of the power.`
    expect(compactWords(older, answer)).toEqual({ text: answer, model: true })
  })

  it('a numbered list the model writes passes: a list marker at the start of a line is no number', () => {
    const answer = `1. ${said}\n2) Nothing else changed.\n  3. The heater is fine.`
    expect(compactWords(one(said), answer)).toEqual({ text: answer, model: true })
  })

  it('a lone count no reply gave falls back, the same count in the middle of a line too', () => {
    expect(compactWords(one(said), `1. ${said}\n2. Both of the 2 earlier replies said the same.`).model).toBe(false)
    // "2." in the middle of a line is a number of the words, not a list marker.
    expect(compactWords(one(said), `${said} Step 2. is next.`).model).toBe(false)
  })
})

describe('C1: letters of another script after one space are the unit', () => {
  // "wait 15 minutes" and "wait 15 hours"; "wait 5 minutes" and "wait 3 minutes" (the unit after one space).
  const MIN = '\u5206\u949f', HOURS = '\u5c0f\u65f6', WAIT = '\u7b49'
  // The same in Cyrillic letters: "15 minutes", "15 hours", "15 months".
  const MINUT = '\u043c\u0438\u043d\u0443\u0442', CHASOV = '\u0447\u0430\u0441\u043e\u0432', MESYACEV = '\u043c\u0435\u0441\u044f\u0446\u0435\u0432'

  it('factsOf: the unit is read after a space as it is onto the number', () => {
    expect(factsOf(`${WAIT} 15 ${MIN}`)).toEqual([`15${MIN}`])
    expect(factsOf(`${WAIT}15${MIN}`)).toEqual([`15${MIN}`])
    expect(factsOf(`${WAIT} 15 ${HOURS}`)).toEqual([`15${HOURS}`])
    // A script written with spaces between words: the whole word, so two units with the same first letter differ.
    expect(factsOf(`through 15 ${MINUT}`)).toEqual([`15${MINUT}`])
    expect(factsOf(`through 15${MINUT}`)).toEqual([`15${MINUT}`])
    expect(factsOf(`through 15 ${MESYACEV}`)).toEqual([`15${MESYACEV}`])
    // A lone digit with such a unit is a fact too.
    expect(factsOf(`${WAIT} 5 ${MIN}`)).toEqual([`5${MIN}`])
  })

  it.each([
    ['15 minutes to 15 hours, the unit after one space', `${WAIT} 15 ${MIN}`, `${WAIT} 15 ${HOURS}`],
    ['5 minutes to 3 minutes, a lone digit', `${WAIT} 5 ${MIN}`, `${WAIT} 3 ${MIN}`],
    ['15 minutes to 15 hours in Cyrillic letters', `through 15 ${MINUT}`, `through 15 ${CHASOV}`],
    ['15 minutes to 15 months: the same first letter', `through 15 ${MINUT}`, `through 15 ${MESYACEV}`],
  ])('%s: falls back, in the newest reply and in an older one', (_what, said, answer) => {
    // The newest reply says it: its fact is lost.
    expect(compactWords([{ text: 'An older reply, nothing here.' }, { text: said }], answer)).toEqual({ text: said, model: false })
    // An older reply says it: the changed one is in no reply.
    const newest = 'The heater is fine.'
    expect(compactWords([{ text: said }, { text: newest }], `${newest} ${answer}`)).toEqual({ text: newest, model: false })
    // Kept as written, the model's words stand.
    expect(compactWords(one(said), said).model).toBe(true)
    expect(compactWords([{ text: said }, { text: newest }], `${newest} ${said}`).model).toBe(true)
  })

  it('an ordinary Latin word after a space is still no unit', () => {
    expect(factsOf('Port 3456 is up and 3 tests ran.')).toEqual(['3456'])
    // A Latin word with an accent is a Latin word.
    expect(factsOf('Il y a 15 \u00e9tages.')).toEqual(['15'])
  })
})

describe('C2: every number the model writes is in some reply', () => {
  const said = 'Done: 3 tests failed, 1 left.'

  it.each([
    ['both lone counts changed', '2 tests failed, 0 left.'],
    ['one lone count changed', 'Done: 3 tests failed, 2 left.'],
    ['a lone count added', `${said} Tried 4 times.`],
  ])('%s: falls back, in the newest reply and in an older one', (_what, answer) => {
    expect(compactWords([{ text: 'An older reply, nothing here.' }, { text: said }], answer)).toEqual({ text: said, model: false })
    const newest = 'The heater is fine.'
    expect(compactWords([{ text: said }, { text: newest }], `${newest} ${answer}`)).toEqual({ text: newest, model: false })
  })

  it('the same counts in other words pass, and a count of an older reply may be written', () => {
    const reworded = 'Of the tests, 3 failed and 1 is left.'
    expect(compactWords(one(said), reworded)).toEqual({ text: reworded, model: true })
    const older = [{ text: 'At first 5 tests failed.' }, { text: said }]
    const both = `${said} Before that, 5 tests failed.`
    expect(compactWords(older, both)).toEqual({ text: both, model: true })
  })

  it('a lone count of the newest reply may still be left out (the forward check keeps its rule)', () => {
    expect(factsOf(said)).toEqual([])
    expect(compactWords(one(said), 'Done: some tests failed.').model).toBe(true)
  })
})

describe('C3: a path is compared with its line', () => {
  const said = 'The bug is at src/pump.ts:42 now.'

  it('factsOf: the line, and a column, are part of the path', () => {
    expect(factsOf(said)).toEqual(['src/pump.ts:42'])
    expect(factsOf('See /garden/logs/Heater.txt:7:3, then src/pump.ts.').sort()).toEqual(['/garden/logs/heater.txt:7:3', 'src/pump.ts'])
  })

  it.each([
    ['another line', 'The bug is at src/pump.ts:99 now.'],
    ['a column the reply did not give', 'The bug is at src/pump.ts:42:7 now.'],
  ])('%s: falls back, in the newest reply and in an older one', (_what, answer) => {
    expect(compactWords([{ text: 'An older reply, nothing here.' }, { text: said }], answer)).toEqual({ text: said, model: false })
    const newest = 'The heater is fine.'
    expect(compactWords([{ text: said }, { text: newest }], `${newest} ${answer}`)).toEqual({ text: newest, model: false })
  })

  it('the newest reply\'s line may not be dropped; an older reply\'s path may be written without its line', () => {
    expect(compactWords(one(said), 'The bug is in src/pump.ts now.').model).toBe(false)
    const newest = 'The heater is fine.'
    const without = `${newest} Earlier the bug was in src/pump.ts.`
    expect(compactWords([{ text: said }, { text: newest }], without)).toEqual({ text: without, model: true })
    // A path with no line in the reply gets none from the model.
    expect(compactWords([{ text: 'See src/pump.ts.' }, { text: newest }], `${newest} See src/pump.ts:42.`).model).toBe(false)
  })
})

describe('the reviewer\'s probe (round 2), case by case', () => {
  const probe = (said: string, answer: string): boolean => compactWords([{ text: 'older reply, nothing here.' }, { text: said }], answer).model

  it.each([
    // "wait 15 minutes" to "wait 15 hours"; "wait 5 minutes" to "wait 3 minutes"; Cyrillic "15 minutes" to "15 hours".
    ['a unit swapped after a space (not Latin letters)', '\u7b49 15 \u5206\u949f', '\u7b49 15 \u5c0f\u65f6', false],
    ['a lone digit with a space (not Latin letters)', '\u7b49 5 \u5206\u949f', '\u7b49 3 \u5206\u949f', false],
    ['a Cyrillic unit swapped after a space', 'through 15 \u043c\u0438\u043d\u0443\u0442', 'through 15 \u0447\u0430\u0441\u043e\u0432', false],
    ['a lone count changed', 'Done: 3 tests failed, 1 left.', 'Done: 2 tests failed, 0 left.', false],
    ['the line number of a path changed', 'The bug is at src/pump.ts:42 now.', 'The bug is at src/pump.ts:99 now.', false],
    ['another unit on the same number', 'Wait 15 minutes.', 'Wait 15 seconds.', false],
    ['the same unit written another way', 'Took 40 min.', 'Took 40 minutes.', true],
    // Known and left as it is (the file's header): a sign before a number is not read.
    ['a sign flipped (known limit)', 'Power -15% now.', 'Power +15% now.', true],
  ])('%s', (_what, said, answer, kept) => {
    expect(probe(said, answer)).toBe(kept)
  })
})

describe('S2: a long run of characters is read in time that grows with its length', () => {
  /** The best of three runs: one run can be held up by the machine, not by the words. */
  const timed = (text: string): number => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); factsOf(text); compactWords(one(text), text); return performance.now() - t }))

  it.each([
    ['letters', 'a'.repeat(20_000)],
    ['digits', '1'.repeat(20_000)],
    ['path pieces', 'ab/'.repeat(7_000)],
    ['dotted numbers', '1.'.repeat(10_000)],
  ])('one token of 20,000 %s: under 50 ms, and no fact is read from it', (_what, token) => {
    factsOf('warm up 10 minutes /garden/logs/a.txt')
    expect(timed(token)).toBeLessThan(50)
    expect(factsOf(token)).toEqual([])
    // The facts around it are still read.
    expect(factsOf(`The log is /garden/logs/heater.txt ${token} after 10 minutes.`).sort()).toEqual(['/garden/logs/heater.txt', '10min'])
  })

  it('an answer as long as one may be (16,000 characters) of short tokens: under 50 ms', () => {
    expect(FACT_TOKEN_MAX).toBe(512)
    for (const text of ['abc/def '.repeat(2_000), '12345 '.repeat(2_600), `${'a/'.repeat(250)} `.repeat(32), `${'9'.repeat(500)} `.repeat(32)]) {
      expect(text.length).toBeGreaterThanOrEqual(15_600)
      expect(timed(text)).toBeLessThan(50)
    }
  })
})
