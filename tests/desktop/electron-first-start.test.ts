/**
 * The first start of a version of the Mac app on Chromium (desktop/electron/src/first-start.ts), and
 * what it shares with the Swift app: the text size and Reduce Transparency.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({ dir: '', version: '1.0.0', exits: [] as number[] }))
const electron = vi.hoisted(() => () => ({
  systemPreferences: {},
  app: { getPath: (name: string) => (name === 'appData' ? path.join(world.dir, 'Library', 'Application Support') : world.dir), setPath: () => {}, setName: () => {}, getVersion: () => world.version, exit: (code: number) => { world.exits.push(code) } },
}))
vi.mock('electron', electron)
// The same package where it is installed for the app (a machine that builds it).
vi.mock('../../desktop/electron/node_modules/electron/index.js', electron)

const EVENTS = ['uncaughtException', 'unhandledRejection'] as const
const heard = (): number => EVENTS.reduce((n, e) => n + process.listenerCount(e), 0)
const state = (): Record<string, unknown> => { try { return JSON.parse(fs.readFileSync(path.join(world.dir, 'window.json'), 'utf8')) as Record<string, unknown> } catch { return {} } }
const start = async (replaces = true) => {
  vi.resetModules()
  vi.doMock('../../desktop/electron/src/flavor', () => ({ APP_NAME: 'Walnut', REPLACES_INSTALLED_APP: replaces, VERSION: world.version }))
  return import('../../desktop/electron/src/first-start')
}

let before = 0
beforeEach(() => { world.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-first-')); world.exits = []; world.version = '1.0.0'; before = heard() })
afterEach(() => { fs.rmSync(world.dir, { recursive: true, force: true }) })

it('any error ends a version that never started here, until its first window; a proven one goes on', async () => {
  const first = await start()
  expect(heard()).toBe(before + 2)
  const mine = process.listeners('uncaughtException').at(-1)!
  mine(new Error('a missing file'), 'uncaughtException')
  expect(world.exits).toEqual([1])
  expect(fs.readFileSync(path.join(world.dir, 'desktop.log'), 'utf8')).toContain('a missing file')

  first.versionStarted()
  first.versionStarted()
  expect(heard()).toBe(before)
  expect(state().startedVersion).toBe('1.0.0')
  await start()
  expect(heard()).toBe(before)

  world.version = '1.1.0'
  const next = await start()
  expect(heard()).toBe(before + 2)
  next.versionStarted()
})

it('the version beside the installed app has no such rule', async () => {
  (await start(false)).versionStarted()
  expect(heard()).toBe(before)
  expect(state()).toEqual({})
})

it('a version that started here before is new again right after a swap, which waits for its word', async () => {
  fs.writeFileSync(path.join(world.dir, 'window.json'), JSON.stringify({ startedVersion: '1.0.0' }))
  const updates = path.join(world.dir, 'Library', 'Caches', 'Walnut', 'Updates')
  fs.mkdirSync(updates, { recursive: true })
  await start()
  expect(heard()).toBe(before)
  // apply-update.sh's, there until this app says that it started.
  fs.writeFileSync(path.join(updates, 'starting'), '1.0.0')
  const again = await start()
  expect(heard()).toBe(before + 2)
  process.listeners('uncaughtException').at(-1)!(new Error('made to fail'), 'uncaughtException')
  expect(world.exits).toEqual([1])
  again.versionStarted()
  expect(heard()).toBe(before)
})

describe('the text size and Reduce Transparency, one choice in both Mac apps', () => {
  /** The Swift app's defaults; never set there, macOS answers 0 and false. */
  function defaults(kept: Record<string, number | boolean> = {}) {
    return { kept, read: (key: string, type: string) => kept[key] ?? (type === 'double' ? 0 : false), write: (key: string, _type: string, value: number | boolean) => { kept[key] = value } }
  }

  it('come from the Swift app, also what was changed there since this one last ran', async () => {
    const { takeOldChoices } = await start(false)
    takeOldChoices(defaults())
    expect(state()).toEqual({ choicesShared: true })
    takeOldChoices(defaults({ walnutPageZoom: 1.25, walnutReduceGlass: true }))
    expect(state()).toMatchObject({ zoom: 1.25, reduceGlass: true })
    takeOldChoices(defaults({ walnutPageZoom: 1, walnutReduceGlass: false }))
    expect(state().zoom).toBe(1)
    expect(state().reduceGlass).toBeUndefined()
  })

  it('go to the Swift app when they are changed here', async () => {
    const { takeOldChoices, shareChoice } = await start(false)
    const there = defaults({ walnutPageZoom: 1.25 })
    shareChoice({ zoom: 0.9 }, there)
    shareChoice({ reduceGlass: true }, there)
    expect(there.kept).toEqual({ walnutPageZoom: 0.9, walnutReduceGlass: true })
    expect(state()).toMatchObject({ zoom: 0.9, reduceGlass: true })
    shareChoice({ reduceGlass: false }, there)
    takeOldChoices(there)
    expect(state()).toMatchObject({ zoom: 0.9 })
    expect(state().reduceGlass).toBeUndefined()
  })

  it('what was chosen in a version that did not share them wins once', async () => {
    fs.writeFileSync(path.join(world.dir, 'window.json'), JSON.stringify({ zoom: 1.5, reduceGlass: false }))
    const { takeOldChoices } = await start(false)
    const there = defaults({ walnutPageZoom: 0.8, walnutReduceGlass: true })
    takeOldChoices(there)
    expect(there.kept).toEqual({ walnutPageZoom: 1.5, walnutReduceGlass: false })
    expect(state().zoom).toBe(1.5)
  })
})
