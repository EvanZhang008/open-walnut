/**
 * What the close-motion specs share (thread-close-motion.spec.ts, thread-close-motion-surfaces.spec.ts):
 * the task's threads written through the API, a frame-by-frame record of where things are drawn, and
 * the numbers read from it.
 */
import os from 'node:os'
import { expect, test, type APIRequestContext, type Browser, type Locator, type Page } from '@playwright/test'
import { cssColorToRgba } from './css-color'
import { boundsFrom, installEventStart, sayStart, type Bounds, type EventStartFrom, type EventStartPage } from './event-start'
import { COVER_OPACITY, FADE_AT_MS, FADE_MS, GLIDE_EASE, SETTLE_MAX_MS, bezierOf, coverMs, cubicBezier, glideMs } from '../../../web/src/components/org/close-motion'

export const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
export const OUT = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/closemotion`

export async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** One task's threads, written as the user's messages and its session's answers. */
export function threadsOf(ids: { task: string; sid: string }) {
  const url = () => `/api/v1/tasks/${ids.task}/threads`
  /** A thread from his message, answered with a short summary: a card with Acknowledge. */
  async function answered(request: APIRequestContext, name: string): Promise<string> {
    const { thread } = await call<{ thread: { id: string } }>(request, 'post', url(), { text: `How is the ${name} doing ${STAMP}?` })
    await call(request, 'patch', `${url()}/${thread.id}`, { title: `The ${name} ${STAMP}`, reply: `The ${name} is checked: all fine, nothing else needed. It was looked at twice this week.`, state: 'answered' }, ids.sid)
    return thread.id
  }
  /** Every open thread of the task closed, so each check starts from its own cards only. */
  async function closeAll(request: APIRequestContext): Promise<void> {
    const file = await (await request.get(url())).json() as { threads: Array<{ id: string; closed?: unknown }> }
    for (const t of file.threads) if (!t.closed) await call(request, 'patch', `${url()}/${t.id}`, { close: 'acked' })
  }
  async function fresh(request: APIRequestContext, label: string, n: number): Promise<string[]> {
    await closeAll(request)
    const made: string[] = []
    for (let i = 0; i < n; i++) made.push(await answered(request, `${label} ${['fence', 'lamp', 'roof', 'gate', 'shed', 'well', 'barn', 'path'][i]}`))
    return made
  }
  return { url, answered, closeAll, fresh }
}

/** `paint`: the fill's colour as the browser wrote it; `color`: its sRGB channels, read from it when the frames come back (stopFrames). */
/** A copy as a frame drew it; `clock`: where its own fade stood (ms from the close), the plan's clock. */
export interface Ghost { id: string | null; top: number; bottom: number; opacity: number; drawn?: number; fill: number | null; paint?: string | null; color: number[] | null; under?: boolean | null; clock?: number | null }
export interface Frame {
  at: number
  /** Where each tracked thing is drawn (its top), null when it is not drawn. */
  cards: Record<string, number | null>
  ghosts: Ghost[]
  scrollTop: number
  active?: { inPane: boolean; visible: boolean; testid: string | null; tag: string } | null
  /** How opaque each tracked thing is drawn (its opacity times its boxes'). */
  opacity?: Record<string, number | null>
}
/**
 * `t0From`: where the press's time was read (event-start.ts); from 'listener' the times from it are
 * lower bounds. `sentAt`: the page's clock just before the press was sent (clickAt), for the upper one.
 */
export interface Rec { t0: number; t0From?: EventStartFrom; sentAt?: number; frames: Frame[] }

/**
 * Page side, for any surface: every frame (read at its rAF stamp), the top of the first element each
 * selector of `tracks` finds (live ones only, unless its name starts with ~), every card on its way
 * out in the page, and the scroll of `box` (or of the box `scrollOf` scrolls in). With `glass`, each
 * copy is checked to be drawn under that element where the two overlap (the hit test follows the
 * paint order: the copy is made hit-testable for the moment it is read). With `focusIn`, where the
 * focus is: in that element, and in view in the scroll box. The press (a click, or Enter) starts the clock.
 */
/** The page this test's last record was taken on: a retake moves its pointer off every list first. */
let lastPage: { page: Page; testId: string } | null = null

export async function watchFrames(page: Page, tracks: Record<string, string>, opts: { box?: string; scrollOf?: string; glass?: string; focusIn?: string } = {}): Promise<void> {
  lastPage = { page, testId: test.info().testId }
  await installEventStart(page)
  await page.evaluate(({ tracks, box, scrollOf, glass, focusIn }) => {
    const rec = { t0: 0, t0From: 'event' as EventStartFrom, frames: [] as unknown[], stop: false }
    ;(window as unknown as { __cm: typeof rec }).__cm = rec
    // On the page's clock (event-start.ts): macOS WebKit under automation stamps events on another,
    // which once left every frame "before" the press and a close read as 700 ms without a frame.
    const start = (e: Event) => {
      if (rec.t0 || !(e.type === 'click' || (e as KeyboardEvent).key === 'Enter')) return
      const s = (window as unknown as EventStartPage).__walnutEventStart(e)
      rec.t0 = s.t0
      rec.t0From = s.from
    }
    document.addEventListener('click', start, true)
    document.addEventListener('keydown', start, true)
    let b: HTMLElement | null = box ? document.querySelector<HTMLElement>(box) : null
    if (!b && scrollOf) {
      b = document.querySelector<HTMLElement>(scrollOf)?.parentElement ?? null
      while (b && !/auto|scroll/.test(getComputedStyle(b).overflowY)) b = b.parentElement
    }
    const pane = focusIn ? document.querySelector(focusIn) : null
    const visible = (el: Element | null) => !!el && el.getClientRects().length > 0
    const tick = (ts: number) => {
      if (rec.stop) return
      const cards: Record<string, number | null> = {}
      const opacity: Record<string, number | null> = {}
      for (const [name, sel] of Object.entries(tracks)) {
        // A name starting with ~ follows the thing on its way out too (a group's head leaving with its card).
        const el = Array.from(document.querySelectorAll(sel)).find((e) => visible(e) && (name.startsWith('~') || !e.closest('[data-leaving]'))) ?? null
        cards[name] = el ? el.getBoundingClientRect().top : null
        // As drawn: its own opacity times every box's around it.
        let o: number | null = el ? 1 : null
        for (let n: Element | null = el; n && o !== null; n = n.parentElement) o *= Number(getComputedStyle(n).opacity)
        opacity[name] = o
      }
      const g = glass ? document.querySelector(glass) : null
      const gr = g?.getBoundingClientRect()
      const ghosts = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="thread-leaving"]')).map((el) => {
        const fill = el.querySelector('.thread-leaving-fill')
        // The grey box as he sees it: the grey layer, where it has one. A surface's copy (the chat's top,
        // taken over a frame after its card went) holds the card's grey box and the surface's own head
        // around it, which looks as it did; its outer box is no grey box of its own.
        const r = (fill ?? el).getBoundingClientRect()
        const paint = fill ? getComputedStyle(fill).backgroundColor : null
        let under: boolean | null = null
        if (g && gr && r.bottom > gr.top + 1 && r.top < gr.bottom - 1) {
          const x = Math.max(r.left, gr.left) + 6
          const y = (Math.max(r.top, gr.top) + Math.min(r.bottom, gr.bottom)) / 2
          const was = { inert: el.inert, pe: el.style.pointerEvents }
          el.inert = false
          el.style.pointerEvents = 'auto'
          el.querySelectorAll<HTMLElement>('*').forEach((c) => { c.dataset.cmPe = c.style.pointerEvents; c.style.pointerEvents = 'auto' })
          const stack = document.elementsFromPoint(x, y)
          el.querySelectorAll<HTMLElement>('*').forEach((c) => { c.style.pointerEvents = c.dataset.cmPe ?? ''; delete c.dataset.cmPe })
          el.inert = was.inert
          el.style.pointerEvents = was.pe
          const gi = stack.findIndex((e) => g.contains(e))
          const ci = stack.findIndex((e) => el.contains(e))
          under = gi >= 0 && (ci < 0 || gi < ci)
        }
        return {
          id: el.dataset.leavingId ?? el.querySelector('[data-leaving-id]')?.getAttribute('data-leaving-id') ?? null,
          top: r.top, bottom: r.bottom, opacity: Number(getComputedStyle(el).opacity),
          // The card as drawn: the faintest of it and the copies in it, each times every box around it.
          drawn: Math.min(...[el, ...Array.from(el.querySelectorAll('[data-testid="thread-leaving"], [data-leaving-id]'))].map((c) => {
            let o = 1
            for (let n: Element | null = c; n; n = n.parentElement) o *= Number(getComputedStyle(n).opacity)
            return o
          })),
          fill: fill ? Number(getComputedStyle(fill).opacity) : null, paint, color: null, under,
          clock: (() => { const a = el.getAnimations().find((x) => x.effect instanceof KeyframeEffect && x.effect.getKeyframes().length > 0); return a && a.currentTime !== null ? Number(a.currentTime) : null })(),
        }
      })
      let active: unknown
      if (pane) {
        const a = document.activeElement as HTMLElement | null
        const ar = a && a !== document.body ? a.getBoundingClientRect() : null
        const br = b?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
        active = a && ar ? { tag: a.tagName, testid: a.dataset.testid ?? null, inPane: pane.contains(a), visible: ar.height > 0 && ar.top >= Math.max(br.top, 0) && ar.bottom <= Math.min(br.bottom, window.innerHeight) } : null
      }
      rec.frames.push({ at: ts, cards, opacity, ghosts, scrollTop: b ? b.scrollTop : 0, ...(pane ? { active } : {}) })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { tracks, box: opts.box ?? null, scrollOf: opts.scrollOf ?? null, glass: opts.glass ?? null, focusIn: opts.focusIn ?? null })
}
/** Ends the record; `sentAt`, what clickAt gave for the press that started it. */
export async function stopFrames(page: Page, sentAt?: number): Promise<Rec> {
  const rec = await page.evaluate(() => {
    const r = (window as unknown as { __cm: Rec & { stop: boolean } }).__cm
    r.stop = true
    return { t0: r.t0, t0From: r.t0From, frames: r.frames }
  })
  sayStart('the close motion\'s frames', rec.t0From)
  if (sentAt !== undefined) Object.assign(rec, { sentAt })
  // The page records the fill as the browser wrote it; the one colour reader turns it into sRGB here.
  for (const f of rec.frames) for (const g of f.ghosts ?? []) g.color = g.paint ? cssColorToRgba(g.paint).slice(0, 3) : null
  return rec
}

export const since = (r: Rec, f: Frame) => f.at - r.t0
/** A frame's time from the press at both ends of what is known of it (no upper bound: NaN, no conclusion). */
export const sinceBounds = (r: Rec, f: Frame): Bounds => boundsFrom({ t0: r.t0, from: r.t0From }, f.at, r.sentAt)
/** The frames after the press at both ends: from the listener, `lower` starts at its handler and `upper` at the read before the send, so what was drawn while the press waited is in it. */
export function framesAfterPress(r: Rec): { lower: Frame[]; upper: Frame[] } {
  const lower = r.frames.filter((f) => since(r, f) > 0)
  return { lower, upper: r.t0From === 'listener' ? r.frames.filter((f) => f.at > (r.sentAt ?? -Infinity)) : lower }
}
export const maxMove = (r: Rec, id: string) => {
  const tops = r.frames.map((f) => f.cards[id]).filter((x): x is number => typeof x === 'number')
  return tops.length ? Math.max(...tops.map((t) => Math.abs(t - tops[0]!))) : 0
}
/** The longest wait between two frames from the action on (the page's own work), in ms. */
export const longestFrame = (r: Rec) => Math.max(0, ...r.frames.slice(1).map((f, i) => (f.at >= r.t0 ? f.at - r.frames[i]!.at : 0)))
export const scrollJump = (r: Rec) => Math.max(...r.frames.map((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop)))
/** The fastest a card moved between two frames (px/ms): a longer frame counts by its length. */
export function peakSpeed(r: Rec, id: string): number {
  let peak = 0
  for (let i = 1; i < r.frames.length; i++) {
    const a = r.frames[i - 1]!, b = r.frames[i]!
    const ta = a.cards[id], tb = b.cards[id]
    if (typeof ta !== 'number' || typeof tb !== 'number' || b.at <= a.at) continue
    peak = Math.max(peak, Math.abs(tb - ta) / Math.max(1, b.at - a.at))
  }
  return peak
}
/**
 * The plan's fastest speed for a glide of `distance` px (px/ms): the glide curve's steepest slope
 * over its length (close-motion.ts). From 163 px on the length grows with the distance, so it is
 * 1.18 px/ms whatever the distance (19.6 px a 60 Hz frame); below that, slower.
 */
export function planSpeed(distance: number): number {
  const ease = cubicBezier(...bezierOf(GLIDE_EASE))
  let slope = 0
  for (let t = 0; t < 1; t += 0.001) slope = Math.max(slope, (ease(t + 0.001) - ease(t)) / 0.001)
  return (slope * Math.abs(distance)) / glideMs(distance)
}
/**
 * How much faster than its plan a measured glide may read. rAF stamps jitter against the
 * animation's own clock (macOS WebKit, 2026-12-02: 1.10 times the plan once, 1.00 on the retry, for
 * the same 263 px glide; Chromium reads 1.00), so the margin is a quarter. A jump still fails: a row
 * drawn at its place in one frame instead of gliding moves its whole distance in one frame (263 px:
 * 13 times the plan), and any jump of more than 5 px in one 60 Hz frame on top of the glide's peak
 * reads over it.
 */
export const GLIDE_SPEED_MARGIN = 1.25
/** A card glided no faster than its plan for the way it went (its distance: the most it moved). */
export function expectGlide(r: Rec, id: string): { peakPxMs: number; planPxMs: number } {
  const peak = peakSpeed(r, id), plan = planSpeed(maxMove(r, id))
  expect(peak, `${id}: ${peak.toFixed(2)} px/ms at its fastest, the plan ${plan.toFixed(2)} px/ms for ${Math.round(maxMove(r, id))} px (at most ${GLIDE_SPEED_MARGIN} times)`).toBeLessThanOrEqual(plan * GLIDE_SPEED_MARGIN)
  return { peakPxMs: +peak.toFixed(3), planPxMs: +plan.toFixed(3) }
}
/** When the close was over: no copy left and the card below at rest. */
export const goneAt = (r: Rec, below?: string): number => goneBounds(r, below).lower
/** The same at both ends of what is known of the press's time. */
export function goneBounds(r: Rec, below?: string): Bounds {
  const end = r.frames.at(-1)!
  const rest = below ? end.cards[below] : null
  const i = r.frames.findIndex((f, k) => k > 0 && f.ghosts.length === 0 && (rest == null || Math.abs((f.cards[below!] ?? NaN) - rest) < 0.5)
    && r.frames.slice(k).every((g) => g.ghosts.length === 0))
  return i < 0 ? { lower: Infinity, upper: Infinity } : sinceBounds(r, r.frames[i]!)
}
/** When the card was out of his sight for good: no copy left, or none that shows. */
export function unseenBounds(r: Rec): Bounds {
  const shows = (f: Rec['frames'][number]) => f.ghosts.some((g) => g.opacity > 0.02)
  const i = r.frames.findIndex((f, k) => k > 0 && since(r, f) >= 0 && r.frames.slice(k).every((g) => !shows(g)))
  return i < 0 ? { lower: Infinity, upper: Infinity } : sinceBounds(r, r.frames[i]!)
}
/**
 * When a close is over at the latest: the copy fades from his press (OUT_MS), then the glide
 * (close-motion.ts); a taller one glides further, at about 20 px a frame (glideMs: 1.35 ms a px from
 * 220 ms), so that much later.
 */
export const closeEnd = (r: Rec, below: readonly string[]) => Math.max(FADE_MS + 390, coverMs() + 1.35 * Math.max(0, ...below.map((id) => maxMove(r, id))) + 120) + fadeWaitedMs(r)

/**
 * How long the copy's fade stood still on its own clock before it ended (leave-motion-settle.ts: work
 * out on threads at the leave holds the fade, at most SETTLE_MAX_MS). That wait landed inside the
 * hold while the grey box had one; since the box and its hold were retired (2026-12-07) it is on top.
 */
export function fadeWaitedMs(r: Rec): number {
  let waited = 0
  for (let i = 1; i < r.frames.length; i++) {
    const a = r.frames[i - 1]!.ghosts[0]?.clock, b = r.frames[i]!.ghosts[0]?.clock
    if (a == null || b == null || a >= FADE_MS || since(r, r.frames[i - 1]!) < 0) continue
    if (Math.abs(b - a) < 0.5) waited += r.frames[i]!.at - r.frames[i - 1]!.at
  }
  return Math.min(waited, SETTLE_MAX_MS)
}

/** Where a frame's sample must be dense (frameGap): from the press to `end`, the fade starting at once (the grey box and its hold were retired on 2026-12-07). */
export const movingWindows = (r: Timed, end: number): Array<[Timed, number, number]> => [[r, 0, end]]

/**
 * The close as it plays since the striped grey box was retired (2026-12-07): no grey layer over the
 * copy in any frame (no `.thread-leaving-fill`), and from its first frame until it is as faint as
 * COVER_OPACITY (the glide's start) the copy keeps its place and size and only grows fainter, never
 * held whole. Returns what was read.
 */
export function expectFadesInPlace(r: Rec): { frames: number; movedPx: number; resizedPx: number; firstOpacity: number; rose: number } {
  expect(r.frames.every((f) => f.ghosts.every((g) => g.fill === null)), 'no grey layer over the copy in any frame').toBe(true)
  const first = r.frames.find((f) => since(r, f) >= 0 && f.ghosts.length > 0)
  expect(first, 'a copy by its first frames').toBeTruthy()
  let g0 = first!.ghosts[0]!
  const fading = r.frames.filter((f) => since(r, f) >= since(r, first!)).map((f) => f.ghosts.find((x) => x.id === g0.id)).filter((g): g is Ghost => !!g && g.opacity > COVER_OPACITY)
  let moved = 0, resized = 0, rose = 0, last = g0.opacity
  // One leave is one fade (2026-12-08, a task row's card: 0.95, back to 1 for 550 ms as its section
  // took it over, then a second fade): the card as drawn (its copy inside its section's, each times
  // the boxes around it) never grows less faint, also across that takeover, until it is gone.
  const id0 = g0.id
  let low = 1, rise = 0
  for (const f of r.frames.filter((x) => since(r, x) >= since(r, first!))) {
    const mine = f.ghosts.filter((x) => x.id === id0)
    if (!mine.length) continue
    const o = Math.min(...mine.map((x) => x.drawn ?? x.opacity))
    if (o <= COVER_OPACITY) break
    rise = Math.max(rise, o - low)
    low = Math.min(low, o)
  }
  for (const g of fading) {
    // The card's copy taken into a copy of its section a frame later (a task row: its section leaves
    // with it): the new copy holds the first one's place whole, so nothing moved; judged from it on.
    if (g !== g0 && g.top < g0.top - 1 && g.bottom > g0.bottom - 1 && g0 === first!.ghosts[0]) { g0 = g; last = g.opacity; continue }
    moved = Math.max(moved, Math.abs(g.top - g0.top))
    resized = Math.max(resized, Math.abs((g.bottom - g.top) - (g0.bottom - g0.top)))
    rose = Math.max(rose, g.opacity - last)
    last = Math.min(last, g.opacity)
  }
  // What the copy did frame by frame (ms from the press, top, height, opacity), for a failure's message.
  const trace = r.frames.filter((f) => since(r, f) >= 0 && f.ghosts.length).slice(0, 14).map((f) => f.ghosts.map((g) => `${Math.round(since(r, f))}:${Math.round(g.top)}+${Math.round(g.bottom - g.top)}@${g.opacity.toFixed(2)}`).join('|')).join(' ')
  expect(moved, `the copy keeps its place while it fades (${trace})`).toBeLessThanOrEqual(1)
  expect(resized, `and its size (${trace})`).toBeLessThanOrEqual(1)
  expect(rose, 'it only grows fainter').toBeLessThanOrEqual(0.02)
  expect(rise, `as drawn, it never comes back before it is gone (${trace})`).toBeLessThanOrEqual(0.02)
  return { frames: fading.length, movedPx: +moved.toFixed(1), resizedPx: +resized.toFixed(1), firstOpacity: +g0.opacity.toFixed(2), rose: +Math.max(rose, rise).toFixed(2) }
}

/** Until the page draws no card on its way out (or `ms` runs out): what a close waits for in place of a fixed sleep. */
/**
 * Holds a leaving copy still mid fade for a picture, then `play()` lets it go on. Done in the page, in
 * the first frame its fade runs past FADE_AT_MS with none of its clocks waiting: a fade that waits for
 * the page's work (leave-motion-settle.ts) plays its clocks on when that work landed, and a bound clock
 * pushed past its end lets it go at once, so stopping it while it waits gives no still picture
 * (2026-12-05: the answer's copy closed up under the paused picture in a run of the whole spec).
 */
export async function freezeMidFade(copy: Locator, at = FADE_AT_MS + 115): Promise<{ play: () => Promise<void> }> {
  await copy.evaluate((el, [fadeAt, t]) => new Promise<void>((done, fail) => {
    const until = performance.now() + 8_000
    const tick = () => {
      const all = el.getAnimations({ subtree: true })
      const box = all.find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0)
      // Past the fade's start with none of its clocks waiting (a slow engine may draw its first frame
      // past the fade's end: the picture is then taken back at `t`).
      if (box && Number(box.currentTime ?? 0) > fadeAt && !all.some((a) => a.playState === 'paused')) {
        // What is drawn stops there (the copy's fades, and every glide of the page); the close's own
        // clocks (no keyframes) run on, so what they start still happens once it plays on.
        const drawn = (a: Animation) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0
        for (const a of all) if (drawn(a)) { a.pause(); a.currentTime = t }
        for (const a of document.getAnimations()) if (drawn(a) && !el.contains((a.effect as KeyframeEffect).target as Node) && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.pause()
        done()
      } else if (performance.now() > until) fail(new Error('the copy never faded with its clocks running'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), [FADE_AT_MS, at] as const)
  return { play: () => copy.page().evaluate(() => { for (const a of document.getAnimations()) if (a.playState === 'paused' && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.play() }) }
}

/** Waits until `n` more frames were drawn (a count of frames, never a time). */
export async function framesDrawn(page: Page, n = 3): Promise<void> {
  await page.evaluate((n) => new Promise<void>((done) => { let k = 0; const tick = () => { if (++k >= n) done(); else requestAnimationFrame(tick) }; requestAnimationFrame(tick) }), n)
}

/**
 * Waits until no animation the page's scripts play is running (a close's fades, clocks and glides;
 * CSS animations and transitions are left out), then until `n` frames more were drawn with none, so a
 * record stopped then shows the page at rest after the close.
 */
export async function afterRest(page: Page, n = 24, timeout = 15_000): Promise<void> {
  await page.evaluate(([n, timeout]) => new Promise<void>((done, fail) => {
    const until = performance.now() + timeout
    let still = 0
    const tick = () => {
      const busy = document.getAnimations().some((a) => a.playState === 'running' && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition))
      still = busy ? 0 : still + 1
      if (still >= n) done()
      else if (performance.now() > until) fail(new Error('the page never came to rest'))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), [n, timeout] as const)
}

/** Waits until the copy's own close clock (its box's fade, which a wait for the page's work holds too) reads `ms` from the close. */
export async function untilClock(copy: Locator, ms: number, timeout = 15_000): Promise<void> {
  await copy.first().evaluate((el, [ms, timeout]) => new Promise<void>((done, fail) => {
    const until = performance.now() + timeout
    const tick = () => {
      const box = el.getAnimations().find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length > 0)
      if (box && Number(box.currentTime ?? 0) >= ms) done()
      else if (!el.isConnected) fail(new Error('the copy went before its clock read that'))
      else if (performance.now() > until) fail(new Error(`the copy's clock never read ${ms} ms`))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }), [ms, timeout] as const)
}

/** Waits until the frame record (watchFrames) holds `ms` from his press. */
export async function untilRecorded(page: Page, ms: number, timeout = 15_000): Promise<void> {
  await expect.poll(() => page.evaluate(() => { const r = (window as unknown as { __cm: Rec }).__cm; const last = r.frames.at(-1); return r.t0 && last ? last.at - r.t0 : 0 }), { timeout, intervals: [50] }).toBeGreaterThanOrEqual(ms)
}

/**
 * A node's Threads under `root` drawn whole, before a press whose frames are read: the cards' Follow up
 * rows come only once the node's session is known (OrgNodeDetail.tsx threadFollowUp), and a node seen
 * for the first time starts its session as it is viewed (OrgNodeStart). Pressed before that, every card
 * above the one he took away grows by its row while the copy fades (2026-12-09, nightly: the copy
 * pushed 126 px down 164 ms after his press, the moment the started session reached the page).
 */
export async function listDrawnWhole(page: Page, root: string): Promise<void> {
  await expect(page.locator(`${root} [data-testid="org-thread"]:not([data-copy]) :is([data-testid="org-thread-follow"], [data-testid="org-thread-box-follow"])`).first()).toBeVisible({ timeout: 30_000 })
}

export async function untilGone(page: Page, ms = 8_000, testid = 'thread-leaving'): Promise<void> {
  await expect(page.locator(`[data-testid="${testid}"]`)).toHaveCount(0, { timeout: ms })
}

/**
 * The rule a sample must meet to be judged: in each step of its close that moves (the grey's first
 * frames, the fade and the glide after the hold: movingWindows), no two frames drawn more than this far
 * apart. 100 ms is six frames at 60 a second: every step is then seen in at least one frame, and a
 * step a frame moved is read over at most that long. The still hold between is not judged: it moves nothing.
 */
export const DENSE_FRAME_MS = 100
/** How many times a sample too sparse to judge is taken again (the action on a fresh card). */
export const MEASURE_TRIES = 3

/**
 * Where frames are judged. Each spec file measures once, in its beforeAll, the same click with the
 * motion switch off (the card leaves at once) and the longest the page then went without a frame
 * (frameControl); every sample prints that beside its own. Frames are judged in Chromium and in
 * macOS WebKit, the engine of the product's Mac app (frames are dense there with the motion on and
 * off). Linux WebKit's build paints in software (about 200 ms a repaint after a click, the
 * main thread idle), so its frames are reported and never judged; a page whose own control is not
 * dense is not judged either. End checks run everywhere.
 */
const softwarePaint = (): boolean => webkit() && process.platform === 'linux'
// A device preset (Desktop Safari) names its engine as defaultBrowserType, not browserName.
const webkit = (): boolean => {
  const use = test.info().project.use as { browserName?: string; defaultBrowserType?: string }
  return (use.browserName ?? use.defaultBrowserType) === 'webkit'
}

/**
 * The key that moves the focus through every control, as a person on that engine presses it: on
 * macOS, WebKit's Tab goes through text fields only unless keyboard navigation is on in System
 * Settings, and Option-Tab always goes through buttons too (2026-12-02: Tab from a card's
 * Acknowledge landed on its Follow up box).
 */
export function tabKey(): string {
  return webkit() && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab'
}
const controls = new Map<string, number>()
/** Per test: whether every sample it took was judged on its frames. */
const judged = new Map<string, boolean>()

/** In a spec file's beforeAll: `run` does the same click with the motion switch off on a page of its own and records it. */
export async function frameControl(browser: Browser, run: (page: Page) => Promise<Timed>): Promise<number> {
  const use = test.info().project.use as { baseURL?: string }
  const page = await browser.newPage({ baseURL: use.baseURL, viewport: { width: 1280, height: 900 } })
  try {
    const gap = Math.round(frameGap(await run(page), CONTROL_MS))
    controls.set(test.info().file, gap)
    console.log(`frame control (motion off, the same click): longest gap ${gap} ms in ${CONTROL_MS} ms`)
    return gap
  } finally {
    await page.close()
  }
}
const CONTROL_MS = 700

/** The test's frames were judged (every denseSample of it was dense enough, and its file's control too). */
export function framesJudged(): boolean {
  return judged.get(test.info().testId) ?? true
}

export interface Timed { t0: number; frames: ReadonlyArray<{ at: number }> }
/** The longest the page went without a frame from `from` ms after the press (`t0`) until `until` ms after it, `from` counting as the start. */
export function frameGap(r: Timed, until: number, from = 0): number {
  let prev = from
  let worst = 0
  for (const f of r.frames) {
    const t = f.at - r.t0
    if (t <= from) continue
    worst = Math.max(worst, t - prev)
    prev = t
    if (t >= until) return worst
  }
  return Math.max(worst, until - prev)
}

/**
 * A sample judged only on what it could see: `take` runs the action and records it (try 0, 1, ...: a
 * fresh card each time); `windows` names each record and how long after its press its frames must be
 * dense (DENSE_FRAME_MS). A sample too sparse is taken again, up to MEASURE_TRIES; when none is dense
 * the test fails with what it saw, never passing blind. The sample returned is then judged as before.
 * Where the file's control (frameControl) is not dense, one sample is taken and the test says so, with both numbers.
 */
export async function denseSample<S>(what: string, take: (n: number) => Promise<S>, windows: (s: S) => Array<[Timed, number] | [Timed, number, number]>): Promise<S> {
  const info = test.info()
  const off = controls.get(info.file)
  if (off === undefined) throw new Error(`${what}: no frame control for ${info.file} (frameControl in its beforeAll)`)
  // [record, until] or [record, from, until]: dense from `from` (the press) until `until`.
  const gapOf = (s: S) => Math.round(Math.max(...windows(s).map((w) => (w.length === 3 ? frameGap(w[0], w[2], w[1]) : frameGap(w[0], w[1])))))
  if (softwarePaint() || off > DENSE_FRAME_MS) {
    judged.set(info.testId, false)
    const s = await take(0)
    const why = `frames not judged: motion on: longest gap ${gapOf(s)} ms; motion off: ${off} ms (${softwarePaint() ? 'Linux WebKit paints in software: reported, never judged' : `dense is at most ${DENSE_FRAME_MS} ms: this page cannot show a close frame by frame`})`
    if (!info.annotations.some((a) => a.type === 'frames not judged')) info.annotations.push({ type: 'frames not judged', description: why })
    console.log(`${what}: ${why}`)
    return s
  }
  const tries: string[] = []
  for (let n = 0; n < MEASURE_TRIES; n++) {
    // A retake's fresh cards close the last ones from the server: with the pointer resting on a card
    // below, those closes would rightly wait for it to leave (a held close), so it leaves first.
    // Only this test's own page, still open (2026-12-02: a test whose take reads no frames retook on the page of the test before it, closed by then).
    if (n && lastPage?.testId === info.testId && !lastPage.page.isClosed()) await lastPage.page.mouse.move(0, 0)
    const s = await take(n)
    const gap = gapOf(s)
    const load = os.loadavg()[0]!.toFixed(1)
    if (gap <= DENSE_FRAME_MS) {
      console.log(`${what}: motion on: longest gap ${gap} ms; motion off: ${off} ms${n ? ` (on try ${n + 1}: ${tries.join('; ')})` : ''}`)
      if (!judged.has(info.testId)) judged.set(info.testId, true)
      return s
    }
    tries.push(`motion on: longest gap ${gap} ms at load ${load}`)
  }
  throw new Error(`could not measure ${what}: ${tries.join('; ')}; motion off: ${off} ms (each try needs frames at most ${DENSE_FRAME_MS} ms apart)`)
}

