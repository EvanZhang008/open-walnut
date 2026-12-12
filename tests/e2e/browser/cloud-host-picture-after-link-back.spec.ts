/**
 * A picture a reply names on a host Walnut cannot reach shows by itself once the host is back.
 *
 * A row of a session on another machine keeps the words its writer wrote, and its picture is
 * drawn by a request of its own (/api/local-image on the session's host). When the host is away
 * that request fails, and a browser never repeats a failed <img>: the picture stayed missing
 * until the conversation was opened again. Now the server says when it is worth
 * asking again (`pictures:may-load`: the host is due to be asked once more, or its link is
 * back) and the page asks again for the pictures of that host that did not load.
 *
 * Real clicks and typing, on the real-replica fixture with the Mac-to-companion link cut on
 * purpose (cloud-host-server.ts CLOUD_HOST_LINK_CONTROL=1, drop-hold: every connection closed,
 * new ones held silent). Nothing is mocked but the CLI on the box:
 *
 *   1. the link is up: a reply names a picture in the session's folder on the box by its file
 *      name, and the picture shows (a whole path would do the same, but this fixture's Mac and
 *      box share one disk: a whole path in the person's message exists on the Mac too, and is
 *      then sent as a picture of the Mac's own);
 *   2. the link is down and this server's copy of the picture is gone (its temp folder is
 *      swept): the conversation opens with its words, the picture is not there; the link comes
 *      back and the picture shows by itself, with no click and no reload;
 *   3. an outage longer than the server keeps asking on its own (three asks, 30 s apart): the
 *      link coming back alone brings the picture.
 *
 * One fixture, serial. Run with cloud-host-link-down.config.ts (one project at a time);
 * PW_VIDEO=1 records one clip per scenario.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { test, expect, type Page, type Locator } from '@playwright/test'
import { draftComposer, draftCwdPill, draftPanel, draftSend, loadHome, openDraft, REAL_PANEL, seedColumns } from './draft-helpers'

const CLOUD = '__cloudbox__'
test.describe.configure({ mode: 'serial' })

interface Fixture { projects: string; linkControlPort: number; base: string }
let sessionId: string | null = null
let chart = ''
/** What the session answers: the picture by its file name, under the session's folder. */
const REPLY = 'The chart is saved as chart.png'
/** The reply's row (the person's own message starts with the mock's prefix). */
const reply = (page: Page): Locator => column(page).getByText(/^The chart is saved as/).first()

async function fixture(): Promise<Fixture> {
  const port = new URL(String(test.info().project.use.baseURL)).port
  const file = path.join(os.tmpdir(), `walnut-cloudhost-pw-${port}.json`)
  for (let i = 0; i < 240 && !fs.existsSync(file); i++) await new Promise((r) => setTimeout(r, 250))
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as Fixture
}
const setLink = async (fx: Fixture, m: 'pass' | 'drop-hold') =>
  (await fetch(`http://127.0.0.1:${fx.linkControlPort}/mode?m=${m}`)).json()

/** Where this server keeps its copies of the hosts' pictures (LOG_DIR/images/remote; the fixture's LOG_DIR is <base>/mac/daemon). */
const mirrorDir = (fx: Fixture) => path.join(fx.base, 'mac', 'daemon', 'images', 'remote')

const column = (page: Page): Locator => page.locator(`${REAL_PANEL}[data-session-id="${sessionId}"]`)
/** The reply's picture, as the chat draws it from the words: a request of the image route for the path as written. */
const picture = (page: Page): Locator => column(page).locator(`img[src*="/api/local-image"][src*="${encodeURIComponent(chart)}"]`).first()
const drawn = (img: Locator) => img.evaluate((el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0).catch(() => false)

/** Mark the page and the picture's element as they stand while the host is away. */
async function markAsItStands(page: Page): Promise<void> {
  await picture(page).evaluate((el) => {
    el.setAttribute('data-stood-before', '1');
    (window as unknown as { stoodBefore?: boolean }).stoodBefore = true
  })
}
/**
 * The picture showed by being asked for again: the page was not loaded again, the row was not
 * drawn again (the same element), and its address is the versioned one a repeat ask gives it.
 */
async function showedByBeingAskedAgain(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { stoodBefore?: boolean }).stoodBefore === true)).toBe(true)
  await expect(picture(page)).toHaveAttribute('data-stood-before', '1')
  await expect(picture(page)).toHaveAttribute('src', /[?&]r=again\d+/)
}

/** A small bar chart as a PNG, so the picture is plain to see in the clip. */
function chartPng(): Buffer {
  const w = 240, h = 120
  const bars = [[30, 70], [84, 45], [138, 25], [192, 55]] as const
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    const row = y * (w * 3 + 1)
    for (let x = 0; x < w; x++) {
      const bar = bars.some(([bx, top]) => x >= bx && x < bx + 36 && y >= top && y < 110)
      const [r, g, b] = bar ? [0x8a, 0x6f, 0x4d] : [0xf4, 0xf1, 0xea]
      raw.set([r, g, b], row + 1 + x * 3)
    }
  }
  const crc = (buf: Buffer) => {
    let c = 0xffffffff
    for (const byte of buf) {
      c ^= byte
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4); head.writeUInt32BE(data.length)
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc(body))
    return Buffer.concat([head, body, tail])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Every answer of the image route for the picture, in order (the page's own requests). */
function watchPicture(page: Page): { statuses: number[] } {
  const seen = { statuses: [] as number[] }
  page.on('response', (res) => {
    const url = new URL(res.url())
    if (url.pathname === '/api/local-image' && url.searchParams.get('path') === chart) seen.statuses.push(res.status())
  })
  return seen
}

/** The conversation opened again in a new browser while the link is down, this server's copy of the picture gone. */
async function openWhileDown(page: Page, fx: Fixture) {
  await setLink(fx, 'drop-hold')
  fs.rmSync(mirrorDir(fx), { recursive: true, force: true })
  const seen = watchPicture(page)
  await seedColumns(page, [sessionId!])
  await loadHome(page)
  await expect(column(page)).toBeVisible({ timeout: 60_000 })
  // The words are there (this server's own copy of the conversation), the host is said to be away.
  await expect(reply(page)).toBeVisible({ timeout: 120_000 })
  await expect(column(page).getByTestId('session-host-down')).toBeVisible({ timeout: 60_000 })
  // The picture was asked for and the host has not said: 503, never "no such file".
  await expect.poll(() => seen.statuses.at(-1), { timeout: 60_000 }).toBe(503)
  expect(seen.statuses).not.toContain(404)
  await expect(picture(page)).toBeHidden()
  return seen
}

test('1. the link is up: a reply names a picture in the session\'s folder on the box, and the picture shows', async ({ page }) => {
  test.setTimeout(420_000)
  const fx = await fixture()
  await setLink(fx, 'pass')
  chart = `${fx.projects}/alpha/chart.png`
  fs.writeFileSync(chart, chartPng())
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))

  await loadHome(page)
  const panel = await openDraft(page)
  await draftCwdPill(panel).click()
  const picker = page.locator('.session-path-selector')
  await expect(picker).toBeVisible({ timeout: 15_000 })
  const tab = picker.locator(`.sps-host-tab[data-host="${CLOUD}"]`)
  await expect(tab).toBeVisible({ timeout: 90_000 })
  await tab.click()
  const input = picker.locator('.sps-search-input')
  await input.fill(`${fx.projects}/alpha`)
  await expect(picker.locator('.sps-path-item').first()).toBeVisible({ timeout: 120_000 })
  await input.press('Shift+Enter')
  await expect(picker).toBeHidden({ timeout: 15_000 })
  await draftComposer(page).fill(`snapshot-clean-turn:${REPLY}`)
  const started = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sessions/quick-start', { timeout: 120_000 })
  await draftSend(draftPanel(page)).click()
  let res = await started
  if (res.status() === 409) {
    const again = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/sessions/quick-start', { timeout: 120_000 })
    await page.getByRole('button', { name: 'Start anyway' }).click()
    res = await again
  }
  expect(res.status(), await res.text()).toBe(200)
  sessionId = (await res.json() as { sessionId: string }).sessionId
  await expect(column(page)).toBeVisible({ timeout: 60_000 })
  await expect(reply(page)).toBeVisible({ timeout: 120_000 })
  await expect(column(page).getByText('Claude Code is working')).toHaveCount(0, { timeout: 60_000 })

  // The picture, drawn from the reply's words.
  await expect(picture(page)).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => drawn(picture(page)), { timeout: 30_000 }).toBe(true)
  await page.waitForTimeout(1_500)
  expect(errors).toEqual([])
})

test('2. opened while the link is down: the words show without the picture; the link comes back and the picture shows by itself', async ({ page }) => {
  test.setTimeout(420_000)
  test.skip(!sessionId, 'needs the session of test 1')
  const fx = await fixture()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const seen = await openWhileDown(page, fx)
  await page.waitForTimeout(3_000)
  await markAsItStands(page)

  // ── The link comes back: nothing is clicked from here on ──
  await setLink(fx, 'pass')
  const upAt = Date.now()
  await expect(picture(page)).toBeVisible({ timeout: 120_000 })
  await expect.poll(() => drawn(picture(page)), { timeout: 30_000 }).toBe(true)
  console.log(`[picture-after-link-back] the picture showed ${Date.now() - upAt} ms after the link came back; answers: ${seen.statuses.join(',')}`)
  expect(seen.statuses).toContain(200)
  await showedByBeingAskedAgain(page)
  await expect(column(page).getByTestId('session-host-down')).toHaveCount(0, { timeout: 60_000 })
  // The row was not read again for it: its words stand as written.
  await expect(reply(page)).toBeVisible()
  await page.waitForTimeout(1_500)
  expect(errors).toEqual([])
})

test('3. an outage longer than the server keeps asking: the link coming back alone brings the picture', async ({ page }) => {
  test.setTimeout(600_000)
  test.skip(!sessionId, 'needs the session of test 1')
  const fx = await fixture()
  const seen = await openWhileDown(page, fx)
  // The server asks the host a few times, 30 s apart, and tells the page each time; the page asks
  // again and is told "not yet". Then nothing asks any more: 45 s pass with no answer (how many
  // asks came before depends on how the page's first request met the read's own).
  await expect.poll(async () => {
    const before = seen.statuses.length
    await page.waitForTimeout(45_000)
    return seen.statuses.length - before
  }, { timeout: 400_000, intervals: [100] }).toBe(0)
  expect(seen.statuses.every((s) => s === 503), `answers: ${seen.statuses.join(',')}`).toBe(true)
  await expect(picture(page)).toBeHidden()
  await markAsItStands(page)

  await setLink(fx, 'pass')
  const upAt = Date.now()
  await expect(picture(page)).toBeVisible({ timeout: 120_000 })
  await expect.poll(() => drawn(picture(page)), { timeout: 30_000 }).toBe(true)
  console.log(`[picture-after-link-back] after a long outage the picture showed ${Date.now() - upAt} ms after the link came back; answers: ${seen.statuses.join(',')}`)
  await showedByBeingAskedAgain(page)
  await page.waitForTimeout(1_500)
})
