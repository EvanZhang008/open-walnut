/**
 * The plan of one thread card's leave (web/src/components/org/close-motion.ts, experiment
 * threads_close_motion): the card fades out where it stands over 230 ms from the moment it goes (no grey
 * box, no still hold), the cards below gliding up once it is at 0.15 opacity, for a time that grows
 * with the distance so no frame moves a card more than about 20 px up to the cap (GLIDE_MAX_PX), and
 * about 20 px per GLIDE_MAX_PX past it, where the glide plays GLIDE_MAX_MS; about half a second in all for a
 * card of 237 px. Reduce Motion is a short fade and nothing slides; motion off plays nothing. Each
 * constant is pinned once, here.
 */
import { describe, expect, it } from 'vitest'
import {
  COVER_OPACITY, FADE_AT_MS, FADE_MS, GLIDE_EASE, GLIDE_MAX_PX, GLIDE_MIN_MS, GLIDE_MS_PER_PX, OUT_MS, REDUCED_FADE_MS, SETTLE_MAX_MS, FLIP_AHEAD_MS,
  bezierOf, boxOpacityAt, closeFrames, closePlan, coverMs, cubicBezier, glideMs, peakStepPx,
} from '../../web/src/components/org/close-motion'
import * as closeMotion from '../../web/src/components/org/close-motion'
import { EASE, MOTION_MS } from '../../web/src/utils/motion'

describe('the constants, each pinned once', () => {
  it('are the plan the user asked for', () => {
    expect({ OUT_MS, COVER_OPACITY, GLIDE_MS_PER_PX, GLIDE_MIN_MS, REDUCED_FADE_MS, SETTLE_MAX_MS }).toEqual({
      OUT_MS: 230, COVER_OPACITY: 0.15, GLIDE_MS_PER_PX: 1.35, GLIDE_MIN_MS: 220, REDUCED_FADE_MS: MOTION_MS.fast, SETTLE_MAX_MS: 2_000,
    })
    // The fade starts at the leave: nothing stands still before it.
    expect(FADE_AT_MS).toBe(0)
    expect(FADE_MS).toBe(FADE_AT_MS + OUT_MS)
    // It leaves the flow as its fade starts (FLIP_AHEAD_MS before it at most).
    expect(FLIP_AHEAD_MS).toBe(150)
  })

  it('has no grey box and no hold any more', () => {
    for (const gone of ['GREY_MS', 'HOLD_MS', 'releasePlan']) expect(closeMotion, gone).not.toHaveProperty(gone)
  })
})

describe('the plan of one close', () => {
  it('is a plain fade from the leave, over 230 ms, never standing still', () => {
    expect(boxOpacityAt(0)).toBe(1)
    expect(boxOpacityAt(FADE_AT_MS)).toBe(1)
    expect(boxOpacityAt(FADE_MS)).toBe(0)
    expect(boxOpacityAt(OUT_MS / 2)).toBeCloseTo(0.5, 5)
    for (let at = FADE_AT_MS + 10; at <= FADE_MS; at += 10) expect(boxOpacityAt(at)).toBeLessThan(boxOpacityAt(at - 10))
  })

  it('lets the cards below start only once the card is at 0.15 opacity', () => {
    expect(coverMs()).toBeCloseTo(OUT_MS * (1 - COVER_OPACITY), 5)
    expect(coverMs()).toBeCloseTo(195.5, 5)
    expect(boxOpacityAt(coverMs())).toBeCloseTo(COVER_OPACITY, 5)
    expect(boxOpacityAt(coverMs() - 5)).toBeGreaterThan(COVER_OPACITY)
  })

  it('glides for a time that grows with the distance, at least 220 ms', () => {
    expect(glideMs(0)).toBe(GLIDE_MIN_MS)
    expect(glideMs(100)).toBe(GLIDE_MIN_MS)
    expect(glideMs(237)).toBeCloseTo(320, 0)
    expect(glideMs(-237)).toBe(glideMs(237))
    expect(glideMs(900)).toBe(1215)
    // Never longer than the cap: a taller card's followers glide faster (glide-cap.test.ts).
    expect(glideMs(1000)).toBe(1215)
  })

  it('takes about half a second in all for a card of 237 px: the fade, then the glide once it is faint', () => {
    const plan = closePlan(237, 'full')!
    expect(plan).toEqual({ fadeAtMs: 0, fadeMs: FADE_MS, coverMs: coverMs(), glideMs: glideMs(237), totalMs: coverMs() + glideMs(237) })
    expect(plan.coverMs).toBeCloseTo(195.5, 5)
    expect(plan.glideMs).toBeCloseTo(320, 0)
    expect(plan.totalMs).toBeGreaterThan(505)
    expect(plan.totalMs).toBeLessThan(525)
    // Nothing waits before the card starts to go, and the cards below hold still until it is faint.
    expect(plan.fadeAtMs).toBe(0)
    expect(plan.coverMs).toBeLessThan(plan.fadeMs)
  })

  it('has no grey phase and no hold in its plan', () => {
    for (const mode of ['full', 'reduced'] as const) {
      const plan = closePlan(237, mode)!
      expect(plan).not.toHaveProperty('grey')
      expect(plan).not.toHaveProperty('holdMs')
    }
  })

  it('a close that moves nothing (the last card) ends with its fade', () => {
    expect(closePlan(0, 'full')).toMatchObject({ glideMs: 0, totalMs: FADE_MS })
    expect(closePlan(0.3, 'full')!.glideMs).toBe(0)
  })

  it('Reduce Motion: a short fade where it stands and nothing glides', () => {
    for (const d of [0, 237, 900]) {
      expect(closePlan(d, 'reduced')).toEqual({
        fadeAtMs: FADE_AT_MS, fadeMs: FADE_AT_MS + REDUCED_FADE_MS,
        coverMs: FADE_AT_MS + REDUCED_FADE_MS, glideMs: 0, totalMs: FADE_AT_MS + REDUCED_FADE_MS,
      })
    }
  })

  it('motion off (a browser under automation): nothing plays', () => {
    expect(closePlan(237, 'off')).toBeNull()
  })
})

describe('the keyframes', () => {
  it('is one list: the card as a whole fading out from the leave', () => {
    const f = closeFrames(closePlan(237, 'full')!)
    expect(f).toEqual([{ opacity: 1 }, { opacity: 0 }])
  })

  it('Reduce Motion: the same one fade, only shorter (its length is the animation duration)', () => {
    const plan = closePlan(237, 'reduced')!
    expect(closeFrames(plan)).toEqual([{ opacity: 1 }, { opacity: 0 }])
    expect(plan.fadeMs).toBe(REDUCED_FADE_MS)
  })

  it('a fade that starts later keeps the card whole until then', () => {
    const plan = { ...closePlan(237, 'full')!, fadeAtMs: 100, fadeMs: 330 }
    expect(closeFrames(plan)).toEqual([{ opacity: 1 }, { offset: 100 / 330, opacity: 1 }, { opacity: 0 }])
  })

  it('animates opacity only: nothing the compositor cannot run alone', () => {
    for (const mode of ['full', 'reduced'] as const) {
      for (const k of closeFrames(closePlan(237, mode)!)) for (const p of Object.keys(k)) expect(['offset', 'opacity']).toContain(p)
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

  it('never moves a card more than about 20 px in one frame, up to the cap', () => {
    for (const d of [24, 60, 120, 237, 400, 800, 900]) {
      expect(peakStepPx(d), `${d} px`).toBeLessThanOrEqual(20.5)
    }
    // The prototype's measure: 19.6 px at its peak for a card of 237 px.
    expect(peakStepPx(237)).toBeGreaterThan(18)
  })

  it('past the cap, moves a card about 20 px a frame for every GLIDE_MAX_PX of the distance, no more', () => {
    // The glide plays GLIDE_MAX_MS whatever the distance, so its step grows with it (close-motion.ts header).
    for (const d of [1_600, 4_000]) {
      expect(peakStepPx(d), `${d} px`).toBeLessThanOrEqual((20.5 * d) / GLIDE_MAX_PX)
      expect(peakStepPx(d), `${d} px`).toBeCloseTo((peakStepPx(GLIDE_MAX_PX) * d) / GLIDE_MAX_PX, 6)
    }
    expect(peakStepPx(1_600)).toBeLessThan(37)
    expect(peakStepPx(4_000)).toBeLessThan(92)
  })
})
