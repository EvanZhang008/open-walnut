/**
 * What the close-motion specs share (thread-close-motion.spec.ts, thread-close-motion-surfaces.spec.ts):
 * the task's threads written through the API, a frame-by-frame record of where things are drawn, and
 * the numbers read from it.
 */
import { expect, type APIRequestContext, type Page } from '@playwright/test'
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
 * selector of `tracks` finds (live ones only, unless its name starts with ~), every card on its way out in the page, and the scroll of `box`. With
 * `glass`, each copy is checked to be drawn under that element where the two overlap (the hit test
 * follows the paint order: the copy is made hit-testable for the moment it is read).
 */
export async function watchFrames(page: Page, tracks: Record<string, string>, opts: { box?: string; glass?: string } = {}): Promise<void> {
  await page.evaluate(({ tracks, box, glass }) => {
    const rec = { t0: 0, frames: [] as unknown[], stop: false }
    ;(window as unknown as { __cm: typeof rec }).__cm = rec
    document.addEventListener('click', (e) => { if (!rec.t0) rec.t0 = e.timeStamp }, true)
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
      const b = box ? document.querySelector(box) : null
      rec.frames.push({ at: ts, cards, opacity, ghosts, scrollTop: b ? b.scrollTop : 0 })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { tracks, box: opts.box ?? null, glass: opts.glass ?? null })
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
