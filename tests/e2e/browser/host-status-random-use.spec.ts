/**
 * Host status traffic at random while the person types and moves between pages, in the browser
 * (web/src/hooks/useHostStatus.ts and its clock, web/src/hooks/host-clock-moments.ts).
 *
 * Three routed hosts; a seeded run of frames that change a host (up, connecting, failed, a link
 * that drops), frames that move only the clock, one frame delivered twice, a late frame older than
 * what the page holds, the notification panel's System hosts opened and shut, Settings and back,
 * and keys typed into Home's chat box (Enter is never pressed). Then: every host line says what
 * the last frame says, and no page error was raised. This part sends no drops and no fresh connect
 * that a clock would end, so it does not cover the clock; the part below does.
 *
 * And the clock alone: a host whose link dropped three times in the last half hour reads
 * "Unstable"; with no frame at all, once the oldest drop is half an hour old it reads Connected
 * (2026-12-17: a frame that moves only the clock stopped drawing the views that read it, and these
 * views have no clock of their own, so the line stayed "Unstable" until some other frame came; the
 * store now wakes at that moment).
 */
import { test, expect, type Page } from '@playwright/test'
import { setup, connected, failed, connecting, stamp, chatShownLayout, type HS, type Hosts } from './host-problems-helpers'
import { openSystemHosts, closePanel, goRail } from './host-attention-helpers'
import { installEventStart, startNote, type EventStartFrom, type EventStartPage } from './event-start'

test.setTimeout(240_000)

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const SEED = Number(process.env.PW_HOST_SEED ?? 7)
const STEPS = Number(process.env.PW_HOST_STEPS ?? 30)
const HOSTS = [['ra-alpha', 'Alpha box'], ['ra-beta', 'Beta box'], ['ra-gamma', 'Gamma box']] as const
const FLAP_WINDOW_MS = 30 * 60_000

/** One frame on the app's socket as it is, with no new time (a duplicate or a late frame). */
async function dispatchRaw(page: Page, frame: HS): Promise<void> {
  await page.evaluate((data) => {
    const ws = (window as unknown as { __hpWs?: WebSocket }).__hpWs
    ws?.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'event', name: 'host:status', data, seq: Date.now(), __hp: true }) }))
  }, frame)
}

const line = (page: Page, host: string) => page.locator(`.notification-panel .nfc-daemon-row[data-host="${host}"] .nfc-daemon-status`)

test('random host status frames while typing and switching pages; "Unstable" ends by the clock', async ({ page }) => {
  const rnd = mulberry32(SEED)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(String(e)))
  await chatShownLayout(page)
  // The search index answers "ready" at once, so its 3 s refresh never draws the panel: the panel
  // below draws only for host status (and the store's own clock).
  await page.route((url) => url.pathname === '/api/search-index/status', (route) => route.fulfill({ json: { status: 'ready', error: null, model: { name: 'Test model', downloaded: true }, stores: {} } }))
  const h: Hosts = await setup(page, [connected(...HOSTS[0]), failed(...HOSTS[1], 'unreachable'), connecting(...HOSTS[2])], 'ready', { listHosts: true })
  // Keydown to the frame after it, in the page (event-start.ts: from the listener where the key's
  // own time is on another clock, and counted).
  await installEventStart(page)
  await page.evaluate(() => {
    const w = window as unknown as EventStartPage & { __keys: number[]; __keyFroms: EventStartFrom[] }
    w.__keys = []
    w.__keyFroms = []
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopImmediatePropagation(); return }
      if (e.key.length !== 1) return
      const { t0, from } = w.__walnutEventStart(e)
      w.__keyFroms.push(from)
      requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => w.__keys.push(Math.round(performance.now() - t0)); c.port2.postMessage(0) })
    }, true)
  })
  const sent = new Map<string, HS[]>(HOSTS.map(([x]) => [x, [h.map.get(x)!]]))
  const log: string[] = []
  let where: 'home' | 'panel' | 'settings' = 'home'

  for (let step = 0; step < STEPS; step++) {
    const [x, label] = pick(HOSTS)
    const r = rnd()
    if (r < 0.25) {
      const k = rnd()
      const s = k < 0.35 ? connected(x, label) : k < 0.6 ? connecting(x, label) : failed(x, label, pick(['unreachable', 'auth', 'timeout']))
      await h.push(s)
      sent.get(x)!.push(h.map.get(x)!)
      log.push(`change ${x} ${s.phase}`)
    } else if (r < 0.45) {
      await h.push(h.map.get(x)!)
      sent.get(x)!.push(h.map.get(x)!)
      log.push(`clock ${x}`)
    } else if (r < 0.55) {
      const f = stamp(h.map.get(x)!)
      h.map.set(x, f)
      sent.get(x)!.push(f)
      await dispatchRaw(page, f)
      await dispatchRaw(page, f)
      log.push(`one frame twice ${x}`)
    } else if (r < 0.65) {
      const older = sent.get(x)!.slice(0, -1)
      if (older.length) { await dispatchRaw(page, pick(older)); log.push(`late frame ${x}`) }
    } else if (r < 0.85) {
      // Move: Home, the System hosts in the panel, Settings.
      const to = pick(['home', 'panel', 'settings'] as const)
      if (where === 'panel') await closePanel(page, 'escape')
      if (to === 'panel') await openSystemHosts(page)
      else if (to === 'settings') await goRail(page, 'settings')
      else await goRail(page, 'home')
      where = to
      log.push(`go ${to}`)
    } else {
      // The panel may be open over Settings: shut it, then go Home unless Home is what it was over.
      if (where === 'panel') await closePanel(page, 'escape')
      if (where !== 'home') { await goRail(page, 'home'); where = 'home' }
      const box = page.locator('.main-page textarea').filter({ visible: true }).first()
      await expect(box, 'Home has a chat box to type into').toBeInViewport({ timeout: 10_000 })
      await box.click()
      await page.keyboard.type('the quick brown fox ', { delay: 60 })
      await box.fill('')
      log.push('typing')
    }
  }

  // Every host line says what the last frame says.
  if (where === 'panel') await closePanel(page, 'escape')
  if (where !== 'home') await goRail(page, 'home')
  await openSystemHosts(page)
  for (const [x, label] of HOSTS) {
    const last = h.map.get(x)!
    const why = `${x} after: ${log.join(', ')}`
    if (last.phase === 'failed') {
      // A failed host takes a problem row (its failure, Retry, Fix with agent), not a status line.
      await expect(page.getByTestId('nfc-remote-hosts').getByRole('group', { name: label }), why).toBeVisible({ timeout: 10_000 })
      await expect(line(page, x), why).toHaveCount(0)
      continue
    }
    const phaseLine = new RegExp(`^${String(last.phaseLabel).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
    await expect(line(page, x), why).toHaveText(last.connected ? /^Connected/ : phaseLine, { timeout: 10_000 })
  }

  // The clock alone ends "Unstable": the oldest of three drops leaves the half hour in 20 s.
  const t = Date.now()
  await h.push({ ...connected(...HOSTS[0]), drops: [t - FLAP_WINDOW_MS + 20_000, t - 60_000, t - 30_000] } as HS)
  await expect(line(page, HOSTS[0][0])).toHaveText(/^Unstable/, { timeout: 15_000 })
  await expect(page.getByTestId('nfc-remote-hosts')).toHaveClass(/\bwarn\b/)
  // No frame from here on.
  await expect(line(page, HOSTS[0][0])).toHaveText(/^Connected/, { timeout: 35_000 })
  await expect(page.getByTestId('nfc-remote-hosts')).not.toHaveClass(/\bwarn\b/)

  const { keys, froms } = await page.evaluate(() => { const w = window as unknown as { __keys: number[]; __keyFroms: EventStartFrom[] }; return { keys: w.__keys, froms: w.__keyFroms } })
  const sorted = [...keys].sort((a, b) => a - b)
  console.log('HOST-RANDOM ' + JSON.stringify({ seed: SEED, steps: STEPS, log, keys: keys.length, keyP50: sorted[Math.floor(sorted.length / 2)] ?? -1, keyMax: sorted.at(-1) ?? -1 }) + startNote(froms))
  expect(errors, 'no page error').toEqual([])
})
