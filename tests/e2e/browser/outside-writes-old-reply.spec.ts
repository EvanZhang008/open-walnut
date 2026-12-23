/**
 * A session written on outside Walnut past one read (2026-12-23): opened, its last row is its newest one.
 *
 * One cluster of real processes (tests/helpers/host-judge-cluster.ts: the Mac server, the host's own
 * service that judges the session, their link), pages through a fake tunnel as in
 * host-judged-session-parity.spec.ts. The host's mock CLI answers one message; then turns join the same
 * transcript with nothing said to Walnut, more rows than one read brings (HISTORY_TAIL_LIMIT).
 *
 * The host says the session's `running` for that short turn after its result. The server took it for a
 * new turn, called off the clear of the finished one's stream (src/web/session-stream-buffer.ts), and
 * gave the old reply to every page that opened the chat for up to ten minutes; its row is above the
 * loaded rows, so the page drew it last, under the newest reply (web/src/stream/render-filter.ts). It
 * stays where it was written: before the outside turns, once.
 */
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { HOST_KEY, waitFor } from '../../helpers/replica-cluster.js'
import { startHostJudgeCluster, type HostJudgeCluster } from '../../helpers/host-judge-cluster.js'
import { startFakeTunnel, type FakeTunnel } from './replica-tunnel.js'
import { CHAT_VISIBLE_KEY } from './draft-helpers.js'
import { wheel } from './voice-selection-helpers.js'

test.use({ viewport: { width: 1280, height: 800 } })

/** Two rows a turn: past the 400 rows of one read. */
const OUTSIDE_TURNS = 215
const OLD = 'echo: left'
const NEWEST = `elsewhere reply ${OUTSIDE_TURNS}.`
const SHOTS = process.env.WALNUT_TASK_DIR ? `${process.env.WALNUT_TASK_DIR}/shots` : 'test-results/shots'

let h: HostJudgeCluster | null = null
let tunnel: FakeTunnel | null = null

test.beforeAll(async () => {
  test.setTimeout(900_000)
  h = await startHostJudgeCluster({ linkProxy: true })
  const pagePort = Number(new URL(test.info().project.use.baseURL ?? 'http://localhost:3457').port || 80)
  tunnel = await startFakeTunnel({ port: 0, replicaPort: h.c.macPort, pagePort })
  await waitFor(async () => { const s = await h!.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 180_000, 'the link to the host')
  // A real link is never instant: 40 ms each way is what puts the status after the result.
  h.c.slowLink({ delayMs: 40, bytesPerSec: 64 * 1024 * 1024, latencyOnly: true })
})

test.afterAll(async () => {
  test.setTimeout(180_000)
  await tunnel?.close().catch(() => undefined)
  await h?.stop()
})

const panel = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).first()
/** Every message drawn in the chat, top to bottom. */
const drawn = (page: Page, sid: string) => panel(page, sid).locator('.session-history').first().evaluate((el) =>
  [...el.querySelectorAll('.session-msg-user, .session-msg-assistant')].map((m) => ({
    role: m.classList.contains('session-msg-user') ? 'user' : 'assistant',
    text: m.querySelector('.session-msg-content')?.textContent?.trim() ?? '',
  })).filter((m) => m.text))
const old = async (page: Page, sid: string) => (await drawn(page, sid)).filter((m) => m.role === 'assistant' && m.text.includes(OLD)).length

/** The whole read of the chat (its first is the newest few rows), from here on. */
const wholeRead = (page: Page, sid: string) => page.waitForResponse((r) => r.url().includes(`/api/sessions/${sid}/history`) && !r.url().includes('source=streams'), { timeout: 60_000 }).then((r) => r.finished())
/** Its last row is the newest reply, and the old one is not among those drawn. */
async function expectNewestLast(page: Page, sid: string, read: Promise<unknown>): Promise<void> {
  await expect(panel(page, sid)).toBeVisible({ timeout: 60_000 })
  await read
  await expect.poll(async () => (await drawn(page, sid)).some((m) => m.text.includes(NEWEST)), { timeout: 60_000 }).toBe(true)
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  expect((await drawn(page, sid)).at(-1)?.text).toContain(NEWEST)
  expect(await old(page, sid)).toBe(0)
}

test('the newest reply is last at the first open and after a reload; the old one is at the top, once', async ({ page }) => {
  test.setTimeout(300_000)
  const cluster = h!
  const gate = path.join(cluster.c.base, 'left-gate')
  const title = 'Written elsewhere'
  const task = (await cluster.c.mac('POST', '/api/tasks', { title, project: 'Acme' })).json.task.id as string
  const cwd = fs.realpathSync(path.join(cluster.c.base, 'hh', 'work'))
  const started = await cluster.c.mac('POST', `/api/v1/tasks/${task}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message: `please leave ${OUTSIDE_TURNS} turns elsewhere after ${gate}` })
  expect(started.status, JSON.stringify(started.json)).toBe(202)
  const sid = started.json.sessionId as string
  const ended = async () => ((await cluster.mac(`/events?sid=${sid}`)) as Array<{ name: string }>).some((e) => e.name === 'session:result')
  await waitFor(ended, 120_000, 'the first answer')
  fs.writeFileSync(gate, '')
  await waitFor(() => fs.existsSync(`${gate}.written`), 60_000, 'the turns written elsewhere')
  // The server drops a finished turn's stream two seconds after its end: past that, a new page is given none.
  await new Promise((r) => setTimeout(r, 3_000))

  await page.addInitScript((key) => { try { localStorage.setItem(key, 'false') } catch { /* storage off */ } }, CHAT_VISIBLE_KEY)
  await page.goto(`http://127.0.0.1:${tunnel!.port}/`)
  await expect(page.locator('.todo-panel')).toBeVisible({ timeout: 120_000 })
  let read = wholeRead(page, sid)
  const row = page.locator(`.todo-panel-item[data-task-id="${task}"]`).first()
  await page.locator('.todo-search-input').fill(title)
  await expect(row).toBeVisible({ timeout: 30_000 })
  await row.locator('.todo-item-title').click()
  await expectNewestLast(page, sid, read)
  fs.mkdirSync(SHOTS, { recursive: true })
  await panel(page, sid).screenshot({ path: `${SHOTS}/outside-writes-end.png` })
  read = wholeRead(page, sid)
  await page.reload()
  await expectNewestLast(page, sid, read)

  // Up to the start: the reply stands in its own place, before the first outside turn.
  const earlier = panel(page, sid).locator('.session-show-earlier-btn', { hasText: /earlier/ }).first()
  await expect(async () => {
    if (await old(page, sid)) return
    await wheel(page, panel(page, sid), -20_000)
    await earlier.click({ timeout: 5_000 })
    throw new Error('more is earlier')
  }).toPass({ timeout: 120_000, intervals: [300] })
  expect(await old(page, sid)).toBe(1)
  const all = await drawn(page, sid)
  expect(all[all.findIndex((m) => m.role === 'assistant' && m.text.includes(OLD)) + 1]?.text).toContain('elsewhere ask 1')
})
