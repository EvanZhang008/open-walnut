/**
 * What the specs of "Clear all" in the Threads list share (thread-clear-all-top.spec.ts,
 * thread-clear-all-top-keys.spec.ts, and the bar row's specs): the seeds of a plain result card, the
 * list's bar row, a greyed card's own Clear all, his Acknowledge on a card, where the focus is, and a
 * card's place read frame by frame after a press. Invented garden data only.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { framesDrawn, maxMove, since, stopFrames, watchFrames, type Rec } from './thread-close-motion-helpers'
import { RAIL, cardSel } from './thread-leave-stay-helpers'

export const hx = (n: number) => n.toString(16).padStart(12, '0')
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
/**
 * A result he has not read, for a lead's seeded threads file: one question, one answer, the card's own
 * Acknowledge. `stamp`: the run's own mark, at the end of every title.
 */
export const plainOf = (stamp: string) => (id: string, title: string, minAgo: number, text = `Yes: ${title.toLowerCase()} is dug over and raked.`) => ({
  id, title: `${title} ${stamp}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(minAgo + 3), text: 'Is the bed dug?', via: 'chat', readsNothing: true, answer: { text, at: at(minAgo), part: true } }],
})
export const threadsOf = async (request: APIRequestContext, task: string) =>
  ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads?: Array<{ id: string }> }).threads ?? []

/**
 * The row's thresholds, read where they are written once (thread-list-bar.css): the width of the
 * row inside its padding from which the keys stand beside the count, the one from which the
 * decisions key stands in that line too, and the one from which the older cards' key stands beside
 * its words.
 */
const BAR_SHEET = fs.readFileSync('web/src/styles/thread-list-bar.css', 'utf8')
const thresholdOf = (part: string): number => {
  const found = [...BAR_SHEET.matchAll(/@container thread-list-bar \(min-width: (\d+)px\) \{\n([\s\S]*?)\n\}/g)].filter((r) => r[2]!.includes(part))
  return found.length === 1 ? Number(found[0]![1]) : NaN
}
export const KEYS_BESIDE = thresholdOf('.thread-list-bar-keys')
/** From this width the decisions key stands in the count's line too (the row is one line); between KEYS_BESIDE and it, the decisions key is a line of its own above the count key. */
export const ONE_LINE = thresholdOf('align-self: stretch')
export const OLDER_BESIDE = thresholdOf('.thread-sweep-older-ask')
/** From this width the Organize key beside a count says its word; under it the key is its icon (thread-organize.css: the one block that names no lower width). */
export const ORGANIZE_WORD = Math.ceil(Number(fs.readFileSync('web/src/styles/thread-organize.css', 'utf8').match(/@container thread-list-bar \(max-width: ([\d.]+)px\) \{/)?.[1] ?? NaN))
/** The width of the bar row in `root` inside its padding (px): what its layout follows. */
export const rowInner = (p: Page, root = RAIL) => p.locator(`${root} .thread-list-bar`).first().evaluate((el) => { const cs = getComputedStyle(el); return el.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) })

/**
 * THE BAR ROW'S RULE, read once for every spec that checks where its keys stand
 * (thread-list-bar-phone-keys.spec.ts, thread-list-bar-short-pane.spec.ts, thread-cards-tree.spec.ts):
 * every open decision is said first; the keys (List / Tree, Organize) take no line of their own; so
 * from the keys' threshold up (KEYS_BESIDE) they stand at the right of the row's FIRST line. That
 * line is the decisions key's while a decision is open and the row is under the one line's threshold
 * (ONE_LINE: the count is then the line under it), and the count's otherwise (with no decision, or
 * from ONE_LINE up, where the decisions key stands at the head of the count's own line).
 *
 * `first`: the key at the head of the row's first line (the decisions key when one is drawn, else
 * the count key or the words in its place). `apart`: how far the keys' middle line is from that
 * key's (px). `countUnder`: how far the count's middle line is under the first line's (0: the count
 * is the first line). `clear`: from the first line's key to the keys (px). A key's middle is that of
 * what it draws (a ground clipped to the content box leaves its padding out, as the small switch's).
 */
export const firstLineOf = (p: Page, root = RAIL) => p.locator(`${root} .thread-list-bar`).first().evaluate((row) => {
  const cs = getComputedStyle(row)
  const r1 = (n: number) => Math.round(n * 10) / 10
  const part = (t: string) => row.querySelector<HTMLElement>(`[data-testid="${t}"]`)
  const mid = (el: Element) => {
    const r = el.getBoundingClientRect(), s = getComputedStyle(el)
    const bare = s.backgroundClip === 'content-box'
    return (r.top + (bare ? parseFloat(s.paddingTop) : 0) + r.bottom - (bare ? parseFloat(s.paddingBottom) : 0)) / 2
  }
  const decisions = part('thread-sweep-decisions'), count = part('thread-sweep-key') ?? part('thread-sweep-said')
  const head = decisions ?? count
  const keys = row.querySelector<HTMLElement>('.thread-list-bar-keys')
  const key = keys?.firstElementChild ?? null
  return {
    inner: row.getBoundingClientRect().width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
    decision: !!decisions,
    first: head ? (head === decisions ? 'decisions' as const : 'count' as const) : null,
    apart: head && key ? r1(Math.abs(mid(head) - mid(key))) : null,
    countUnder: head && count ? r1(mid(count) - mid(head)) : null,
    clear: head && keys ? r1(keys.getBoundingClientRect().left - head.getBoundingClientRect().right) : null,
  }
})
export type FirstLine = Awaited<ReturnType<typeof firstLineOf>>
/** The rule holds in this row: it is wide enough for the keys to stand beside its first line (under that they are the line under the count). */
export const keysBesideFirstLine = (at: FirstLine): boolean => at.inner >= KEYS_BESIDE && at.apart !== null
/** What a check of `apart` says. */
export const firstLineSays = (at: FirstLine): string => `a row ${at.inner} px wide, ${at.decision ? 'a decision open' : 'no decision open'}: the keys share the middle line of the row's first line, the ${at.first} key's (px apart)`

export const rail = (p: Page) => p.getByTestId('org-rail')
/** The list's bar row in `root`; `bar`: the row while it is the list's bar (something in it: kept at the top). */
export const row = (p: Page, root = RAIL) => p.locator(`${root} .thread-list-bar`)
export const bar = (p: Page, root = RAIL) => p.locator(`${root} [data-thread-list-bar]`)
export const scroller = (p: Page) => p.locator(`${RAIL} .org-rail-body`)
export const countKey = (p: Page) => rail(p).getByTestId('thread-sweep-key')
export const card = (p: Page, id: string, root = RAIL) => p.locator(cardSel(id, root))
/** The Clear all a greyed card offers (stay-label.tsx ClearKey): in its stay's label or its tools row. */
export const cardClear = (p: Page, id: string, root = RAIL) => card(p, id, root).getByTestId('thread-ack-stay-clear')
/** The list's bar row holds no Clear all: it lives on the greyed cards only. */
export const noBarClear = (p: Page, root = RAIL) => expect(p.locator(`${root} [data-testid="thread-list-clear"]`)).toHaveCount(0)
export const greyed = (c: Locator) => expect(c).toHaveAttribute('data-ack-stay', '', { timeout: 30_000 })
export const boxOf = async (l: Locator) => (await l.boundingBox())!
/** The card whose frame has the sweep's focus. */
export const swept = (p: Page) => p.evaluate(() => { const a = document.activeElement; return a instanceof HTMLElement && a.hasAttribute('data-sweep-at') && a.matches('[data-testid="org-thread"]') ? a.dataset.threadId ?? null : null })

/** His Acknowledge on a card of the list in `root` (the card's own, or its one box's), its write answered, the card greyed. */
export async function acknowledge(p: Page, id: string, root = RAIL): Promise<void> {
  const c = card(p, id, root)
  await expect(c).toHaveCount(1, { timeout: 30_000 })
  await c.evaluate((el) => el.scrollIntoView({ block: 'nearest' }))
  if (await c.getByTestId('org-thread-folded').count()) await c.getByTestId('org-thread-show').click()
  const ack = c.locator('[data-testid="org-thread-ack-all"], [data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]').first()
  await expect(ack).toBeVisible({ timeout: 30_000 })
  const answered = p.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(id), { timeout: 30_000 })
  await ack.click()
  expect((await answered).status()).toBe(200)
  await greyed(c)
}

/** A picture of `l` inside the window, written to `path`: at most 1280 px wide, the pointer out of the way. */
export async function shotOf(p: Page, l: Locator, path: string): Promise<void> {
  await p.mouse.move(0, 0)
  await framesDrawn(p, 6)
  const r = await boxOf(l)
  const vp = p.viewportSize()!
  const x = Math.max(0, r.x), y = Math.max(0, r.y)
  await p.screenshot({ path, clip: { x, y, width: Math.min(1280, r.x + r.width - x, vp.width - x), height: Math.min(r.y + r.height - y, vp.height - y) } })
}

/**
 * Where the focus is (`on`, `card`, and whether it is whole in the scroller's view: `inView`), and the
 * first card of the list that stays (not greyed, no copy) whose head is whole in the scroller's view,
 * below the bar row as drawn now (`first`).
 */
export const focusNow = (p: Page) => p.evaluate((sel) => {
  const list = document.querySelector(`${sel} [data-testid="org-threads"]`)!
  const box = document.querySelector(`${sel} .org-rail-body`)!.getBoundingClientRect()
  const floor = Math.max(box.top, list.querySelector(':scope > [data-thread-list-bar]')?.getBoundingClientRect().bottom ?? box.top)
  const whole = (el: Element) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top >= floor && r.bottom <= box.bottom }
  const heads = Array.from(list.querySelectorAll<HTMLElement>('[data-testid="org-thread"]:not([data-copy]):not([data-ack-stay])'))
    .filter((c) => !c.closest('[data-testid="thread-leaving"]'))
    .map((c) => ({ id: c.dataset.threadId ?? '', head: c.querySelector<HTMLElement>('[data-testid="org-thread-head"]') }))
    .filter((c): c is { id: string; head: HTMLElement } => !!c.head)
  const a = document.activeElement as HTMLElement | null
  return { on: a?.getAttribute('data-testid') ?? null, card: a?.closest<HTMLElement>('[data-testid="org-thread"]')?.dataset.threadId ?? null, inView: !!a && a !== document.body && whole(a), first: heads.find((c) => whole(c.head))?.id ?? null }
}, RAIL)

/** How long a card's place is read after a press: the QA walk of 2026-12-16 saw a card move 1.5 to 3 s after it. */
export const PLACE_WATCH_MS = 4_500

/** What placeAfter read of one tracked thing, and of the list's scroll. */
export interface PlaceRead { top: number | null; moved: number; at: number | null }
export interface PlacesRead { of: Record<string, PlaceRead>; scroll: string }

/**
 * A card's place from a press on, frame by frame: `press` is run with the watch on (its click or Enter
 * starts the clock), the frames are read for PLACE_WATCH_MS after it, and each tracked thing (a name
 * and its selector) comes back with where it stood first, the most it moved (px) and when it first
 * stood more than 2 px away (ms after the press; null: never). `scroll`: every change of the list's
 * scroll, as "ms: px". The pointer is left where the press put it.
 */
export async function placeAfter(p: Page, tracks: Record<string, string>, press: () => Promise<void>): Promise<PlacesRead> {
  await watchFrames(p, tracks, { box: `${RAIL} .org-rail-body` })
  await press()
  await p.waitForTimeout(PLACE_WATCH_MS)
  const rec: Rec = await stopFrames(p)
  const of: Record<string, PlaceRead> = {}
  for (const name of Object.keys(tracks)) {
    const drawn = rec.frames.filter((f) => typeof f.cards[name] === 'number')
    const top = drawn.length ? drawn[0]!.cards[name]! : null
    const first = top === null ? undefined : drawn.find((f) => Math.abs(f.cards[name]! - top) > 2)
    of[name] = { top, moved: maxMove(rec, name), at: first ? Math.round(since(rec, first)) : null }
  }
  const scroll = rec.frames.flatMap((f, i) => (i === 0 || Math.round(f.scrollTop) !== Math.round(rec.frames[i - 1]!.scrollTop) ? [`${rec.t0 ? Math.round(since(rec, f)) : 'before'}: ${Math.round(f.scrollTop)}`] : [])).join(', ')
  return { of, scroll }
}
