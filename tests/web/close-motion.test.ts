/**
 * The plan of one thread card's close (web/src/components/org/close-motion.ts, experiment
 * threads_close_motion): the numbers of the prototype the user picked (a grey box within 80 ms,
 * fading out over 230 ms, the cards below gliding up once it is at 0.15 opacity, for a time that
 * grows with the distance so no frame moves a card more than about 20 px; about 0.59 s for a card of
 * 237 px), Reduce Motion (a fade alone, nothing slides) and motion off (nothing plays).
 */
import { describe, expect, it } from 'vitest'
import {
  COVER_OPACITY, FADE_MS, GLIDE_EASE, GLIDE_MIN_MS, GREY_MS, OUT_MS, REDUCED_FADE_MS, WORDS_OPACITY,
  bezierOf, boxOpacityAt, closeFrames, closePlan, coverMs, cubicBezier, glideMs, peakStepPx,
} from '../../web/src/components/org/close-motion'
import { EASE, MOTION_MS } from '../../web/src/utils/motion'

describe('the plan of one close', () => {
  it('turns grey by 80 ms and fades out over the next 230 ms', () => {
    expect(GREY_MS).toBe(80)
    expect(OUT_MS).toBe(230)
    expect(FADE_MS).toBe(310)
    expect(boxOpacityAt(0)).toBe(1)
    expect(boxOpacityAt(GREY_MS)).toBe(1)
    expect(boxOpacityAt(FADE_MS)).toBe(0)
    // Never standing still once it starts to fade.
    for (let at = GREY_MS + 10; at <= FADE_MS; at += 10) expect(boxOpacityAt(at)).toBeLessThan(boxOpacityAt(at - 10))
  })

  it('lets the cards below start only once the box is at 0.15 opacity', () => {
    expect(COVER_OPACITY).toBe(0.15)
    expect(coverMs()).toBeCloseTo(275.5, 5)
    expect(boxOpacityAt(coverMs())).toBeCloseTo(COVER_OPACITY, 5)
    expect(boxOpacityAt(coverMs() - 5)).toBeGreaterThan(COVER_OPACITY)
  })

  it('glides for a time that grows with the distance, at least 220 ms', () => {
    expect(glideMs(0)).toBe(GLIDE_MIN_MS)
    expect(glideMs(100)).toBe(GLIDE_MIN_MS)
    expect(glideMs(237)).toBeCloseTo(320, 0)
    expect(glideMs(-237)).toBe(glideMs(237))
    expect(glideMs(1000)).toBe(1350)
  })

  it('takes about 0.59 s in all for a card of 237 px', () => {
    const plan = closePlan(237, 'full')!
    expect(plan).toMatchObject({ grey: true, fadeMs: 310 })
    expect(plan.coverMs).toBeCloseTo(275.5, 5)
    expect(plan.glideMs).toBeCloseTo(320, 0)
    expect(plan.totalMs).toBeGreaterThan(580)
    expect(plan.totalMs).toBeLessThan(610)
  })

  it('a close that moves nothing (the last card) ends with its fade', () => {
    expect(closePlan(0, 'full')).toMatchObject({ glideMs: 0, totalMs: FADE_MS })
    expect(closePlan(0.3, 'full')!.glideMs).toBe(0)
  })

  it('a card held for the pointer starts to close up at once when he leaves', () => {
    const plan = closePlan(237, 'full', true)!
    expect(plan.coverMs).toBe(0)
    expect(plan.totalMs).toBeCloseTo(glideMs(237), 5)
  })

  it('Reduce Motion: the card only fades, for MOTION_MS.fast, and nothing glides', () => {
    expect(REDUCED_FADE_MS).toBe(MOTION_MS.fast)
    for (const d of [0, 237, 900]) {
      expect(closePlan(d, 'reduced')).toEqual({ grey: false, fadeMs: 120, coverMs: 120, glideMs: 0, totalMs: 120 })
    }
    expect(closePlan(237, 'reduced', true)).toMatchObject({ coverMs: 0, glideMs: 0 })
  })

  it('motion off (a browser under automation): nothing plays', () => {
    expect(closePlan(237, 'off')).toBeNull()
  })
})

describe('the keyframes', () => {
  it('a grey box with its words at a third, then the whole box fading out', () => {
    const f = closeFrames(closePlan(237, 'full')!)
    const k = GREY_MS / FADE_MS
    expect(f.grey).toEqual([{ opacity: 0 }, { offset: k, opacity: 1 }, { opacity: 1 }])
    expect(f.words).toEqual([{ opacity: 1 }, { offset: k, opacity: WORDS_OPACITY }, { opacity: WORDS_OPACITY }])
    expect(f.box).toEqual([{ opacity: 1 }, { offset: k, opacity: 1 }, { opacity: 0 }])
    expect(WORDS_OPACITY).toBeCloseTo(1 / 3, 1)
  })

  it('Reduce Motion: one fade of the box, no grey and no change of the words', () => {
    expect(closeFrames(closePlan(237, 'reduced')!)).toEqual({ box: [{ opacity: 1 }, { opacity: 0 }], grey: [], words: [] })
  })
})

describe('the glide curve', () => {
  it('is motion.css --ease-glide, slow at both ends and even in the middle', () => {
    expect(GLIDE_EASE).toBe(EASE.glide)
    expect(bezierOf(GLIDE_EASE)).toEqual([0.37, 0, 0.63, 1])
    const ease = cubicBezier(...bezierOf(GLIDE_EASE))
    expect(ease(0)).toBe(0)
    expect(ease(1)).toBe(1)
    expect(ease(0.5)).toBeCloseTo(0.5, 4)
    expect(ease(0.25) + ease(0.75)).toBeCloseTo(1, 4)
    expect(ease(0.1)).toBeLessThan(0.05)
  })

  it('solves a known curve the way the engines do', () => {
    const linear = cubicBezier(0, 0, 1, 1)
    for (const t of [0.1, 0.3, 0.7]) expect(linear(t)).toBeCloseTo(t, 4)
    const easeOut = cubicBezier(...bezierOf(EASE.out))
    expect(easeOut(0.5)).toBeGreaterThan(0.85)
  })

  it('never moves a card more than about 20 px in one frame, at any distance', () => {
    for (const d of [24, 60, 120, 237, 400, 800, 1600, 4000]) {
      expect(peakStepPx(d), `${d} px`).toBeLessThanOrEqual(20.5)
    }
    // The prototype's measure: 19.6 px at its peak for a card of 237 px.
    expect(peakStepPx(237)).toBeGreaterThan(18)
  })
})
