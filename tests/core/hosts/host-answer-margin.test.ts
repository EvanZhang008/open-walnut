/**
 * A held job read leaves its host's answer the time that host's recent answers took to come back
 * (src/core/hosts/host-answer-margin.ts), not a fixed 2 s. 2026-12-10: clouddev at load 110 answered
 * held reads 2.3 s after their wait at p80 and 5 s at p90; one read in eight ran out and came back 503.
 *
 * The ratchet keeps every held read of src/core/hosts on that margin: a new read that sizes its wait
 * or its answer time with a fixed 2 s fails here.
 */
import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { answerMarginMs, answersLateOften, noteAnswerLag, noteHeldRead, resetAnswerMarginsForTest } from '../../../src/core/hosts/host-answer-margin.js'

afterEach(() => resetAnswerMarginsForTest())

describe('answerMarginMs', () => {
  it('is the old 2 s for a host with no answers noted, or a quick one', () => {
    expect(answerMarginMs('clouddev', 12_000)).toBe(2_000)
    for (let i = 0; i < 20; i++) noteAnswerLag('clouddev', 150)
    expect(answerMarginMs('clouddev', 12_000)).toBe(2_000)
    expect(answerMarginMs('clouddev', Number.POSITIVE_INFINITY)).toBe(2_000)
  })

  it('grows to the slowest recent answer but one, plus half a second, within half the budget and 8 s', () => {
    // clouddev on 2026-12-10: most answers quick, a tail of 2 to 8 s.
    for (const ms of [200, 300, 250, 2_300, 180, 5_000, 220, 3_100, 190, 260]) noteAnswerLag('clouddev', ms)
    expect(answerMarginMs('clouddev', 30_000)).toBe(3_600) // second slowest 3.1 s + 0.5 s
    expect(answerMarginMs('clouddev', 6_000)).toBe(3_000) // half of what the caller has
    expect(answerMarginMs('clouddev', 3_000)).toBe(2_000) // never under the old margin
    for (let i = 0; i < 5; i++) noteAnswerLag('clouddev', 20_000)
    expect(answerMarginMs('clouddev', 60_000)).toBe(8_000)
    // Another host keeps its own.
    expect(answerMarginMs('olddev', 30_000)).toBe(2_000)
  })

  it('forgets old answers: a host that is quick again gets the short margin back', () => {
    for (let i = 0; i < 20; i++) noteAnswerLag('clouddev', 6_000)
    expect(answerMarginMs('clouddev', 30_000)).toBe(6_500)
    for (let i = 0; i < 20; i++) noteAnswerLag('clouddev', 100)
    expect(answerMarginMs('clouddev', 30_000)).toBe(2_000)
  })
})

describe('answersLateOften', () => {
  const read = (host: string, late: boolean) => noteHeldRead(host, 10_000, 0, late ? { ranOutAfterMs: 12_000 } : { held: true }, 10_100)
  it('one or two of the last twenty reads that ran out is a loaded machine\'s tail; three is a host that answers late', () => {
    for (let i = 0; i < 40; i++) read('box', i % 10 === 0)
    expect(answersLateOften('box')).toBe(false)
    read('box', true)
    expect(answersLateOften('box')).toBe(false)
    read('box', true)
    expect(answersLateOften('box')).toBe(true)
    expect(answersLateOften('other')).toBe(false)
    for (let i = 0; i < 20; i++) read('box', false)
    expect(answersLateOften('box')).toBe(false)
  })
})

describe('noteHeldRead', () => {
  it('a read that held its whole wait notes how much longer its answer took', () => {
    noteHeldRead('clouddev', 10_000, 1_000, { held: true }, 1_000 + 10_000 + 4_000)
    noteHeldRead('clouddev', 10_000, 1_000, { held: true }, 1_000 + 10_000 + 4_000)
    expect(answerMarginMs('clouddev', 30_000)).toBe(4_500)
  })

  it('a read that ended on new output (even late in its wait), or waited for nothing, says nothing about the way back', () => {
    noteHeldRead('clouddev', 10_000, 1_000, { held: false }, 1_000 + 3_000)
    // Output at 9.5 s of a 10 s wait, answered at 10.5 s: not a 0.5 s way back.
    noteHeldRead('clouddev', 10_000, 1_000, { held: false }, 1_000 + 10_500)
    noteHeldRead('clouddev', 0, 1_000, { held: true }, 1_000 + 9_000)
    expect(answerMarginMs('clouddev', 30_000)).toBe(2_000)
  })

  it('a read that ran out notes more than the time its wait left it, so the next read leaves more', () => {
    noteHeldRead('clouddev', 10_000, 1_000, { ranOutAfterMs: 12_000 })
    noteHeldRead('clouddev', 10_000, 1_000, { ranOutAfterMs: 12_000 })
    expect(answerMarginMs('clouddev', 30_000)).toBe(3_500)
    // A read with no deadline had 30 s for its answer: what it notes says so (at most the 30 s sample cap).
    noteHeldRead('olddev', 20_000, 1_000, { ranOutAfterMs: 50_000 })
    noteHeldRead('olddev', 20_000, 1_000, { ranOutAfterMs: 50_000 })
    expect(answerMarginMs('olddev', Number.POSITIVE_INFINITY)).toBe(8_000)
  })
})

describe('every held read of src/core/hosts leaves the host its measured margin', () => {
  const dir = path.resolve(__dirname, '../../../src/core/hosts')
  // A read's answer time with a fixed 2 s for the way back, or a wait sized as the budget less 2 s.
  // waitOnJob's reads (host-exec-wait.ts, `opts.since`) are sized by its `within`, which readOn already
  // cut by the margin, and the host itself answers by their `by`: not this shape.
  const FIXED = [/Math\.max\(2_?000, budgetLeft\(caller, (?!opts\.since)\w+\) - wait\)/, /const wait = [^\n]*budgetLeft\([^\n]*\)\)? - 2_?000\b/]
  it('no read sizes its wait or its answer time with a fixed 2 s', () => {
    const offenders: string[] = []
    let reads = 0
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, f), 'utf8')
      reads += (src.match(/await readJob\(/g) ?? []).length
      src.split('\n').forEach((line, i) => { if (FIXED.some((re) => re.test(line))) offenders.push(`${f}:${i + 1}`) })
    }
    expect(reads, 'the scan still finds the held reads').toBeGreaterThanOrEqual(2)
    expect(offenders, 'size it with answerMarginMs(host, budget) and note it with noteHeldRead (host-answer-margin.ts)').toEqual([])
  })

  it('the patterns see the old shape', () => {
    expect(FIXED[0]!.test("    return { reply: await readJob(conn, host, caller.taskId, { jobId }, wait + Math.min(REPLY_MARGIN_MS, Math.max(2_000, budgetLeft(caller, since) - wait))) }")).toBe(true)
    expect(FIXED[0]!.test('  }, wait + Math.min(REPLY_MARGIN_MS, Math.max(2_000, budgetLeft(caller, t0) - wait)))')).toBe(true)
    expect(FIXED[0]!.test('  }, wait + Math.max(2000, budgetLeft(caller, start) - wait))')).toBe(true)
    expect(FIXED[1]!.test('  const wait = Math.min(asked, budgetLeft(caller, start) - 2000)')).toBe(true)
    // waitOnJob's reads, sized by a `within` readOn already cut: not this shape.
    expect(FIXED[0]!.test('    const timeout = wait + Math.min(REPLY_MARGIN_MS, Math.max(2_000, budgetLeft(caller, opts.since) - wait))')).toBe(false)
    expect(FIXED[1]!.test('  const wait = asked > 0 ? Math.max(0, Math.min(asked, most, budgetLeft(caller, t0) - 2_000)) : 0')).toBe(true)
  })
})
