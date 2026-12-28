/**
 * Playwright: Settings → Backup, the real pane in the browser.
 *
 * Config writes are answered in the page (PUT /api/config never reaches the
 * shared fixture server), and the backup routes that would reach outside the
 * machine (a bucket, Google) are answered in the page too, so the specs that
 * share the fixture server never start a backup. The routes themselves are
 * covered against real stores in tests/e2e/backup-encrypted-routes.test.ts.
 */
import { test, expect, type Page } from '@playwright/test'

// Fake, invented for this test: shaped like a recovery key, opens nothing.
const KEY = 'WB1-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-FAKE0-00'

async function holdConfigWrites(page: Page, initialBackup: Record<string, unknown>): Promise<{ last: () => Record<string, unknown> | null; holdRefreshAfterNextWrite: () => { reached: Promise<void>; release: () => void }; readsSinceWrite: () => number }> {
  let written: Record<string, unknown> | null = null
  // A slow machine: the read after the next write answers with the config as it was asked, once released.
  let armed = false
  let holdNext = false
  let held: Promise<void> | null = null
  let reachedHold = () => {}
  let readsSinceWrite = 0
  await page.route('**/api/config', async (route) => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>
      written = { ...(written ?? {}), ...((body.config as Record<string, unknown> | undefined) ?? body) }
      if (armed) { armed = false; holdNext = true }
      readsSinceWrite = 0
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true }) })
    }
    const asked = written
    const wait = holdNext ? held : null
    holdNext = false
    const res = await route.fetch()
    const data = await res.json() as { config: Record<string, unknown> }
    data.config = { ...data.config, backup: initialBackup, ...((wait ? asked : written) ?? {}) }
    if (wait) { reachedHold(); await wait }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) })
    readsSinceWrite++
  })
  return {
    last: () => written,
    holdRefreshAfterNextWrite: () => {
      let release = () => {}
      held = new Promise<void>((r) => { release = r })
      const reached = new Promise<void>((r) => { reachedHold = r })
      armed = true
      return { reached, release: () => release() }
    },
    readsSinceWrite: () => readsSinceWrite,
  }
}

async function answer(page: Page, glob: string, body: unknown, status = 200): Promise<void> {
  await page.route(glob, (route) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }))
}

async function openBackup(page: Page) {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  if ((await page.locator('.sidebar.collapsed').count()) > 0) await page.locator('.sidebar-collapse-btn').click()
  await page.locator('.sidebar-nav a[href^="/settings"]').click()
  await page.getByTestId('settings-nav-backup').click()
  const section = page.locator('#backup')
  await expect(section).toBeVisible({ timeout: 5000 })
  return section
}

/**
 * The tab looked at is a kept view, mirrored to ui-prefs on the shared fixture server. Both ways
 * are answered in the page: reads with no prefs (each test starts on the service in use, whatever
 * an earlier test's page sent as it closed: a keepalive write on unload can slip past the routes),
 * writes with ok.
 */
async function holdPrefsWrites(page: Page): Promise<void> {
  await page.route('**/api/ui-prefs**', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify(route.request().method() === 'GET' ? { prefs: {} } : { ok: true }),
  }))
}

/** The end of a test: its answers go, the ui-prefs hold stays (the page still writes as it closes). */
async function releaseRoutes(page: Page): Promise<void> {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await holdPrefsWrites(page)
}

test.describe('Backup settings', () => {
  // The tab looked at is a kept view (view-memory), mirrored to ui-prefs. On the shared fixture
  // server a pick in one test would come back in the next one's fresh browser at boot, so this
  // file's prefs writes are answered in the page and each test starts on the service in use.
  test.beforeEach(async ({ page }) => { await holdPrefsWrites(page) })

  test('a new setup, encryption off (the default): test and save starts backups, no recovery key; the switch turns the key steps on and off', async ({ page }) => {
    const config = await holdConfigWrites(page, {})
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true })
    let testBody: Record<string, unknown> | null = null
    await page.route('**/api/backup/destination/test', (route) => {
      testBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, destination: 'r2://walnut-backup/walnut-backup', canWrite: true, hasBackups: false }) })
    })
    let keyAsked = 0
    await page.route('**/api/backup/recovery-key**', (route) => {
      keyAsked++
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ key: KEY, created: true }) })
    })
    const section = await openBackup(page)
    const encryptRow = section.getByTestId('backup-encrypt-row')
    await expect(encryptRow).toContainText('Off: stored as they are, with no key to keep')
    await expect(section.locator('#backup-encrypt')).not.toBeChecked()
    await expect(section.getByTestId('backup-backups-group')).toContainText('Not encrypted: credentials (auth.json) included')
    await section.locator('#backup-r2-account').fill('0123456789abcdef0123456789abcdef')
    await section.locator('#backup-r2-bucket').fill('walnut-backup')
    await section.locator('#backup-r2-access-key').fill('AKEXAMPLE')
    await section.locator('#backup-r2-secret').fill('secret-example')
    await section.getByTestId('backup-test-connection').click()
    await expect(section.getByTestId('backup-connection-row')).toContainText('saved: backups go here now')
    expect(testBody).not.toHaveProperty('encrypt')
    // Saved and switched on in one step: nothing waits for a key.
    await expect.poll(() => config.last()?.backup as Record<string, unknown> | undefined).toMatchObject({ enabled: true, destination: { type: 'r2' } })
    await expect(section.locator('#backup-enabled')).toBeChecked()
    await expect(section.getByTestId('backup-enabled-row')).not.toContainText('Paused')
    await expect(section.getByTestId('backup-key-row')).toHaveCount(0)
    await expect(section.getByTestId('backup-run-now')).toBeEnabled()
    expect(keyAsked).toBe(0)

    // On: the key steps come back, and backups wait for them.
    await section.locator('#backup-encrypt').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.encrypt).toBe(true)
    await expect(encryptRow).toContainText('On: encrypted on this computer first')
    await expect(section.getByTestId('backup-key-row')).toBeVisible({ timeout: 10000 })
    await expect(section.getByTestId('backup-enabled-row')).toContainText('recovery key')
    // Off again: gone at once, saved, and backups run again with no key.
    await section.locator('#backup-encrypt').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.encrypt).toBe(false)
    await expect(section.getByTestId('backup-key-row')).toHaveCount(0)
    await expect(section.getByTestId('backup-enabled-row')).not.toContainText('Paused')
    expect((config.last()?.backup as Record<string, unknown>).destination).toMatchObject({ type: 'r2', bucket: 'walnut-backup' })
    await releaseRoutes(page)
  })

  test('a new computer on a folder of encrypted backups stays encrypted and asks for the key; locked ones are said in Restore', async ({ page }) => {
    const config = await holdConfigWrites(page, {})
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true })
    let testBody: Record<string, unknown> | null = null
    await page.route('**/api/backup/destination/test', (route) => {
      testBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, destination: 'r2://old/walnut-backup', canWrite: true, hasBackups: true, keyMatches: false, hasKey: false, encrypted: true }) })
    })
    await answer(page, '**/api/backup/recovery-key', { key: null, savedAt: null })
    await answer(page, '**/api/backup/recovery-key/ensure', { key: null, needsKey: true })
    await answer(page, '**/api/backup/snapshots', { engine: 'encrypted', encrypted: true, snapshots: [], lockedEncrypted: true })
    const section = await openBackup(page)
    await section.locator('#backup-r2-account').fill('0123456789abcdef0123456789abcdef')
    await section.locator('#backup-r2-bucket').fill('old')
    await section.locator('#backup-r2-access-key').fill('AKEXAMPLE')
    await section.locator('#backup-r2-secret').fill('secret-example')
    await section.getByTestId('backup-test-connection').click()
    // The switch was never set: the pane asked without one, and the folder's own kind is kept.
    expect(testBody).not.toHaveProperty('encrypt')
    await expect.poll(() => config.last()?.backup as Record<string, unknown> | undefined).toMatchObject({ encrypt: true, destination: { type: 'r2', bucket: 'old' } })
    expect((config.last()?.backup as Record<string, unknown>).enabled).toBeFalsy()
    await expect(section.locator('#backup-encrypt')).toBeChecked()
    // Backups are there and this computer has no key: it asks for the one saved, never makes a new one.
    await expect(section.getByTestId('backup-recovery-group')).toBeVisible({ timeout: 10000 })
    await expect(section.getByTestId('backup-key-needed')).toBeVisible()
    await releaseRoutes(page)
  })

  test('Google Drive connected with its key never saved (the 2026-11-19 setup): it backs up with no key step, and both kinds restore', async ({ page }) => {
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: { type: 'gdrive' } })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dueNow: true })
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, client: 'builtin', connected: true, email: 'someone@example.com', folderName: 'Walnut Backup', pending: false, signedInWith: 'builtin' })
    await answer(page, '**/api/backup/snapshots', {
      engine: 'encrypted', encrypted: false,
      snapshots: [
        { id: 'plain-1', createdAt: '2026-11-19T19:00:00Z', hostname: 'mac', fileCount: 22597, totalBytes: 7.3e9, encrypted: false },
        { id: 'enc-1', createdAt: '2026-11-18T06:00:00Z', hostname: 'mac', fileCount: 22501, totalBytes: 7.2e9, encrypted: true },
      ],
    })
    const section = await openBackup(page)
    await expect(section.getByTestId('backup-gdrive-connected')).toContainText('Signed in as someone@example.com')
    await expect(section.getByTestId('backup-gdrive-status')).toHaveText('Connected')
    await expect(section.getByTestId('backup-key-row')).toHaveCount(0)
    await expect(section.locator('#backup-encrypt')).not.toBeChecked()
    await expect(section.getByTestId('backup-enabled-row')).not.toContainText('Paused')
    await expect(section.getByTestId('backup-run-now')).toBeEnabled()
    await section.getByTestId('backup-restore-open').click()
    const list = section.getByTestId('backup-restore-list')
    await expect(list.locator('label')).toHaveCount(2)
    // The encrypted one says so; the newest (unencrypted) one does not.
    await expect(list.locator('label').nth(1).getByTestId('backup-restore-encrypted')).toBeVisible()
    await expect(list.locator('label').nth(0).getByTestId('backup-restore-encrypted')).toHaveCount(0)
    await releaseRoutes(page)
  })

  test('encryption off on a computer with no key: Restore says encrypted backups are there too, and how to open them', async ({ page }) => {
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, encrypt: false, destination: { type: 'gdrive' } })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted' })
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, client: 'builtin', connected: true, email: 'someone@example.com', folderName: 'Walnut Backup', pending: false, signedInWith: 'builtin' })
    await answer(page, '**/api/backup/snapshots', { engine: 'encrypted', encrypted: false, lockedEncrypted: true,
      snapshots: [{ id: 'plain-1', createdAt: '2026-11-19T19:00:00Z', hostname: 'mac', fileCount: 10, totalBytes: 1e6, encrypted: false }] })
    const section = await openBackup(page)
    await section.getByTestId('backup-restore-open').click()
    await expect(section.getByTestId('backup-restore-list').locator('label')).toHaveCount(1)
    await expect(section.getByTestId('backup-restore-locked')).toContainText('Turn on Encrypt backups above and enter the key you saved')
    await releaseRoutes(page)
  })

  test('a new setup with encryption on: R2 fields, test, recovery key, restore', async ({ page }) => {
    const config = await holdConfigWrites(page, { encrypt: true })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true })
    await answer(page, '**/api/backup/destination/test', { ok: true, destination: 'r2://walnut-backup/walnut-backup', canWrite: true, hasBackups: false, hasKey: false })
    let keyMade = false
    await page.route('**/api/backup/recovery-key', (route) =>
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ key: keyMade ? KEY : null }) }))
    await page.route('**/api/backup/recovery-key/ensure', (route) => {
      keyMade = true
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ key: KEY, created: true }) })
    })
    await answer(page, '**/api/backup/snapshots', {
      engine: 'encrypted',
      snapshots: [
        { id: 'snap-2', createdAt: '2026-11-04T06:00:00Z', hostname: 'mac', fileCount: 22597, totalBytes: 7.3e9 },
        { id: 'snap-1', createdAt: '2026-11-03T06:00:00Z', hostname: 'mac', fileCount: 22501, totalBytes: 7.2e9 },
      ],
    })
    let restoreBody: Record<string, unknown> | null = null
    await page.route('**/api/backup/restore', (route) => {
      restoreBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify({ started: true }) })
    })

    const section = await openBackup(page)
    await expect(section).toContainText('Your whole data folder is backed up')
    // The service picker leads, R2 first; its free tier is stated in place.
    await expect(section.getByTestId('backup-service-r2')).toHaveAttribute('aria-checked', 'true')
    await expect(section).toContainText('Free up to 10 GB a month')
    // The steps to get the keys are one click away.
    await section.getByTestId('backup-r2-help').click()
    await expect(section.getByTestId('backup-r2-steps')).toContainText('Object Read & Write')

    const testBtn = section.getByTestId('backup-test-connection')
    await expect(testBtn).toBeDisabled()
    await expect(section.getByTestId('backup-run-now')).toBeDisabled()
    // Nothing to back up to yet: the switch waits, and says why.
    await expect(section.locator('#backup-enabled')).toBeDisabled()
    await expect(section.getByTestId('backup-enabled-row')).toContainText('Where backups go')
    await section.locator('#backup-r2-account').fill('0123456789abcdef0123456789abcdef')
    await section.locator('#backup-r2-bucket').fill('walnut-backup')
    await section.locator('#backup-r2-access-key').fill('AKEXAMPLE')
    await expect(section.getByTestId('backup-connection-row')).toContainText('Fill in: secret access key')
    await section.locator('#backup-r2-secret').fill('secret-example')
    await expect(testBtn).toBeEnabled()
    await expect(testBtn).toHaveText('Test and save')
    // Typing alone saves no destination.
    await page.waitForTimeout(1500)
    expect((config.last()?.backup as Record<string, unknown> | undefined)?.destination).toBeUndefined()
    await testBtn.click()
    await expect(section.getByTestId('backup-connection-row')).toContainText('saved: backups go here now')

    // The saved config is encrypted backups: no legacy bucket an older Walnut would upload to.
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.destination).toMatchObject({
      type: 'r2', bucket: 'walnut-backup', account_id: '0123456789abcdef0123456789abcdef',
    })
    expect((config.last()?.backup as Record<string, unknown>).bucket).toBeUndefined()

    // The recovery key: hidden until asked, then saved-it.
    const keyRow = section.getByTestId('backup-key-row')
    await expect(keyRow).toBeVisible({ timeout: 10000 })
    await expect(section.getByTestId('backup-key-value')).toHaveCount(0)
    await section.getByTestId('backup-key-show').click()
    await expect(section.getByTestId('backup-key-value')).toHaveText(KEY)
    await expect(section.getByTestId('backup-key-unsaved')).toBeVisible()
    // First setup: saying the key is saved is what starts backups.
    await expect(section.getByTestId('backup-key-saved')).toHaveText('I saved it, turn on backups')
    await section.getByTestId('backup-key-saved').click()
    await expect(section.getByTestId('backup-key-unsaved')).toHaveCount(0)
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.enabled).toBe(true)
    await expect(section.locator('#backup-enabled')).toBeChecked()
    // The switch saves at once (no wait for an autosave), and the destination rides along.
    await section.locator('#backup-enabled').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.enabled, { timeout: 2000 }).toBe(false)
    expect((config.last()?.backup as Record<string, unknown>).destination).toMatchObject({ type: 'r2', bucket: 'walnut-backup' })
    await section.locator('#backup-enabled').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.enabled, { timeout: 2000 }).toBe(true)
    // On a slow machine: off, then on again before the first save's refresh is back. The last pick wins,
    // on the server and on screen (the second save used to be read as "no change" and lost).
    const hold = config.holdRefreshAfterNextWrite()
    await section.locator('#backup-enabled').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.enabled).toBe(false)
    await hold.reached
    await section.locator('#backup-enabled').click()
    await expect(section.locator('#backup-enabled')).toBeChecked()
    hold.release()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.enabled).toBe(true)
    // The second save's own refresh is the last read: once it is back the page rests on the user's last pick.
    await expect.poll(() => config.readsSinceWrite()).toBeGreaterThan(0)
    expect((config.last()?.backup as Record<string, unknown>).enabled).toBe(true)
    await expect(section.locator('#backup-enabled')).toBeChecked()

    // Restore lists the backups, newest first and picked, and restores the one chosen.
    await expect(section.getByTestId('backup-run-now')).toBeEnabled()
    await section.getByTestId('backup-restore-open').click()
    const list = section.getByTestId('backup-restore-list')
    await expect(list.locator('label')).toHaveCount(2)
    await expect(list).toContainText('22,597 files')
    await list.locator('label').nth(1).click()
    await section.locator('#backup-restore-target').fill('/Users/me/my-restore')
    await section.getByTestId('backup-restore-start').click()
    await expect.poll(() => restoreBody).toMatchObject({ snapshotId: 'snap-1', targetDir: '/Users/me/my-restore' })
    // The next restore never offers the folder the last one filled: the field starts empty again.
    await section.getByTestId('backup-restore-open').click()
    await expect(section.getByTestId('backup-restore-list').locator('label')).toHaveCount(2)
    await expect(section.locator('#backup-restore-target')).toHaveValue('')
    await expect(section.getByTestId('backup-backups-group')).toContainText('On a new computer')
    await releaseRoutes(page)
  })

  test('the older S3 copy keeps its form until the user switches', async ({ page }) => {
    const config = await holdConfigWrites(page, { enabled: true, bucket: 'old-bucket', region: 'eu-west-1', prefix: 'walnut', interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'mirror' })
    const section = await openBackup(page)
    await expect(section).toContainText('files go to the bucket unencrypted')
    await expect(section.locator('#backup-bucket')).toHaveValue('old-bucket')
    // The service picker is there too, on S3 (the older copy is one state of S3).
    await expect(section.getByTestId('backup-service-s3')).toHaveAttribute('aria-checked', 'true')
    await section.getByTestId('backup-service-s3').click()
    await expect(section.locator('#backup-bucket')).toHaveValue('old-bucket')
    await answer(page, '**/api/backup/destination/test', { ok: true, destination: 's3://old-bucket/walnut-backup', canWrite: true, hasBackups: false, hasKey: false })
    await section.getByTestId('backup-legacy-switch').click()
    await expect(section.getByTestId('backup-service-s3')).toHaveAttribute('aria-checked', 'true')
    await expect(section.locator('#backup-s3-bucket')).toHaveValue('old-bucket')
    await expect(section.locator('#backup-s3-region')).toHaveValue('eu-west-1')
    // The old copy keeps running until the new one is tested and saved.
    expect((config.last()?.backup as Record<string, unknown> | undefined)?.destination).toBeUndefined()
    await section.getByTestId('backup-test-connection').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.destination).toMatchObject({
      type: 's3', bucket: 'old-bucket', region: 'eu-west-1', prefix: 'walnut-backup',
    })
    expect((config.last()?.backup as Record<string, unknown>).bucket).toBeUndefined()
    await releaseRoutes(page)
  })

  test('from the older S3 copy to Google Drive with the client saved on this computer: nothing to fill in', async ({ page }) => {
    // The 2026-11-15 case: the older S3 copy in use, and the person looked for Google Drive.
    const config = await holdConfigWrites(page, { enabled: true, bucket: 'old-bucket', region: 'us-west-1', prefix: 'walnut', interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'mirror' })
    const file = '/home/someone/.open-walnut/local/backup/gdrive-client.json'
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, machineClientFile: file, client: 'builtin', connected: false, email: null, folderName: null, pending: false })
    let connectBody: Record<string, unknown> | null = null
    await page.route('**/api/backup/gdrive/connect', (route) => {
      connectBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ authUrl: 'about:blank#google', redirectUri: 'http://127.0.0.1:5555' }) })
    })
    const section = await openBackup(page)
    // Google Drive is one click away: no "Switch to encrypted" first.
    await expect(section.getByTestId('backup-service-row')).toContainText('In use: the older S3 copy (unencrypted)')
    await section.getByTestId('backup-service-gdrive').click()
    await expect(section.getByTestId('backup-legacy-pending')).toContainText('Until Google Drive is connected, files still go to the old bucket unencrypted.')
    await expect(section.getByTestId('backup-gdrive-row')).toContainText(`Uses the Google client saved on this computer (${file})`)
    await expect(section.getByTestId('backup-gdrive-client-help')).toHaveCount(0)
    const connect = section.getByTestId('backup-gdrive-connect')
    await expect(connect).toBeEnabled()
    await connect.click()
    await expect.poll(() => connectBody).not.toBeNull()
    expect(connectBody!.client_id ?? '').toBe('')
    // Looking and connecting moved nothing: the older copy runs until Drive is signed in.
    expect((config.last()?.backup as Record<string, unknown> | undefined)?.destination).toBeUndefined()
    // Back to it: the older copy's form again, its bucket as it was.
    await section.getByTestId('backup-legacy-back').click()
    await expect(section.locator('#backup-bucket')).toHaveValue('old-bucket')
    await releaseRoutes(page)
  })

  test('Google Drive with the user\'s own Google client, and the paste fallback', async ({ page }) => {
    const config = await holdConfigWrites(page, { enabled: true, destination: { type: 'gdrive' } })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    let connected = false
    await page.route('**/api/backup/gdrive/status', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ builtinClient: false, client: connected ? 'custom' : null, connected, email: connected ? 'someone@example.com' : null, folderName: 'Walnut Backup', pending: false }),
    }))
    let connectBody: Record<string, unknown> | null = null
    await page.route('**/api/backup/gdrive/connect', (route) => {
      connectBody = route.request().postDataJSON() as Record<string, unknown>
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ authUrl: 'about:blank#google', redirectUri: 'http://127.0.0.1:5555' }) })
    })
    await page.route('**/api/backup/gdrive/complete', (route) => {
      connected = true
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, email: 'someone@example.com' }) })
    })

    const section = await openBackup(page)
    await expect(section.getByTestId('backup-service-gdrive')).toHaveAttribute('aria-checked', 'true')
    await expect(section.getByTestId('backup-gdrive-steps')).toContainText('Desktop app')
    await expect(section.getByTestId('backup-gdrive-steps')).toContainText('Publish app')
    const connect = section.getByTestId('backup-gdrive-connect')
    await expect(connect).toBeDisabled()
    await section.locator('#backup-gdrive-client-id').fill('1234-abc.apps.googleusercontent.com')
    // Half a client never goes to Google: its token exchange needs the secret too.
    await expect(connect).toBeDisabled()
    await expect(section.getByTestId('backup-gdrive-row')).toContainText('Add the client secret too')
    await section.locator('#backup-gdrive-client-secret').fill('client-secret-example')
    await expect(connect).toBeEnabled()
    await connect.click()
    await expect.poll(() => connectBody).toMatchObject({ client_id: '1234-abc.apps.googleusercontent.com' })
    await expect(section.getByTestId('backup-gdrive-open-link')).toBeVisible()
    // A closed Google page: Cancel frees the row (on the server too), and Connect starts again.
    let cancelled = false
    await page.route('**/api/backup/gdrive/connect/cancel', (route) => { cancelled = true; return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }) })
    await section.getByTestId('backup-gdrive-cancel').click()
    await expect.poll(() => cancelled).toBe(true)
    await expect(connect).toBeEnabled()
    connectBody = null
    await connect.click()
    await expect.poll(() => connectBody).toMatchObject({ client_id: '1234-abc.apps.googleusercontent.com' })
    await section.getByTestId('backup-gdrive-paste-help').click()
    await section.locator('#backup-gdrive-paste').fill('http://127.0.0.1:5555/?state=s&code=c')
    await section.getByTestId('backup-gdrive-finish').click()
    await expect(section.getByTestId('backup-gdrive-connected')).toContainText('someone@example.com')
    // Connected: Drive with this client is where backups go now.
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.destination).toMatchObject({
      type: 'gdrive', client_id: '1234-abc.apps.googleusercontent.com',
    })
    await releaseRoutes(page)
  })

  test('looking at another service changes nothing; its fields are kept apart', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '••••••mple' }
    const config = await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2 })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted' })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, client: 'builtin', connected: false, email: null, folderName: null, pending: false })
    const section = await openBackup(page)
    await expect(section.getByTestId('backup-service-row')).toContainText(/backups go to Cloudflare R2/i)
    // The segments show only the pick: no mark of their own (the help line names the service in use).
    await expect(section.getByTestId('backup-service-row').locator('[role="radio"][class*="in-use"]')).toHaveCount(0)
    // A value out of range is said, never saved, and leaving the field shows the one in use.
    await section.locator('#backup-interval').fill('0')
    await expect(section.getByRole('alert')).toContainText('Enter whole hours from 1 to 168')
    await section.locator('#backup-interval').blur()
    await expect(section.locator('#backup-interval')).toHaveValue('24')
    await expect(section.getByRole('alert')).toContainText('Enter 1 to 168 hours: kept 24 hours.')
    // Back in the field, even to type the same 24 again, the note has done its job.
    await section.locator('#backup-interval').fill('24')
    await section.locator('#backup-interval').blur()
    await expect(section.getByTestId('backup-interval-row')).not.toContainText('kept 24 hours')
    await section.getByTestId('backup-service-gdrive').click()
    // Another tab open: the help line still names the service in use.
    await expect(section.getByTestId('backup-service-row')).toContainText('In use: Cloudflare R2.')
    // Walnut's own Google client: Connect is all there is; the user's own client is optional and folded.
    await expect(section.getByTestId('backup-gdrive-connect')).toBeEnabled()
    await expect(section.getByTestId('backup-gdrive-own-client')).toBeVisible()
    await expect(section.locator('#backup-gdrive-client-id')).toBeHidden()
    await section.getByTestId('backup-service-s3').click()
    await section.locator('#backup-s3-bucket').fill('something-else')
    await page.waitForTimeout(1500)
    expect(config.last()).toBeNull()
    await section.getByTestId('backup-service-r2').click()
    // The saved bucket is one line; Edit opens its fields, as saved.
    await expect(section.getByTestId('backup-dest-summary')).toContainText('my-bucket')
    await section.getByTestId('backup-dest-edit').click()
    await expect(section.locator('#backup-r2-bucket')).toHaveValue('my-bucket')
    await expect(section.getByTestId('backup-test-connection')).toHaveText('Test connection')
    await expect(section.getByTestId('backup-service-row')).toContainText(/backups go to Cloudflare R2/i)
    await releaseRoutes(page)
  })

  test('Drive in use with the R2 tab open after a reload: backups still read as running', async ({ page }) => {
    // The R2 tab is the kept view choice (view-memory), as a reload leaves it.
    await page.addInitScript(() => localStorage.setItem('open-walnut-view:settings.backup.tab', JSON.stringify('r2')))
    await holdConfigWrites(page, {
      enabled: true, interval_hours: 24, recovery_key_saved_at: '2026-11-01T00:00:00Z',
      destination: { type: 'gdrive' }, other_destinations: [{ type: 'r2', bucket: 'b', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AK', secret_access_key: '••••abcd' }],
    })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', lastBackupAt: '2026-11-04T10:00:00Z', lastFileCount: 24 })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, client: 'builtin', connected: true, email: 'me@example.com', folderName: 'Walnut Backup', pending: false })
    const section = await openBackup(page)
    await expect(section.getByTestId('backup-service-r2')).toHaveAttribute('aria-checked', 'true')
    await expect(section.getByTestId('backup-service-row')).toContainText('In use: Google Drive.')
    await expect(section.getByTestId('backup-enabled-row')).toContainText('Encrypted on this computer first')
    await expect(section.getByTestId('backup-enabled-row')).not.toContainText('Paused')
    await expect(section.getByTestId('backup-run-now')).toBeEnabled()
    await releaseRoutes(page)
  })

  test('S3 with an endpoint: keys typed first stay in view and are saved with it', async ({ page }) => {
    const config = await holdConfigWrites(page, { enabled: false, interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true, engine: null })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: null })
    await answer(page, '**/api/backup/destination/test', { ok: true, hasBackups: false })
    const section = await openBackup(page)
    await section.getByTestId('backup-service-s3').click()
    await section.locator('#backup-s3-bucket').fill('walnut')
    await section.getByTestId('backup-auth-access_keys').click()
    await section.locator('#backup-s3-access-key').fill('MINIOKEY')
    await section.locator('#backup-s3-secret').fill('MINIOSECRET')
    await section.getByTestId('backup-s3-advanced').click()
    await section.locator('#backup-s3-endpoint').fill('https://minio.example')
    // One pair of key fields, still holding what was typed; no Credentials choice with an endpoint.
    await expect(section.getByTestId('backup-auth-access_keys')).toHaveCount(0)
    await expect(section.locator('#backup-s3-access-key')).toHaveValue('MINIOKEY')
    await section.getByTestId('backup-test-connection').click()
    await expect.poll(() => (config.last()?.backup as { destination?: Record<string, unknown> } | undefined)?.destination).toMatchObject({
      type: 's3', endpoint: 'https://minio.example', access_key_id: 'MINIOKEY', secret_access_key: 'MINIOSECRET',
    })
    await releaseRoutes(page)
  })

  test('a folder holding backups made with another key is asked about before it is used', async ({ page }) => {
    const config = await holdConfigWrites(page, { enabled: false, interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true, engine: null })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: null })
    await answer(page, '**/api/backup/destination/test', { ok: true, hasBackups: true, keyMatches: false, hasKey: true })
    const section = await openBackup(page)
    await section.locator('#backup-r2-account').fill('0123456789abcdef0123456789abcdef')
    await section.locator('#backup-r2-bucket').fill('old-backups')
    await section.locator('#backup-r2-access-key').fill('AK')
    await section.locator('#backup-r2-secret').fill('SK')
    await section.getByTestId('backup-test-connection').click()
    await expect(section.getByTestId('backup-connection-row')).toContainText("a different key from this computer's")
    await expect(section.getByTestId('backup-test-connection')).toHaveText('Use this folder')
    await page.waitForTimeout(500)
    expect(config.last()).toBeNull()
    await section.getByTestId('backup-test-connection').click()
    await expect.poll(() => (config.last()?.backup as { destination?: Record<string, unknown> } | undefined)?.destination).toMatchObject({ type: 'r2', bucket: 'old-backups' })
    await releaseRoutes(page)
  })

  test('a new computer (no key of its own) uses a folder with backups at once, then asks for the saved key', async ({ page }) => {
    const config = await holdConfigWrites(page, { enabled: false, interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true, engine: null })
    await answer(page, '**/api/backup/recovery-key', { key: null })
    await answer(page, '**/api/backup/recovery-key/ensure', { key: null, needsKey: true })
    await answer(page, '**/api/backup/destination/test', { ok: true, hasBackups: true, keyMatches: false, hasKey: false })
    const section = await openBackup(page)
    await section.locator('#backup-r2-account').fill('0123456789abcdef0123456789abcdef')
    await section.locator('#backup-r2-bucket').fill('my-backups')
    await section.locator('#backup-r2-access-key').fill('AK')
    await section.locator('#backup-r2-secret').fill('SK')
    await section.getByTestId('backup-test-connection').click()
    await expect.poll(() => (config.last()?.backup as { destination?: Record<string, unknown> } | undefined)?.destination).toMatchObject({ type: 'r2', bucket: 'my-backups' })
    await expect(section.getByTestId('backup-connection-row')).toContainText('enter the recovery key you saved for them below')
    await expect(section.getByTestId('backup-connection-row')).not.toContainText('different key')
    await releaseRoutes(page)
  })

  test('Drive connected while R2 is in use: chosen on purpose, R2 kept; disconnect asks first', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '••••••mple' }
    const config = await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2 })
    await answer(page, '**/api/backup/status', { configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted' })
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    // Signed in with the user's own client, its settings not saved anywhere yet: the pane still says so.
    await answer(page, '**/api/backup/gdrive/status', { builtinClient: true, client: 'builtin', connected: true, email: 'someone@example.com', folderName: 'Walnut Backup', pending: false,
      signedInWith: 'custom', signedInClientId: '1234567890-abcdefghijklmnop.apps.googleusercontent.com' })
    let disconnects = 0
    await page.route('**/api/backup/gdrive/disconnect', (route) => { disconnects++; return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }) })
    const section = await openBackup(page)
    await section.getByTestId('backup-service-gdrive').click()
    const row = section.getByTestId('backup-gdrive-connected')
    await expect(row).toContainText('Backups still go to Cloudflare R2')
    await expect(row).toContainText('Uses your own Google client (1234567890-a...rcontent.com)')
    await page.waitForTimeout(800)
    expect(config.last()).toBeNull()

    // Disconnect asks first; Keep leaves it connected.
    await section.getByTestId('backup-gdrive-disconnect').click()
    await expect(section.getByTestId('backup-gdrive-disconnect-warning')).toBeVisible()
    await section.getByTestId('backup-gdrive-disconnect-cancel').click()
    await expect(section.getByTestId('backup-gdrive-disconnect-warning')).toHaveCount(0)
    expect(disconnects).toBe(0)

    // "Use Google Drive" makes it the destination and keeps the R2 settings for later.
    await section.getByTestId('backup-gdrive-use').click()
    await expect.poll(() => (config.last()?.backup as Record<string, unknown> | undefined)?.destination).toMatchObject({ type: 'gdrive' })
    const written = config.last()?.backup as Record<string, unknown>
    expect(written.other_destinations).toEqual([expect.objectContaining({ type: 'r2', bucket: 'my-bucket' })])
    expect(written.enabled).toBe(true)
    await releaseRoutes(page)
  })

  test('a finished restore: use it in place of the current data, after a confirm; or keep the current data', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '••••••mple' }
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2, recovery_key_saved_at: '2026-11-01T00:00:00Z' })
    const restored = '/Users/me/open-walnut-restored-2026-11-04T10-00-00'
    let pending: { restored: string; aside: string } | null = null
    // One restore has one end: Done puts away the result that ended then, and a later end is another result.
    const finishedAt = new Date().toISOString()
    await page.route('**/api/backup/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dataDir: '/Users/me/.open-walnut',
      restore: { running: false, targetDir: restored, doneFiles: 22597, doneBytes: 7_300_000_000, totalFiles: 22597, finishedAt },
      pendingSwitch: pending,
    }) }))
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    let useBody: unknown = null
    await page.route('**/api/backup/restore/use', (route) => {
      useBody = route.request().postDataJSON()
      pending = { restored, aside: '/Users/me/.open-walnut-before-restore-2026-11-04T10-05-00' }
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, restarting: false, aside: pending.aside }) })
    })
    await page.route('**/api/backup/restore/use/cancel', (route) => { pending = null; return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }) })
    const section = await openBackup(page)
    await expect(section.getByTestId('backup-restore-done')).toContainText('22,597 files')
    // The terminal command is one level down: only after "Use this data", folded.
    await expect(section.getByTestId('backup-restore-command')).toHaveCount(0)

    await section.getByTestId('backup-restore-use').click()
    await expect(section.getByTestId('backup-restore-use-confirm')).toContainText(restored)
    await expect(section.getByTestId('backup-restore-command')).toBeVisible()
    await expect(section.getByTestId('backup-restore-swap')).toBeHidden()
    await section.getByTestId('backup-restore-use-cancel').click()
    expect(useBody).toBeNull()
    await section.getByTestId('backup-restore-use').click()
    await section.getByTestId('backup-restore-use-yes').click()
    await expect.poll(() => useBody).toEqual({ targetDir: restored })
    const row = section.getByTestId('backup-restore-switch-pending')
    await expect(row).toContainText('Quit Walnut and open it again')
    await expect(row).toContainText('.open-walnut-before-restore-2026-11-04T10-05-00')
    await section.getByTestId('backup-restore-switch-cancel').click()
    await expect(row).toHaveCount(0)
    // Done puts the result away at once.
    let dismissed = false
    await page.route('**/api/backup/restore/dismiss', (route) => { dismissed = true; return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }) })
    await section.getByTestId('backup-restore-dismiss').click()
    await expect(section.getByTestId('backup-restore-done')).toHaveCount(0)
    expect(dismissed).toBe(true)
    await releaseRoutes(page)
  })
  test('after a switch: the previous data is kept until the user deletes it, after a confirm', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '\u2022\u2022\u2022\u2022\u2022\u2022mple' }
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2, recovery_key_saved_at: '2026-11-01T00:00:00Z' })
    const aside = '/Users/me/.open-walnut-before-restore-2026-11-04T10-05-00'
    let done: { restored: string; aside: string; at: string } | null = { restored: '/Users/me/.open-walnut', aside, at: '2026-11-04T10:05:00Z' }
    await page.route('**/api/backup/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dataDir: '/Users/me/.open-walnut',
      pendingSwitch: null, canRestart: true, switchDone: done,
    }) }))
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    let deleted = 0
    await page.route('**/api/backup/restore/use/delete-previous', (route) => { deleted++; done = null; return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }) })
    const section = await openBackup(page)
    const row = section.getByTestId('backup-restore-switch-done')
    await expect(row).toContainText('Now running on the restored data')
    // The folder is one level down, not in the row.
    await expect(row).not.toContainText(aside)
    await section.getByTestId('backup-restore-previous-where').click()
    await expect(section.locator('#backup-restore-previous-where-disclosure')).toContainText(aside)
    await section.getByTestId('backup-restore-delete-previous').click()
    await expect(section.getByTestId('backup-restore-delete-previous-confirm')).toContainText('deleted from this computer for good')
    await section.getByTestId('backup-restore-delete-previous-cancel').click()
    await expect(row).toBeVisible()
    expect(deleted).toBe(0)
    await section.getByTestId('backup-restore-delete-previous').click()
    await section.getByTestId('backup-restore-delete-previous-yes').click()
    await expect(row).toHaveCount(0)
    await expect(section.getByTestId('backup-restore-delete-previous-confirm')).toHaveCount(0)
    expect(deleted).toBe(1)
    await releaseRoutes(page)
  })

  test('a restore under way can be cancelled; the result says the folder was removed', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '\u2022\u2022\u2022\u2022\u2022\u2022mple' }
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2, recovery_key_saved_at: '2026-11-01T00:00:00Z' })
    const targetDir = '/Users/me/open-walnut-restored-2026-11-04T10-00-00'
    let restore: Record<string, unknown> = { running: true, targetDir, doneBytes: 3e8, totalBytes: 1.2e9, doneFiles: 900, totalFiles: 22597, source: 'Cloudflare R2' }
    await page.route('**/api/backup/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dataDir: '/Users/me/.open-walnut', pendingSwitch: null, restore,
    }) }))
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    let cancels = 0
    await page.route('**/api/backup/restore/cancel', (route) => {
      cancels++
      restore = { running: false, targetDir, cancelled: true, finishedAt: new Date().toISOString(), source: 'Cloudflare R2' }
      return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' })
    })
    const section = await openBackup(page)
    // Decimal sizes, as the storage services count them.
    await expect(section.getByTestId('backup-restore-progress')).toContainText('300.0 MB of 1.2 GB')
    await section.getByTestId('backup-restore-cancel').click()
    await expect.poll(() => cancels).toBe(1)
    const row = section.getByTestId('backup-restore-cancelled')
    await expect(row).toContainText('Restore cancelled')
    await expect(row).toContainText(`${targetDir}) was removed`)
    await expect(section.getByTestId('backup-restore-use')).toHaveCount(0)
    await releaseRoutes(page)
  })

  test('keys that are not AWS keys, refused by AWS, point to the endpoint under Advanced', async ({ page }) => {
    await holdConfigWrites(page, { enabled: false, interval_hours: 24 })
    await answer(page, '**/api/backup/status', { configured: false, running: false, consecutiveFailures: 0, primary: true, engine: null })
    await answer(page, '**/api/backup/recovery-key', { key: null })
    await answer(page, '**/api/backup/destination/test', { ok: false, error: 'AWS refused these credentials.' })
    const section = await openBackup(page)
    await section.getByTestId('backup-service-s3').click()
    await section.locator('#backup-s3-bucket').fill('walnut-backup')
    await section.getByTestId('backup-auth-access_keys').click()
    await section.locator('#backup-s3-access-key').fill('minioadmin')
    await section.locator('#backup-s3-secret').fill('minio-secret')
    await section.getByTestId('backup-test-connection').click()
    await expect(section.getByTestId('backup-destination-group')).toContainText('Using MinIO or Backblaze B2? Set its endpoint under Advanced.')
    await releaseRoutes(page)
  })

  test('Switch and restart: the rest of the pane is out of reach at once', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '\u2022\u2022\u2022\u2022\u2022\u2022mple' }
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2, recovery_key_saved_at: '2026-11-01T00:00:00Z' })
    const restored = '/Users/me/open-walnut-restored-2026-11-04T10-00-00'
    await page.route('**/api/backup/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dataDir: '/Users/me/.open-walnut', canRestart: true,
      restore: { running: false, targetDir: restored, doneFiles: 10, doneBytes: 1000, totalFiles: 10, finishedAt: new Date().toISOString(), source: 'Cloudflare R2' },
      pendingSwitch: null,
    }) }))
    await answer(page, '**/api/backup/recovery-key', { key: KEY, savedAt: '2026-11-01T00:00:00Z' })
    let release: () => void = () => {}
    const held = new Promise<void>((r) => { release = r })
    await page.route('**/api/backup/restore/use', async (route) => {
      await held
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'held for the test' }) })
    })
    const section = await openBackup(page)
    await expect(section.getByTestId('backup-pane')).not.toHaveClass(/backup-restarting/)
    await section.getByTestId('backup-restore-use').click()
    await expect(section.getByTestId('backup-restore-use-confirm')).toContainText('as its data folder')
    await section.getByTestId('backup-restore-use-yes').click()
    // Before Walnut even answers, the pane is dimmed and out of reach.
    await expect(section.getByTestId('backup-pane')).toHaveClass(/backup-restarting/)
    await expect(section.getByTestId('backup-destination-group')).toHaveCSS('pointer-events', 'none')
    // A switch that fails gives the pane back, with the reason.
    release()
    await expect(section.getByTestId('backup-pane')).not.toHaveClass(/backup-restarting/)
    await expect(section.getByTestId('backup-backups-group')).toContainText('held for the test')
    await releaseRoutes(page)
  })

  test('while the key is still being read, backups say Checking, never Paused', async ({ page }) => {
    const r2 = { type: 'r2', bucket: 'my-bucket', account_id: '0123456789abcdef0123456789abcdef', access_key_id: 'AKEXAMPLE', secret_access_key: '\u2022\u2022\u2022\u2022\u2022\u2022mple' }
    await holdConfigWrites(page, { enabled: true, interval_hours: 24, destination: r2, recovery_key_saved_at: '2026-11-01T00:00:00Z' })
    await page.route('**/api/backup/status', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      configured: true, running: false, consecutiveFailures: 0, primary: true, engine: 'encrypted', dataDir: '/Users/me/.open-walnut', pendingSwitch: null,
      lastBackupAt: '2026-11-04T09:00:00Z',
    }) }))
    let release: () => void = () => {}
    const held = new Promise<void>((r) => { release = r })
    await page.route('**/api/backup/recovery-key', async (route) => {
      await held
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ key: KEY, savedAt: '2026-11-01T00:00:00Z' }) })
    })
    const section = await openBackup(page)
    const enabledRow = section.getByTestId('backup-enabled-row')
    await expect(enabledRow).toContainText('Checking...')
    await expect(enabledRow).not.toContainText('Paused')
    release()
    await expect(enabledRow).not.toContainText('Checking...')
    await expect(enabledRow).not.toContainText('Paused')
    await releaseRoutes(page)
  })
})

