import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clickMenu, electronBinary, launchElectron } from './electron-helpers'
import { reservePort } from './fixture-port'

/**
 * The Mac app on Chromium in the installed app's place (desktop/electron/src/server): the first
 * launch, its own server, its update, and the console that opens before its server answers. The real
 * app and real processes, in a temp folder; the server and the Swift program that looks at the Mac
 * are stand-ins (tests/fixtures/standin-server.cjs, standin-app-core.cjs). No real Walnut is
 * installed, started or stopped, and only processes started here are signalled.
 */
test.skip(process.platform !== 'linux' || !electronBinary(), 'Electron is not installed in desktop/electron')
test.setTimeout(120_000)

const FIXTURES = path.join(import.meta.dirname, '../../fixtures')
const UPDATE = {
  enabled: true, status: 'available', currentVersion: '1.0.0', hostArch: 'arm64', appArch: 'arm64', runningUnderArm64Translation: false,
  availableVersion: '1.1.0', downloadedVersion: null, downloadPercent: null, checkedAt: null, message: null, errorContext: null, canRetry: false, disabledReason: null,
}
let app: ElectronApplication | null = null
let dir = ''
let port = 0
const others: ChildProcess[] = []

const file = (name: string): string => path.join(dir, name)
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
const world = (more: object = {}): void => fs.writeFileSync(file('world.json'), JSON.stringify({ dir: file('runtime'), carried: '1.0.0', asked: file('asked'), update: UPDATE, ...more }))
const asked = (): string[] => fs.existsSync(file('asked')) ? fs.readFileSync(file('asked'), 'utf8').trim().split('\n') : []
const logged = (): string => fs.existsSync(file('data/desktop.log')) ? fs.readFileSync(file('data/desktop.log'), 'utf8') : ''
const serverPid = (): number => Number(fs.readFileSync(file('data/server.pid'), 'utf8'))

async function launch(env: Record<string, string> = {}, args: string[] = []): Promise<ElectronApplication> {
  ({ app } = await launchElectron(String(port), {
    HOME: dir, WALNUT_DESKTOP_USER_DATA: file('data'), WALNUT_DESKTOP_REPLACES: '1', WALNUT_DESKTOP_CORE: path.join(FIXTURES, 'standin-app-core.cjs'),
    WALNUT_DESKTOP_CORE_NODE: process.execPath, CORE_WORLD: file('world.json'), ...env,
  }, args))
  return app
}
/** The screen over the window; null when the console shows. One that goes away as it is asked never answers (Electron settles no script of a view that closed). */
const screen = (a: ElectronApplication): Promise<string | null> => a.evaluate(async ({ webContents }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().endsWith('/start.html'))
  if (!wc) return null
  return Promise.race([wc.executeJavaScript('document.body.innerText') as Promise<string>, new Promise<null>((r) => wc.once('destroyed', () => r(null)))])
})
const press = (a: ElectronApplication, id: string): Promise<void> => a.evaluate(({ webContents }, button) => {
  void webContents.getAllWebContents().find((w) => w.getURL().endsWith('/start.html'))!.executeJavaScript(`document.getElementById('${button}').click()`)
}, id)
async function consoleOf(a: ElectronApplication): Promise<Page> {
  const ofServer = (): Page | undefined => a.windows().find((w) => w.url() === `http://localhost:${port}/`)
  await expect.poll(() => !!ofServer(), { timeout: 30_000 }).toBe(true)
  const page = ofServer()!
  await expect(page.locator('body')).toContainText(`code ran at http://localhost:${port}`, { timeout: 30_000 })
  await expect.poll(() => screen(a)).toBeNull()
  return page
}
async function runsAlready(how: object = {}): Promise<number> {
  const child = spawn(process.execPath, [path.join(FIXTURES, 'standin-server.cjs'), 'web', '--port', String(port)], { env: { ...process.env, STANDIN: JSON.stringify(how) }, stdio: 'ignore' })
  others.push(child)
  await expect.poll(() => fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false)).toBe(true)
  return child.pid!
}

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-installed-'))
  port = await reservePort()
  world()
})
test.afterEach(async ({}, info) => {
  if (info.status !== info.expectedStatus) await info.attach('desktop.log', { body: logged() })
  await app?.close().catch(() => {})
  app = null
  for (const c of others.splice(0)) if (c.exitCode === null && c.signalCode === null) { c.kill('SIGKILL'); await new Promise((r) => c.once('exit', r)) }
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a new Mac: Walnut is installed with no click, a failure can be tried again, and the server goes with the app', async () => {
  world({ gate: file('gate'), installFails: true })
  const a = await launch({}, ['-r', path.join(FIXTURES, 'electron-blank-window.cjs')])
  await expect.poll(() => screen(a), { timeout: 30_000 }).toContain('Downloading Walnut... 42%')
  expect(await screen(a)).toContain('Welcome to Walnut')
  await expect.poll(() => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true)

  fs.writeFileSync(file('gate'), '')
  await expect.poll(() => screen(a)).toContain('Failed to Start')
  expect(await screen(a)).toContain('no space left on device')
  expect(fs.existsSync(file('data/config.json'))).toBe(false)

  world()
  await press(a, 'retry')
  await consoleOf(a)
  expect(JSON.parse(fs.readFileSync(file('data/config.json'), 'utf8'))).toEqual({ walnutHome: file('.open-walnut'), walnutSourceDir: file('runtime'), runtimeDir: file('runtime') })
  const pid = serverPid()
  expect(alive(pid)).toBe(true)
  await a.close()
  await expect.poll(() => alive(pid)).toBe(false)

  await test.step('the next launch installs nothing, and has a server of its own', async () => {
    fs.rmSync(file('asked'))
    await consoleOf(await launch())
    expect(asked()).not.toContain('install')
    expect(serverPid()).not.toBe(pid)
    expect(alive(serverPid())).toBe(true)
  })
})

test('a server that runs already is shown, and still runs when the app is gone', async () => {
  const pid = await runsAlready()
  fs.mkdirSync(file('runtime'))
  fs.writeFileSync(file('runtime/walnut'), '')
  const a = await launch()
  expect(await (await consoleOf(a)).locator('body').innerText()).toContain(`pid ${pid}`)
  await a.close()
  await new Promise((r) => setTimeout(r, 500))
  expect(alive(pid)).toBe(true)
  expect(asked()).not.toContain('launch')
})

test('our server dies: a new one takes its place under the page, with the words typed there', async () => {
  const a = await launch()
  const page = await consoleOf(a)
  await page.locator('textarea').fill('not sent yet')
  const first = serverPid()
  // The one this app started, which the page itself names.
  expect(await page.locator('body').innerText()).toContain(`pid ${first}`)
  await fetch(`http://localhost:${port}/die`)
  await expect.poll(() => screen(a)).toMatch(/Server stopped\. Restarting in 1 second|Starting server/)
  await expect.poll(() => screen(a), { timeout: 20_000 }).toBeNull()
  expect(serverPid()).not.toBe(first)
  await expect(page.locator('textarea')).toHaveValue('not sent yet')
})

test('a server too slow for the page: the console opens from the page it gave before', async () => {
  await runsAlready({ silentToPages: file('silent') })
  const first = await launch()
  await consoleOf(first)
  await expect.poll(() => fs.existsSync(file('data/console-start.json'))).toBe(true)
  await first.close()

  fs.writeFileSync(file('silent'), '')
  const a = await launch()
  // Asked of the app: Playwright loses sight of a page whose first request was given up.
  const run = (js: string): Promise<unknown> => a.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code), js)
  await expect.poll(() => run('document.body.innerText'), { timeout: 15_000 }).toContain(`code ran at http://localhost:${port}`)
  expect(await run('location.href')).toBe(`http://localhost:${port}/`)
  expect(logged()).toContain('console_start_from_cache')
  // The page asks its server as always from then on.
  expect(await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.debugger.isAttached())).toBe(false)
  fs.rmSync(file('silent'))
  expect(await run("fetch('/api/config').then((r) => r.status)")).toBe(200)
})

test('the app update: the page has its state, unsent words hold the restart, and a restart stops our server first', async () => {
  const a = await launch()
  const page = await consoleOf(a)
  const ask = (body: object): Promise<unknown> => page.evaluate((b) => (window as unknown as { webkit: { messageHandlers: { walnutUpdate: { postMessage(m: object): Promise<unknown> } } } })
    .webkit.messageHandlers.walnutUpdate.postMessage(b).catch((e: Error) => ({ refused: e.message })), body)
  expect(await page.evaluate(() => Object.keys((window as unknown as { webkit: { messageHandlers: object } }).webkit.messageHandlers))).not.toContain('walnutPreview')
  expect(await ask({ op: 'getState' })).toEqual({ state: UPDATE })

  await page.evaluate(() => { const w = window as unknown as { heard: unknown[]; unsaved: boolean; __walnutDesktop: object }
    w.heard = []
    w.unsaved = true
    addEventListener('walnut:app-update', (e) => w.heard.push((e as CustomEvent<{ status: string }>).detail.status))
    w.__walnutDesktop = { hasUnsavedWork: () => w.unsaved, listUnsavedWork: () => [{ what: 'Unsent text', where: 'A made-up session' }] }
  })
  await clickMenu(a, 'Walnut', 'Download Walnut 1.1.0\u2026')
  await expect.poll(() => page.evaluate(() => (window as unknown as { heard: string[] }).heard)).toContain('downloaded')
  expect(await a.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0].submenu!.items.map((i) => i.label))).toContain('Restart to Update to 1.1.0\u2026')

  expect(await ask({ op: 'unsavedWindows' })).toEqual({ windows: [{ id: expect.any(String), title: expect.stringContaining('Walnut'), isSource: true, items: [{ what: 'Unsent text', where: 'A made-up session' }] }] })
  expect(await ask({ op: 'install' })).toEqual({ refused: 'Save edits and send or clear unsent messages in every Walnut window before restarting.' })
  expect(asked()).not.toContain('update install')
  expect(await ask({ op: 'no-such' })).toEqual({ refused: 'unknown op no-such' })

  const pid = serverPid()
  const gone = new Promise((r) => a.process().once('exit', r))
  // The page listed the words and the person chose to restart anyway: no more questions.
  await ask({ op: 'install', force: true }).catch(() => {})
  await gone
  app = null
  expect(alive(pid)).toBe(false)
  expect(asked()).toEqual(expect.arrayContaining(['update install', 'planned-restart']))
})

/** What the app is asked by a person who presses its Dock icon. */
const dockIcon = (a: ElectronApplication): Promise<void> => a.evaluate(({ app: electron }) => { electron.emit('activate') })

test('"Restart to Update" in the menu asks in the pop-out when that is the only window open', async () => {
  world({ update: { ...UPDATE, status: 'downloaded', downloadedVersion: '1.1.0', downloadPercent: 100 } })
  const a = await launch()
  await consoleOf(a)
  await a.evaluate(({ BrowserWindow, dialog }, url) => {
    const asked: string[] = []
    Object.assign(globalThis, { asked })
    dialog.showMessageBox = (async (w: Electron.BrowserWindow, o: { message: string }) => { asked.push(`${o.message} ${w.webContents.getURL()}`); return { response: 1, checkboxChecked: false } }) as never
    void BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(`window.open(${JSON.stringify(url)})`)
  }, `http://localhost:${port}/tasks/one`)
  const urls = (): Promise<string[]> => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()))
  await expect.poll(urls).toHaveLength(2)
  await expect.poll(async () => (await urls()).some((u) => u.endsWith('/tasks/one'))).toBe(true)
  await a.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith('/tasks/one'))!.close() })
  await expect.poll(urls).toHaveLength(1)
  await clickMenu(a, 'Walnut', 'Restart to Update to 1.1.0\u2026')
  await expect.poll(() => a.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual([`Install Walnut 1.1.0 and restart? http://localhost:${port}/tasks/one`])

  await test.step('and the main window opened again shows the server that runs, with no word about waiting', async () => {
    await dockIcon(a)
    await expect.poll(async () => (await urls()).includes(`http://localhost:${port}/`)).toBe(true)
    expect(await screen(a)).toBeNull()
  })
})

test.describe('back to the previous Mac app from the menu', () => {
  const GO_BACK = 'Go Back to the Previous Mac App\u2026'
  const PREVIOUS = { edition: 'swift', available: true, version: '1.1.0' }
  /** Answers each question by its first words; what was asked, in order. */
  const answers = (a: ElectronApplication, first: string[]): Promise<void> => a.evaluate(({ dialog }, yes) => {
    const questions: string[] = []
    const reasons: string[] = []
    Object.assign(globalThis, { questions, reasons })
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const { message, detail } = args.at(-1) as { message: string; detail: string }
      questions.push(message)
      reasons.push(detail.split('\n')[0])
      return { response: yes.some((y) => message.startsWith(y)) ? 0 : 1, checkboxChecked: false }
    }) as never
  }, first)
  const questions = (a: ElectronApplication): Promise<string[]> => a.evaluate(() => (globalThis as unknown as { questions: string[] }).questions)

  test('works while the page is a dead one, and stops our server first', async () => {
    world({ update: { ...UPDATE, status: 'up-to-date', availableVersion: null }, found: PREVIOUS })
    const a = await launch()
    const page = await consoleOf(a)
    const pid = serverPid()
    void page.evaluate(() => { for (;;) { /* never answers again */ } }).catch(() => {})
    await answers(a, ['Go back to the previous', 'Go back and discard'])
    const gone = new Promise((r) => a.process().once('exit', r))
    await clickMenu(a, 'Walnut', GO_BACK)
    await gone
    app = null
    expect(asked().filter((q) => /update (check|downloadEdition|changeEdition|install)/.test(q))).toEqual(['update check', 'update downloadEdition', 'update changeEdition'])
    expect(alive(pid)).toBe(false)
  })

  test('says why when it cannot, and shows where to download it', async () => {
    world({ update: { ...UPDATE, otherEdition: PREVIOUS }, editionFails: 'The download stopped: offline' })
    const a = await launch()
    await consoleOf(a)
    await answers(a, ['Go back to the previous', 'Could not go back'])
    await clickMenu(a, 'Walnut', GO_BACK)
    await expect.poll(() => questions(a)).toEqual(['Go back to the previous Mac app?', 'Could not go back to the previous Mac app'])
    await expect.poll(() => a.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(['https://github.com/EvanZhang008/open-walnut/releases/latest'])
    expect(await a.evaluate(() => (globalThis as unknown as { reasons: string[] }).reasons[1])).toBe('The download stopped: offline')
    expect(asked()).not.toContain('update changeEdition')
    // Said no at the question: nothing is downloaded.
    await answers(a, [])
    fs.writeFileSync(file('asked'), '')
    await clickMenu(a, 'Walnut', GO_BACK)
    await expect.poll(() => questions(a)).toEqual(['Go back to the previous Mac app?'])
    expect(asked().filter((q) => q.includes('Edition'))).toEqual([])
  })
})

test('a server that could not start: the main window opened again says so, with its Retry', async () => {
  world({ server: { exit: 2, say: 'cannot read the data folder' } })
  const a = await launch({}, ['-r', path.join(FIXTURES, 'electron-blank-window.cjs')])
  await expect.poll(() => screen(a), { timeout: 30_000 }).toContain('Failed to Start')
  // Another window keeps the app open, as a pop-out does.
  await a.evaluate(({ BrowserWindow }) => {
    const main = BrowserWindow.getAllWindows()[0]
    new BrowserWindow({ show: false })
    main.destroy()
  })
  await dockIcon(a)
  await expect.poll(() => screen(a)).toContain('cannot read the data folder')
  world()
  await press(a, 'retry')
  await consoleOf(a)
})

test.describe('the start of a version that an update put in place', () => {
  const FAULTS = path.join(FIXTURES, 'electron-start-faults.cjs')
  const HOLD = ['-r', path.join(FIXTURES, 'electron-blank-window.cjs'), '-r', FAULTS]

  for (const fault of ['throws', 'rejects']) {
    test(`that ${fault} ends at once and says nothing, so that the version before it comes back`, async () => {
      const run = async (): Promise<number | null> => {
        const child = spawn(electronBinary()!, ['--no-sandbox', '--ozone-platform=headless', '-r', FAULTS, path.join(import.meta.dirname, '../../../desktop/electron')], {
          stdio: 'ignore', env: {
            ...process.env, HOME: dir, WALNUT_DESKTOP_PORTS: String(port), WALNUT_DESKTOP_USER_DATA: file('data'), WALNUT_DESKTOP_E2E_BACKGROUND: '1', WALNUT_DESKTOP_REPLACES: '1',
            WALNUT_DESKTOP_CORE: path.join(FIXTURES, 'standin-app-core.cjs'), WALNUT_DESKTOP_CORE_NODE: process.execPath, CORE_WORLD: file('world.json'), START_FAULT: fault,
          },
        })
        others.push(child)
        const timer = setTimeout(() => child.kill('SIGKILL'), 20_000)
        const code = await new Promise<number | null>((r) => child.once('exit', r))
        clearTimeout(timer)
        return code
      }
      expect(await run()).toBe(1)
      expect(logged()).toContain(fault === 'throws' ? 'made to fail at load' : 'made to fail once ready')
      expect(asked()).not.toContain('started')
    })
  }

  test('its server is looked for while the old drafts move in, and it has started only once a window shows', async () => {
    fs.mkdirSync(file('data/moved-in'), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'old-app-store/export.jsonl'), file('data/moved-in/export.jsonl'))
    const a = await launch({ START_GATE: file('gate') }, HOLD)
    // Its server is up and answers, and there is no window yet.
    await expect.poll(() => fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false), { timeout: 20_000 }).toBe(true)
    const shows = (): Promise<number> => a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length)
    expect(await shows()).toBe(0)
    expect(asked()).not.toContain('started')
    fs.writeFileSync(file('gate'), '')
    await consoleOf(a)
    expect(await shows()).toBe(1)
    expect(asked().filter((q) => q === 'started')).toHaveLength(1)
    expect(asked().filter((q) => q === 'launch')).toHaveLength(1)
    expect(logged().match(/"event":"console_opened"/g)).toHaveLength(1)
  })

  test('the person quits while the drafts move: the update has worked, and the server ends too', async () => {
    fs.mkdirSync(file('data/moved-in'), { recursive: true })
    fs.copyFileSync(path.join(FIXTURES, 'old-app-store/export.jsonl'), file('data/moved-in/export.jsonl'))
    const a = await launch({ START_GATE: file('gate') }, HOLD)
    await expect.poll(() => fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false), { timeout: 20_000 }).toBe(true)
    const pid = serverPid()
    const gone = new Promise((r) => a.process().once('exit', r))
    await a.evaluate(({ app: electron }) => { setTimeout(() => electron.quit(), 0) })
    await gone
    app = null
    expect(asked()).toContain('started')
    await expect.poll(() => alive(pid)).toBe(false)
  })
})

test('Reset Setup asks, then offers the two ways; the walnut command says what it did', async () => {
  const a = await launch()
  await consoleOf(a)
  const answerNext = (response: number): Promise<void> => a.evaluate(({ dialog }, r) => {
    const said: string[] = []
    Object.assign(globalThis, { said })
    dialog.showMessageBox = (async (_w: unknown, o: { message: string; detail?: string }) => { said.push(`${o.message} ${o.detail ?? ''}`); return { response: r, checkboxChecked: false } }) as never
  }, response)
  const said = (): Promise<string[]> => a.evaluate(() => (globalThis as unknown as { said: string[] }).said)
  await answerNext(0)
  await clickMenu(a, 'Walnut', "Install 'walnut' Command")
  await expect.poll(said).toEqual([expect.stringContaining('Installed the walnut command')])
  await clickMenu(a, 'Walnut', 'Reset Setup\u2026')
  await expect.poll(async () => (await said()).length).toBe(2)
  expect(fs.existsSync(file('data/config.json'))).toBe(true)

  const pid = serverPid()
  await answerNext(1)
  await clickMenu(a, 'Walnut', 'Reset Setup\u2026')
  await expect.poll(() => screen(a)).toContain('Use Existing Installation')
  expect(fs.existsSync(file('data/config.json'))).toBe(false)
  await expect.poll(() => alive(pid)).toBe(false)
  await press(a, 'fresh')
  await consoleOf(a)
})

test('the version beside the installed app has none of this: it waits, and starts and asks nothing', async () => {
  const a = await launch({ WALNUT_DESKTOP_REPLACES: '' })
  const page = await a.firstWindow()
  await expect(page.locator('body')).toContainText('Waiting for Walnut on this Mac')
  expect(await a.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0].submenu!.items.map((i) => i.label))).not.toContain('Reset Setup\u2026')
  expect(fs.existsSync(file('asked'))).toBe(false)
  const pid = await runsAlready()
  await expect(page.locator('body')).toContainText('code ran at', { timeout: 15_000 })
  expect(await page.evaluate(() => Object.keys((window as unknown as { webkit: { messageHandlers: object } }).webkit.messageHandlers))).toContain('walnutPreview')
  await a.close()
  expect(alive(pid)).toBe(true)
  expect(fs.existsSync(file('asked'))).toBe(false)
})
