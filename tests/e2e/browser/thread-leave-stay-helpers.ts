/**
 * What thread-leave-stay.spec.ts drives and reads: production's flags, the seeded garden cards, the
 * node's Threads on the Org page, a watcher of what must never show (the retired striped box, the
 * list-wide error), the page's reads held while the node writes behind it, the end of a stay
 * (thread-ack-stays.spec.ts endTimer) and the fade that follows it.
 */
import fs from 'node:fs'
import { expect, type Locator, type Page, type Route } from '@playwright/test'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { framesDrawn } from './thread-close-motion-helpers'

/** Every flag production has on, page and server alike. */
export const PROD = ['every_experiment', 'sessions_attach_read_on', 'threads_ack_stays', 'threads_ask_is_needs', 'threads_audit', 'threads_auto_merge', 'threads_box_input',
  'threads_card_boxes', 'threads_card_check', 'threads_card_full', 'threads_card_stream', 'threads_card_whole', 'threads_close_motion', 'threads_close_settled',
  'threads_decision_one_card', 'threads_done_group', 'threads_done_has_result', 'threads_feed_stable', 'threads_fold_by_state', 'threads_hand_quoted',
  'threads_join_later', 'threads_layers', 'threads_layers_auto', 'threads_line_words_current', 'threads_merge_lossless', 'threads_modes', 'threads_one_card',
  'threads_one_matter', 'threads_pop_up', 'threads_reply_is_card', 'threads_reply_tag', 'threads_sqlite']

export const RAIL = '[data-testid="org-rail"]'
export const OUT = process.env.LEAVESTAY_OUT ?? 'test-results/leavestay'
export const STILLS = `${OUT}/stills`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`
export const cardSel = (id: string, root = RAIL) => `${root} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
export const boxesOf = (card: Locator) => card.locator('[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"]')
/** A live box by the id its Acknowledge sends (`description` for the node's update, his message's id for his question). */
export const boxOf = (card: Locator, ack: string) => card.locator(`[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-testid="org-thread-entry"][data-ack-id="${ack}"]:not([data-ack-stay-box])`)
export const copyOf = (page: Page, id: string) => page.locator(`[data-testid="thread-leaving"][data-leaving-id="${id}"], [data-testid="thread-leaving"]:has([data-leaving-id="${id}"])`)

export interface View { width: number; height: number; theme: 'light' | 'dark' }

/**
 * Counts, from the first paint, every element of the kinds that must never show (or must show only
 * where a walk says): the retired striped box, the list-wide error, the card's own failure line.
 */
async function watchNever(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __ls?: Record<string, number> }
    if (w.__ls) return
    const ls = (w.__ls = { fill: 0, listError: 0, writeFailed: 0 })
    const KINDS: Array<[keyof typeof ls, string]> = [['fill', '.thread-leaving-fill'], ['listError', '[data-testid="org-threads-error"]'], ['writeFailed', '[data-testid="org-thread-write-failed"]']]
    const scan = (n: Node, deep: boolean) => {
      if (!(n instanceof Element)) return
      for (const [k, s] of KINDS) ls[k] += (n.matches(s) ? 1 : 0) + (deep ? n.querySelectorAll(s).length : 0)
    }
    const start = () => new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.type === 'attributes') scan(m.target, false)
        else m.addedNodes.forEach((n) => scan(n, true))
      }
    }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'data-testid'] })
    if (document.documentElement) start()
    else document.addEventListener('DOMContentLoaded', start)
  })
}
/** What the watcher saw since the last reset, plus what is in the page now. */
export async function seen(page: Page): Promise<{ fill: number; listError: number; writeFailed: number }> {
  return page.evaluate(() => {
    const ls = (window as unknown as { __ls: { fill: number; listError: number; writeFailed: number } }).__ls
    return { fill: ls.fill + document.querySelectorAll('.thread-leaving-fill').length, listError: ls.listError + document.querySelectorAll('[data-testid="org-threads-error"]').length, writeFailed: ls.writeFailed }
  })
}
export async function resetSeen(page: Page): Promise<void> {
  await page.evaluate(() => { const ls = (window as unknown as { __ls: Record<string, number> }).__ls; for (const k of Object.keys(ls)) ls[k] = 0 })
}

/** The page at `v`, the flags pinned, before its first load: the watcher on, the theme, full motion. */
export async function preparePage(page: Page, v: View, flags: readonly string[] = PROD, off: readonly string[] = []): Promise<void> {
  await page.setViewportSize({ width: v.width, height: v.height })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: v.theme, reducedMotion: 'no-preference' })
  await page.addInitScript((theme) => { try { localStorage.setItem('walnut.motion', 'full'); localStorage.setItem('open-walnut-theme', theme) } catch { /* storage blocked */ } }, v.theme)
  await pinPageFlags(page, flags, off)
  await watchNever(page)
}

/** The node's Threads on the Org page, open in their groups, resting. */
export async function openLead(page: Page, project: string, firstCard: string): Promise<Locator> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(cardSel(firstCard))).toBeVisible({ timeout: 30_000 })
  await resting(page, rail)
  return rail
}

/**
 * The list once its node has started and every card's box stayed the same for 2 s running. The node's
 * session starts when its Threads are viewed (OrgNodeStart.tsx, "is starting…" in its chat column), one
 * node at a time on the server, and its cards take their final shape once it has: a card measured
 * before that is no height a press kept or changed (2026-12-17: a start queued 4 s behind another
 * node's ended after the list had rested 2 s, and every card of the list grew 78 px a second later,
 * read as the greyed card's jump: thread-ack-stays.spec.ts "two cards acknowledged 2 s apart"). Only a
 * start on its way is waited for: a node that will not start by itself (its view idle, failed or off)
 * is read as it is. The cards are the old list's and the new Threads screen's.
 */
export async function resting(page: Page, rail: Locator): Promise<void> {
  await expect(page.locator('[data-testid="org-chat-start"]:is([data-state="starting"], [data-state="loading"])'), 'the node started before its cards are read').toHaveCount(0, { timeout: 30_000 })
  const boxes = () => rail.evaluate((el) => JSON.stringify(Array.from(el.querySelectorAll('[data-testid="org-thread"], [data-testid="org-request-thread"]')).map((c) => c.getBoundingClientRect().height)))
  let was = await boxes()
  let same = 0
  for (let i = 0; i < 60 && same < 4; i++) {
    await page.waitForTimeout(500)
    const next = await boxes()
    same = next === was ? same + 1 : 0
    was = next
  }
}

/** The card shown whole (a card folded by its word opens), in view. */
export async function openCard(page: Page, id: string): Promise<Locator> {
  const card = page.locator(cardSel(id))
  await expect(card).toHaveCount(1, { timeout: 30_000 })
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  await expect(card.getByTestId('org-thread-boxes').or(card.getByTestId('org-thread-reply')).first()).toBeVisible()
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 4)
  return card
}

/** The page's reads of the node's Threads held from now until `release`, which lets each go to the server. */
export async function holdReads(page: Page, task: string): Promise<{ held: () => number; release: () => Promise<void> }> {
  const held: Route[] = []
  const match = (u: URL) => u.pathname.startsWith(`/api/v1/tasks/${task}/threads`)
  const hold = (route: Route) => (route.request().method() === 'GET' ? void held.push(route) : route.fallback())
  await page.route(match, hold)
  return {
    held: () => held.length,
    release: async () => {
      await page.unroute(match, hold)
      for (const r of held.splice(0)) await r.continue().catch(() => undefined)
    },
  }
}

/** His press on `button`, the PATCH it sends answered: its status. */
export async function press(page: Page, button: Locator, thread: string): Promise<number> {
  const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(thread), { timeout: 30_000 })
  await button.click()
  return (await answered).status()
}

/** The ends of the stays on the page (every greyed card, box and copy carries its own, data-ack-until). */
export async function untils(page: Page): Promise<number[]> {
  return page.evaluate(() => [...new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-ack-until]')).map((e) => Number(e.dataset.ackUntil)))])
}
/**
 * The stays run out now: the page's clock moves just past the latest end ('first': the earliest),
 * then visibilitychange (thread-ack-stays.spec.ts endTimer). A stay whose end is then more than a
 * second past (stay-clock.ts LATE_MS) reads as seen late and goes at once, unfaded.
 */
export async function endTimer(page: Page, which: 'last' | 'first' = 'last', past = 50): Promise<number> {
  return page.evaluate(([which, past]) => {
    const ends = [...new Set(Array.from(document.querySelectorAll<HTMLElement>('[data-ack-until]')).map((e) => Number(e.dataset.ackUntil)))]
    if (!ends.length) return 0
    const w = window as unknown as { __ackReal?: () => number; __ackShift?: number }
    if (!w.__ackReal) { const real = Date.now.bind(Date); w.__ackReal = real; w.__ackShift = 0; Date.now = () => real() + w.__ackShift! }
    w.__ackShift! += Math.max(0, (which === 'first' ? Math.min(...ends) : Math.max(...ends)) + past - Date.now())
    document.dispatchEvent(new Event('visibilitychange'))
    return ends.length
  }, [which, past] as const)
}

/**
 * What a sample saw of the copies that leave. `minOpacity`, `mid` and `drawn` are what the frames
 * drew, so they depend on how many frames the machine draws: a loaded page draws a 230 ms fade in one
 * or two frames. `fadedTo` and `ranOut` come from the fades themselves and do not: `fadedTo` is the
 * lowest opacity a copy was drawn at OR the last keyframe of an opacity fade on it (on the copy or a
 * box around it) that played to its end while the copy was still in the page; `ranOut` counts those
 * fades (of at least FADE_SEEN_MS), `cut` the ones that were stopped or still playing when their copy went.
 */
export interface Fade {
  most: number; minOpacity: number; fadedTo: number; opacityAnimations: number; ranOut: number; cut: number
  goneAt: number; frames: number; greyedLeft: number; mid: number; drawn: string[]; fades: string[]
}
/** A fade at least this long counts as one he sees (the shortest the page plays, Reduce Motion's, is 120 ms). */
const FADE_SEEN_MS = 100
/**
 * Every frame for up to `ms`: the copies that leave (a card's, a box's), their lowest opacity, the
 * opacity fades on them (each one caught as it is made, `Element.prototype.animate`, and read again
 * when its copy leaves the page), the frame they were all gone, and the greyed parts left.
 */
export function sampleFade(page: Page, ms = 8_000): Promise<Fade> {
  return page.evaluate(([ms, FADE_SEEN_MS]) => new Promise<Fade>((done) => {
    const sel = '[data-testid="thread-leaving"], [data-testid="thread-entry-leaving"]'
    // `mid`: frames that drew a copy part faded (a fade seen, not a jump from whole to gone).
    const r: Fade = { most: 0, minOpacity: 1, fadedTo: 1, opacityAnimations: 0, ranOut: 0, cut: 0, goneAt: -1, frames: 0, greyedLeft: 0, mid: 0, drawn: [], fades: [] }
    const since = performance.now()
    const msNow = () => Math.round(performance.now() - since)
    const lastOpacity = (a: Animation): number | null => {
      const kf = (a.effect as KeyframeEffect | null)?.getKeyframes?.() ?? []
      return kf.some((k) => 'opacity' in k) ? Number(kf.at(-1)?.opacity ?? NaN) : null
    }
    // Every opacity fade made while the sample runs, and each one already on a copy when a frame reads it.
    const made = new Set<Animation>()
    const animate = Element.prototype.animate
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      const a = animate.apply(this, args)
      if (lastOpacity(a) !== null) made.add(a)
      return a
    }
    const onCopies = new Set<Animation>()
    const judged = new Set<Animation>()
    const fadesOf = (copy: Element) => [...made].filter((a) => { const t = (a.effect as KeyframeEffect | null)?.target; return !!t && (t === copy || t.contains(copy)) })
    // A copy leaves the page: each fade on it played to its end (its last keyframe drawn), or it was cut.
    const left = (records: MutationRecord[]) => {
      for (const rec of records) rec.removedNodes.forEach((n) => {
        if (!(n instanceof Element)) return
        for (const copy of [...(n.matches(sel) ? [n] : []), ...Array.from(n.querySelectorAll(sel))]) {
          for (const a of fadesOf(copy)) {
            if (judged.has(a)) continue
            judged.add(a)
            onCopies.add(a)
            const timing = (a.effect as KeyframeEffect).getComputedTiming()
            const to = lastOpacity(a)!
            const whole = a.playState === 'finished' && Number(timing.activeDuration) >= FADE_SEEN_MS
            if (whole) { r.ranOut++; r.fadedTo = Math.min(r.fadedTo, to) } else r.cut++
            if (r.fades.length < 12) r.fades.push(`${msNow()}:${(copy as HTMLElement).dataset.testid}:${Math.round(Number(timing.activeDuration))}ms->${to}:${a.playState}@${Math.round(Number(a.currentTime ?? -1))}`)
          }
        }
      })
    }
    const mo = new MutationObserver(left)
    mo.observe(document.documentElement, { childList: true, subtree: true })
    const tick = () => {
      r.frames++
      const els = Array.from(document.querySelectorAll<HTMLElement>(sel))
      r.most = Math.max(r.most, els.length)
      if (els.some((e) => { const o = Number(getComputedStyle(e).opacity); return o > 0.05 && o < 0.95 })) r.mid++
      // Each frame's copies as drawn (ms since the sample began, opacity), for a failure's message.
      if (els.length && r.drawn.length < 60) r.drawn.push(`${msNow()}:${els.map((e) => Number(getComputedStyle(e).opacity).toFixed(2)).join('/')}`)
      for (const e of els) {
        r.minOpacity = Math.min(r.minOpacity, Number(getComputedStyle(e).opacity))
        for (const a of e.getAnimations({ subtree: true })) if (lastOpacity(a) !== null) onCopies.add(a)
        for (const a of fadesOf(e)) onCopies.add(a)
      }
      r.fadedTo = Math.min(r.fadedTo, r.minOpacity)
      if (!els.length && r.most > 0 && r.goneAt < 0) r.goneAt = r.frames
      const over = r.goneAt >= 0 && r.frames > r.goneAt + 6
      if (performance.now() < since + ms && !over) { requestAnimationFrame(tick); return }
      left(mo.takeRecords())
      mo.disconnect()
      Element.prototype.animate = animate
      r.opacityAnimations = onCopies.size
      r.greyedLeft = document.querySelectorAll('[data-ack-stay], [data-ack-stay-box]').length
      done(r)
    }
    requestAnimationFrame(tick)
  }), [ms, FADE_SEEN_MS] as const)
}

/** Two boxes overlap (more than half a pixel each way). */
export function overlap(p: { x: number; y: number; width: number; height: number }, q: { x: number; y: number; width: number; height: number }): boolean {
  return !(p.x + p.width <= q.x + 0.5 || q.x + q.width <= p.x + 0.5 || p.y + p.height <= q.y + 0.5 || q.y + q.height <= p.y + 0.5)
}
/** The parts of a box's foot drawn now, by name, and every pair of them that overlaps. */
export async function footClashes(box: Locator): Promise<{ parts: string[]; clashes: string[] }> {
  const named: Array<[string, Locator]> = [
    ['time', box.locator('.org-thread-entry-by')],
    ['label', box.getByTestId('thread-ack-stay-label')],
    ['key', box.getByTestId('org-thread-entry-ack')],
    ['failure', box.getByTestId('org-thread-write-failed')],
  ]
  const drawn: Array<[string, { x: number; y: number; width: number; height: number }]> = []
  for (const [name, l] of named) {
    if (!(await l.count())) continue
    const r = await l.first().boundingBox()
    if (r && r.width > 0 && r.height > 0 && (await l.first().isVisible())) drawn.push([name, r])
  }
  const clashes: string[] = []
  for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) if (overlap(drawn[i]![1], drawn[j]![1])) clashes.push(`${drawn[i]![0]}/${drawn[j]![0]}`)
  return { parts: drawn.map(([n]) => n), clashes }
}

/**
 * Every pair of keys drawn on `card` (its foot's keys, the stay's word and keys, its fields) that overlap,
 * read with the card's end in view, so a row that sticks at the list's edge stands at its own place. The
 * card's head is left out (a plain key holding the title, which a fold's label stands over by design), and
 * so is a key inside another (one drawn over the other is the fault, not one holding the other).
 */
export async function keyClashes(card: Locator): Promise<{ keys: string[]; clashes: string[] }> {
  await card.evaluate((el) => el.scrollIntoView({ block: 'end' }))
  await framesDrawn(card.page(), 3)
  return card.evaluate((root) => {
    const KEYS = 'button, [role="button"], a.btn, input:not([type="hidden"]), textarea, [contenteditable="true"], [data-testid="thread-ack-stay-label"], [data-testid="thread-ack-stay-final"]'
    const drawn = Array.from(root.querySelectorAll<HTMLElement>(KEYS)).filter((k) => {
      if (k.closest('.org-thread-head, .org-request-head')) return false
      const r = k.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && k.checkVisibility({ visibilityProperty: true, opacityProperty: true } as never)
    })
    const nameOf = (k: HTMLElement) => `${k.dataset.testid ?? k.tagName.toLowerCase()} "${(k.textContent ?? '').trim().slice(0, 24)}"`
    const clashes: string[] = []
    for (let i = 0; i < drawn.length; i++) for (let j = i + 1; j < drawn.length; j++) {
      const a = drawn[i]!, b = drawn[j]!
      if (a.contains(b) || b.contains(a)) continue
      const p = a.getBoundingClientRect(), q = b.getBoundingClientRect()
      const w = Math.min(p.right, q.right) - Math.max(p.left, q.left), h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
      if (w > 0.5 && h > 0.5) clashes.push(`${nameOf(a)} / ${nameOf(b)}: ${Math.round(w)}x${Math.round(h)} px`)
    }
    return { keys: drawn.map(nameOf), clashes }
  })
}

/** A picture of `target` (at most 1280 wide, inside the viewport) into the stills folder. */
export async function still(page: Page, target: Locator, name: string): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  await page.mouse.move(0, 0)
  await framesDrawn(page, 6)
  const r = (await target.boundingBox())!
  const vp = page.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  const clip = { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) }
  await page.screenshot({ path: `${STILLS}/${name}.png`, clip })
}

/** Is `el` wholly inside the visible part of its scroll box (and the window)? */
export function inView(el: Locator): Promise<boolean> {
  return el.evaluate((e) => {
    let s = e.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    const b = (s ?? document.documentElement).getBoundingClientRect()
    const r = e.getBoundingClientRect()
    const top = Math.max(b.top, 0), bottom = Math.min(b.bottom, window.innerHeight)
    return r.top >= top - 1 && r.top < bottom - 8
  })
}

/** The fewest frames heldPlace judges a card's place by. */
const FRAMES_HELD = 11

/**
 * The card's top and height on every frame for `ms` (performance clock) and for at least FRAMES_HELD
 * frames, and the frames it was not drawn in. The count is a fact the page draws, never a rate: a
 * page starved on a loaded host drew one frame in 500 ms (2026-12-10, load 129 on 48 cores).
 */
export async function framesOfCard(page: Page, sel: string, ms = 2_000): Promise<{ frames: number; missing: number; tops: number[]; heights: number[] }> {
  return page.evaluate(({ sel, ms, least }) => new Promise((resolve) => {
    const out = { frames: 0, missing: 0, tops: [] as number[], heights: [] as number[] }
    const since = performance.now()
    const step = () => {
      const el = document.querySelector(sel)
      out.frames++
      if (!el) out.missing++
      else { const r = el.getBoundingClientRect(); out.tops.push(r.top); out.heights.push(r.height) }
      if (performance.now() - since < ms || out.frames < least) requestAnimationFrame(step); else resolve(out)
    }
    requestAnimationFrame(step)
  }), { sel, ms, least: FRAMES_HELD })
}

/** Every frame read kept the card's top and height as at his press, within `px` (a pixel; 0: exactly). */
export function heldPlace(label: string, before: { top: number; height: number }, f: { frames: number; missing: number; tops: number[]; heights: number[] }, px = 1): void {
  expect(f.frames, `${label}: frames read`).toBeGreaterThanOrEqual(FRAMES_HELD)
  expect(f.missing, `${label}: frames with no card`).toBe(0)
  const off = (xs: number[], y: number) => Math.max(...xs.map((x) => Math.abs(x - y)))
  expect(off(f.tops, before.top), `${label}: its top as at his press`).toBeLessThanOrEqual(px)
  expect(off(f.heights, before.height), `${label}: its height as at his press`).toBeLessThanOrEqual(px)
}
