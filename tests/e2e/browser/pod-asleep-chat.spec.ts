import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, test, type Page } from '@playwright/test'
import { bunRuntime } from '../../helpers/bun-runtime.js'
import { reservePort } from './fixture-port'

/**
 * The chat of a task whose pod is asleep, in the real page (pod-asleep-server.ts): its last message is there at once,
 * nothing says that it is stale or still loading, a file it names opens, and nothing asked the pod's cluster to wake
 * it. One that may hold newer messages says so, and does not wake either.
 */

interface Fixture { port: number; sessions: [string, string]; bucketUrl: string; report: string }

let child: ChildProcessWithoutNullStreams | null = null
let fixture: Fixture
let output = ''

test.setTimeout(300_000)
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 820 } })

test.beforeAll(async () => {
  test.setTimeout(240_000)
  const port = await reservePort()
  child = spawn(bunRuntime(), ['tests/e2e/browser/pod-asleep-server.ts'], { cwd: process.cwd(), env: { ...process.env, PW_POD_ASLEEP_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
  const keep = (chunk: unknown) => { output = `${output}${String(chunk)}`.slice(-20_000) }
  child.stdout.on('data', keep)
  child.stderr.on('data', keep)
  await expect.poll(() => {
    if (child?.exitCode != null) throw new Error(`The fixture exited early (${child.exitCode})\n${output.slice(-8000)}`)
    return /POD_ASLEEP_READY (\{.*\})/.exec(output)?.[1] ?? null
  }, { timeout: 180_000, message: 'the fixture is serving' }).not.toBeNull()
  fixture = JSON.parse(/POD_ASLEEP_READY (\{.*\})/.exec(output)![1]!) as Fixture
})

test.afterAll(async () => {
  if (!child) return
  child.kill('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 2000))
  if (child.exitCode === null) child.kill('SIGKILL')
})

const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).last()
const open = async (page: Page, sid: string) => { await page.goto(`http://127.0.0.1:${fixture.port}/sessions?id=${sid}`); return panelOf(page, sid) }
const calls = async () => await (await fetch(`${fixture.bucketUrl}/calls`)).json() as string[]
const shot = (page: Page, name: string) => (process.env.PW_SHOTS ? page.screenshot({ path: `${process.env.PW_SHOTS}/${name}.png` }) : undefined)

test('its last message shows at once, with nothing loading or stale, and its pod sleeps on', async ({ page }) => {
  // What the page was told of the conversation by the read that asks past the stored tail: a stale answer is asked again.
  const stale: boolean[] = []
  page.on('response', async (r) => {
    const u = new URL(r.url())
    if (u.pathname.endsWith(`/${fixture.sessions[0]}/history`) && u.searchParams.get('source') !== 'streams') stale.push(!!((await r.json().catch(() => ({}))) as { stale?: boolean }).stale)
  })
  const panel = await open(page, fixture.sessions[0])
  await expect(panel.getByText('The last word before the sleep.')).toBeVisible({ timeout: 90_000 })
  await expect.poll(() => stale.length).toBeGreaterThan(0)
  expect(stale).not.toContain(true)
  await expect(panel.locator('.session-history-stale-banner')).toHaveCount(0)
  await expect(panel.getByTestId('session-history-loading-line')).toHaveCount(0)
  await expect(panel.getByText('And the beds?')).toHaveCount(1)
  await shot(page, 'asleep')
  const t0 = Date.now()
  await page.reload()
  await expect(panel.getByText('The last word before the sleep.')).toBeVisible()
  console.log(`last message after a reload: ${Date.now() - t0} ms`)
  expect((await calls()).filter((c) => !c.startsWith('save-url '))).toEqual([])
})

test('a file it delivered opens', async ({ page }) => {
  const panel = await open(page, fixture.sessions[0])
  await panel.getByText('report.md').first().click()
  await expect(page.getByText('Garden report').first()).toBeVisible({ timeout: 20_000 })
  await shot(page, 'asleep-file')
})

test('one that may hold newer messages says so, and sleeps on', async ({ page }) => {
  const panel = await open(page, fixture.sessions[1])
  await expect(panel.locator('.session-history-stale-banner')).toContainText('newer messages may be on it. Shown as last read on', { timeout: 90_000 })
  await expect(panel.getByText('It is drawn.')).toBeVisible()
  await shot(page, 'asleep-unread')
  expect((await calls()).filter((c) => !c.startsWith('save-url '))).toEqual([])
})
