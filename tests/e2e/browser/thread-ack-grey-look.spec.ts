/**
 * The look of a thread card his Acknowledge takes away, through the built page, on a node's Threads in
 * their groups. The solid striped grey box drawn over a leaving card (ack-box.ts, picked 2026-12-05)
 * is retired (2026-12-07, the user: a card went to Needs you under his eyes as that box, looking
 * acknowledged): no `.thread-leaving-fill` is ever in the page. What his Acknowledge draws now:
 *  - with the stays on (threads_ack_stays): the card (or one box of a boxed card) greys in place,
 *    exactly its rectangle (its height too, within 1 px: the label is drawn in the room its controls
 *    had), "Acknowledged" on one line inside it, its words and its label read at 4.5:1 or more on its
 *    ground; the row below does not move (1 px); its minute over, it is gone with no copy and no fade
 *    (stay-minute.ts: a copy that fades keeps its room, and the line being read would move); what
 *    Hide all lets go, an act of the reader's own, still fades and goes;
 *  - with the stays off: the card fades at once where it stands, no grey layer over it, then goes.
 * Cases: a whole card light and dark at 1440 and 800, one box light and dark at 1440 and light at 800.
 * Stills under test-results/ackgrey-shots/ (`<case>-before.png` at his click, `<case>.png` greyed). Invented garden data, written into each node's file before
 * its first read.
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags, type PageFlags } from './page-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { cssColorToRgba } from './css-color'
import { endTimer, sampleFade } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const BASE = ['threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter', 'brief_off', 'threads_one_card', 'threads_fold_by_state', 'threads_leave_at_once', 'threads_close_motion']
const SHOTS = process.env.ACKGREY_SHOTS ?? 'test-results/ackgrey-shots'
const RAIL = '[data-testid="org-rail"]'
const cardSel = (id: string) => `${RAIL} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`
const rowKey = (project: string) => `project:${project.trim().toLowerCase()}`

type Kind = 'card' | 'box'
type Case = { kind: Kind; theme: 'light' | 'dark'; width: number; stays: boolean }
const CASES: Case[] = [
  { kind: 'card', theme: 'light', width: 1440, stays: true }, { kind: 'card', theme: 'dark', width: 1440, stays: true },
  { kind: 'card', theme: 'light', width: 800, stays: true }, { kind: 'card', theme: 'dark', width: 800, stays: true },
  { kind: 'box', theme: 'light', width: 1440, stays: true }, { kind: 'box', theme: 'dark', width: 1440, stays: true },
  { kind: 'box', theme: 'light', width: 800, stays: true },
  { kind: 'card', theme: 'light', width: 1440, stays: false },
]
const name = (c: Case) => `${c.kind}-${c.theme}-${c.width}${c.stays ? '' : '-no-stay'}`
// Each case on a node of its own, its threads ids made from its place in CASES.
const nodes = new Map<string, { project: string; target: string; below: string; ackId: string }>()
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
    nodes.set(name(c), { project, target: hex(2), below: hex(3), ackId: tm(2) })
  }
  fs.mkdirSync(SHOTS, { recursive: true })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

async function openLead(page: Page, c: Case, project: string): Promise<{ rail: Locator; pins: PageFlags }> {
  await page.setViewportSize({ width: c.width, height: 900 })
  await isolateUiPrefs(page)
  await page.emulateMedia({ colorScheme: c.theme })
  await page.addInitScript(([theme]) => { try { localStorage.setItem('walnut.motion', 'full'); localStorage.setItem('open-walnut-theme', theme!) } catch { /* storage blocked */ } }, [c.theme])
  // Every striped box ever put in the page, from its first paint (the retired look).
  await page.addInitScript(() => {
    const w = window as unknown as { __fills?: number }
    w.__fills = 0
    const count = (n: Node) => { if (n instanceof Element) w.__fills! += (n.matches('.thread-leaving-fill') ? 1 : 0) + n.querySelectorAll('.thread-leaving-fill').length }
    const start = () => new MutationObserver((ms) => { for (const x of ms) x.addedNodes.forEach(count) }).observe(document.documentElement, { childList: true, subtree: true })
    if (document.documentElement) start()
    else document.addEventListener('DOMContentLoaded', start)
  })
  const flags = [...BASE, ...(c.kind === 'box' ? ['threads_card_boxes'] : []), ...(c.stays ? ['threads_ack_stays'] : [])]
  const pins = await pinPageFlags(page, flags, c.stays ? [] : ['threads_ack_stays'])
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
  return { rail, pins }
}
const fills = (page: Page) => page.evaluate(() => ((window as unknown as { __fills: number }).__fills) + document.querySelectorAll('.thread-leaving-fill').length)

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
    const next = JSON.stringify(await l.boundingBox())
    if (next === was) break
    was = next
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
  const what = c.kind === 'card' ? 'a whole card' : 'one box of a boxed card'
  test(c.stays
    ? `his Acknowledge of ${what}, ${c.theme}, ${c.width} wide: greyed in place with "Acknowledged" on one line, never a striped box, gone with no fade at its minute's end, and what Hide all lets go fades`
    : `his Acknowledge of ${what} with the stays off, ${c.theme}, ${c.width} wide: it fades at once where it stands, never a striped box`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    const n = nodes.get(name(c))!
    const { rail, pins } = await openLead(page, c, n.project)
    const card = await shown(page, rail, n.target)
    const below = await shown(page, rail, n.below)
    const part = c.kind === 'card' ? card : card.locator(`[data-testid="org-thread-entry"][data-ack-id="${n.ackId}"]`)
    const ack = c.kind === 'card' ? card.getByTestId('org-thread-ack') : part.getByTestId('org-thread-entry-ack')
    // The list drawn whole first: each card's Follow up row comes with the node's task, 78 px a card
    // (2026-12-08: measured before it came, the greyed stay read as 78 px taller; every card grew alike).
    await expect(card.locator('[data-testid="org-thread-follow"], [data-testid="org-thread-box-follow"]').first()).toBeVisible({ timeout: 15_000 })
    await expect(below.locator('[data-testid="org-thread-follow"], [data-testid="org-thread-box-follow"]').first()).toBeVisible({ timeout: 15_000 })
    await part.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await ack.hover()
    await framesDrawn(page, 2)
    await resting(page, rail.getByTestId('org-thread-groups'))
    const was = await resting(page, part)
    const belowAt = (await below.boundingBox())!.y
    if (c.stays) {
      const rb = (await rail.boundingBox())!
      const top0 = Math.max(0, was.y - 60)
      await page.screenshot({ path: `${SHOTS}/${name(c)}-before.png`, clip: { x: rb.x, y: top0, width: Math.min(1280, rb.width), height: Math.min(900 - top0, was.height + 180) } })
    }
    const answered = page.waitForResponse((r) => r.request().method() === 'PATCH' && /threads/.test(r.url()), { timeout: 30_000 })
    if (!c.stays) {
      // No stay: the copy fades from his click, with no grey layer over it.
      const fading = sampleFade(page, 6_000)
      await ack.click()
      await answered
      const f = await fading
      console.log(`ack grey look ${name(c)}`, JSON.stringify(f))
      expect(f.most, 'a copy leaves').toBeGreaterThan(0)
      expect(f.minOpacity, 'it fades').toBeLessThan(0.6)
      expect(f.goneAt, 'then it is gone').toBeGreaterThan(0)
      await expect(page.locator(cardSel(n.target))).toHaveCount(0)
      expect(await fills(page), 'no striped box').toBe(0)
      expect(errors).toEqual([])
      return
    }
    await ack.click()
    await answered
    await expect(part).toHaveAttribute(c.kind === 'card' ? 'data-ack-stay' : 'data-ack-stay-box', '')
    await framesDrawn(page, 6)
    const look = await part.evaluate((el) => {
      const cs = getComputedStyle(el)
      const label = el.querySelector<HTMLElement>('[data-testid="thread-ack-stay-label"]')
      const words = el.querySelector<HTMLElement>('[data-testid="org-thread-bubble"], .org-thread-reply-description, [data-testid="org-thread-title"]')
      const r = el.getBoundingClientRect()
      const lab = label?.getBoundingClientRect() ?? null
      // Its lines: the tops of its words alone (its check icon sits lower than the words' line box).
      const lines = new Set<number>()
      const walk = label ? document.createTreeWalker(label, NodeFilter.SHOW_TEXT) : null
      for (let t = walk?.nextNode(); t; t = walk!.nextNode()) {
        if (!t.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(t)
        for (const q of Array.from(range.getClientRects())) if (q.width >= 1) lines.add(Math.round(q.top))
      }
      return {
        ground: cs.backgroundColor, rect: { x: r.x, y: r.y, w: r.width, h: r.height }, words: words ? getComputedStyle(words).color : null,
        label: label ? { text: label.textContent, lines: lines.size, rect: { x: lab!.x, y: lab!.y, w: lab!.width, h: lab!.height }, color: getComputedStyle(label).color, bg: getComputedStyle(label).backgroundColor } : null,
      }
    })
    console.log(`ack grey look ${name(c)}`, JSON.stringify({ ...look, was }))
    // A still of the greyed card, taken before it is judged.
    const rr = (await rail.boundingBox())!
    const top = Math.max(0, was.y - 60)
    await page.mouse.move(0, 0)
    await page.screenshot({ path: `${SHOTS}/${name(c)}.png`, clip: { x: rr.x, y: top, width: Math.min(1280, rr.width), height: Math.min(900 - top, look.rect.h + 180) } })
    // Its own rectangle as it stood at his click: the stay is only a look over it, never a new row.
    console.log(`ack grey look ${name(c)} height`, JSON.stringify({ was: was.height, now: look.rect.h }))
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(Math.abs(look.rect[k] - ({ x: was.x, y: was.y, w: was.width, h: was.height })[k]), `its ${k}`).toBeLessThanOrEqual(1)
    expect(cssColorToRgba(look.ground)[3], `its grey ground ${look.ground} is opaque`).toBe(1)
    if (look.words) expect(contrast(look.words, look.ground), `its words ${look.words} on ${look.ground}`).toBeGreaterThanOrEqual(4.5)
    const label = look.label!
    expect(label, 'its label').not.toBeNull()
    expect(label.text).toBe('Acknowledged')
    expect(label.lines, 'one line').toBe(1)
    expect(label.rect.x).toBeGreaterThanOrEqual(look.rect.x - 0.5)
    expect(label.rect.y).toBeGreaterThanOrEqual(look.rect.y - 0.5)
    expect(label.rect.x + label.rect.w).toBeLessThanOrEqual(look.rect.x + look.rect.w + 0.5)
    expect(label.rect.y + label.rect.h).toBeLessThanOrEqual(look.rect.y + look.rect.h + 0.5)
    expect(contrast(label.color, label.bg), `the label ${label.color} on ${label.bg}`).toBeGreaterThanOrEqual(4.5)
    const belowMoved = (await below.boundingBox())!.y - belowAt
    console.log(`ack grey look ${name(c)} row below moved`, belowMoved)
    expect(Math.abs(belowMoved), 'the row below keeps its place').toBeLessThanOrEqual(1)
    // Its minute over: gone in one commit, no copy drawn and nothing faded, so the line being read stands.
    const ending = sampleFade(page, 3_000)
    expect(await endTimer(page)).toBeGreaterThan(0)
    const end = await ending
    console.log(`ack grey look ${name(c)} end`, JSON.stringify(end))
    expect(end.greyedLeft, 'it went while the frames were read').toBe(0)
    expect(end.most, 'no copy leaves at the end of its minute').toBe(0)
    expect(end.opacityAnimations, 'nothing fades at the end of its minute').toBe(0)
    if (c.kind === 'card') await expect(page.locator(cardSel(n.target))).toHaveCount(0)
    else await expect(card.locator(`[data-testid="org-thread-boxes"] > ol:not(.is-earlier) > [data-ack-id="${n.ackId}"]`)).toHaveCount(0)
    // Hide all is the reader's own act: what it lets go fades and goes, still no striped box.
    await pins.set({ threads_ack_clear: true })
    const answeredBelow = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().includes(n.below), { timeout: 30_000 })
    await below.getByTestId('org-thread-entry-ack').or(below.getByTestId('org-thread-ack')).first().click()
    expect((await answeredBelow).status()).toBe(200)
    await expect(below).toHaveAttribute('data-ack-stay', '')
    const hideAll = below.getByTestId('thread-ack-stay-clear')
    await expect(hideAll).toBeVisible()
    const fading = sampleFade(page)
    await hideAll.click()
    // A card under the pointer keeps its section: the pointer leaves the list.
    await page.mouse.move(5, 5)
    const f = await fading
    console.log(`ack grey look ${name(c)} hide all`, JSON.stringify(f))
    expect(f.most, 'a copy leaves').toBeGreaterThan(0)
    expect(f.opacityAnimations, 'it fades').toBeGreaterThan(0)
    // Read from the fade itself, not from how many frames a loaded page drew of it.
    expect(f.fadedTo, 'it fades out').toBeLessThan(0.6)
    await expect(page.locator(`${RAIL} [data-testid="thread-leaving"], ${RAIL} [data-testid="thread-entry-leaving"]`)).toHaveCount(0, { timeout: 15_000 })
    await expect(page.locator(cardSel(n.below))).toHaveCount(0)
    expect(await fills(page), 'no striped box').toBe(0)
    expect(errors).toEqual([])
  })
}
