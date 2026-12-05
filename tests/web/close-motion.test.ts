/**
 * The plan of one thread card's close (web/src/components/org/close-motion.ts, experiment
 * threads_close_motion): a grey box within 80 ms that stands still as his placeholder for 3 s, then
 * fades out over 230 ms, the cards below gliding up once it is at 0.15 opacity, for a time that grows
 * with the distance so no frame moves a card more than about 20 px; about 3.6 s for a card of 237 px.
 * Reduce Motion keeps the grey box and its hold (they are no motion), then a short fade and nothing
 * slides; motion off plays nothing. Each constant is pinned once, here.
 */
import { describe, expect, it } from 'vitest'
import {
  COVER_OPACITY, FADE_AT_MS, FADE_MS, GLIDE_EASE, GLIDE_MIN_MS, GLIDE_MS_PER_PX, GREY_MS, HOLD_MS, OUT_MS, REDUCED_FADE_MS, SETTLE_GUARD_MS, SETTLE_MAX_MS, WORDS_OPACITY, FLIP_AHEAD_MS,
  bezierOf, boxOpacityAt, closeFrames, closePlan, coverMs, cubicBezier, glideMs, peakStepPx,
} from '../../web/src/components/org/close-motion'
import { EASE, MOTION_MS } from '../../web/src/utils/motion'

describe('the constants, each pinned once', () => {
  it('are the plan the user asked for', () => {
    expect({ GREY_MS, HOLD_MS, OUT_MS, COVER_OPACITY, WORDS_OPACITY, GLIDE_MS_PER_PX, GLIDE_MIN_MS, REDUCED_FADE_MS, SETTLE_GUARD_MS, SETTLE_MAX_MS }).toEqual({
      GREY_MS: 80, HOLD_MS: 3_000, OUT_MS: 230, COVER_OPACITY: 0.15, WORDS_OPACITY: 0.33, GLIDE_MS_PER_PX: 1.35, GLIDE_MIN_MS: 220, REDUCED_FADE_MS: MOTION_MS.fast, SETTLE_GUARD_MS: 500, SETTLE_MAX_MS: 2_000,
    })
    expect(FADE_AT_MS).toBe(GREY_MS + HOLD_MS)
    expect(FADE_MS).toBe(FADE_AT_MS + OUT_MS)
    // It leaves the flow inside the still hold, after the guard for the page's work.
    expect(FLIP_AHEAD_MS).toBe(150)
    expect(FLIP_AHEAD_MS).toBeLessThan(SETTLE_GUARD_MS)
  })
})

describe('the plan of one close', () => {
  it('is a grey box by 80 ms, still for the hold, then fading out over 230 ms', () => {
    expect(boxOpacityAt(0)).toBe(1)
    expect(boxOpacityAt(GREY_MS)).toBe(1)
    // The hold: the box stands still, whole.
    for (let at = GREY_MS; at <= FADE_AT_MS; at += 100) expect(boxOpacityAt(at)).toBe(1)
    expect(boxOpacityAt(FADE_AT_MS)).toBe(1)
    expect(boxOpacityAt(FADE_MS)).toBe(0)
    // Never standing still once it starts to fade.
    for (let at = FADE_AT_MS + 10; at <= FADE_MS; at += 10) expect(boxOpacityAt(at)).toBeLessThan(boxOpacityAt(at - 10))
  })

  it('lets the cards below start only once the box is at 0.15 opacity, after the hold', () => {
    expect(coverMs()).toBeCloseTo(GREY_MS + HOLD_MS + OUT_MS * (1 - COVER_OPACITY), 5)
    expect(coverMs()).toBeCloseTo(3_275.5, 5)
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

  it('takes about 3.6 s in all for a card of 237 px', () => {
    const plan = closePlan(237, 'full')!
    expect(plan).toMatchObject({ grey: true, holdMs: HOLD_MS, fadeAtMs: FADE_AT_MS, fadeMs: FADE_MS })
    expect(plan.coverMs).toBeCloseTo(3_275.5, 5)
    expect(plan.glideMs).toBeCloseTo(320, 0)
    expect(plan.totalMs).toBeGreaterThan(3_580)
    expect(plan.totalMs).toBeLessThan(3_610)
  })

  it('a close that moves nothing (the last card) ends with its fade', () => {
    expect(closePlan(0, 'full')).toMatchObject({ glideMs: 0, totalMs: FADE_MS })
    expect(closePlan(0.3, 'full')!.glideMs).toBe(0)
  })

  it('Reduce Motion: the grey box and its hold stay, then the short fade, and nothing glides', () => {
    for (const d of [0, 237, 900]) {
      expect(closePlan(d, 'reduced')).toEqual({
        grey: true, holdMs: HOLD_MS, fadeAtMs: FADE_AT_MS, fadeMs: FADE_AT_MS + REDUCED_FADE_MS,
        coverMs: FADE_AT_MS + REDUCED_FADE_MS, glideMs: 0, totalMs: FADE_AT_MS + REDUCED_FADE_MS,
      })
    }
  })

  it('motion off (a browser under automation): nothing plays', () => {
    expect(closePlan(237, 'off')).toBeNull()
  })
})

describe('the keyframes', () => {
  it('a grey box with its words at a third by 80 ms, standing still until the fade, then fading out whole', () => {
    const plan = closePlan(237, 'full')!
    const f = closeFrames(plan)
    const k = GREY_MS / FADE_MS
    const h = FADE_AT_MS / FADE_MS
    expect(f.grey).toEqual([{ opacity: 0 }, { offset: k, opacity: 1 }, { opacity: 1 }])
    expect(f.words).toEqual([{ opacity: 1 }, { offset: k, opacity: WORDS_OPACITY }, { opacity: WORDS_OPACITY }])
    expect(f.box).toEqual([{ opacity: 1 }, { offset: h, opacity: 1 }, { opacity: 0 }])
    expect(WORDS_OPACITY).toBeCloseTo(1 / 3, 1)
  })

  it('Reduce Motion: the same grey box and hold, only its fade is shorter', () => {
    const plan = closePlan(237, 'reduced')!
    const f = closeFrames(plan)
    expect(f.box).toEqual([{ opacity: 1 }, { offset: FADE_AT_MS / plan.fadeMs, opacity: 1 }, { opacity: 0 }])
    expect(f.grey).toEqual([{ opacity: 0 }, { offset: GREY_MS / plan.fadeMs, opacity: 1 }, { opacity: 1 }])
  })

  it('animates opacity only: nothing the compositor cannot run alone', () => {
    for (const mode of ['full', 'reduced'] as const) {
      const f = closeFrames(closePlan(237, mode)!)
      for (const k of [...f.box, ...f.grey, ...f.words]) for (const p of Object.keys(k)) expect(['offset', 'opacity']).toContain(p)
    }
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
