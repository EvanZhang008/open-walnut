/**
 * When the Mac app on Chromium loads a page again (desktop/electron/src/page-rules.ts): the cases of
 * webcontent-policy-tests.swift and webcontent-holds-tests.swift that decide something a person sees.
 */
import { describe, expect, it } from 'vitest'
import { bundleOf, memoryWords, PAGE_RULES, PageJudge, type PageSample, type Verdict } from '../../desktop/electron/src/page-rules.js'

const MIN = 60_000
const T = 1_000 * MIN
const page = (over: Partial<PageSample> = {}): PageSample => ({ mb: 600, ageMs: 60 * MIN, idleMs: 0, visible: true, stale: false, ...over })
const go = (reason: string) => ({ act: 'go', reason })
const wait = (reason: string, why: string) => ({ act: 'wait', reason, why })

describe('a page that stays open for days', () => {
  it('stays as it is while it is small and current', () => {
    expect(new PageJudge().verdict(page({ idleMs: 60 * MIN }), T)).toEqual({ act: 'hold' })
  })

  it('takes a newer build at a real break or off screen, never under the person', () => {
    const j = new PageJudge()
    expect(j.verdict(page({ stale: true, idleMs: 299_000 }), T)).toEqual(wait('stale_bundle', 'user_active'))
    expect(j.verdict(page({ stale: true, idleMs: 300_000 }), T)).toEqual(go('stale_bundle'))
    expect(j.verdict(page({ stale: true, visible: false }), T)).toEqual(go('stale_bundle'))
    expect(j.verdict(page({ stale: true, visible: false, ageMs: MIN }), T)).toEqual(wait('stale_bundle', 'too_young'))
  })

  it('gives a large page a new process only off screen; a very large one at a short pause too', () => {
    const j = new PageJudge()
    expect(j.verdict(page({ mb: 2300, idleMs: 60 * MIN }), T)).toEqual(wait('footprint', 'waits_hidden'))
    expect(j.verdict(page({ mb: 2300, idleMs: 60 * MIN, stale: true }), T)).toEqual(go('stale_bundle'))
    expect(j.verdict(page({ mb: 2300, visible: false }), T)).toEqual(go('footprint'))
    expect(j.verdict(page({ mb: 3600, idleMs: 1000 }), T)).toEqual(wait('footprint_forced', 'user_active'))
    expect(j.verdict(page({ mb: 3600, idleMs: 3000 }), T)).toEqual(go('footprint_forced'))
  })

  it('looks between samples only for a moment that can come at once', () => {
    const j = new PageJudge()
    expect(j.wantsLook(wait('footprint', 'waits_hidden') as Verdict)).toBe(true)
    expect(j.wantsLook(wait('footprint_forced', 'user_active') as Verdict)).toBe(true)
    expect(j.wantsLook(wait('stale_bundle', 'user_active') as Verdict)).toBe(false)
    expect(j.wantsLook(wait('footprint', 'unsaved_work') as Verdict)).toBe(false)
  })

  it('swaps three times an hour at most, and a person who asks is not counted', () => {
    const j = new PageJudge()
    j.swapped(T, false)
    for (let i = 0; i < 3; i++) j.swapped(T + i, true)
    expect(j.verdict(page({ mb: 2300, visible: false }), T + MIN)).toEqual(wait('footprint', 'rate_limited'))
    expect(j.verdict(page({ stale: true, visible: false }), T + MIN)).toEqual(go('stale_bundle'))
    expect(j.verdict(page({ mb: 2300, visible: false }), T + 61 * MIN)).toEqual(go('footprint'))
  })

  it('judges nothing right after the Mac woke', () => {
    const j = new PageJudge()
    j.sampled(T)
    j.sampled(T + 20 * MIN)
    expect(j.verdict(page({ mb: 3600, visible: false }), T + 20 * MIN)).toEqual(wait('footprint_forced', 'just_woke'))
    expect(j.verdict(page({ mb: 3600, visible: false }), T + 21 * MIN)).toEqual(go('footprint_forced'))
  })
})

describe('text a reload would lose', () => {
  const large = page({ mb: 3600, visible: false })

  it('holds the page back however long it stays, and asks again a sample later', () => {
    const j = new PageJudge()
    for (let i = 0; i < 60; i++) {
      const now = T + i * MIN
      expect(j.verdict(large, now)).toEqual(go('footprint_forced'))
      expect(j.answered(true, 'footprint_forced', now)).toEqual(wait('footprint_forced', 'unsaved_work'))
      expect(j.verdict(large, now + 1000)).toEqual(wait('footprint_forced', 'unsaved_work'))
    }
    expect(j.answered(false, 'footprint_forced', T + 61 * MIN)).toEqual(go('footprint_forced'))
  })

  it('a page that never answers holds it for ten minutes, unless it once said it holds text', () => {
    const silent = (j: PageJudge, minutes: number): Verdict => {
      let v: Verdict = { act: 'hold' }
      for (let i = 0; i <= minutes; i++) { j.verdict(large, T + i * MIN); v = j.answered('stuck', 'footprint_forced', T + i * MIN) }
      return v
    }
    expect(silent(new PageJudge(), 9)).toEqual(wait('footprint_forced', 'page_no_answer'))
    expect(silent(new PageJudge(), 10)).toEqual(go('footprint_forced'))
    const said = new PageJudge()
    said.answered(true, 'footprint_forced', T - MIN)
    expect(silent(said, 60)).toEqual(wait('footprint_forced', 'unsaved_work'))
  })
})

describe('the card about memory', () => {
  const held = wait('footprint_forced', 'unsaved_work') as Verdict
  const run = (j: PageJudge, from: number, to: number, mb: number, v: Verdict): boolean[] => {
    const out: boolean[] = []
    for (let t = from; t <= to; t += 30_000) out.push(j.card(mb, v, T + t))
    return out
  }

  it('comes once only the person can end the wait, not on a short spike', () => {
    const j = new PageJudge()
    expect(run(j, 0, 120_000, 3600, held)).not.toContain(true)
    expect(j.card(1600, held, T + 130_000)).toBe(false)
    expect(run(j, 140_000, 260_000, 3600, held)).not.toContain(true)
    expect(j.card(3600, held, T + 290_000)).toBe(true)
    // It stays through a dip, and goes once the page is small again.
    expect(j.card(1900, held, T + 300_000)).toBe(true)
    expect(j.card(900, held, T + 310_000)).toBe(false)
  })

  it('never asks for a page that only waits to leave the screen, and late for one that waits for a pause', () => {
    expect(run(new PageJudge(), 0, 60 * MIN, 2300, wait('footprint', 'waits_hidden') as Verdict)).not.toContain(true)
    const j = new PageJudge()
    expect(run(j, 0, 4.5 * MIN, 3600, wait('footprint_forced', 'user_active') as Verdict)).not.toContain(true)
    expect(j.card(3600, wait('footprint_forced', 'user_active') as Verdict, T + 5 * MIN)).toBe(true)
  })

  it('put off, it comes back only for a page twice as large, or in a new process', () => {
    const j = new PageJudge()
    run(j, 0, 3 * MIN, 3600, held)
    j.cardPutOff()
    expect(run(j, 4 * MIN, 60 * MIN, 3600, held)).not.toContain(true)
    j.reloaded()
    expect(run(j, 61 * MIN, 90 * MIN, 3600, held)).not.toContain(true)
    expect(run(j, 91 * MIN, 95 * MIN, 7100, held)).toContain(true)
    j.swapped(T, true)
    expect(run(j, 100 * MIN, 104 * MIN, 3600, held)).toContain(true)
    // One it did not swap itself (a restart from the menu, a crash) counts the same.
    j.cardPutOff()
    j.newProcess()
    expect(j.card(1600, { act: 'hold' }, T + 105 * MIN)).toBe(false)
    expect(run(j, 106 * MIN, 110 * MIN, 3600, held)).toContain(true)
  })
})

it('reads the build from a page, and nothing from one halfway through a deploy', () => {
  expect(bundleOf('<script type="module" src="/assets/index-SGKAbTQh.js"></script>')).toBe('SGKAbTQh')
  expect(bundleOf('<title>Walnut</title>')).toBeNull()
  expect([memoryWords(980), memoryWords(2458)]).toEqual(['980 MB', '2.4 GB'])
  expect(PAGE_RULES.recycleMB).toBeLessThan(PAGE_RULES.forceMB)
})
