/**
 * No glide of a list runs longer than its cap (2026-12-09, measured on the live build: a focus's
 * jump of 36,570 px was glided back over 49 s, the card it asked for out of view all that time).
 * No glide plays longer than GLIDE_MAX_MS; a correction of the rows' place past GLIDE_MAX_PX (the
 * keeper's room glide) takes its place at once, and the rows below a card that leaves glide faster
 * (a jump would draw them over the card's copy holding its place: thread-close-keeps-copies.spec.ts).
 *
 * Every glide takes its length from close-motion.ts glideMs: the room's glide (room-glide.ts
 * glideRows, through glideOn), a follower's glide after a card left (leave-glide.ts glideOf) and the
 * close's plan (closePlan). Each is driven here over distances from a pixel to tens of thousands. The
 * guard at the end reads web/src: a new file that glides (GLIDE_EASE) or takes a glide's length
 * (glideMs) fails until its distance function is driven here too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { GLIDE_MAX_MS, GLIDE_MAX_PX, GLIDE_MIN_MS, GLIDE_MS_PER_PX, closePlan, glideMs, pastGlideCap, peakStepPx } from '../../web/src/components/org/close-motion'
import { glideOf, type Spot } from '../../web/src/components/org/leave-glide'

vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const DISTANCES = [1, 24, 237, 600, GLIDE_MAX_PX - 1, GLIDE_MAX_PX, GLIDE_MAX_PX + 1, 1_600, 4_000, 36_570]
const past = (d: number) => Math.abs(d) > GLIDE_MAX_PX

describe('the cap', () => {
  it('is about a screen and about a second, at the speed of every glide', () => {
    expect(GLIDE_MAX_PX).toBe(900)
    expect(GLIDE_MAX_MS).toBe(GLIDE_MAX_PX * GLIDE_MS_PER_PX)
    expect(GLIDE_MAX_MS).toBeGreaterThan(GLIDE_MIN_MS)
    expect(GLIDE_MAX_MS).toBeLessThanOrEqual(1_500)
  })

  it('glideMs: within the cap it grows with the distance; past it GLIDE_MAX_MS', () => {
    for (const d of [...DISTANCES, ...DISTANCES.map((x) => -x)]) {
      // A planned length worked out from the distance, not a clock read.
      const planned = glideMs(d)
      expect(planned, `${d} px`).toBeLessThanOrEqual(GLIDE_MAX_MS)
      if (past(d)) expect(planned, `${d} px`).toBe(GLIDE_MAX_MS)
      else expect(planned, `${d} px`).toBe(Math.max(GLIDE_MIN_MS, Math.abs(d) * GLIDE_MS_PER_PX))
      expect(pastGlideCap(d), `${d} px`).toBe(past(d))
    }
  })

  it('closePlan: the cards below glide, never longer than the cap', () => {
    for (const d of DISTANCES) {
      const plan = closePlan(d, 'full')!
      expect(plan.glideMs, `${d} px`).toBe(glideMs(d))
      expect(plan.totalMs, `${d} px`).toBeLessThanOrEqual(Math.max(plan.fadeMs, plan.coverMs + GLIDE_MAX_MS))
    }
  })

  it('peakStepPx: within the cap no frame moves a card more than about 20 px', () => {
    for (const d of DISTANCES.filter((x) => !past(x))) expect(peakStepPx(d), `${d} px`).toBeLessThanOrEqual(20.5)
  })

  it('glideOf: a follower glides over any distance, never longer than the cap', () => {
    const follower = (top: number, height: number) => ({ getBoundingClientRect: () => ({ top, bottom: top + height }), contains: () => false }) as unknown as HTMLElement
    for (const d of DISTANCES) {
      const was: Spot = { top: 100 + d, bottom: 100 + d + 80, probe: null, probeTop: 0 }
      const g = glideOf(follower(100, 80), was)
      const planned = g!.ms
      expect(planned, `${d} px`).toBe(glideMs(d))
      expect(planned, `${d} px`).toBeLessThanOrEqual(GLIDE_MAX_MS)
    }
  })
})

describe('the room glide (room-glide.ts glideRows, glideOn)', () => {
  const { document } = parseHTML('<!doctype html><html><body></body></html>')
  const realHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement
  const realStyle = (globalThis as { getComputedStyle?: unknown }).getComputedStyle
  let glide: typeof import('../../web/src/hooks/room-glide')
  beforeAll(async () => {
    ;(globalThis as { HTMLElement?: unknown }).HTMLElement = document.defaultView!.HTMLElement
    ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = () => ({ translate: 'none' })
    glide = await import('../../web/src/hooks/room-glide')
  })
  afterAll(() => {
    ;(globalThis as { HTMLElement?: unknown }).HTMLElement = realHTMLElement
    ;(globalThis as { getComputedStyle?: unknown }).getComputedStyle = realStyle
  })
  const box = () => {
    const b = document.createElement('div')
    for (let i = 0; i < 2; i++) {
      const el = document.createElement('div') as unknown as HTMLElement & { animate: unknown }
      el.getClientRects = (() => [{ top: 0 }]) as unknown as HTMLElement['getClientRects']
      el.animate = (_f: Keyframe[], o: KeyframeAnimationOptions) => ({ ms: Number(o.duration), playState: 'running', finish() {} })
      b.appendChild(el)
    }
    return b as unknown as HTMLElement
  }

  it('glides within the cap, starts none past it', () => {
    for (const d of [...DISTANCES, ...DISTANCES.map((x) => -x)]) {
      const started = glide.glideRows(box(), d) as unknown as Array<{ ms: number }>
      if (past(d)) expect(started, `${d} px`).toEqual([])
      else expect(started.map((a) => a.ms), `${d} px`).toEqual([glideMs(d), glideMs(d)])
      expect((glide.glideOn([], box(), d) as unknown as Array<{ ms: number }>).every((a) => a.ms <= GLIDE_MAX_MS), `${d} px`).toBe(true)
    }
  })
})

describe('every glide is driven here', () => {
  /** A file of web/src that glides or takes a glide's length → the case above that drives it. */
  const DRIVEN: Record<string, string> = {
    'web/src/components/org/close-motion.ts': 'glideMs, closePlan, peakStepPx: the cap itself',
    'web/src/hooks/room-glide.ts': 'glideRows and glideOn: the room glide',
    'web/src/components/org/leave-glide.ts': 'glideOf: a follower after a card left',
    'web/src/components/org/leave-motion-run.ts': 'plays glideOf\'s glides; glideMs only bounds its settle clock',
  }
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) ? [path.join(dir, e.name)] : []))

  it('every file that glides (GLIDE_EASE) or takes a glide\'s length (glideMs) is listed', () => {
    const root = process.cwd()
    const found = files(path.join(root, 'web/src'))
      .filter((f) => /\bglideMs\b|\bGLIDE_EASE\b|\bGLIDE_MS_PER_PX\b/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f).split(path.sep).join('/'))
      .sort()
    expect(found, 'a new glide: drive its distance function in this file and list it in DRIVEN').toEqual(Object.keys(DRIVEN).sort())
  })
})
