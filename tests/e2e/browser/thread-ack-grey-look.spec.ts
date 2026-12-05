/**
 * The look of a thread card his Acknowledge takes away (experiment threads_close_motion; the user's
 * pick no. 5 of 2026-12-05: web/src/components/org/ack-box.ts, web/src/styles/thread-close-motion.css),
 * through the built page, on a node's Threads in their groups:
 *  - a whole card (plain cards), light and dark, at 1440 and at 800 wide;
 *  - one box of a boxed card (threads_card_boxes), light and dark at 1440, light at 800.
 * At his click the card's place is a solid grey box (its colour opaque, alpha 1) with the diagonal
 * stripes, exactly the card's (or the box's) rectangle; nothing of the card shows through it but its
 * label ("Acknowledged · <title>" for a card, "Acknowledged" for a box), one line, inside the box, read
 * at 4.5:1 or more on its ground; the row below it moves 0 px through the hold; then it goes.
 * The copy's clocks are held by the test (thread-close-motion-clocks.ts): every moment it reads is the
 * moment it set, never one a loaded host's frames carried it to. Stills of the hold are written under
 * test-results/ackgrey-shots/. Invented garden data, written into each node's file before its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { copiesHeld, holdCopyClocks, releaseCopyClocks, seekCopy } from './thread-close-motion-clocks'
import { cssColorToRgba } from './css-color'
import { FADE_AT_MS, FLIP_AHEAD_MS } from '../../../web/src/components/org/close-motion'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const BASE = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion']
const SHOTS = 'test-results/ackgrey-shots'
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

type Kind = 'card' | 'box'
type Case = { kind: Kind; theme: 'light' | 'dark'; width: number }
const CASES: Case[] = [
  { kind: 'card', theme: 'light', width: 1440 }, { kind: 'card', theme: 'dark', width: 1440 },
  { kind: 'card', theme: 'light', width: 800 }, { kind: 'card', theme: 'dark', width: 800 },
  { kind: 'box', theme: 'light', width: 1440 }, { kind: 'box', theme: 'dark', width: 1440 },
  { kind: 'box', theme: 'light', width: 800 },
]
const name = (c: Case) => `${c.kind}-${c.theme}-${c.width}`
// Each case on a node of its own, its threads ids made from its place in CASES.
const nodes = new Map<string, { project: string; target: string; below: string; title: string; ackId: string }>()
const made: string[] = []

test.describe.configure({ mode: 'default' })
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const now = Date.now()
  const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString()
  const m = (id: string, minAgo: number, text: string, answer: string, read = false) => ({
    id, at: at(minAgo), text, via: 'chat', answer: { text: answer, at: at(minAgo - 2) }, ...(read ? { readAt: at(minAgo - 3) } : { readsNothing: true }),
  })
  const card = (id: string, title: string, minAgo: number, messages: unknown[]) => ({ id, title, titled: true, state: 'answered', createdAt: at(minAgo + 30), updatedAt: at(minAgo), messages })
  for (const [i, c] of CASES.entries()) {
    const project = `Allotment ${i} ${STAMP}`
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Plot work ${i} ${STAMP}`, project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    const hex = (n: number) => `th-0000000${i}a${n}0`
    const tm = (n: number) => `tm-0000000${i}b${n}0`
    const title = `Seed potatoes for the north bed ${STAMP}`
    const threads = c.kind === 'card'
      ? [
          card(hex(1), `Compost heap turned ${STAMP}`, 2, [m(tm(1), 30, 'Was the compost turned?', 'Turned on Saturday; it is warm inside.')]),
          card(hex(2), title, 3, [m(tm(2), 40, 'Which seed potatoes for the north bed?', 'Charlotte: they keep well and suit the clay. Chit them on the shed sill for three weeks before planting.')]),
          card(hex(3), `Bean poles ${STAMP}`, 4, [m(tm(3), 50, 'Are the bean poles up?', 'Eight poles up, tied at the top with twine.')]),
        ]
      : [
          card(hex(2), title, 3, [
            m(tm(1), 60, 'Did the rake come back?', 'Yes, it hangs by the door.', true),
            m(tm(2), 40, 'Which seed potatoes?', 'Charlotte: they keep well and suit the clay.'),
            m(tm(3), 39, 'And when to plant them?', 'In the second week of April, once the soil is warm.'),
          ]),
          card(hex(3), `Bean poles ${STAMP}`, 30, [m(tm(4), 50, 'Are the bean poles up?', 'Eight poles up, tied at the top with twine.')]),
        ]
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads }))
    nodes.set(name(c), { project, target: hex(2), below: hex(3), title, ackId: tm(2) })
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, c: Case, project: string): Promise<Locator> {
  await page.setViewportSize({ width: c.width, height: 900 })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: c.theme })
  await page.addInitScript(([theme]) => { try { localStorage.setItem('walnut.motion', 'full'); localStorage.setItem('open-walnut-theme', theme!) } catch { /* storage blocked */ } }, [c.theme])
  await pinPageFlags(page, c.kind === 'box' ? [...BASE, 'threads_card_boxes'] : BASE)
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.locator(`[data-testid="org-channel"][data-key="${rowKey(project)}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', rowKey(project))
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  const rail = page.getByTestId('org-rail')
  await expect(rail.getByTestId('org-thread-groups')).toBeVisible({ timeout: 30_000 })
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe(c.theme)
  return rail
}

/** A card shown whole (a quiet card starts folded by its word: threads_fold_by_state). */
async function shown(page: Page, rail: Locator, id: string): Promise<Locator> {
  const card = page.locator(cardSel(id))
  if (!(await card.count())) {
    for (const fold of await rail.locator('[data-testid="org-thread-group-head"][aria-expanded="false"]').all()) {
      await fold.click()
      if (await card.count()) break
    }
  }
  await expect(card).toBeVisible({ timeout: 30_000 })
  if (await card.getByTestId('org-thread-folded').count()) await card.getByTestId('org-thread-show').click()
  return card
}

/** The rectangle of `l` once it is the same over a few frames running. */
async function resting(page: Page, l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  let was = JSON.stringify(await l.boundingBox())
  for (let i = 0; i < 20; i++) {
    await framesDrawn(page, 4)
    const now = JSON.stringify(await l.boundingBox())
    if (now === was) break
    was = now
  }
  return (await l.boundingBox())!
}

/** WCAG contrast of two computed colours (opaque), read by css-color.ts. */
function contrast(a: string, b: string): number {
  const lum = (c: string) => {
    const [r, g, bl] = cssColorToRgba(c).slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x! + 0.05) / (y! + 0.05)
}

for (const c of CASES) {
  test(`his Acknowledge of ${c.kind === 'card' ? 'a whole card' : 'one box of a boxed card'}, ${c.theme}, ${c.width} wide: a solid striped grey box with its one-line label, nothing below moves, then it goes`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const n = nodes.get(name(c))!
    const rail = await openLead(page, c, n.project)
    const card = await shown(page, rail, n.target)
    const below = await shown(page, rail, n.below)
    const part = c.kind === 'card' ? card : card.locator(`[data-testid="org-thread-entry"][data-ack-id="${n.ackId}"]`)
    const ack = c.kind === 'card' ? card.getByTestId('org-thread-ack') : part.getByTestId('org-thread-entry-ack')
    const copyId = c.kind === 'card' ? 'thread-leaving' : 'thread-entry-leaving'
    // The whole of it in the rail's view, under no head of the page.
    await part.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await ack.hover()
    await framesDrawn(page, 2)
    await holdCopyClocks(page, RAIL, copyId)
    // Where it stands at his click, once the rail rests (a scrollbar or a late font moves it first: a
    // Linux WebKit run measured the card 6 px wider than it stood at the click).
    const was = await resting(page, part)
    const belowAt = (await below.boundingBox())!.y
    const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && /threads/.test(r.url()), { timeout: 30_000 })
    await ack.click()
    const copy = page.locator(`${RAIL} [data-testid="${copyId}"]`)
    await expect(copy).toHaveCount(1)
    expect(await copiesHeld(page), 'its clocks held from the start').toBeGreaterThanOrEqual(1)
    await answered
    // In the hold (1.5 s on), the server's answer in.
    await seekCopy(copy, 1_500)
    await framesDrawn(page, 3)
    const look = await copy.evaluate((el) => {
      const layer = el.querySelector<HTMLElement>(':scope > .thread-leaving-fill')
      if (!layer) return null
      const label = layer.querySelector<HTMLElement>('.thread-leaving-label')
      const cs = getComputedStyle(layer)
      const lr = layer.getBoundingClientRect()
      // What is drawn on top at the middle of every word and control of the card (made hit-testable for the moment).
      const pe: Array<[HTMLElement, string]> = []
      const wasInert = el.inert
      el.inert = false
      for (const x of [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]) { pe.push([x, x.style.pointerEvents]); x.style.pointerEvents = 'auto' }
      const through: string[] = []
      // Only where the list's own scroll box shows it (a page head over the box covers both).
      let sb: HTMLElement | null = el.parentElement
      while (sb && !/auto|scroll/.test(getComputedStyle(sb).overflowY)) sb = sb.parentElement
      const view = (sb ?? document.documentElement).getBoundingClientRect()
      const onTop = (x: number, y: number, what: string) => {
        if (x < view.left || y < view.top || x > view.right || y > view.bottom) return
        const top = document.elementFromPoint(x, y)
        if (top && sb && !sb.contains(top)) return
        if (!(top && (top === layer || layer.contains(top)))) through.push(`${what} under ${top?.tagName ?? 'nothing'}.${(top as HTMLElement | null)?.className ?? ''}`)
      }
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
      for (let t = walk.nextNode(); t; t = walk.nextNode()) {
        if (!t.textContent?.trim() || layer.contains(t)) continue
        const r = document.createRange()
        r.selectNodeContents(t)
        for (const q of Array.from(r.getClientRects())) if (q.width >= 1 && q.height >= 1) onTop(q.left + q.width / 2, q.top + q.height / 2, JSON.stringify(t.textContent.trim().slice(0, 24)))
      }
      for (const x of Array.from(el.querySelectorAll<HTMLElement>('button, img, svg, textarea, input, [role="button"]'))) {
        if (layer.contains(x)) continue
        const q = x.getBoundingClientRect()
        if (q.width >= 1 && q.height >= 1) onTop(q.left + q.width / 2, q.top + q.height / 2, x.tagName)
      }
      for (const [x, v] of pe) x.style.pointerEvents = v
      el.inert = wasInert
      const lab = label?.getBoundingClientRect() ?? null
      const range = document.createRange()
      if (label) range.selectNodeContents(label)
      const lines = label ? new Set(Array.from(range.getClientRects()).map((q) => Math.round(q.top))).size : 0
      return {
        opacity: Number(cs.opacity), copyOpacity: Number(getComputedStyle(el).opacity), bg: cs.backgroundColor, image: cs.backgroundImage,
        rect: { x: lr.x, y: lr.y, w: lr.width, h: lr.height }, through,
        label: label ? { text: label.textContent, lines, rect: { x: lab!.x, y: lab!.y, w: lab!.width, h: lab!.height }, color: getComputedStyle(label).color, bg: getComputedStyle(label).backgroundColor, cut: label.scrollWidth > label.clientWidth } : null,
      }
    })
    expect(look, 'a grey box over it').not.toBeNull()
    console.log(`ack grey look ${name(c)}`, JSON.stringify({ ...look, was }))
    // Solid: opaque in colour and in opacity, the stripes its picture.
    expect(look!.opacity, 'drawn whole in the hold').toBeGreaterThan(0.99)
    expect(look!.copyOpacity, 'the copy whole in the hold').toBeGreaterThan(0.99)
    expect(cssColorToRgba(look!.bg)[3], `its colour ${look!.bg} is opaque`).toBe(1)
    expect(look!.image, 'the diagonal stripes').toMatch(/^linear-gradient\(135deg/)
    // Exactly the card's (or the box's) rectangle as it stood at his click.
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(look!.rect[k] - ({ x: was.x, y: was.y, w: was.width, h: was.height })[k]), `its ${k}`).toBeLessThanOrEqual(0.5)
    // Nothing of the card through it but its label.
    expect(look!.through, 'nothing of the card shows through').toEqual([])
    const label = look!.label!
    expect(label, 'its label').not.toBeNull()
    expect(label.text).toBe(c.kind === 'card' ? `Acknowledged · ${n.title}` : 'Acknowledged')
    expect(label.lines, 'one line').toBe(1)
    expect(label.rect.x).toBeGreaterThanOrEqual(look!.rect.x)
    expect(label.rect.y).toBeGreaterThanOrEqual(look!.rect.y)
    expect(label.rect.x + label.rect.w).toBeLessThanOrEqual(look!.rect.x + look!.rect.w + 0.5)
    expect(label.rect.y + label.rect.h).toBeLessThanOrEqual(look!.rect.y + look!.rect.h + 0.5)
    expect(contrast(label.color, label.bg), `the label ${label.color} on ${label.bg}`).toBeGreaterThanOrEqual(4.5)
    // The row below stands where it stood, through the hold, with the server's answer in.
    expect(Math.abs((await below.boundingBox())!.y - belowAt), 'the row below at 1.5 s').toBeLessThanOrEqual(0.5)
    // A still of the hold: the rail around the box.
    const rr = (await rail.boundingBox())!
    const top = Math.max(0, was.y - 60)
    await page.screenshot({ path: `${SHOTS}/${name(c)}.png`, clip: { x: rr.x, y: top, width: Math.min(1280, rr.width), height: Math.min(900 - top, was.height + 180) } })
    if (name(c) === 'card-light-1440') {
      // A box too short for its label at the top (a folded line): the label in its middle; shorter
      // than the label itself, the box alone (thread-close-motion.css, its container queries).
      const fit = await copy.evaluate((el) => {
        const layer = el.querySelector<HTMLElement>(':scope > .thread-leaving-fill')!
        const label = layer.querySelector<HTMLElement>('.thread-leaving-label')!
        const out = [32, 26, 18].map((h) => {
          Object.assign(layer.style, { bottom: 'auto', height: `${h}px` })
          const lr = label.getBoundingClientRect(), br = layer.getBoundingClientRect()
          return { h, shown: getComputedStyle(label).display !== 'none', top: lr.top - br.top, bottom: lr.bottom - br.top }
        })
        Object.assign(layer.style, { bottom: '', height: '' })
        return out
      })
      console.log('ack grey look, a short box', JSON.stringify(fit))
      for (const f of fit.slice(0, 2)) {
        expect(f.shown, `${f.h} px: the label shows`).toBe(true)
        expect(f.top, `${f.h} px: inside the box`).toBeGreaterThanOrEqual(0)
        expect(f.bottom, `${f.h} px: inside the box`).toBeLessThanOrEqual(f.h + 0.5)
      }
      expect(fit[2]!.shown, '18 px: the box alone').toBe(false)
    }
    await seekCopy(copy, FADE_AT_MS - FLIP_AHEAD_MS - 30)
    await framesDrawn(page, 2)
    expect(Math.abs((await below.boundingBox())!.y - belowAt), 'the row below just before it leaves the flow').toBeLessThanOrEqual(0.5)
    // Then it goes.
    await releaseCopyClocks(page)
    await expect(copy).toHaveCount(0, { timeout: 15_000 })
    if (c.kind === 'card') await expect(page.locator(cardSel(n.target))).toHaveCount(0)
    expect(errors).toEqual([])
  })
}
