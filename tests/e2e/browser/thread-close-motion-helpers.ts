/**
 * What the close-motion specs share (thread-close-motion.spec.ts, thread-close-motion-surfaces.spec.ts):
 * the task's threads written through the API, a frame-by-frame record of where things are drawn, and
 * the numbers read from it.
 */
import os from 'node:os'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { cssColorToRgba } from './css-color'

export const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
export const OUT = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/scratch/closemotion`

export async function call<T>(request: APIRequestContext, method: 'post' | 'patch', url: string, data: unknown, sid?: string): Promise<T> {
  const res = await request[method](url, { data, ...(sid ? { headers: { 'x-walnut-caller-sid': sid } } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

/** One task's threads, written as his messages and its session's answers. */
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
export interface Ghost { id: string | null; top: number; bottom: number; opacity: number; fill: number | null; paint?: string | null; color: number[] | null; under?: boolean | null }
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
export interface Rec { t0: number; frames: Frame[] }

/**
 * Page side, for any surface: every frame (read at its rAF stamp), the top of the first element each
 * selector of `tracks` finds (live ones only, unless its name starts with ~), every card on its way
 * out in the page, and the scroll of `box` (or of the box `scrollOf` scrolls in). With `glass`, each
 * copy is checked to be drawn under that element where the two overlap (the hit test follows the
 * paint order: the copy is made hit-testable for the moment it is read). With `focusIn`, where the
 * focus is: in that element, and in view in the scroll box. The press (a click, or Enter) starts the clock.
 */
export async function watchFrames(page: Page, tracks: Record<string, string>, opts: { box?: string; scrollOf?: string; glass?: string; focusIn?: string } = {}): Promise<void> {
  await page.evaluate(({ tracks, box, scrollOf, glass, focusIn }) => {
    const rec = { t0: 0, frames: [] as unknown[], stop: false }
    ;(window as unknown as { __cm: typeof rec }).__cm = rec
    const start = (e: Event) => { if (!rec.t0 && (e.type === 'click' || (e as KeyboardEvent).key === 'Enter')) rec.t0 = e.timeStamp }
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
        const r = el.getBoundingClientRect()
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
          fill: fill ? Number(getComputedStyle(fill).opacity) : null, paint, color: null, under,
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
export async function stopFrames(page: Page): Promise<Rec> {
  const rec = await page.evaluate(() => {
    const r = (window as unknown as { __cm: Rec & { stop: boolean } }).__cm
    r.stop = true
    return { t0: r.t0, frames: r.frames }
  })
  // The page records the fill as the browser wrote it; the one colour reader turns it into sRGB here.
  for (const f of rec.frames) for (const g of f.ghosts ?? []) g.color = g.paint ? cssColorToRgba(g.paint).slice(0, 3) : null
  return rec
}

export const since = (r: Rec, f: Frame) => f.at - r.t0
export const maxMove = (r: Rec, id: string) => {
  const tops = r.frames.map((f) => f.cards[id]).filter((x): x is number => typeof x === 'number')
  return tops.length ? Math.max(...tops.map((t) => Math.abs(t - tops[0]!))) : 0
}
/** The longest wait between two frames from the action on (the page's own work), in ms. */
export const longestFrame = (r: Rec) => Math.max(0, ...r.frames.slice(1).map((f, i) => (f.at >= r.t0 ? f.at - r.frames[i]!.at : 0)))
export const scrollJump = (r: Rec) => Math.max(...r.frames.map((f) => Math.abs(f.scrollTop - r.frames[0]!.scrollTop)))
/** The most a card moved in one frame, at 60 frames a second (a slow frame counts by its length). */
export function peakStep(r: Rec, id: string): number {
  let peak = 0
  for (let i = 1; i < r.frames.length; i++) {
    const a = r.frames[i - 1]!, b = r.frames[i]!
    const ta = a.cards[id], tb = b.cards[id]
    if (typeof ta !== 'number' || typeof tb !== 'number' || b.at <= a.at) continue
    peak = Math.max(peak, Math.abs(tb - ta) / Math.max(1, (b.at - a.at) / (1000 / 60)))
  }
  return peak
}
/** When the close was over: no copy left and the card below at rest. */
export function goneAt(r: Rec, below?: string): number {
  const end = r.frames.at(-1)!
  const rest = below ? end.cards[below] : null
  const i = r.frames.findIndex((f, k) => k > 0 && f.ghosts.length === 0 && (rest == null || Math.abs((f.cards[below!] ?? NaN) - rest) < 0.5)
    && r.frames.slice(k).every((g) => g.ghosts.length === 0))
  return i < 0 ? Infinity : since(r, r.frames[i]!)
}
/**
 * The first frame from 80 ms on with a copy: its grey layer, and what that layer paints over a white
 * page at 80 ms (each channel at least 15 below white). The box is whole until 80 ms by its plan and
 * fades after, so a frame a busy page drew late is read at the box's 80 ms opacity, never its later one.
 */
export function greyAt80(r: Rec): { frame: Frame; ghost: Ghost; painted: number[] } | null {
  const frame = r.frames.find((f) => since(r, f) >= 80 && f.ghosts.some((g) => g.fill !== null))
  const ghost = frame?.ghosts.find((g) => g.fill !== null)
  if (!frame || !ghost || !ghost.color) return null
  const box = since(r, frame) <= 100 ? ghost.opacity : 1
  return { frame, ghost, painted: ghost.color.map((c) => 255 - box * ghost.fill! * (255 - c)) }
}

/**
 * When a close is over at the latest: about 0.6 s for a card of the usual height; a taller one glides
 * further, at about 20 px a frame (close-motion.ts glideMs: 1.35 ms a px from 220 ms), so that much later.
 */
export const closeEnd = (r: Rec, below: readonly string[]) => Math.max(700, 275.5 + 1.35 * Math.max(0, ...below.map((id) => maxMove(r, id))) + 120)

/**
 * The rule a sample must meet to be judged: from the press until its close is over, no two frames drawn
 * more than this far apart. 100 ms is six frames at 60 a second: every step of a close (the grey by
 * 80 ms, its fade to 310 ms, the glide after) is then seen in at least one frame, and a step a frame
 * moved is read over at most that long.
 */
export const DENSE_FRAME_MS = 100
/** How many times a sample too sparse to judge is taken again (the action on a fresh card). */
export const MEASURE_TRIES = 3

/**
 * Where frames are judged. Linux WebKit (Playwright's headless build on a Linux host) composites in
 * software. Measured 2026-12-02 on a 48-core dev host at load 14 to 35: at rest it draws 60 frames a
 * second (45 in 700 ms, worst gap 17 ms), but after a click each frame that repaints takes about 200 ms
 * (177 to 254 ms with the motion off, 261 to 916 ms with it on), while the main thread stays idle (a
 * 4 ms heartbeat kept beating through those gaps; the motion's own steps take 9 to 49 ms). No close
 * there is ever dense enough to judge. macOS WebKit composites on the GPU and judges them, as
 * Chromium does; on Linux WebKit a test still checks what does not depend on frames (the card gone at
 * the end, the cards below at rest where they belong, nothing above moved, where the focus went, no
 * page error), and says that its frames were not judged.
 */
export const FRAMES_NOT_JUDGED = 'frames not judged on Linux WebKit: it composites in software, about 200 ms a repaint after a click with the main thread idle (motion off too, 60 fps at rest); macOS WebKit and Chromium judge them'
export function framesJudged(): boolean {
  // A device preset (Desktop Safari) names its engine as defaultBrowserType, not browserName.
  const use = test.info().project.use as { browserName?: string; defaultBrowserType?: string }
  return !((use.browserName ?? use.defaultBrowserType) === 'webkit' && process.platform === 'linux')
}

interface Timed { t0: number; frames: ReadonlyArray<{ at: number }> }
/** The longest the page went without a frame from the press (`t0`) until `until` ms after it, the press itself counting as the start. */
export function frameGap(r: Timed, until: number): number {
  let prev = 0
  let worst = 0
  for (const f of r.frames) {
    const t = f.at - r.t0
    if (t <= 0) continue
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
 * Where frames are not judged (framesJudged), one sample is taken and the test says so.
 */
export async function denseSample<S>(what: string, take: (n: number) => Promise<S>, windows: (s: S) => Array<[Timed, number]>): Promise<S> {
  if (!framesJudged()) {
    const info = test.info()
    if (!info.annotations.some((a) => a.type === 'frames not judged')) info.annotations.push({ type: 'frames not judged', description: FRAMES_NOT_JUDGED })
    console.log(`${what}: ${FRAMES_NOT_JUDGED}`)
    return take(0)
  }
  const tries: string[] = []
  for (let n = 0; n < MEASURE_TRIES; n++) {
    const s = await take(n)
    const gap = Math.max(...windows(s).map(([r, until]) => frameGap(r, until)))
    const load = os.loadavg()[0]!.toFixed(1)
    if (gap <= DENSE_FRAME_MS) {
      if (n) console.log(`${what}: measured on try ${n + 1} (${tries.join('; ')})`)
      return s
    }
    tries.push(`frames ${Math.round(gap)} ms apart at load ${load}`)
  }
  throw new Error(`could not measure ${what}: ${tries.join('; ')} (each try needs frames at most ${DENSE_FRAME_MS} ms apart)`)
}

