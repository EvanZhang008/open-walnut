/**
 * What the specs of a close that keeps what he reads share (thread-close-keeps-reader.spec.ts,
 * thread-close-keeps-copies.spec.ts): a lead's Threads (the Org page's rail) with a layout of answered
 * cards written into its node's file before its first read, the rail opened through the built page,
 * and the numbers read from a frame record. Invented garden data.
 */
import fs from 'node:fs'
import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { send } from './thread-reply-card-helpers'
import { framesDrawn, type Rec } from './thread-close-motion-helpers'

export const FLAGS = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion', 'threads_card_full', 'threads_card_whole']
export const RAIL = '[data-testid="org-rail"]'
export const BOX = `${RAIL} .org-rail-body:has(> .org-threads)`
export const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`

/** Each case's cards, top to bottom: a name and how many lines its answer has. */
export type Layout = Array<[string, number]>
export const fill = (p: string, n: number, lines = 3): Layout => Array.from({ length: n }, (_, i) => [`${p}${i}`, lines])
export interface CaseNode { project: string; ids: Record<string, string>; order: string[] }

/**
 * One lead per case, its threads (one answered card per layout row, the newest first) written into its
 * node's file before its first read. `tag` keeps one spec's thread ids apart from another's.
 */
export async function seedCases<K extends string>(request: APIRequestContext, port: number, cases: Record<K, Layout>, stamp: string, tag: string, made: string[]): Promise<Map<K, CaseNode>> {
  const { walnutHome } = await discoverBrowserFixture(port)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const nodes = new Map<K, CaseNode>()
  for (const [i, key] of (Object.keys(cases) as K[]).entries()) {
    const project = `Keeps reader ${tag}${key} ${stamp}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Rows ${key} ${stamp}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const ids: Record<string, string> = {}
    const threads = cases[key].map(([name, lines], k) => {
      const id = `th-00000${i}${tag}${String(k).padStart(2, '0')}0`
      ids[name] = id
      const answer = Array.from({ length: lines }, (_, j) => `Row ${k}, note ${j + 1}: the bed is weeded.`).join('\n\n')
      const minAgo = 2 + k
      return {
        id, title: `Garden row ${name} ${stamp}`, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo),
        messages: [{ id: id.replace('th-', 'tm-'), at: at(minAgo + 10), text: `How is row ${name}?`, via: 'chat', answer: { text: answer, at: at(minAgo + 8) }, readsNothing: true }],
      }
    })
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    nodes.set(key, { project, ids, order: cases[key].map(([n]) => n) })
  }
  return nodes
}

export async function openRail(page: Page, project: string): Promise<void> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await pinPageFlags(page, FLAGS)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${project.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  await expect(page.locator(RAIL).getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
}

/** Every card of `ids` shown whole (a quiet card starts folded by its word: threads_fold_by_state). */
export async function showAll(page: Page, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const card = page.locator(cardSel(id))
    if (!(await card.count())) {
      for (const fold of await page.locator(`${RAIL} [data-testid="org-thread-group-head"][aria-expanded="false"]`).all()) {
        await fold.click()
        if (await card.count()) break
      }
    }
    await expect(card).toHaveCount(1, { timeout: 30_000 })
    if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
    await expect(card.getByTestId('org-thread-folded')).toHaveCount(0)
  }
}

/** The box's scroll set so `id`'s top stands `above` px above the box's top (negative: below it). */
export async function scrollTo(page: Page, id: string, above: number): Promise<void> {
  await page.evaluate(({ box, s, above }) => {
    const b = document.querySelector<HTMLElement>(box)!
    b.scrollTop += document.querySelector(s)!.getBoundingClientRect().top - b.getBoundingClientRect().top + above
  }, { box: BOX, s: cardSel(id), above })
  await framesDrawn(page, 4)
}

export const boxOf = async (l: Locator) => (await l.boundingBox())!
/** The box's own top, its scroll and the room any keeper wrote on it or its list. */
export const boxState = (page: Page) => page.evaluate((box) => {
  const b = document.querySelector<HTMLElement>(box)!
  const list = b.querySelector<HTMLElement>('.org-threads')!
  return { top: b.getBoundingClientRect().top, scrollTop: b.scrollTop, max: b.scrollHeight - b.clientHeight, room: [b.style.paddingTop, b.style.paddingBottom, list.style.paddingTop, list.style.paddingBottom].join('|') }
}, BOX)

/** His Acknowledge of `name`'s card: its key pressed, then the pointer where `rest` says, the frames read until the page rests. */
export async function acknowledge(page: Page, card: Locator, rest: Locator | 'stay' | 'away'): Promise<void> {
  await card.getByTestId('org-thread-ack').click()
  if (rest === 'away') await page.mouse.move(4, 450, { steps: 4 })
  else if (rest !== 'stay') await restOn(page, rest)
}

/** His pointer moved onto `card` and resting there, as a mouse comes to rest on a row he reads. */
export async function restOn(page: Page, card: Locator): Promise<void> {
  const r = await boxOf(card)
  await page.mouse.move(r.x + r.width / 2, r.y + Math.min(r.height / 2, 40), { steps: 4 })
}

/**
 * His Acknowledge of `card` by the keyboard (its key focused, Enter) while his pointer already rests
 * on `reader`. A leave decides what he reads as its card leaves the flow, at the fade's start, a frame
 * after the press (leave-motion-run.ts armFlip, closeUp readsBelow), so this is the press that has the
 * pointer resting on a row below at that moment: a mouse press puts it on the key itself, and the
 * rows below that card glide up as designed (thread-close-keeps-reader.spec.ts (c)). Until the one
 * fade (2026-12-07) the copy held its room for 3 s first, and a pointer moved there after a mouse
 * press was resting in time.
 */
export async function acknowledgeResting(page: Page, card: Locator, reader: Locator): Promise<void> {
  await restOn(page, reader)
  await framesDrawn(page, 2)
  const key = card.getByTestId('org-thread-ack')
  await key.focus()
  await page.keyboard.press('Enter')
}

/**
 * No two cards drawn over each other in any frame where he sees them (the box's view: a row that is
 * off it takes its new place at once, by design), their heights as they stood, and no card over the
 * grey box while it shows (`grey` false: a check that holds a copy's fade itself, under which what comes
 * down is drawn by design).
 */
export function noOverlap(r: Rec, names: readonly string[], heights: Record<string, number>, view: { top: number; bottom: number }, grey = true): void {
  // In the order they stood before his press (a glide keeps it).
  const first = r.frames[0]!.cards
  const order = names.filter((n) => typeof first[n] === 'number').sort((x, y) => first[x]! - first[y]!)
  const seen = (top: number, bottom: number) => ({ top: Math.max(top, view.top), bottom: Math.min(bottom, view.bottom) })
  const over = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  for (const f of r.frames) {
    const live = order.filter((n) => typeof f.cards[n] === 'number').map((n) => ({ n, ...seen(f.cards[n]!, f.cards[n]! + heights[n]!) })).filter((c) => c.bottom > c.top)
    for (let i = 1; i < live.length; i++) expect(over(live[i]!, live[i - 1]!), `${live[i]!.n} drawn over ${live[i - 1]!.n} at ${Math.round(f.at - r.t0)} ms`).toBeLessThanOrEqual(1)
    for (const g of grey ? f.ghosts : []) {
      if (g.opacity * (g.fill ?? 1) < 0.15) continue
      const gs = seen(g.top, g.bottom)
      for (const c of live) expect(over(c, gs), `${c.n} over the grey box at ${Math.round(f.at - r.t0)} ms`).toBeLessThanOrEqual(1)
    }
  }
}

/** The cards of `ids` drawn whole before anything is measured: a part of each card can come a moment later (a Linux WebKit run measured every card 78 px shorter than it stood at his press). */
export async function untilSized(page: Page, sels: readonly string[]): Promise<void> {
  const sizes = () => page.evaluate((sels) => sels.map((s) => Math.round(document.querySelector(s)?.getBoundingClientRect().height ?? -1)).join(','), sels)
  let was = ''
  for (let i = 0, same = 0; i < 40 && same < 3; i++) { await framesDrawn(page, 15); const now = await sizes(); same = now === was ? same + 1 : 0; was = now }
}

/** The case's page, its cards shown, the box scrolled so `id` stands `above` px over its top: what each card's height is. */
export async function setUp(page: Page, n: CaseNode, key: string, id: string, above: number): Promise<{ heights: Record<string, number>; tracks: Record<string, string>; view: { top: number; bottom: number } }> {
  await openRail(page, n.project)
  await showAll(page, n.order.map((x) => n.ids[x]!))
  await untilSized(page, n.order.map((x) => cardSel(n.ids[x]!)))
  await scrollTo(page, n.ids[id]!, above)
  const heights: Record<string, number> = {}
  const tracks: Record<string, string> = {}
  for (const x of n.order) { heights[x] = (await boxOf(page.locator(cardSel(n.ids[x]!)))).height; tracks[x] = cardSel(n.ids[x]!) }
  const state = await boxState(page)
  console.log(`keeps reader ${key}`, JSON.stringify({ heights, ...state }))
  return { heights, tracks, view: { top: state.top, bottom: page.viewportSize()!.height } }
}

export const topsOf = (r: Rec, name: string) => r.frames.map((f) => f.cards[name]).filter((x): x is number => typeof x === 'number')
export const worst = (tops: number[], from: number) => tops.reduce((m, t) => (Math.abs(t - from) > Math.abs(m) ? t - from : m), 0)

/**
 * The biggest move of any copy he can still see (its fade times its grey over 0.05) from one frame to
 * the next (`px`, and where), and from where it was first drawn (`drift`).
 */
export function copyJumps(r: Rec): { px: number; at: number; id: string | null; drift: number } {
  const out = { px: 0, at: 0, id: null as string | null, drift: 0 }
  const seen = (g: Rec['frames'][number]['ghosts'][number]) => g.opacity * (g.fill ?? 1) > 0.05
  const first = new Map<string | null, number>()
  for (let i = 0; i < r.frames.length; i++) {
    for (const g of r.frames[i]!.ghosts) {
      if (!seen(g)) continue
      if (!first.has(g.id)) first.set(g.id, g.top)
      out.drift = Math.max(out.drift, Math.abs(g.top - first.get(g.id)!))
      const was = i > 0 ? r.frames[i - 1]!.ghosts.find((x) => x.id === g.id) : undefined
      if (!was || !seen(was)) continue
      const px = Math.abs(g.top - was.top)
      if (px > out.px) Object.assign(out, { px, at: Math.round(r.frames[i]!.at - r.t0), id: g.id })
    }
  }
  return out
}
