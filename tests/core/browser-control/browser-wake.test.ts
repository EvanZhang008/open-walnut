/**
 * Walnut opens the person's browser itself when its extension went quiet with agents on
 * (src/core/browser-control/browser-wake.ts). On 2026-11-21 an agent stopped and asked the person
 * to open Chrome; it must not ask for that. Pain pn-69edef74.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  _flushWakeForTesting, _resetWakeForTesting, findProfile, LOCAL_FILE, noteLocalBrowser, noteLocalGone, STORE_ID, unpackedId, wakeAvailable, wakeBrowser, wakeCommand, wakeIfQuiet, WAKE_PATH, type WakeDeps,
} from '../../../src/core/browser-control/browser-wake'
import { noBrowserLine, noBrowserNext, quietError, type GoneBrowser } from '../../../src/core/browser-control/gone-words'
import { WAKE_PATH as KEEPER_WAKE_PATH } from '../../../packages/browser-extension/src/profile-keeper'

const EXT = 'iocnbninfocllkemfgenchemlmiijkmp'
const HOME = '/Users/marina'
const CHROME = `${HOME}/Library/Application Support/Google/Chrome`
const ORIGIN = 'http://localhost:3456'
const T0 = 10_000_000

/** A fake disk: Chrome installed, three profiles, the extension in "Profile 6". */
function disk(over: Partial<WakeDeps> = {}): WakeDeps & { ran: Array<[string, string[]]> } {
  const files: Record<string, string> = {
    [`${CHROME}/Default/Secure Preferences`]: '{"extensions":{"settings":{"aaaabbbbccccddddeeeeffffgggghhhh":{}}}}',
    [`${CHROME}/Profile 2/Preferences`]: `{"pinned":["${EXT}"]}`,
    [`${CHROME}/Profile 6/Secure Preferences`]: `{"extensions":{"settings":{"${EXT}":{"path":"/x"}}}}`,
  }
  const ran: Array<[string, string[]]> = []
  return {
    ran,
    platform: 'darwin',
    home: HOME,
    origin: ORIGIN,
    ownServer: true,
    file: null,
    now: T0,
    exists: async (p) => p === '/Applications/Google Chrome.app',
    readDir: async (p) => (p === CHROME ? ['Default', 'Profile 2', 'Profile 6', 'System Profile', 'Crashpad'] : []),
    readText: async (p) => { if (p in files) return files[p]; throw new Error('ENOENT') },
    run: async (cmd, args) => { ran.push([cmd, args]) },
    enabled: async () => true,
    ...over,
  }
}

/** The extension in Chrome on this Mac polled, `ago` ms before T0. */
const polled = (ago = 5 * 60_000, device = 'extension-38d8b3', id: string | undefined = EXT, browser = 'chrome') =>
  noteLocalBrowser(device, id, browser, { file: null, now: T0 - ago, enabled: async () => true })

const hub = (connected: unknown[], why?: string, waits: number[] = []) => ({
  connected: () => connected, lastGone: () => (why ? { why } : undefined), waitConnected: async (ms: number) => { waits.push(ms) },
})

beforeEach(() => _resetWakeForTesting())

describe('browser wake', () => {
  it('finds the profile the extension is installed in, not one that only names it; with several, the one used last', async () => {
    expect(await findProfile(EXT, disk())).toEqual({ app: 'Google Chrome', profile: 'Profile 6' })
    expect(await findProfile('pppppppppppppppppppppppppppppppp', disk())).toBeUndefined()
    const d = disk()
    const two = { ...d, readText: async (p: string) => p === `${CHROME}/Local State` ? '{"profile":{"last_active_profiles":["Profile 6"]}}'
      : p === `${CHROME}/Default/Preferences` ? `{"extensions":{"settings":{"${EXT}":{}}}}` : d.readText!(p) }
    expect(await findProfile(EXT, two)).toEqual({ app: 'Google Chrome', profile: 'Profile 6' })
  })

  it('opens that profile in a new window in the background, the running browser or a quit one, with Walnut\'s woke page', () => {
    // A web page, never the extension's own: Chrome drops an extension address for a profile it put away.
    expect(wakeCommand('Google Chrome', 'Profile 6', ORIGIN)).toEqual([
      '-g', '-n', '-a', 'Google Chrome', '--args', '--profile-directory=Profile 6', '--new-window', `${ORIGIN}/api/v1/browser/woke`,
    ])
    // The extension finds the tab by the same path (profile-keeper.ts).
    expect(WAKE_PATH).toBe(KEEPER_WAKE_PATH)
  })

  it('a quiet browser on this Mac is opened once a minute at most, and only once while it starts', async () => {
    await polled()
    const d = disk()
    const both = await Promise.all([wakeBrowser(d), wakeBrowser(d)])
    expect(both).toEqual([{ opened: true, app: 'Google Chrome', profile: 'Profile 6' }, { opened: true, app: 'Google Chrome', profile: 'Profile 6' }])
    expect(d.ran).toEqual([['open', wakeCommand('Google Chrome', 'Profile 6', ORIGIN)]])
    // It polled after that wake, then went quiet again.
    await polled(-20_000)
    expect(await wakeBrowser({ ...d, now: T0 + 30_000 })).toMatchObject({ opened: false, why: 'it may only be between polls' })
    expect(await wakeBrowser({ ...d, now: T0 + 45_000 })).toMatchObject({ opened: false, why: 'it may only be between polls' })
    expect((await wakeBrowser({ ...d, now: T0 + 81_000 })).opened).toBe(true)
  })

  it('a wake the browser never answered is not tried again until it polls', async () => {
    await polled()
    const d = disk()
    expect((await wakeBrowser(d)).opened).toBe(true)
    expect(await wakeBrowser({ ...d, now: T0 + 5 * 60_000 })).toMatchObject({ opened: false, why: 'opened before and it did not connect' })
    expect(wakeAvailable(T0 + 5 * 60_000, 'darwin')).toBe(false)
  })

  it('Chrome\'s id for a folder install is its path\'s hash, the store install has its own', () => {
    expect(unpackedId('/Users/marina/Library/Application Support/Walnut/Browser Extension/chrome')).toMatch(/^[a-p]{32}$/)
    expect(STORE_ID).toBe('ngkloakmnoagffcjhgkjkkmdnomkphgn')
  })

  it('an older extension that does not say its id: the store install found on this Mac is opened', async () => {
    await polled(5 * 60_000, 'extension-old', undefined)
    const d = disk({ readText: async (p) => { if (p === `${CHROME}/Default/Preferences`) return `{"extensions":{"settings":{"${STORE_ID}":{}}}}`; throw new Error('ENOENT') } })
    expect(await wakeBrowser(d)).toEqual({ opened: true, app: 'Google Chrome', profile: 'Default' })
    expect(d.ran[0][1]).toContain('--profile-directory=Default')
  })

  it('never off a Mac, with the experiment off, from a copy of Walnut, for Firefox, or with no profile here that has it', async () => {
    expect(await wakeBrowser(disk())).toMatchObject({ opened: false, why: /no Chrome-family browser/ })
    await polled(5 * 60_000, 'extension-fx', 'extension@openwalnut.dev', 'firefox')
    expect(await wakeBrowser(disk())).toMatchObject({ opened: false, why: /no Chrome-family browser/ })
    await polled()
    expect(await wakeBrowser(disk({ platform: 'linux' }))).toMatchObject({ opened: false, why: 'not a Mac' })
    expect(await wakeBrowser(disk({ ownServer: false }))).toMatchObject({ opened: false, why: /own Walnut/ })
    expect(await wakeBrowser(disk({ enabled: async () => false }))).toMatchObject({ opened: false, why: 'the experiment is off' })
    expect(await wakeBrowser(disk({ exists: async () => false }))).toMatchObject({ opened: false, why: /no browser profile/ })
  })

  it('agents turned off or the extension disconnected stay the person\'s, after half an hour and after a restart too', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-')), 'local-browsers.json')
    await noteLocalBrowser('extension-38d8b3', EXT, 'chrome', { file, now: T0 - 60 * 60_000, enabled: async () => true })
    await noteLocalGone('extension-38d8b3', 'off', { file, now: T0 - 59 * 60_000 })
    await _flushWakeForTesting()
    // Walnut restarted: the hub forgot why it left; the file did not.
    _resetWakeForTesting()
    const d = disk({ file })
    expect(await wakeIfQuiet(hub([]), 60_000, d)).toMatchObject({ opened: false, why: 'the person turned agents off' })
    expect(d.ran).toEqual([])
    // It polled again with agents on, then was quit: opened.
    await noteLocalBrowser('extension-38d8b3', EXT, 'chrome', { file, now: T0 - 10 * 60_000, enabled: async () => true })
    await _flushWakeForTesting()
    _resetWakeForTesting()
    expect((await wakeIfQuiet(hub([]), 60_000, d))?.opened).toBe(true)
    await noteLocalGone('extension-38d8b3', 'disconnected', { file, now: T0 + 1000 })
    expect(await wakeBrowser({ ...d, now: T0 + 5 * 60_000 })).toMatchObject({ opened: false, why: 'the person disconnected it' })
    expect(LOCAL_FILE).toMatch(/tmp\/browser-control\/local-browsers\.json$/)
    // A torn or foreign file opens nothing, and the next change writes a whole one.
    await _flushWakeForTesting()
    fs.writeFileSync(file, '{"extension-38d8b3":{"last":"on","at":')
    _resetWakeForTesting()
    expect(await wakeBrowser(d)).toMatchObject({ opened: false, why: /no Chrome-family browser/ })
    await noteLocalBrowser('extension-38d8b3', EXT, 'chrome', { file, now: T0 - 10 * 60_000, enabled: async () => true })
    await _flushWakeForTesting()
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))['extension-38d8b3']).toMatchObject({ last: 'on', browser: 'chrome' })
  })

  it('agents off with a tab still handed to an agent (the extension polls for that tab only) is agents off', async () => {
    await noteLocalBrowser('extension-38d8b3', EXT, 'chrome', { file: null, now: T0 - 5 * 60_000, caps: ['handed-tabs-only'] })
    expect(await wakeBrowser(disk())).toMatchObject({ opened: false, why: 'the person turned agents off' })
  })

  it('in the minute after Walnut started, a browser may only be between polls', async () => {
    _resetWakeForTesting({ bootAt: T0 - 10_000 })
    await polled()
    expect(await wakeBrowser(disk())).toMatchObject({ opened: false, why: 'it may only be between polls' })
    expect((await wakeBrowser(disk({ now: T0 + 50_000 }))).opened).toBe(true)
  })

  it('once a minute at most, even when the last try found nothing to open; a step waits only for a browser that was opened', async () => {
    await polled()
    expect(await wakeBrowser(disk({ exists: async () => false }))).toMatchObject({ opened: false, why: /no browser profile/ })
    const waits: number[] = []
    expect(await wakeIfQuiet(hub([], 'quiet', waits), 60_000, disk({ now: T0 + 30_000 }))).toMatchObject({ opened: false, why: 'opened a moment ago' })
    expect(waits).toEqual([])
    // A browser in ~/Applications is found too.
    expect((await wakeBrowser(disk({ now: T0 + 61_000, exists: async (p) => p === `${HOME}/Applications/Google Chrome.app` }))).opened).toBe(true)
  })

  it('the browser the step wants is opened even while another is connected; one elsewhere never is', async () => {
    await polled()
    const d = disk()
    expect(await wakeIfQuiet(hub([{ device: 'extension-38d8b3' }]), 60_000, { ...d, want: 'extension-38d8b3' })).toBeUndefined()
    expect(await wakeIfQuiet(hub([{ device: 'extension-phone' }]), 60_000, { ...d, want: 'extension-elsewhere' })).toMatchObject({ opened: false, why: 'that browser is not on this machine' })
    expect(await wakeIfQuiet(hub([{ device: 'extension-phone' }]), 60_000, { ...d, want: 'extension-38d8b3' })).toMatchObject({ opened: true })
  })

  it('with several profiles, the one Chrome used last', async () => {
    const d = disk()
    const read = async (p: string) => p === `${CHROME}/Local State` ? '{"profile":{"last_used":"Profile 6","last_active_profiles":["Default","Profile 6"]}}'
      : p === `${CHROME}/Default/Preferences` ? `{"extensions":{"settings":{"${EXT}":{}}}}` : d.readText!(p)
    expect(await findProfile(EXT, { ...d, readText: read })).toEqual({ app: 'Google Chrome', profile: 'Profile 6' })
  })

  it('on the real clock, a slow open comes out of the step\'s own budget and the step keeps its reserve', async () => {
    await noteLocalBrowser('extension-38d8b3', EXT, 'chrome', { file: null, now: Date.now() - 5 * 60_000 })
    const waits: number[] = []
    const d = disk({ run: async () => { await new Promise((r) => setTimeout(r, 300)) } })
    delete d.now
    expect(await wakeIfQuiet(hub([], 'quiet', waits), 30_000, d)).toMatchObject({ opened: true })
    // 30 s budget, 0.3 s spent opening, 20 s kept for the step: under 10 s of waiting.
    expect(waits).toHaveLength(1)
    expect(waits[0]).toBeLessThanOrEqual(9_750)
    expect(waits[0]).toBeGreaterThan(9_000)
  })

  it('an open that fails says why, and the step goes on to its own refusal', async () => {
    await polled()
    expect(await wakeBrowser(disk({ run: async () => { throw new Error('LSOpenURLsWithRole() failed') } }))).toMatchObject({ opened: false, why: /open failed: LSOpen/ })
  })

  it('before a step: never one the person turned off or disconnected, never while one is connected; it waits for the browser, and a step during a wake waits too', async () => {
    await polled()
    const d = disk()
    expect(await wakeIfQuiet(hub([], 'off'), 60_000, d)).toBeUndefined()
    expect(await wakeIfQuiet(hub([], 'disconnected'), 60_000, d)).toBeUndefined()
    expect(await wakeIfQuiet(hub([{ device: 'x' }], 'quiet'), 60_000, d)).toBeUndefined()
    expect(d.ran).toEqual([])
    const waits: number[] = []
    expect(await wakeIfQuiet(hub([], 'quiet', waits), 60_000, d)).toMatchObject({ opened: true })
    // A second step 5 s later waits the rest of that wake.
    expect(await wakeIfQuiet(hub([], 'quiet', waits), 60_000, { ...d, now: T0 + 5000 })).toMatchObject({ opened: false })
    expect(waits).toEqual([25_000, 20_000])
    // It went a moment ago: the step gives it the rest of a minute, then opens it.
    _resetWakeForTesting()
    await polled(50_000)
    const w2: number[] = []
    expect(await wakeIfQuiet(hub([], 'quiet', w2), 60_000, d)).toMatchObject({ opened: true })
    expect(w2).toEqual([10_000, 25_000])
  })

  // Walnut opens only Chrome-family browsers (candidate): the words said it opens Safari.
  it.each(['Safari', 'Firefox'])('with %s gone quiet, the words name the browser Walnut opens, never that one', (name) => {
    const words = (label: string) => { const g: GoneBrowser = { label, at: '2026-01-01T00:00:00Z', why: 'quiet' }; return [quietError(true, g), noBrowserLine(g, true), noBrowserNext(g, true)] }
    for (const w of words(`Walnut extension (${name} on Mac)`)) expect(w).toMatch(/Walnut itself opens the Chrome-family browser that had agents on/)
    for (const w of words('Walnut extension (Chrome on Mac)')) expect(w).toMatch(/Walnut opens (it|the browser) by itself/)
  })

  // Safari 27.3, 2026-12-22, a Mac at load 239: open all the time, its extension got no CPU to reach
  // Walnut, and the words told the agent to tell the user it was closed.
  it.each([[true], [false]])('a Safari that went quiet a moment ago may be open on a very busy Mac: try again first, and only then; never for another browser or one gone for long (wakes %s)', (wakes) => {
    const words = (label: string, minutes: number) => {
      const at = new Date(Date.now() - minutes * 60_000).toISOString()
      return [quietError(wakes, { label, at }), noBrowserLine({ label, at, why: 'quiet' }, wakes), ...(wakes ? [] : [noBrowserNext({ label, at, why: 'quiet' }, wakes)])]
    }
    const safari = 'Walnut extension (Safari on Mac)'
    for (const w of words(safari, 3)) expect(w).toMatch(/Safari may still be open.*Try the step again for up to five minutes before you tell the user/)
    if (!wakes) expect(words(safari, 3)[2]).toMatch(/^Safari may still be open/)
    for (const w of [...words(safari, 11), ...words('Walnut extension (Chrome on Mac)', 3), quietError(wakes)]) expect(w).not.toMatch(/may still be open/)
  })

  // The class (pain pn-69edef74): words an agent reads that make it stop and ask the person to
  // open the browser when Walnut opens it, and a way to a browser that skips the wake. A new one fails here.
  it('no word an agent reads tells it to leave opening the browser to the person, and every agent step picks a browser only after the wake', () => {
    const bad = /never open (it|the browser|their browser)|(wait|waits) until (they|the person|the user) open|ask (the user|the person|them) to open|open (chrome|their browser|the browser) with/i
    // The words with the wake on, for every reason a browser is gone.
    const whys: Array<GoneBrowser | undefined> = [undefined, { label: 'Chrome', why: 'quiet' }, { label: 'Chrome', why: 'off' }, { label: 'Chrome', why: 'disconnected' }, { label: 'Safari', at: new Date().toISOString(), why: 'quiet' }]
    const said = [quietError(true), quietError(true, { label: 'Safari', at: Date.now() }), ...whys.flatMap((g) => [noBrowserLine(g, true), noBrowserNext(g, true)])]
    expect(said.filter((w) => bad.test(w))).toEqual([])
    // Without the wake (another platform, the experiment off), the person opens it: today's words.
    expect(quietError(false)).toMatch(/never open it yourself/)
    // Every other file an agent's words come from has none: those that leave it to the person live in gone-words.ts only.
    const root = path.resolve(__dirname, '../../..')
    const files = [
      ...fs.readdirSync(path.join(root, 'src/core/browser-control')).filter((f) => f.endsWith('.ts') && f !== 'gone-words.ts').map((f) => `src/core/browser-control/${f}`),
      ...fs.readdirSync(path.join(root, 'src/web/routes')).filter((f) => /^browser.*\.ts$/.test(f)).map((f) => `src/web/routes/${f}`),
      'src/ops/browser.ts',
      'src/data/skills/walnut-browser/SKILL.md',
    ]
    expect(files.filter((f) => bad.test(fs.readFileSync(path.join(root, f), 'utf8')))).toEqual([])
    // Every route that picks a browser for a step (pickController, or the connected list) tries the wake first.
    const unwoken: string[] = []
    for (const f of fs.readdirSync(path.join(root, 'src/web/routes')).filter((x) => x.endsWith('.ts'))) {
      const text = fs.readFileSync(path.join(root, 'src/web/routes', f), 'utf8')
      for (const m of text.matchAll(/pickController\(|const browsers = h\.connected\(\)/g)) {
        const before = text.slice(Math.max(0, m.index! - 1500), m.index!).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
        if (!/await \(await import\('\.\.\/\.\.\/core\/browser-control\/browser-wake\.js'\)\)\.wakeIfQuiet\(/.test(before)) unwoken.push(`${f}:${text.slice(0, m.index).split('\n').length}`)
      }
    }
    expect(unwoken).toEqual([])
  })
})
