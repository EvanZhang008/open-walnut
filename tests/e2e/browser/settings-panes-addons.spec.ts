/**
 * Settings panes for add-ons, machines and diagnostics: Plugins, Calendar
 * Accounts, S3 Backup, Audio Capture, Phones & Cloud, Remote Hosts, Usage.
 *
 * Every pane is opened by a real nav click. The data these panes read from the
 * Mac (EventKit calendars, plugin registry, account links, paired phones) is
 * served by page.route fixtures with neutral names, and every write is
 * intercepted, so nothing here changes the shared fixture config.
 *
 * Runs in both engines: Chromium by default, WebKit (the Mac app is a
 * WKWebView) with `PW_WEBKIT=1 ... --project=webkit`.
 */
import { devices, test, expect, type Page, type Route } from '@playwright/test'
import { backToApps, openApps, openPluginDetail } from './apps-store-helpers'
import { dropFakes } from './route-teardown'
import { backToDevices, openWay } from './devices-ways-helpers'
import { routeMacConsole } from './mac-console-route'

if (process.env.PW_WEBKIT) test.use({ browserName: 'webkit', userAgent: devices['Desktop Safari'].userAgent })
test.setTimeout(120_000)

const NAV = (id: string) => `settings-nav-${id}`

async function openSettings(page: Page) {
  await page.goto('/settings')
  await expect(page.locator('.settings-nav')).toBeVisible({ timeout: 30_000 })
}

async function clickNav(page: Page, id: string) {
  const item = page.getByTestId(NAV(id))
  await item.click()
  await expect(item).toHaveAttribute('aria-current', 'page')
  // Phones & Cloud replaces its own address with the tab in use: wait for that tab.
  if (id === 'devices') {
    await expect(page.getByTestId('pc-tabs').locator('.pc-tab[aria-current="page"]')).toHaveCount(1, { timeout: 30_000 })
    return
  }
  await expect(page.locator(`.settings-pane [id="${id}"].settings-section`)).toBeVisible({ timeout: 30_000 })
}

/** Viewport evidence (1280 wide at most), one file per engine; never deleted. */
async function shot(page: Page, name: string) {
  const engine = page.context().browser()?.browserType().name() ?? 'browser'
  // CSS pixels: WebKit's 2x device scale would otherwise double the width.
  await page.screenshot({ path: `/tmp/settings-redesign/p4-${engine}-${name}.png`, scale: 'css' })
}

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/**
 * Config reads return the real fixture config with `patch` applied; config writes
 * are answered `ok` and remembered, so the next read (the page rebases every save
 * on a fresh read) sees what was written, and the fixture file is never touched.
 */
async function mockConfig(page: Page, patch: (cfg: Record<string, unknown>) => void) {
  let written: Record<string, unknown> | null = null
  const puts: Array<Record<string, unknown>> = []
  await page.route('**/api/config', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      puts.push(body)
      written = (body.config as Record<string, unknown> | undefined) ?? body
      return json(route, { ok: true })
    }
    const res = await route.fetch()
    const data = await res.json() as { config: Record<string, unknown> }
    if (written) data.config = { ...data.config, ...written }
    else patch(data.config)
    return json(route, data)
  })
  return puts
}

// ---------------------------------------------------------------------------
// Calendar fixture: 40 calendars in three accounts, neutral names only.
// ---------------------------------------------------------------------------

interface Cal { id: string; title: string; account: string; color: string; readonly: boolean; hidden: boolean }

const UUID_TITLE = '0f8fad5b-d9cb-469f-a165-70867728950e'
function calendars(): Cal[] {
  const out: Cal[] = []
  const plan: Array<[string, number]> = [['Personal', 14], ['Work', 14], ['Holidays', 12]]
  for (const [account, n] of plan) {
    for (let i = 1; i <= n; i += 1) {
      out.push({
        id: `${account.toLowerCase()}-${i}`,
        title: account === 'Work' && i === 3 ? UUID_TITLE : `${account} calendar ${i}`,
        account,
        color: ['#FF3B30', '#34C759', '#007AFF', '#AF52DE'][i % 4],
        readonly: account === 'Holidays',
        hidden: i % 3 === 0,
      })
    }
  }
  return out
}

interface CalendarMock {
  puts: Array<{ enabled?: boolean; hidden_calendar_ids?: string[] }>
  maxInFlight: number
  hidden: () => string[]
}

/** EventKit through page.route: GET list, PUT source (optional delay/failure), POST refresh. */
async function mockCalendar(page: Page, opts: { putDelayMs?: number; failEnabled?: boolean; refreshedDaysAgo?: number } = {}) {
  const cals = calendars()
  const source = {
    id: 'eventkit', available: true, enabled: true, eventCount: 200,
    lastRefresh: new Date(Date.now() - (opts.refreshedDaysAgo ?? 0) * 86_400_000).toISOString(),
  }
  const mock: CalendarMock = { puts: [], maxInFlight: 0, hidden: () => cals.filter((c) => c.hidden).map((c) => c.id) }
  let inFlight = 0
  await page.route('**/api/calendar/sources', (route) => json(route, { sources: [source], calendars: cals }))
  await page.route('**/api/calendar/sources/eventkit', async (route) => {
    const body = route.request().postDataJSON() as CalendarMock['puts'][number]
    mock.puts.push(body)
    inFlight += 1
    mock.maxInFlight = Math.max(mock.maxInFlight, inFlight)
    if (opts.putDelayMs) await new Promise((r) => setTimeout(r, opts.putDelayMs))
    inFlight -= 1
    if (body.enabled !== undefined && opts.failEnabled) return json(route, { error: 'calendar store is busy' }, 500)
    if (body.enabled !== undefined) source.enabled = body.enabled
    if (body.hidden_calendar_ids) {
      const set = new Set(body.hidden_calendar_ids)
      for (const c of cals) c.hidden = set.has(c.id)
    }
    return json(route, { sources: [source] })
  })
  await page.route('**/api/calendar/refresh', async (route) => {
    await new Promise((r) => setTimeout(r, 600))
    source.lastRefresh = new Date().toISOString()
    source.eventCount = 230
    return json(route, { sources: [source] })
  })
  return mock
}

const accountGroup = (page: Page, account: string) =>
  page.getByTestId('calendar-account-group').filter({ has: page.locator('.settings-group-title', { hasText: account }) })
const countOf = (page: Page, account: string) => accountGroup(page, account).getByTestId('calendar-account-count')

// Settings re-reads /api/config on its own clock; WebKit tears the page down fast
// enough that one such read can still be inside a route callback when a test ends.
test.afterEach(async ({ page }) => {
  await dropFakes(page)
})

test('runs in the engine it was asked for', async ({ browserName }) => {
  expect(browserName).toBe(process.env.PW_WEBKIT ? 'webkit' : 'chromium')
})

test('C32 C33: calendar accounts are checklists with live counts, Refresh now keeps its layout', async ({ page }) => {
  const mock = await mockCalendar(page, { refreshedDaysAgo: 3 })
  await openSettings(page)
  await clickNav(page, 'calendar')

  const master = page.locator('#calendar-enabled')
  await expect(master).toHaveAttribute('role', 'switch')
  await expect(master).toHaveAttribute('aria-checked', 'true')
  // 3 days ago reads as a weekday, never "ago".
  const refreshed = page.getByTestId('calendar-last-refreshed')
  await expect(refreshed.locator('.settings-row-help')).toHaveText(/^(Today |Yesterday |[A-Z][a-z]{2} \d{1,2}(, \d{4})?, )\d{1,2}:\d{2}\s?(AM|PM), 200 events cached$/)

  await expect(page.getByTestId('calendar-account-group')).toHaveCount(3)
  await expect(countOf(page, 'Personal')).toHaveText('10 of 14 shown')
  await expect(countOf(page, 'Holidays')).toHaveText('8 of 12 shown')
  await expect(accountGroup(page, 'Holidays').locator('.settings-tag', { hasText: 'Read only' })).toHaveCount(12)
  await expect(accountGroup(page, 'Personal').locator('.settings-tag', { hasText: 'Read only' })).toHaveCount(0)

  // A UUID title is shown as Untitled calendar, the raw value in the title.
  const untitled = page.locator('.settings-checkbox-row', { hasText: 'Untitled calendar' })
  await expect(untitled).toHaveCount(1)
  await expect(untitled).toHaveAttribute('title', UUID_TITLE)

  // The checkbox is drawn by us; the native input stays checkable and Space toggles it.
  const box = page.getByTestId('calendar-checkbox-personal-3')
  await expect(box).not.toBeChecked()
  expect(await box.evaluate((el) => {
    const cs = getComputedStyle(el) as CSSStyleDeclaration & { webkitAppearance?: string }
    return cs.appearance || cs.webkitAppearance
  })).toBe('none')
  await box.check()
  await expect(countOf(page, 'Personal')).toHaveText('11 of 14 shown')
  await expect(page.getByTestId('settings-saved-indicator')).toHaveText(/Saved/, { timeout: 5_000 })
  await box.focus()
  await page.keyboard.press('Space')
  await expect(box).not.toBeChecked()
  await expect(countOf(page, 'Personal')).toHaveText('10 of 14 shown')
  await expect.poll(() => mock.hidden().includes('personal-3')).toBe(true)

  // Refresh now: busy label, disabled, same width, never over its help text.
  const button = page.getByTestId('calendar-refresh-now')
  const before = await button.boundingBox()
  await button.click()
  await expect(button).toHaveText('Refreshing...')
  await expect(button).toBeDisabled()
  const during = await button.boundingBox()
  const help = await refreshed.locator('.settings-row-help').boundingBox()
  expect(Math.abs((during?.width ?? 0) - (before?.width ?? 0))).toBeLessThanOrEqual(1)
  expect(Math.abs((during?.x ?? 0) - (before?.x ?? 0))).toBeLessThanOrEqual(1)
  const overlaps = !!help && !!during && help.x < during.x + during.width && during.x < help.x + help.width
    && help.y < during.y + during.height && during.y < help.y + help.height
  expect(overlaps).toBe(false)
  await expect(button).toHaveText('Refresh now', { timeout: 10_000 })
  await expect(refreshed.locator('.settings-row-help')).toHaveText(/^Today \d{1,2}:\d{2}\s?(AM|PM), 230 events cached$/)
  await shot(page, 'calendar')
})

test('C78: Hide all writes once, quick checks never overlap, a failed master switch reverts', async ({ page }) => {
  const mock = await mockCalendar(page, { putDelayMs: 500, failEnabled: true })
  await openSettings(page)
  await clickNav(page, 'calendar')
  await expect(countOf(page, 'Work')).toHaveText('10 of 14 shown')

  await accountGroup(page, 'Work').getByRole('button', { name: 'Hide all' }).click()
  await expect(countOf(page, 'Work')).toHaveText('0 of 14 shown')
  await expect.poll(() => mock.puts.length).toBe(1)
  await expect.poll(() => mock.hidden().filter((id) => id.startsWith('work-')).length).toBe(14)

  // Two checks inside 100ms while writes take 500ms: one request in flight at a time,
  // and the last write carries the final UI state.
  const start = mock.puts.length
  await page.getByTestId('calendar-checkbox-personal-1').uncheck()
  await page.getByTestId('calendar-checkbox-personal-2').uncheck()
  await expect.poll(() => mock.puts.length, { timeout: 10_000 }).toBe(start + 2)
  expect(mock.maxInFlight).toBe(1)
  const last = mock.puts[mock.puts.length - 1].hidden_calendar_ids ?? []
  expect(last).toEqual(expect.arrayContaining(['personal-1', 'personal-2']))
  await expect(countOf(page, 'Personal')).toHaveText('8 of 14 shown')

  // Master switch write fails: the thumb returns, the row says why, Not saved shows.
  const master = page.locator('#calendar-enabled')
  await master.click()
  await expect(master).toHaveAttribute('aria-checked', 'true', { timeout: 10_000 })
  await expect(page.locator('#calendar [role="alert"]', { hasText: "Couldn't save" })).toBeVisible()
  await expect(page.getByTestId('settings-saved-indicator')).toHaveText(/Not saved/)
})

test('C67: checking the last of 40 calendars shows Saved inside the viewport on the 44px bar', async ({ page }) => {
  await mockCalendar(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await openSettings(page)
  await clickNav(page, 'calendar')
  const last = page.getByTestId('calendar-checkbox-holidays-12')
  await last.scrollIntoViewIfNeeded()
  await page.locator('.settings-pane').evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect(page.locator('.settings-pane-stickybar.is-compact, .settings-pane-stickybar .is-compact').first()).toBeAttached({ timeout: 5_000 })
  await last.click({ force: true })
  const indicator = page.getByTestId('settings-saved-indicator')
  await expect(indicator).toHaveText(/Saved/, { timeout: 5_000 })
  const box = await indicator.boundingBox()
  const vp = page.viewportSize()!
  expect(box).not.toBeNull()
  expect(box!.y).toBeGreaterThanOrEqual(0)
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height)
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width)
  const barHeight = await page.evaluate(() => {
    const bar = document.querySelector('.settings-pane-stickybar')
    const inner = bar?.firstElementChild as HTMLElement | null
    return inner ? inner.getBoundingClientRect().height : 0
  })
  expect(Math.abs(barHeight - 44)).toBeLessThanOrEqual(2)
})

/**
 * aria-disabled and not interactive (inert), yet still on screen. The off state is shown by color,
 * not by opacity: the group, its heading and its rows stay at full strength; its
 * title and row labels take the off words, its family keys the off key.
 */
async function expectDimmed(page: Page, selector: string) {
  const el = page.locator(selector).first()
  await expect(el).toBeVisible()
  await expect(el).toHaveAttribute('aria-disabled', 'true')
  expect(Number(await el.evaluate((n) => getComputedStyle(n).opacity))).toBe(1)
  const read = () => el.evaluate((n) => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--btn-off-text)'
    document.body.append(probe)
    const offText = getComputedStyle(probe).color
    probe.remove()
    const shown = (sel: string) => Array.from(n.querySelectorAll<HTMLElement>(sel)).filter((c) => c.getBoundingClientRect().height > 0)
    return {
      offText,
      opacities: shown('.settings-group-heading, .settings-row').map((c) => { let op = 1; for (let x: HTMLElement | null = c; x && x !== n.parentElement; x = x.parentElement) op *= parseFloat(getComputedStyle(x).opacity); return op }),
      words: shown('.settings-group-title, .settings-row-label').map((c) => getComputedStyle(c).color),
      keys: shown('.btn').map((c) => getComputedStyle(c).color),
    }
  })
  const look = await read()
  expect(look.opacities.length).toBeGreaterThan(0)
  for (const op of look.opacities) expect(op).toBe(1)
  // The words and keys change colour over a transition, so their colours are read until they are there.
  await expect.poll(async () => { const now = await read(); return [...now.words, ...now.keys].filter((c) => c !== now.offText) }).toEqual([])
  expect(await el.evaluate((n) => (n as HTMLElement).inert === true || n.hasAttribute('inert'))).toBe(true)
}

test('C51 C79: S3 Backup can be filled in and tested before it is switched on; Test connection keeps its box', async ({ page }) => {
  await mockCalendar(page)
  await mockConfig(page, (cfg) => { cfg.backup = { enabled: false } })
  await openSettings(page)

  // Backup: where backups go comes first and stays usable while backups are off,
  // so a bucket can be set up and tested before any scheduled run is armed.
  await clickNav(page, 'backup')
  await expect(page.locator('#backup .settings-group-block').first()).toContainText('Where backups go')
  await expect(page.locator('#backup-enabled')).toHaveAttribute('aria-checked', 'false')
  await page.getByTestId('backup-service-s3').click()
  await expect(page.locator('#backup-s3-bucket')).toBeEditable()
  await shot(page, 'backup-off')

  // C79: the test button turns into Testing... in the same box, and the row's
  // label does not move.
  await page.route('**/api/backup/destination/test', async (route) => {
    await new Promise((r) => setTimeout(r, 800))
    return json(route, { ok: false, error: 'bucket not found' })
  })
  await page.locator('#backup-s3-bucket').fill('example-bucket')
  // Fake, invented for this test: placeholder access keys, open nothing.
  if (await page.locator('#backup-s3-access-key').isVisible()) {
    await page.locator('#backup-s3-access-key').fill('FAKE-ACCESS-KEY-ID')
    await page.locator('#backup-s3-secret').fill('example-secret-not-real')
  }
  const testBtn = page.getByTestId('backup-test-connection')
  const connRow = page.getByTestId('backup-connection-row')
  const label = connRow.locator('.settings-row-label')
  const idle = (await testBtn.textContent()) ?? ''
  const [btnBefore, labelBefore] = [await testBtn.boundingBox(), await label.boundingBox()]
  await testBtn.click()
  await expect(testBtn).toHaveText('Testing...')
  const [btnDuring, labelDuring] = [await testBtn.boundingBox(), await label.boundingBox()]
  expect(Math.abs((btnDuring?.x ?? 0) - (btnBefore?.x ?? 0))).toBeLessThanOrEqual(1)
  expect(Math.abs((btnDuring?.width ?? 0) - (btnBefore?.width ?? 0))).toBeLessThanOrEqual(1)
  expect(Math.abs((labelDuring?.x ?? 0) - (labelBefore?.x ?? 0))).toBeLessThanOrEqual(1)
  expect(Math.abs((labelDuring?.width ?? 0) - (labelBefore?.width ?? 0))).toBeLessThanOrEqual(1)
  await expect(page.getByTestId('backup-destination-group')).toContainText("Couldn't connect. bucket not found")
  await expect(testBtn).toHaveText(idle)
  await expect(page.locator('#backup-enabled')).toHaveAttribute('aria-checked', 'false')

  // Calendar: master off dims every account group but keeps it visible.
  await clickNav(page, 'calendar')
  await page.locator('#calendar-enabled').click()
  await expect(page.locator('#calendar-enabled')).toHaveAttribute('aria-checked', 'false')
  await expectDimmed(page, '[data-testid="calendar-account-group"]')
  await expect(page.getByTestId('calendar-account-group')).toHaveCount(3)
})

test('Audio Capture: the recording control leads, excluded apps are rows with Remove', async ({ page }) => {
  await mockConfig(page, (cfg) => { cfg.audio = { exclude_apps: ['com.example.player'] } })
  await openSettings(page)
  await clickNav(page, 'audio-capture')
  const rows = page.locator('#audio-capture .settings-row')
  await expect(rows.first()).toContainText('Recording')
  const row = page.locator('#audio-capture .settings-row', { hasText: 'com.example.player' })
  await expect(row.getByRole('button', { name: 'Remove com.example.player' })).toBeVisible()
  await expect(page.locator('#audio-delete-after-transcription')).toHaveAttribute('role', 'switch')
  await expect(page.locator('#audio-capture input[type="checkbox"]:visible')).toHaveCount(0)
})

test('C54 C79: removing a phone and showing a new QR are two-step, and the button keeps its box', async ({ page }) => {
  const deletes: string[] = []
  const mints: Array<Record<string, unknown>> = []
  await page.route('**/api/devices', async (route) => {
    if (route.request().method() === 'POST') {
      mints.push(route.request().postDataJSON() as Record<string, unknown>)
      return json(route, { name: 'Test phone', token: 'tok-test-1', pairingURI: 'wn://pair?token=tok-test-1', target: 'lan', server: 'http://192.0.2.10:3456' })
    }
    return json(route, {
      devices: deletes.length ? [] : [{ name: 'Test phone', createdAt: new Date(Date.now() - 86_400_000).toISOString(), role: 'phone' }],
      cloudDevices: [],
      targets: [{ kind: 'lan', label: 'This network', origin: 'http://192.0.2.10:3456' }],
    })
  })
  await page.route('**/api/devices/*', (route) => {
    // The Tailscale card reads its own endpoint: an answer of its own shape, never a DELETE.
    if (new URL(route.request().url()).pathname === '/api/devices/tailscale') {
      return json(route, { installed: false, running: false, peers: [], install: { brew: false, job: null } })
    }
    // Only a DELETE is a removal. Every page open also reads GET /api/devices/browser-session
    // (the sign-in gate and the sign-in cookie, web/src/api/device-token.ts): counted here, it
    // emptied the list above before the pane drew its first row. Let the real server answer it.
    if (route.request().method() !== 'DELETE') return route.fallback()
    deletes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    return json(route, { ok: true })
  })
  await openSettings(page)
  await clickNav(page, 'devices')
  // No companion and no Tailscale: Phones & Cloud opens on All devices. The Cloud companion is
  // its own tab: not on this one, a tab in the bar.
  await expect(page.getByTestId('pc-tab-devices-phones')).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('#cloud.settings-section')).toHaveCount(0)
  await expect(page.getByTestId('pc-tab-cloud')).toBeVisible()
  await expect(page.getByTestId(NAV('cloud'))).toHaveCount(0)
  const row = page.locator('.devices-row', { hasText: 'Test phone' })
  await expect(row).toBeVisible()

  // Remove asks on the row, with the warning, Cancel taking the focus; Cancel and
  // Escape put it back as it was, with no request and the focus on Remove.
  const remove = row.getByTestId('devices-remove')
  await expect(remove).toHaveText('Remove')
  await remove.click()
  await expect(row.getByRole('alert')).toContainText('Removing Test phone signs it out of this Walnut on every way')
  const cancel = row.getByTestId('devices-remove-cancel')
  await expect(cancel).toBeFocused()
  await expect(row.getByTestId('devices-remove-confirm')).toHaveText('Remove Test phone')
  await cancel.click()
  await expect(row.getByRole('alert')).toHaveCount(0)
  await expect(remove).toBeFocused()
  await remove.click()
  await expect(cancel).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(row.getByTestId('devices-remove-confirm')).toHaveCount(0)
  await expect(remove).toBeFocused()
  expect(deletes).toEqual([])
  // All devices on this Mac offers no new QR (which way would it carry?): the phone's way tab does.
  await expect(row.getByTestId('devices-show-qr')).toHaveCount(0)

  // Show QR on the Same Wi-Fi tab (a new token for the same phone): a dialog says what a new
  // code does and asks; Cancel leaves everything as it was.
  const wifi = await openWay(page, 'wifi')
  const wifiRow = wifi.locator('.devices-row', { hasText: 'Test phone' })
  const showQr = wifiRow.getByTestId('devices-show-qr')
  const dlg = page.locator('.devices-qr-dialog')
  await showQr.click()
  await expect(dlg.getByTestId('devices-show-qr-warning')).toContainText('This replaces the code Test phone signed in with')
  await dlg.getByTestId('devices-show-qr-cancel').click()
  await expect(dlg).toHaveCount(0)
  expect(mints).toEqual([])
  // Asked again and confirmed: the code shows in the dialog, in view, with how to scan it.
  await showQr.click()
  await dlg.getByTestId('devices-show-qr-confirm').click()
  await expect.poll(() => mints.length).toBe(1)
  expect(mints[0]).toMatchObject({ name: 'Test phone', target: 'lan', replace: true })
  const qr = dlg.locator('img')
  await expect(qr).toBeVisible()
  await expect(qr).toBeInViewport()
  expect((await qr.boundingBox())!.width).toBeLessThanOrEqual(220.5)
  await expect(dlg.locator('.devices-qr-dialog-steps')).toContainText('Tap Scan QR from your console')
  await expect(dlg.locator('.devices-qr-dialog-steps')).toContainText('tap Settings, then Disconnect')
  await shot(page, 'devices-qr')
  await dlg.getByTestId('devices-qr-done').click()
  await expect(dlg).toHaveCount(0)

  // Removed from the way's tab: its list is empty, its pairing right above it.
  await wifiRow.getByTestId('devices-remove').click()
  await wifiRow.getByTestId('devices-remove-confirm').click()
  await expect.poll(() => deletes).toEqual(['DELETE /api/devices/Test%20phone'])
  await expect(wifi.getByTestId('way-devices-wifi')).toContainText('No phone is paired with this Mac yet')
  await expect(wifi.getByTestId('way-pair-wifi')).toBeVisible()
  // All devices pairs nothing on this Mac: its empty list points at the way tabs.
  const all = await backToDevices(page)
  await expect(all.getByTestId('devices-phones-empty')).toContainText('No phone has the Walnut app signed in yet')
  await expect(all.getByTestId('devices-phones-empty')).toContainText('Pair one on the tab of the way it will use.')
  await expect(all.getByTestId('way-pair-all')).toHaveCount(0)
})

test('Remote Hosts: Add host lives in the header, the empty state says so', async ({ page }) => {
  await mockConfig(page, (cfg) => { cfg.hosts = {} })
  // Empty means no machine at all: This Mac is a row of the list too, and the shared fixture's
  // cached fleet read carries it once any earlier spec read the hosts, so the read is served here.
  await page.route((url) => url.pathname === '/api/v1/hosts', (route) =>
    route.fulfill({ json: { hosts: [], checkedAt: Date.now(), refreshing: false } }))
  await page.route('**/api/v1/hosts/refresh', (route) =>
    route.fulfill({ status: 202, json: { started: [], refreshing: [] } }))
  await openSettings(page)
  await clickNav(page, 'remote-hosts')
  await expect(page.locator('#remote-hosts')).toContainText('No remote hosts yet')
  await expect(page.locator('#remote-hosts .settings-pane-header').getByTestId('remote-hosts-add')).toBeVisible()
  await page.locator('#remote-hosts .settings-pane-header').getByTestId('remote-hosts-add').click()
  await page.getByRole('menuitem', { name: /^Add an SSH host/ }).click()
  await expect(page.locator('#rh-alias-0')).toBeVisible()
  await shot(page, 'remote-hosts')
  await expect(page.locator('#remote-hosts details.settings-collapsible, #remote-hosts .form-group')).toHaveCount(0)
})

test('Usage: three summary numbers in one group, or the empty sentence', async ({ page }) => {
  await openSettings(page)
  await clickNav(page, 'usage')
  const summary = page.getByTestId('usage-summary')
  const empty = page.locator('#usage', { hasText: 'No model calls recorded yet.' })
  await expect.poll(async () => (await summary.count()) + (await empty.count()), { timeout: 20_000 }).toBeGreaterThan(0)
  if (await summary.count()) {
    const values = summary.locator('.settings-addons-stat-value')
    await expect(values).toHaveCount(3)
    const style = await values.first().evaluate((el) => {
      const cs = getComputedStyle(el)
      return { size: cs.fontSize, weight: cs.fontWeight, nums: cs.fontVariantNumeric }
    })
    expect(style).toEqual({ size: '20px', weight: '600', nums: 'tabular-nums' })
  }
  // A diagnostic pane never says Saved.
  await expect(page.getByTestId('settings-saved-indicator')).toHaveCount(0)
  await shot(page, 'usage')
})

// ---------------------------------------------------------------------------
// Plugins fixture: neutral plugin names, every connection state, a base plugin
// with two providers, one plugin others run on, one quarantined, one needing setup.
// ---------------------------------------------------------------------------

type Row = Record<string, unknown> & { id: string; status: string }
const builtin = { kind: 'builtin' }
const row = (id: string, name: string, extra: Partial<Row> = {}): Row => ({
  id, name, description: `${name} keeps things in step. A second sentence that stays out of the row.`,
  source: builtin, installed: true, status: 'active', builtin: true, configurable: false,
  catalog: false, toggleable: true, version: '1.2.0', ...extra,
})

function connection(pluginId: string, pluginName: string, state: string, extra: Record<string, unknown> = {}) {
  return { pluginId, pluginName, state, canSignIn: true, sync: null, ...extra }
}

async function mockPlugins(page: Page) {
  const hourAgo = new Date(Date.now() - 3_600_000).toISOString()
  const rows: Row[] = [
    row('north-sync', 'North Sync'),
    row('east-sync', 'East Sync'),
    row('south-sync', 'South Sync'),
    row('west-sync', 'West Sync'),
    row('center-sync', 'Center Sync'),
    row('acme-mail', 'Acme Mail'),
    row('acme-mail-imap', 'Acme IMAP'),
    row('acme-mail-cloud', 'Acme Cloud Mail'),
    row('core-lib', 'Core Library'),
    row('broken-tool', 'Broken Tool', { status: 'quarantined', toggleable: false, error: 'Crashed twice while loading. The log has the stack.' }),
    row('tracker-sync', 'Tracker Sync', { status: 'needs-config', toggleable: false, configurable: true, missingConfig: ['base_url', 'api_key'] }),
  ]
  const connections = [
    connection('north-sync', 'North Sync', 'connected', {
      account: 'person@example.com', credentialExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      sync: { lastOkAt: hourAgo, consecutiveFailures: 0 },
    }),
    connection('east-sync', 'East Sync', 'signing-in', {
      signIn: { userCode: 'WXYZ-2468', verificationUri: 'https://example.invalid/device', expiresAt: new Date(Date.now() + 600_000).toISOString(), startedAt: hourAgo },
    }),
    connection('south-sync', 'South Sync', 'sign-in-required', { detail: 'The refresh token was revoked.' }),
    connection('west-sync', 'West Sync', 'unreachable', { canSignIn: false }),
    connection('center-sync', 'Center Sync', 'not-configured', { canSignIn: false }),
    connection('acme-mail-cloud', 'Acme Cloud Mail', 'connected', { account: 'box@example.com', sync: { lastOkAt: hourAgo, consecutiveFailures: 0 } }),
  ]
  const calls: string[] = []
  await page.route('**/api/plugin-runtime/registry', (route) =>
    json(route, { rows, installedCount: rows.length, availableCount: 0 }))
  await page.route('**/api/plugin-sources', (route) => json(route, []))
  await page.route('**/api/integrations/connections', (route) => json(route, { connections }))
  await page.route('**/api/integrations/*/connection', (route) => {
    const id = new URL(route.request().url()).pathname.split('/')[3]
    return json(route, connections.find((c) => c.pluginId === id) ?? connection(id, id, 'not-configured'))
  })
  await page.route('**/api/integrations/settings', (route) => json(route, [{
    id: 'tracker-sync', name: 'Tracker Sync', status: 'needs-config', missing: ['base_url', 'api_key'],
    configSchema: { properties: { base_url: { type: 'string' }, api_key: { type: 'string' } }, required: ['base_url', 'api_key'] },
    uiHints: { base_url: { label: 'Base URL' }, api_key: { label: 'API key' } }, values: {},
  }]))
  await page.route('**/api/plugin-runtime/*/*', async (route) => {
    // Only the row actions (POSTs) are faked. A per-plugin read such as `/ai` answers the way a
    // server without it does, so a fake { ok } is never read as that plugin's data.
    if (route.request().method() === 'GET') return json(route, { error: 'not found' }, 404)
    const [, , , id, verb] = new URL(route.request().url()).pathname.split('/')
    const body = route.request().postData() ?? ''
    calls.push(`${verb} ${id}${body.includes('cascade') ? ' cascade' : ''}`)
    const target = rows.find((r) => r.id === id)
    if (verb === 'disable' && id === 'core-lib' && !body.includes('cascade')) {
      return json(route, { error: 'has dependents', code: 'has-dependents', dependents: ['east-sync', 'north-sync'] }, 409)
    }
    if (target && verb === 'disable') target.status = 'disabled'
    if (target && (verb === 'reload' || verb === 'clear-quarantine')) target.status = 'active'
    return json(route, { ok: true })
  })
  return { rows, calls }
}

const accountRow = (page: Page, id: string) => page.getByTestId(`plugin-connection-${id}`).locator('.plugin-connection-row')

test('C65 C83: every account state has its tag, providers sit under their base, times are absolute', async ({ page }) => {
  await mockPlugins(page)
  await openSettings(page)
  await openApps(page)
  await expect(page.getByTestId('plugin-card-north-sync')).toBeVisible({ timeout: 30_000 })

  // The card names an account that needs the human; signed in or mid sign-in, it just reads On.
  for (const [id, text] of [
    ['north-sync', 'On'],
    ['east-sync', 'On'],
    ['south-sync', 'Sign in needed'],
    ['west-sync', "Can't reach the provider"],
    ['center-sync', 'Not set up'],
  ] as const) {
    await expect(page.getByTestId(`plugin-card-${id}-status`), id).toHaveText(text)
  }

  // Each account lives on its plugin's page: state, tag, and the one thing that helps.
  const expected: Array<[string, string, string, () => Promise<void>]> = [
    ['north-sync', 'connected', 'Signed in', async () => {
      // Connected: a day and its clock (pointInTime), never "ago" (C83).
      const northHelp = accountRow(page, 'north-sync').locator('.settings-row-help')
      await expect(northHelp).toHaveText(/^Renews automatically, last synced (today|yesterday) \d{1,2}:\d{2}\s(AM|PM)$/)
      await expect(page.getByTestId('plugin-detail')).not.toContainText(' ago')
      // No ON tag on the page: the switch says it.
      await expect(page.getByTestId('plugin-detail').locator('.settings-tag', { hasText: /^(ON|On)$/ })).toHaveCount(0)
      await expect(page.locator('#plugin-toggle-north-sync')).toHaveAttribute('aria-checked', 'true')
      await shot(page, 'plugins-accounts')
    }],
    ['east-sync', 'signing-in', 'Signing in...', async () => {
      // Signing in: the device code in mono with Copy, and Open sign-in page.
      const prompt = page.getByTestId('plugin-signin-prompt-east-sync')
      const code = page.getByTestId('plugin-signin-code-east-sync')
      await expect(code).toHaveText('WXYZ-2468')
      expect(await code.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/mono|Menlo|Courier|SF Mono|ui-monospace/i)
      await expect(prompt.getByRole('button', { name: 'Copy' })).toBeVisible()
      await expect(prompt.getByRole('link', { name: 'Open sign-in page' })).toHaveAttribute('href', 'https://example.invalid/device')
      await expect(accountRow(page, 'east-sync')).toContainText('Waiting for you to finish signing in.')
    }],
    ['south-sync', 'sign-in-required', 'Sign in needed', async () => {
      await expect(accountRow(page, 'south-sync')).toContainText('Sign in again to keep syncing.')
      await expect(accountRow(page, 'south-sync').getByTestId('plugin-sign-in-south-sync')).toHaveText('Sign in')
    }],
    ['west-sync', 'unreachable', "Can't reach the provider", async () => {
      await expect(accountRow(page, 'west-sync')).toContainText("Can't reach the provider right now.")
      await expect(page.getByTestId('plugin-connection-retry-west-sync')).toHaveText('Retry')
    }],
    ['center-sync', 'not-configured', 'Not set up', async () => {
      await expect(accountRow(page, 'center-sync')).toContainText('Add the missing settings under Configure.')
    }],
  ]
  for (const [id, state, tag, more] of expected) {
    await openPluginDetail(page, id)
    await expect(page.getByTestId(`plugin-connection-${id}`)).toHaveAttribute('data-connection-state', state)
    await expect(page.getByTestId(`plugin-connection-badge-${id}`)).toHaveText(tag)
    // The header repeats the tag only while the account needs the human.
    if (state === 'connected') await expect(page.getByTestId(`plugin-row-connection-${id}`)).toHaveCount(0)
    else await expect(page.getByTestId(`plugin-row-connection-${id}`)).toHaveText(tag)
    await more()
    await backToApps(page)
  }

  // The providers are parts of their base: no card of their own, named on the base's card.
  await expect(page.getByTestId('plugin-card-acme-mail-imap')).toHaveCount(0)
  await expect(page.getByTestId('plugin-card-acme-mail-cloud')).toHaveCount(0)
  await expect(page.getByTestId('plugin-card-acme-mail').locator('.apps-card-note')).toHaveText('Includes Acme IMAP, Acme Cloud Mail')
  await openPluginDetail(page, 'acme-mail')
  // The base plugin has no account row of its own: its providers sit under it, each with its own.
  await expect(page.getByTestId('plugin-connection-acme-mail')).toHaveCount(0)
  const parts = page.getByTestId('plugin-parts-acme-mail')
  const imap = parts.getByTestId('plugin-part-acme-mail-imap')
  const cloud = parts.getByTestId('plugin-part-acme-mail-cloud')
  await expect(imap).toBeVisible()
  await expect(cloud).toBeVisible()
  // F16: no invented credential line on a provider without a connection report; on and set up, it says nothing more.
  await expect(imap).not.toContainText('system sign-in')
  await expect(imap.getByTestId('plugin-connection-acme-mail-imap')).toHaveCount(0)
  await expect(page.getByTestId('plugin-provider-acme-mail-imap')).toHaveCount(0)
  await expect(cloud.getByTestId('plugin-connection-badge-acme-mail-cloud')).toHaveText('Signed in')
  await expect(cloud).toContainText('Signed in')
  await backToApps(page)

  // No ON tag anywhere: the card's status and the page's switch say it. The card's line is the
  // first sentence only, and its corner says where the code comes from.
  await expect(page.locator('#plugin-store')).not.toContainText(' ago')
  await expect(page.locator('#plugin-store .settings-tag', { hasText: /^(ON|On)$/ })).toHaveCount(0)
  await expect(page.getByTestId('plugin-card-north-sync').locator('.apps-card-line')).toHaveText('North Sync keeps things in step.')
  await expect(page.getByTestId('plugin-card-north-sync').locator('.apps-card-kind')).toHaveText('Built-in')
})

test('C65 C36: cascade asks before writing, quarantine offers Try again, setup rows lead the plugin page', async ({ page }) => {
  const { calls } = await mockPlugins(page)
  await openSettings(page)
  await openApps(page)
  await openPluginDetail(page, 'core-lib')
  const coreSwitch = page.locator('#plugin-toggle-core-lib')
  await expect(coreSwitch).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 })

  await coreSwitch.click()
  const ask = page.getByTestId('plugin-cascade-ask')
  await expect(ask).toContainText('Also turns off East Sync, North Sync.')
  await expect(coreSwitch).toHaveAttribute('aria-checked', 'true')
  await expect(coreSwitch).toHaveAttribute('aria-busy', 'true')
  expect(calls.filter((c) => c.includes('cascade'))).toEqual([])
  await page.getByTestId('plugin-cascade-cancel').click()
  await expect(ask).toHaveCount(0)
  expect(calls.filter((c) => c.includes('cascade'))).toEqual([])

  await coreSwitch.click()
  await expect(page.getByTestId('plugin-cascade-confirm')).toHaveText('Turn off all')
  await page.getByTestId('plugin-cascade-confirm').click()
  await expect.poll(() => calls).toContain('disable core-lib cascade')
  await expect(coreSwitch).toHaveAttribute('aria-checked', 'false', { timeout: 10_000 })
  await backToApps(page)

  // Quarantined: Failed on its card and its page, first sentence of the reason, Try again clears it.
  await expect(page.getByTestId('plugin-card-broken-tool-status')).toHaveText('Failed')
  await openPluginDetail(page, 'broken-tool')
  const broken = page.getByTestId('plugin-row-broken-tool')
  await expect(broken.locator('.settings-tag', { hasText: 'Failed' })).toBeVisible()
  await expect(broken.locator('.apps-detail-warning')).toHaveText('Crashed twice while loading.')
  await page.getByTestId('plugin-try-again-broken-tool').click()
  await expect.poll(() => calls).toContain('clear-quarantine broken-tool')
  await backToApps(page)

  // Needs setup: a warning card, then a page whose warning names the fields in human words and
  // whose settings come first, open, rows in the same group. There is no Configure to press.
  const trackerCard = page.getByTestId('plugin-card-tracker-sync')
  await expect(trackerCard).toHaveAttribute('data-card-tone', 'warn')
  await expect(page.getByTestId('plugin-card-tracker-sync-status')).toHaveText('Needs setup')
  await openPluginDetail(page, 'tracker-sync')
  const tracker = page.getByTestId('plugin-row-tracker-sync')
  await expect(tracker.locator('.settings-tag', { hasText: 'Needs setup' })).toBeVisible()
  await expect(tracker.locator('.apps-detail-warning')).toHaveText('Needs setup: base URL and API key.')
  await expect(page.getByTestId('plugin-configure-tracker-sync')).toHaveCount(0)
  const settings = page.getByTestId('plugin-settings-tracker-sync')
  const form = page.getByTestId('plugin-config-tracker-sync')
  await expect(form.locator('#plugin-tracker-sync-base_url')).toBeVisible()
  // The group's own rows, at its inset: no plugin row stands above them to be nested under.
  await expect(form.locator('.settings-row').first()).toBeVisible()
  await expect(form.locator('.settings-row-indent')).toHaveCount(0)
  expect(await form.evaluate((el) => !!el.closest('[data-testid="plugin-settings-tracker-sync"]'))).toBe(true)
  // Settings lead the page: before About.
  expect(await settings.evaluate((el) => {
    const about = document.querySelector('[data-testid="plugin-about-tracker-sync"]')
    return !!about && (el.compareDocumentPosition(about) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
  })).toBe(true)
  await form.scrollIntoViewIfNeeded()
  await shot(page, 'plugins-configure')
  // The form sits bare in the Settings card: no card nested inside it.
  await expect(form.locator('.settings-group')).toHaveCount(0)
  // The form has one home and is always open there: Escape does not fold it away.
  await form.locator('#plugin-tracker-sync-base_url').press('Escape')
  await expect(form.locator('#plugin-tracker-sync-base_url')).toBeVisible()
  await expect(page.getByTestId('plugin-detail').locator('input[type="checkbox"]:visible')).toHaveCount(0)
  await backToApps(page)
  await expect(page.locator('#plugin-store input[type="checkbox"]:visible')).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// Copy and control audit over every pane this package owns.
// ---------------------------------------------------------------------------

// Plugins is not a Settings pane any more: the test audits it last, on the Apps page.
/** Phones & Cloud's tabs (settings-way-panes.ts), audited under its `devices` entry. */
const PHONES_CLOUD_TABS = ['cloud', 'devices-tailscale', 'devices-browser', 'devices-phones']

const OWNED_PANES = [
  'calendar', 'permissions', 'backup', 'devices', 'remote-hosts',
  'audio-capture', 'usage', 'suggest-accuracy', 'bug-report',
]

interface PaneAudit { transformed: string[]; upper: string[]; glyphs: string[]; emoji: string[]; checkboxes: number; legacy: number }

/** Runs in the page: what C8, C10, C14, C19, C20 and C80 forbid, found in one pane. */
function auditPane(root: Element, provided: string[]): PaneAudit {
  // Acronyms read as words (the tunnel's tab says it is an HTTPS address).
  const ABBR = new Set(['JSON', 'HTML', 'TOML', 'HEARTBEAT', 'CLAUDE', 'HTTPS'])
  // Em and en dash, middle dot, arrows, triangles, check and cross marks, times, ellipsis (as escapes).
  const GLYPHS = /[\u2014\u2013\u00b7\u2192\u203a\u25b8\u25be\u2713\u2717\u00d7\u2026\u2197]/
  const shown = (el: Element) => (el as HTMLElement).getClientRects().length > 0
  const exempt = (el: Element | null) => !!el?.closest('code, kbd, pre, .settings-plugin-body, [data-plugin-provided]')
    || /mono/i.test(getComputedStyle(el as Element).fontFamily)
  const out: PaneAudit = { transformed: [], upper: [], glyphs: [], emoji: [], checkboxes: 0, legacy: 0 }
  for (const el of Array.from(root.querySelectorAll('*'))) {
    const t = getComputedStyle(el).textTransform
    if (t !== 'none' && shown(el)) out.transformed.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} ${t}`)
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const parent = n.parentElement
    // Plugin names and descriptions are the plugin's words, not settings copy.
    const text = provided.reduce((t, p) => t.split(p).join(''), n.textContent ?? '')
    if (!parent || !text.trim() || !shown(parent) || exempt(parent)) continue
    for (const word of text.match(/\b[A-Z]{4,}\b/g) ?? []) if (!ABBR.has(word)) out.upper.push(word)
    // A meta line joins a record's facts with " · " (standard.md:475, "On a line of words"), and
    // the product marks it data-meta-line (web/src/utils/meta-line.ts). There, and only there, the
    // spaced separator is no glyph; any other glyph, or a dot without its spaces, still is.
    const words = parent.closest('[data-meta-line]') ? text.split(' \u00b7 ').join(' ') : text
    if (GLYPHS.test(words)) out.glyphs.push(text.trim().slice(0, 80))
    if (/\p{Extended_Pictographic}/u.test(text)) out.emoji.push(text.trim().slice(0, 80))
  }
  out.checkboxes = Array.from(root.querySelectorAll('input[type="checkbox"]'))
    .filter((el) => shown(el) && !el.closest('.settings-checklist')).length
  out.legacy = root.querySelectorAll('.form-group, details.settings-collapsible').length
  return out
}

test('the copy audit lets the spaced dot through only on a marked meta line', async ({ page }) => {
  await openSettings(page)
  await page.locator('.settings-pane').evaluate((pane) => {
    const lines: Array<[string, boolean]> = [
      ['Claude Code \u00b7 Opus', true],
      ['Reviewer score (function \u00b7 UX \u00b7 UI)', false],
      ['1 request\u00b70 tokens', true],
      ['Claude Code \u00b7 Opus \u2192 Sonnet', true],
    ]
    const box = document.createElement('div')
    box.dataset.auditProbe = ''
    for (const [words, marked] of lines) {
      const p = document.createElement('p')
      if (marked) p.dataset.metaLine = ''
      p.textContent = words
      box.append(p)
    }
    pane.append(box)
  })
  const audit = await page.locator('.settings-pane [data-audit-probe]').evaluate(auditPane, [])
  expect(audit.glyphs).toEqual([
    'Reviewer score (function \u00b7 UX \u00b7 UI)',
    '1 request\u00b70 tokens',
    'Claude Code \u00b7 Opus \u2192 Sonnet',
  ])
})

test('C8 C10 C14 C19 C20 C80: owned panes are sentence case, glyph free, switches only', async ({ page }) => {
  test.setTimeout(180_000)
  // OWNED_PANES walks macOS Access, whose nav entry is drawn only where the server reports
  // macOS permissions (5ebe427b21): answer as a Mac console, so a Linux runner audits it too.
  await routeMacConsole(page)
  await mockCalendar(page)
  const { rows } = await mockPlugins(page)
  const provided = rows.flatMap((r) => [String(r.name), String(r.description)])
  await openSettings(page)
  for (const id of OWNED_PANES) {
    await clickNav(page, id)
    // Phones & Cloud is four tabs, each its own pane: audit every one.
    for (const tab of id === 'devices' ? PHONES_CLOUD_TABS : [null]) {
      if (tab) {
        await page.getByTestId(`pc-tab-${tab}`).click()
        await expect(page.locator(`.settings-pane [id="${tab}"].settings-section`)).toBeVisible({ timeout: 30_000 })
      }
      // Every disclosure open, so the hidden rows are audited too.
      const closed = page.locator('.settings-pane button.settings-disclosure-row[aria-expanded="false"]')
      for (let i = 0; i < 20 && (await closed.count()) > 0; i += 1) await closed.first().click()
      await page.waitForTimeout(300)
      const audit = await page.locator('.settings-pane').evaluate(auditPane, provided)
      expect(audit, `pane ${tab ?? id}`).toEqual({ transformed: [], upper: [], glyphs: [], emoji: [], checkboxes: 0, legacy: 0 })
    }
  }
  // The plugin cards, where Settings' Plugins row now leads.
  await openApps(page)
  await page.waitForTimeout(300)
  const audit = await page.locator('#plugin-store').evaluate(auditPane, provided)
  expect(audit, 'Apps page plugin cards').toEqual({ transformed: [], upper: [], glyphs: [], emoji: [], checkboxes: 0, legacy: 0 })
  // What the list rows used to hold lives on each plugin's page now: an account in every
  // state, parts, a failure, a settings form, a plugin others run on.
  for (const id of ['north-sync', 'east-sync', 'south-sync', 'acme-mail', 'broken-tool', 'tracker-sync', 'core-lib']) {
    await openPluginDetail(page, id)
    await page.waitForTimeout(300)
    const detail = await page.getByTestId('plugin-detail').evaluate(auditPane, provided)
    expect(detail, `${id} plugin page`).toEqual({ transformed: [], upper: [], glyphs: [], emoji: [], checkboxes: 0, legacy: 0 })
    await backToApps(page)
  }
})
