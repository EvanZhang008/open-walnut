/**
 * Which Walnut the Mac app on Chromium runs (desktop/electron/src/server/setup.ts, store.ts): the
 * first launch on a new Mac, a kept setup, a folder the person picks, Reset Setup. The installer and
 * every look at the Mac are stood in for by `core`; nothing is installed or started here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Core, Installed, Runtime, Setup } from '../../desktop/electron/src/server/core'
import { WalnutSetup } from '../../desktop/electron/src/server/setup'
import { SetupStore } from '../../desktop/electron/src/server/store'

vi.mock('electron', () => ({ app: { isPackaged: false, on: () => {}, getPath: () => '/nonexistent' } }))

const RUNTIME: Runtime = { dir: '/rt', link: '/nonexistent/walnut', installed: false, version: null, carried: '1.2.0', upgrade: true, keepsFound: false, serving: 'none' }
const DONE: Installed = { ok: true, output: 'fine', installed: true, version: '1.2.0' }
let dir = ''
let home = ''

function make(over: Partial<Core>, picks: { folder?: string; here?: boolean } = {}) {
  const seen: string[] = []
  const starts: Setup[] = []
  const store = new SetupStore(path.join(dir, 'support'))
  const core: Partial<Core> = { runtime: async () => RUNTIME, stopInstall: () => { seen.push('stop-install') }, saved: async () => 'runs', ...over }
  const setup = new WalnutSetup({
    store, ports: [1, 2], userHome: dir, core: core as Core,
    log: (event, fields) => { seen.push(event === 'runtime_install_started' ? `${event} ${String(fields?.from)}` : event) },
    keeper: { start: (s) => { starts.push(s) }, retry: () => { seen.push('retry') }, stop: () => { seen.push('stop'); return null } },
    screens: {
      choose: () => { seen.push('choose') }, waiting: (words) => { seen.push(words) },
      installing: (_words, _detail, existing) => { seen.push(`installing${existing ? ' or existing' : ''}`) },
      failed: (words, details) => { seen.push(`failed: ${words}${details ? ` [${details}]` : ''}`) },
      pickFolder: async () => picks.folder ?? null, setUpHere: async () => picks.here ?? false,
    },
  })
  return { setup, seen, store, starts }
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-setup-'))
  home = path.join(dir, 'home')
  fs.mkdirSync(home)
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('which Walnut runs', () => {
  it('on a new Mac: the carried release is installed with no click, kept, and started', async () => {
    const { setup, seen, store, starts } = make({ install: async (what, at) => { seen.push(`install ${what} ${at}`); return DONE } })
    setup.begin()
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    expect(seen).toEqual(expect.arrayContaining(['installing or existing', 'runtime_install_started carried 1.2.0', 'install setup /rt']))
    expect(starts[0]).toEqual({ walnutHome: path.join(dir, '.open-walnut'), walnutSourceDir: '/rt', runtimeDir: '/rt' })
    expect(store.setup()).toEqual(starts[0])
    expect(fs.readFileSync(store.installLog, 'utf8')).toContain('fine')
  })

  it('a Walnut that install.sh already put there is used as it is', async () => {
    const { setup, seen, starts } = make({ runtime: async () => ({ ...RUNTIME, installed: true, version: '1.2.0', keepsFound: true, upgrade: false }) })
    setup.begin()
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    expect(seen).toContain('runtime_found')
  })

  it('an install that fails says so with its output, and Retry runs it again', async () => {
    let tries = 0
    const { setup, seen, starts } = make({ install: async () => (++tries === 1 ? { ok: false, output: 'no space left', installed: false, version: null } : DONE) })
    setup.begin()
    await vi.waitFor(() => expect(seen.at(-1)).toMatch(/could not set itself up from this copy of the app.*no space left/s))
    expect(starts).toEqual([])
    setup.retry()
    await vi.waitFor(() => expect(starts).toHaveLength(1))
  })

  it('with nothing carried it downloads, and a failure names the connection', async () => {
    const { setup, seen } = make({ runtime: async () => ({ ...RUNTIME, carried: null }), install: async () => ({ ok: false, output: '', installed: false, version: null }) })
    setup.begin()
    await vi.waitFor(() => expect(seen.at(-1)).toBe('failed: Walnut could not be downloaded. Check the internet connection and try again.'))
    expect(seen).toContain('runtime_install_started download')
  })

  it('a newer carried Walnut goes in before a kept setup starts, and one that fails stops nothing', async () => {
    const kept: Setup = { walnutHome: home, walnutSourceDir: '/rt', runtimeDir: '/rt' }
    const { setup, seen, store, starts } = make({
      runtime: async () => ({ ...RUNTIME, installed: true, version: '1.0.0' }),
      install: async (what) => { seen.push(`install ${what}`); return { ok: false, output: 'broken', installed: true, version: '1.0.0' } },
    })
    store.save(kept)
    setup.begin()
    await vi.waitFor(() => expect(starts).toEqual([kept]))
    expect(seen).toContain('install upgrade')
  })

  it('a checkout runs as it is; leaving an install for it stops the install and ignores its answer', async () => {
    let finish = (_v: Installed): void => {}
    const { setup, seen, starts } = make({ folder: async () => 'checkout', install: () => new Promise((r) => { finish = r }) }, { folder: '/src/walnut' })
    setup.begin()
    await vi.waitFor(() => expect(seen).toContain('installing or existing'))
    await setup.useExisting()
    expect(seen).toContain('stop-install')
    finish(DONE)
    // The install's answer goes through promises only: all of them have run by the next turn of the loop.
    await new Promise((r) => setImmediate(r))
    expect(starts).toEqual([{ walnutHome: path.join(dir, '.open-walnut'), walnutSourceDir: '/src/walnut' }])
  })

  it('an install on the screen goes on when the panel is closed, or an empty folder is refused', async () => {
    for (const picks of [{}, { folder: '/data/w', here: false }]) {
      const { setup, seen } = make({ folder: async () => 'empty' }, picks)
      await setup.useExisting()
      expect(seen).toEqual([])
    }
  })

  it('the checkout an older app built is moved off with its data, and forgotten once it is gone', async () => {
    const { setup, store, starts } = make({
      saved: async () => 'old-app', adopt: async () => ({ moves: true, source: path.join(home, 'source'), removeLater: true, stopped: [77] }),
      install: async () => DONE, removeCheckout: async () => true,
    })
    store.save({ walnutHome: home, walnutSourceDir: path.join(home, 'source') })
    store.keepPid(77)
    setup.begin()
    await vi.waitFor(() => expect(starts).toHaveLength(1))
    expect(store.pid()).toBeNull()
    expect(starts[0]).toEqual({ walnutHome: home, walnutSourceDir: '/rt', runtimeDir: '/rt', appBuiltCheckout: path.join(home, 'source') })
    await setup.removeOldCheckout(starts[0])
    expect(store.setup()).toEqual({ walnutHome: home, walnutSourceDir: '/rt', runtimeDir: '/rt' })
  })

  it('a checkout the person keeps in the same place runs as it is', async () => {
    const { setup, store, starts } = make({ saved: async () => 'old-app', adopt: async () => ({ moves: false, source: path.join(home, 'source'), removeLater: false, stopped: [] }) })
    store.save({ walnutHome: home, walnutSourceDir: path.join(home, 'source') })
    setup.begin()
    await vi.waitFor(() => expect(starts).toEqual([{ walnutHome: home, walnutSourceDir: path.join(home, 'source') }]))
  })

  it('Reset Setup forgets the choice, stops our server and offers the two ways', () => {
    const { setup, seen, store } = make({})
    store.save({ walnutHome: home, walnutSourceDir: '/rt', runtimeDir: '/rt' })
    setup.reset()
    expect(seen).toEqual(['stop-install', 'stop', 'choose'])
    expect(store.setup()).toBeNull()
  })

  it('reads config.json as the installed app writes it; one without its two folders is none', () => {
    const store = new SetupStore(path.join(dir, 'support'))
    const file = path.join(dir, 'support', 'config.json')
    fs.writeFileSync(file, '{"walnutHome":"\\/Users\\/a\\/.open-walnut","walnutSourceDir":"\\/rt","runtimeDir":"\\/rt"}')
    expect(store.setup()).toEqual({ walnutHome: '/Users/a/.open-walnut', walnutSourceDir: '/rt', runtimeDir: '/rt' })
    for (const bad of ['{"walnutHome":"/Users/a"}', 'not json', 'null']) { fs.writeFileSync(file, bad); expect(store.setup(), bad).toBeNull() }
  })
})
