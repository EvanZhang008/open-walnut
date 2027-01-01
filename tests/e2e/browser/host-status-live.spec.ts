/**
 * Live remote-host status: the picker, Settings and the System pane show each
 * host's connect progress as it happens, driven by `host:status` WS events
 * rather than by polling list-dirs.
 *
 * The remote host is injected through page.route and the status events are
 * dispatched on the app's real socket (no ssh is spawned). The server side of
 * the contract is pinned in tests/web/routes/hosts-status.test.ts and
 * tests/web/ws/host-status-event.test.ts. Every interaction is a real UI
 * action; page.goto is used only to load the app.
 */
import { test, expect, type Page, type Route } from '@playwright/test'
import { openDraft } from './draft-helpers'
import { resetServerHostFixture } from './host-problems-helpers'
import { dropFakes } from './route-teardown'

const HOST = 'devbox'
const HOST_LABEL = 'Big dev box'
const HOSTNAME = 'devbox.example.test'

type Phase = 'idle' | 'ssh' | 'probe' | 'upload' | 'start' | 'tunnel' | 'handshake' | 'connected' | 'reconnecting' | 'failed' | 'queued'
const STEPS: Array<{ phase: Phase; label: string }> = [
  { phase: 'ssh', label: 'SSH' },
  { phase: 'probe', label: 'Probe' },
  { phase: 'upload', label: 'Upload Walnut' },
  { phase: 'start', label: 'Start Walnut' },
  { phase: 'tunnel', label: 'Tunnel' },
  { phase: 'handshake', label: 'Handshake' },
]

interface HostStatus {
  host: string; label: string; hostname: string; user?: string
  connected: boolean; phase: Phase; phaseLabel: string
  steps: Array<{ phase: Phase; label: string; status: 'done' | 'active' | 'todo' }>
  note?: string; phaseElapsedMs: number; connectElapsedMs: number
  error?: string; kind?: string; hint?: string; retryInMs?: number
  warmup?: string; at: number
}

/** Mirrors describeConnectPhase() in src/core/sessions/host-connect-hint.ts. */
const PHASE_LABEL: Record<Phase, string> = {
  idle: `Connecting to ${HOST_LABEL}`,
  ssh: `Opening an SSH connection to ${HOST_LABEL}`,
  probe: `Checking whether Walnut is running on ${HOST_LABEL}`,
  upload: `Uploading Walnut to ${HOST_LABEL}`,
  start: `Starting Walnut on ${HOST_LABEL}`,
  tunnel: `Opening the tunnel to ${HOST_LABEL}`,
  handshake: `Handshaking with the Walnut server on ${HOST_LABEL}`,
  connected: `Connected to ${HOST_LABEL}`,
  reconnecting: `Reconnecting to ${HOST_LABEL}`,
  failed: `Could not connect to ${HOST_LABEL}`,
  queued: `Waiting for another host to finish connecting, then ${HOST_LABEL}`,
}

/** Build one status payload the way the server's buildHostStatus() shapes it. */
function status(phase: Phase, extra: Partial<HostStatus> = {}): HostStatus {
  const idx = STEPS.findIndex(s => s.phase === phase)
  const steps = STEPS.map((s, i) => ({
    ...s,
    status: phase === 'connected' ? 'done' as const
      : idx < 0 ? 'todo' as const
      : i < idx ? 'done' as const : i === idx ? 'active' as const : 'todo' as const,
  }))
  return {
    host: HOST, label: HOST_LABEL, hostname: HOSTNAME, user: 'me',
    connected: phase === 'connected', phase, phaseLabel: PHASE_LABEL[phase], steps,
    note: phase === 'upload'
      ? `First connect installs Walnut on ${HOST_LABEL}; this can take a few minutes. It keeps going in the background: you can close this.` : undefined,
    phaseElapsedMs: 12_000, connectElapsedMs: 40_000, at: Date.now(), ...extra,
  }
}

const input = (page: Page) => page.locator('.sps-search-input')
const list = (page: Page) => page.locator('.sps-path-list')
const hostTab = (page: Page) => page.locator('.sps-host-tab', { hasText: HOST_LABEL })

/** Capture the app's own socket so server frames can be injected verbatim. */
async function captureWs(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = window.WebSocket
    window.WebSocket = class HostStatusTestWebSocket extends original {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        const socketUrl = new URL(String(url), window.location.href)
        const holder = window as unknown as { __hsWs?: WebSocket }
        if (socketUrl.pathname === '/ws' && !holder.__hsWs) holder.__hsWs = this
      }
    } as typeof WebSocket
    for (const key of Object.getOwnPropertyNames(original)) {
      if (key === 'prototype' || key === 'length' || key === 'name') continue
      try {
        ;(window.WebSocket as unknown as Record<string, unknown>)[key] =
          (original as unknown as Record<string, unknown>)[key]
      } catch {
        // Read-only browser constants already exist on the subclass.
      }
    }
  })
}

async function waitForWs(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const ws = (window as unknown as { __hsWs?: WebSocket }).__hsWs
    return !!ws && ws.readyState === WebSocket.OPEN
  }, null, { timeout: 30_000 })
}

/** Dispatch one `host:status` server frame on the captured socket. */
async function pushStatus(page: Page, s: HostStatus): Promise<void> {
  await page.evaluate((data) => {
    const ws = (window as unknown as { __hsWs?: WebSocket }).__hsWs
    if (!ws) throw new Error('the app WebSocket was never captured')
    ws.dispatchEvent(new MessageEvent('message', {
      data: JSON.stringify({ type: 'event', name: 'host:status', data, seq: Date.now() }),
    }))
  }, s)
}

/** The host list the picker reads (history untouched) + the status hydrate answer. */
async function injectHost(page: Page, initial: HostStatus): Promise<{ statusCalls: () => number }> {
  let statusCalls = 0
  await page.route('**/api/sessions/working-dirs', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { dirs: unknown[]; hosts?: unknown[] }
    body.hosts = [...(body.hosts ?? []), { alias: HOST, label: HOST_LABEL }]
    await route.fulfill({ response: res, json: body })
  })
  await page.route('**/api/hosts/status', async (route) => {
    statusCalls++
    await route.fulfill({ json: { hosts: [initial] } })
  })
  return { statusCalls: () => statusCalls }
}

/**
 * The remote host's list-dirs answers: `pending` while `mode.value` is
 * 'pending', folders once it is 'dirs', a hostError once it is 'error', and
 * none at all while it is 'hold' (the read waits until `answerHeld`). `~/`
 * (the picker's open-time prewarm) never counts as one of the user's requests.
 */
type ListMode = 'pending' | 'dirs' | 'error' | 'hold'
function scriptRemoteListDirs(page: Page, mode: { value: ListMode; dirs: string[] }) {
  const calls: URL[] = []
  /** Wall-clock of each user-driven call, to measure the fallback poll's cadence. */
  const times: number[] = []
  /** Reads left unanswered in `hold` mode, in the order sent (a list-dirs read with `wait=` is a long poll: the page sends the next one beside it). */
  const held: Array<{ route: Route; parent: string }> = []
  const body = (value: Exclude<ListMode, 'hold'>, parent: string) => {
    if (value === 'pending') return { dirs: [], parent, exists: true, pending: { phase: 'upload', label: PHASE_LABEL.upload, elapsedMs: 1200 } }
    if (value === 'error') return { dirs: [], parent, exists: true, hostError: { message: 'Permission denied (publickey).', kind: 'auth', hint: 'Check the key.' } }
    return { dirs: mode.dirs.map(d => parent + d), parent, exists: true }
  }
  const handler = async (route: Route) => {
    const url = new URL(route.request().url())
    if (url.searchParams.get('host') !== HOST) return route.fallback()
    const prefix = url.searchParams.get('prefix') ?? '/'
    const parent = prefix.endsWith('/') ? prefix : prefix.slice(0, prefix.lastIndexOf('/') + 1)
    if (prefix === '~/') {
      return route.fulfill({ json: { dirs: [], parent, exists: true, pending: { phase: 'ssh', label: 'prewarm', elapsedMs: 0 } } })
    }
    calls.push(url)
    times.push(Date.now())
    if (mode.value === 'hold') { held.push({ route, parent }); return }
    return route.fulfill({ json: body(mode.value, parent) })
  }
  /** Answer the i-th held read now. */
  const answerHeld = (i: number, value: Exclude<ListMode, 'hold'>) => held[i].route.fulfill({ json: body(value, held[i].parent) })
  return { calls, times, held, answerHeld, install: () => page.route('**/api/sessions/list-dirs**', handler) }
}

async function openPicker(page: Page): Promise<void> {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await waitForWs(page)
  const panel = await openDraft(page)
  await panel.locator('.draft-composer-bar .session-action-chip').first().click()
  await expect(page.locator('.session-path-selector')).toBeVisible()
  if ((await input(page).inputValue()) !== '') {
    await input(page).press('Escape')
    await expect(input(page)).toHaveValue('')
  }
}

// A server host fixture another spec left loaded would push real frames for `devbox`.
test.beforeAll(async ({ request }) => { await resetServerHostFixture(request) })
test.beforeEach(async ({ page }) => {
  await captureWs(page)
})
// A route callback still in flight when the page closes must not fail the test.
test.afterEach(async ({ page }) => { await dropFakes(page) })

test('host tab carries a live status dot: connecting → connected → failed, each from one WS frame', async ({ page }) => {
  await injectHost(page, status('ssh'))
  await openPicker(page)

  const dot = hostTab(page).locator('.sps-host-dot')
  await expect(dot).toHaveClass(/sps-host-dot-connecting/)
  // One tooltip per tab: the button's, '{label}: {status}'; the dot has none of its own.
  await expect(hostTab(page)).toHaveAttribute('title', `${HOST_LABEL}: Connecting`)
  // One accessible name too: the tab's; the dot inside it is decorative.
  await expect(hostTab(page)).toHaveAttribute('aria-label', `${HOST_LABEL}: Connecting`)
  await expect(dot).toHaveAttribute('aria-hidden', 'true')
  expect(await dot.getAttribute('aria-label')).toBeNull()
  expect(await dot.getAttribute('title')).toBeNull()
  // Local and All never get a dot: there is nothing to connect to.
  await expect(page.locator('.sps-host-tab', { hasText: 'This Mac' }).locator('.sps-host-dot')).toHaveCount(0)
  await expect(page.locator('.sps-host-tab', { hasText: 'All' }).locator('.sps-host-dot')).toHaveCount(0)

  await pushStatus(page, status('connected'))
  await expect(dot).toHaveClass(/sps-host-dot-connected/)

  await pushStatus(page, status('failed', { error: 'Permission denied (publickey).', kind: 'auth', hint: 'Check the key.', retryInMs: 58_000 }))
  await expect(dot).toHaveClass(/sps-host-dot-failed/)
  await expect(hostTab(page)).toHaveAttribute('title', `${HOST_LABEL}: Could not connect to ${HOST_LABEL}`)
})

test('the app reads host status once at load, so the picker opens with the dots already known', async ({ page }) => {
  const hydrate = await injectHost(page, status('connected'))
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await waitForWs(page)
  // One read shortly after the first paint, before anyone opened anything, and one more when the page's socket came up
  // only after it: what the server said in between reached nobody (web/src/api/events-missed.ts).
  await expect.poll(() => hydrate.statusCalls(), { timeout: 8_000 }).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  const atLoad = hydrate.statusCalls()
  expect(atLoad).toBeLessThanOrEqual(2)

  const panel = await openDraft(page)
  await panel.locator('.draft-composer-bar .session-action-chip').first().click()
  await expect(page.locator('.session-path-selector')).toBeVisible()
  const dot = hostTab(page).locator('.sps-host-dot')
  await expect(dot).toHaveClass(/sps-host-dot-connected/)
  // Opening the picker did not have to ask again (the answer was fresh).
  expect(hydrate.statusCalls()).toBe(atLoad)
})

test('connecting row shows the step list; a WS frame advances it with no extra list-dirs request; connected fetches at once', async ({ page }) => {
  await injectHost(page, status('upload'))
  const mode = { value: 'pending' as ListMode, dirs: ['projects', 'scratch'] }
  const remote = scriptRemoteListDirs(page, mode)
  await remote.install()
  await openPicker(page)
  await hostTab(page).click()
  await input(page).fill('/home/me/')

  // The row is drawn from the status the app read at load, whether or not the host's read answered yet.
  const row = list(page).locator('.sps-host-connecting')
  await expect(row).toBeVisible()
  const steps = row.locator('.sps-host-step')
  await expect(steps).toHaveCount(6)
  await expect(row.locator('.sps-host-step[data-step="ssh"]')).toHaveAttribute('data-status', 'done')
  await expect(row.locator('.sps-host-step[data-step="probe"]')).toHaveAttribute('data-status', 'done')
  await expect(row.locator('.sps-host-step[data-step="upload"]')).toHaveAttribute('data-status', 'active')
  await expect(row.locator('.sps-host-step[data-step="start"]')).toHaveAttribute('data-status', 'todo')
  await expect(row.locator('.sps-host-step-note')).toContainText('First connect installs Walnut')
  await expect(row.locator('.sps-host-step-total')).toContainText(/Connecting for/)
  // Full contrast, never the old whisper.
  expect(await row.evaluate(el => parseFloat(getComputedStyle(el).opacity))).toBe(1)
  // One wait, one indicator.
  await expect(list(page).getByTestId('sps-loading')).toHaveCount(0)

  // Park the poll chain: the next fallback poll is held, so from here a request can only be
  // one a frame caused, however fast or slow this run is. The host's first read must have
  // answered `pending` before that (the picker waits on a host only from then): a hold that
  // caught the first read left no wait for the frames to act on.
  await expect.poll(() => remote.calls.length, { message: 'the first read is sent and answered' }).toBeGreaterThan(0)
  mode.value = 'hold'
  await expect.poll(() => remote.held.length, { message: 'the next fallback poll is sent and held', timeout: 30_000 }).toBe(1)
  const parkedCalls = remote.calls.length

  // Two more phases arrive over the socket. The row follows each frame on its own, with no
  // request (the count is checked again once the host is listed, when one would long be in).
  await pushStatus(page, status('start', { note: undefined }))
  await expect(row.locator('.sps-host-step[data-step="start"]')).toHaveAttribute('data-status', 'active')
  expect(remote.calls.length).toBe(parkedCalls)
  await expect(row.locator('.sps-host-step[data-step="upload"]')).toHaveAttribute('data-status', 'done')
  await expect(row.locator('.sps-host-step-note')).toHaveCount(0)
  await pushStatus(page, status('handshake', { note: undefined }))
  await expect(row.locator('.sps-host-step[data-step="handshake"]')).toHaveAttribute('data-status', 'active')
  expect(remote.calls.length).toBe(parkedCalls)

  // While the socket is pushing, the fallback poll is lazy: once the held poll answers, the
  // next one waits 4s+ (it is held in turn, and parks the chain again).
  const answeredAt = Date.now()
  await remote.answerHeld(0, 'pending')
  await expect.poll(() => remote.held.length, { message: 'the lazy poll is sent and held', timeout: 30_000 }).toBe(2)
  expect(remote.times[remote.times.length - 1] - answeredAt).toBeGreaterThanOrEqual(4000)

  // Connected: the listing is fetched immediately, by the frame's own read. The fallback poll
  // can never bring it: its chain waits on the held read.
  mode.value = 'dirs'
  await pushStatus(page, status('connected'))
  await expect(list(page).locator('.sps-path-item.sps-live', { hasText: 'projects' })).toBeVisible()
  await expect(list(page).locator('.sps-path-item.sps-live', { hasText: 'scratch' })).toBeVisible()
  await expect(row).toHaveCount(0)
  await expect(hostTab(page).locator('.sps-host-dot')).toHaveClass(/sps-host-dot-connected/)
  // The lazy poll and the connected frame's read: no frame of a connecting phase sent one.
  expect(remote.calls.length).toBe(parkedCalls + 2)
})

test('failure arrives over WS: the note names the cause and the fix; Retry reconnects and the note clears', async ({ page }) => {
  await injectHost(page, status('tunnel'))
  const mode = { value: 'pending' as 'pending' | 'dirs' | 'error', dirs: ['work'] }
  const remote = scriptRemoteListDirs(page, mode)
  await remote.install()
  const connects: string[] = []
  await page.route(`**/api/hosts/${HOST}/connect`, async (route) => {
    connects.push(route.request().method())
    // The route answers after the warmup has QUEUED the host (no ssh yet).
    await route.fulfill({ json: { ok: true, status: status('queued', { phaseElapsedMs: 0, connectElapsedMs: 0, warmup: 'queued' }) } })
  })
  await openPicker(page)
  await hostTab(page).click()
  await input(page).fill('/home/me/')
  await expect(list(page).locator('.sps-host-connecting')).toBeVisible()

  await pushStatus(page, status('failed', {
    error: 'Permission denied (publickey).', kind: 'auth',
    hint: `Walnut runs \`ssh me@${HOSTNAME}\` without a password prompt. Make sure that command works from this machine on its own, then retry.`,
    retryInMs: 58_000,
  }))
  const down = list(page).locator(`.sps-host-note[data-host="${HOST}"]`)
  await expect(down).toHaveAttribute('data-type', 'connect')
  await expect(down.locator('.hft-headline')).toHaveText(`Could not connect to ${HOST_LABEL}`)
  await expect(down.locator('.hft-hint')).toContainText(`ssh me@${HOSTNAME}`)
  await down.getByRole('button', { name: 'Show SSH output' }).click()
  await expect(down.locator('pre')).toHaveText('Permission denied (publickey).')
  await expect(list(page).locator('.sps-host-connecting')).toHaveCount(0)
  expect(await down.evaluate(el => parseFloat(getComputedStyle(el).opacity))).toBe(1)

  // Retry: the host's connect route (the same one Settings uses), and the row
  // goes back to showing progress as the reconnect walks the steps again; the
  // folders land when it is done.
  await down.getByRole('button', { name: 'Retry' }).click()
  await expect.poll(() => connects).toEqual(['POST'])
  // What the server really pushes next: the cleared failure (idle, no cause),
  // then the warmup taking the host (queued), then the first real step. None of
  // the first two may bring the failure note back or read as a new failure.
  await pushStatus(page, status('idle', { phaseElapsedMs: 0, connectElapsedMs: 0, warmup: 'failed' }))
  await pushStatus(page, status('queued', { phaseElapsedMs: 0, connectElapsedMs: 0, warmup: 'queued' }))
  await expect(list(page).locator('.sps-host-connecting')).toContainText('Waiting for another host')
  await expect(list(page).locator('.sps-host-connecting .sps-host-step[data-status="active"]')).toHaveCount(0)
  await expect(down).toHaveCount(0)
  await pushStatus(page, status('ssh', { warmup: 'running' }))
  await expect(list(page).locator('.sps-host-connecting .sps-host-step[data-step="ssh"]')).toHaveAttribute('data-status', 'active')
  await expect(list(page).locator('.sps-host-note-failure')).toHaveCount(0)
  mode.value = 'dirs'
  await pushStatus(page, status('connected'))
  await expect(list(page).locator('.sps-path-item.sps-live', { hasText: 'work' })).toBeVisible()
  await expect(list(page).locator('.sps-host-connecting')).toHaveCount(0)
})

test('typing while the host connects keeps the step list; no flash back to the generic spinner', async ({ page }) => {
  await injectHost(page, status('upload'))
  const mode = { value: 'pending' as 'pending' | 'dirs' | 'error', dirs: [] }
  const remote = scriptRemoteListDirs(page, mode)
  await remote.install()
  await openPicker(page)
  await hostTab(page).click()
  await input(page).fill('/home/')
  const row = list(page).locator('.sps-host-connecting')
  await expect(row.locator('.sps-host-step[data-step="upload"]')).toHaveAttribute('data-status', 'active')

  await page.evaluate(() => {
    const w = window as unknown as { __flash: number; __mo?: MutationObserver }
    w.__flash = 0
    const root = document.querySelector('.sps-path-list')!
    w.__mo = new MutationObserver(() => {
      if (root.textContent?.includes('Loading paths')) w.__flash++
    })
    w.__mo.observe(root, { childList: true, subtree: true, characterData: true })
  })
  await input(page).pressSequentially('me/', { delay: 120 })
  await expect.poll(() => remote.calls.some(c => c.searchParams.get('prefix') === '/home/me/')).toBe(true)
  await expect(row.locator('.sps-host-step[data-step="upload"]')).toHaveAttribute('data-status', 'active')
  expect(await page.evaluate(() => (window as unknown as { __flash: number }).__flash)).toBe(0)
})

test('an out-of-order (older) status frame never moves the UI backwards', async ({ page }) => {
  await injectHost(page, status('probe'))
  await openPicker(page)
  const dot = hostTab(page).locator('.sps-host-dot')
  await expect(dot).toHaveClass(/sps-host-dot-connecting/)

  const newer = status('connected', { at: Date.now() + 5_000 })
  await pushStatus(page, newer)
  await expect(dot).toHaveClass(/sps-host-dot-connected/)
  // A frame stamped before the one we hold (a late retransmit) is ignored.
  await pushStatus(page, status('ssh', { at: newer.at - 60_000 }))
  await page.waitForTimeout(300)
  await expect(dot).toHaveClass(/sps-host-dot-connected/)
})

test('Settings › Remote hosts: a live status line per host and a Connect now button', async ({ page }) => {
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const res = await route.fetch()
    const body = await res.json() as { config?: Record<string, unknown> } & Record<string, unknown>
    const cfg = (body.config ?? body) as { hosts?: Record<string, unknown> }
    cfg.hosts = { ...(cfg.hosts ?? {}), [HOST]: { hostname: HOSTNAME, user: 'me', label: HOST_LABEL, enabled: true } }
    await route.fulfill({ response: res, json: body })
  })
  // The status read is held until the test releases it: Settings mounts behind a
  // queue of other requests in real life, and that gap must read as "checking",
  // never as a verdict.
  let releaseStatus: () => void = () => {}
  const statusHeld = new Promise<void>((resolve) => { releaseStatus = resolve })
  await page.route('**/api/hosts/status', async (route) => {
    await statusHeld
    await route.fulfill({ json: { hosts: [status('idle', { phaseElapsedMs: 0, connectElapsedMs: 0 })] } })
  })
  const connects: string[] = []
  await page.route(`**/api/hosts/${HOST}/connect`, async (route) => {
    connects.push(route.request().method())
    // The route answers after the warmup has QUEUED the host (no ssh yet).
    await route.fulfill({ json: { ok: true, status: status('queued', { phaseElapsedMs: 0, connectElapsedMs: 0, warmup: 'queued' }) } })
  })

  // Straight to Settings (page.goto only to load): the home page's own polling
  // keeps `networkidle` busy for so long that the held read would hit the
  // client's 15s request timeout before the row is even on screen.
  await page.goto('/settings')
  await page.getByTestId('settings-nav-remote-hosts').click()
  await waitForWs(page)

  const row = page.locator(`#rh-host-${HOST}`)
  const state = row.getByTestId('rh-row-state')
  const connect = row.getByTestId('rh-row-connect')
  const dot = row.locator('.sps-host-dot')
  await expect(row).toBeVisible()
  await expect(state).toHaveText('Checking...')
  await expect(dot).toHaveAttribute('data-kind', 'unknown')
  await expect(row).not.toContainText('unknown')
  releaseStatus()
  await expect(state).toHaveText('Not connected')
  await expect(connect).toHaveText('Connect now')
  await connect.click()
  await expect.poll(() => connects).toEqual(['POST'])
  // The button's answer seeds the store: the wait shows without any WS frame
  // (never "Not connected" or a bare failure), and the button stays out of the
  // way while a connect is queued or running.
  await expect(state).toContainText('Waiting for another host')
  await expect(dot).toHaveAttribute('data-kind', 'connecting')
  await expect(connect).toHaveText('Connecting...')
  await expect(connect).toBeDisabled()

  await pushStatus(page, status('ssh'))
  await expect(state).toContainText(PHASE_LABEL.ssh)
  await pushStatus(page, status('upload'))
  await expect(state).toContainText('Uploading Walnut')
  await pushStatus(page, status('connected'))
  await expect(state).toHaveText(/^Online/)
  await expect(dot).toHaveAttribute('data-kind', 'connected')
  // F25: a connected host offers no connect action.
  await expect(connect).toHaveCount(0)

  await pushStatus(page, status('failed', { error: 'Connection timed out', kind: 'network', hint: 'Check the VPN.' }))
  // The state line stays one short line; the failure is in the host's Details (spec 5.2).
  await expect(state).toHaveText(`Could not connect to ${HOST_LABEL}`)
  await expect(dot).toHaveAttribute('data-kind', 'failed')
  // An SSH host's retry says it is SSH (2026-11-04 review: two buttons named Retry meant two things).
  await expect(connect).toHaveText('Retry SSH')
  await expect(connect).toBeEnabled()
  // Why, on the row itself: the server's hint, then what ssh said (2026-11-10 review: a failed
  // row with no reason while its Details were closed; useLinkedHostRow's connectReasonLine).
  await expect(row.getByTestId('rh-row-reason')).toHaveText('Check the VPN. ssh: Connection timed out')
  await row.getByTestId('rh-row-more').click()
  await page.getByTestId('rh-row-menu').getByRole('menuitem', { name: 'Details', exact: true }).click()
  const details = page.locator(`[data-testid="rh-details"][data-host="${HOST}"]`)
  await expect(details).toBeVisible()
  // The row says the headline and the reason; Details say neither again (2026-11-05 review).
  const failure = details.locator('.rh-failure')
  await expect(failure.locator('.hft-hint')).toHaveCount(0)
  await expect(failure.locator('.hft-headline')).toHaveCount(0)
  await expect(details).not.toContainText('Check the VPN.')
  await expect(state).toHaveText(`Could not connect to ${HOST_LABEL}`)
  // Settings re-reads /api/config on its own clock; WebKit tears the page down
  // fast enough that one such read is still in flight when the test ends.
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})

test('System pane: a connecting host shows its current step instead of a bare Disconnected', async ({ page }) => {
  await page.route('**/api/system/health', async (route) => {
    const res = await route.fetch()
    const body = await res.json() as { daemons?: unknown[] }
    body.daemons = [...(body.daemons ?? []), { host: HOST, label: HOST_LABEL, connected: false, bridgeConnected: null }]
    await route.fulfill({ response: res, json: body })
  })
  await injectHost(page, status('start'))

  await page.goto('/')
  await expect(page.locator('.main-page')).toBeVisible({ timeout: 30_000 })
  await waitForWs(page)
  await page.getByRole('button', { name: 'Notifications' }).click()
  const panel = page.locator('.notification-panel')
  await expect(panel).toBeVisible()
  await panel.locator('.nfc-rail-btn', { hasText: 'System' }).click()

  const row = panel.locator('.notification-detail-row', { hasText: HOST_LABEL })
  await expect(row).toBeVisible({ timeout: 15_000 })
  await expect(row).toContainText('Starting Walnut')
  await expect(row).not.toContainText('Disconnected')
  await pushStatus(page, status('handshake'))
  await expect(row).toContainText('Handshaking with the Walnut server')
})
