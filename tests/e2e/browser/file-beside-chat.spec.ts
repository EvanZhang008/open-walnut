/**
 * A file asked for on a lead's threads opens BESIDE its chat, and a video goes on where it was left.
 *
 * What it walks, on the Org page as a person reads it: a thread card in the side bar names a video;
 * words are half typed in the chat. He presses the path: the Files split opens (the player on the
 * left, the live chat on the right), nothing covers the chat, and the half-typed words are still in
 * the box. He moves the video on and sends the words, and the player is the same one, where it was.
 * He leaves full screen and opens the file again: it goes on from there, paused. So it does after a
 * reload of the page. Until 2026-12-31 the press opened a full-page viewer over the chat, and every
 * open started the video at 0.
 *
 * Real: the fixture server, the lead's session (the mock CLI), its threads, the file routes. The clip
 * is a silent WAV made here (the same player code), or a real video by FILE_BESIDE_CLIP=<path>.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { AGENT_TEXT_BASE as base, click, openApp, showPointer } from './agent-text-entry-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { nodeOpens, removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const stamp = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Bird walk ${stamp}`
const CLIP = process.env.FILE_BESIDE_CLIP
const SHOTS = process.env.FILE_BESIDE_SHOTS
const made: string[] = []
let clip = ''
let dir = ''

/** One minute of silence, 8 kHz mono: decodable by every engine, and long enough to have a middle. */
function silentWav(seconds: number): Buffer {
  const rate = 8000, data = Buffer.alloc(seconds * rate, 128), head = Buffer.alloc(44)
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8)
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22)
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34)
  head.write('data', 36); head.writeUInt32LE(data.length, 40)
  return Buffer.concat([head, data])
}

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ baseURL: base, viewport: { width: 1600, height: 950 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(150_000)
  if (new URL(base).port === '3456') throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(Number(new URL(base).port))
  dir = path.join(fixtureRoot, 'projects', 'walnut', `beside-${stamp}`)
  clip = path.join(dir, CLIP ? `walk${path.extname(CLIP)}` : 'walk.wav')
  await fs.mkdir(dir, { recursive: true })
  if (CLIP) await fs.copyFile(CLIP, clip)
  else await fs.writeFile(clip, silentWav(60))
  for (const title of [`Route ${stamp}`, `Photos ${stamp}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  await startNode(request, lead)
  await nodeOpens(request, lead, { title: `The walk on film ${stamp}`, state: 'answered', reply: `The recording is at ${clip}` })
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (dir) await fs.rm(dir, { recursive: true, force: true })
})

async function openNode(page: Page) {
  await click(page, page.getByTestId('sidebar-org'))
  await click(page, page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.toLowerCase()}"]`))
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', `project:${PROJECT.toLowerCase()}`)
  const top = detail.getByTestId('org-top')
  if ((await top.getAttribute('data-view')) !== 'threads') await click(page, detail.getByTestId('org-top-threads'))
  await expect(detail.locator('.session-panel')).toBeVisible({ timeout: 30_000 })
  return detail
}

/** A picture of this step (FILE_BESIDE_SHOTS=<folder>), and a rest long enough to read it in a recorded run. */
const shot = async (page: Page, name: string) => {
  if (process.env.PW_VIDEO) await page.waitForTimeout(2200)
  if (SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: `${SHOTS}/${name}.png` }) }
}

test('a video named on a thread plays beside the chat, the chat stays usable, and it goes on where it was left', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await showPointer(page)
  await isolateUiPrefs(page)
  await openApp(page)
  const detail = await openNode(page)
  const panel = detail.locator('.session-panel')
  const link = detail.getByTestId('org-threads').locator(`a.file-link[data-file-path="${clip}"]`).first()
  const box = panel.locator('.chat-input-textarea').first()
  const player = panel.locator('.fv-media-preview').locator('video, audio')
  const at = () => player.evaluate((el: HTMLMediaElement) => el.currentTime)
  const beside = async () => {
    await expect(player).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.file-viewer-overlay'), 'nothing covers the page').toHaveCount(0)
    await expect.poll(() => player.evaluate((el: HTMLMediaElement) => el.readyState), { timeout: 20_000 }).toBeGreaterThan(0)
    // The chat is on screen to the right of the player, and a press lands in its box.
    const [p, c] = [(await player.boundingBox())!, (await box.boundingBox())!]
    expect(c.x).toBeGreaterThanOrEqual(p.x + p.width - 1)
    expect(await box.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el })).toBe(true)
  }

  await click(page, box)
  await page.keyboard.type('What is the bird at ')
  await shot(page, '01-before')
  await click(page, link)
  await beside()
  await expect(box).toHaveValue('What is the bird at ')
  await shot(page, '02-beside')

  // On to the middle (a test browser never plays media: src/lib/automation-silence.ts), and he writes
  // meanwhile: the player is never drawn anew, which would stop it and start it over.
  await player.evaluate((el: HTMLMediaElement) => { el.dataset.same = 'yes' })
  const slider = panel.getByRole('slider', { name: 'Video position' })
  if (await slider.count()) {
    const r = (await slider.boundingBox())!
    await page.mouse.click(r.x + r.width / 3, r.y + r.height / 2)
  } else await player.evaluate((el: HTMLMediaElement) => { el.currentTime = 20 })
  await expect.poll(at).toBeGreaterThan(15)
  await click(page, box)
  await page.keyboard.press('End')
  await page.keyboard.type('second 20?')
  await expect(box).toHaveValue('What is the bird at second 20?')
  await page.keyboard.press('Enter')
  await expect(panel.locator('.session-history')).toContainText('What is the bird at second 20?', { timeout: 30_000 })
  expect(await player.evaluate((el: HTMLMediaElement) => el.dataset.same), 'the same player').toBe('yes')
  expect(await at()).toBeGreaterThan(15)
  await shot(page, '03-talking')

  // Closed, then opened again from the card: it goes on from there, paused.
  await page.keyboard.type('half a thought')
  const left = await at()
  await click(page, panel.getByRole('button', { name: 'Exit full screen' }).or(detail.getByRole('button', { name: 'Exit full screen' })).first())
  await expect(player).toHaveCount(0)
  await expect(box, 'closing the file keeps the words').toHaveValue('half a thought')
  await shot(page, '04-closed')
  await click(page, link)
  await beside()
  await expect.poll(at).toBeGreaterThanOrEqual(left - 1)
  expect(await at()).toBeLessThan(left + 3)
  expect(await player.evaluate((el: HTMLMediaElement) => el.paused)).toBe(true)
  await expect(box).toHaveValue('half a thought')
  await shot(page, '05-again')

  // A reload of the page keeps the place too.
  const before = await at()
  await page.reload()
  await expect(player).toBeVisible({ timeout: 60_000 })
  await expect.poll(at, { timeout: 20_000 }).toBeGreaterThanOrEqual(before - 1)
  await shot(page, '06-reloaded')
  expect(errors).toEqual([])
})
