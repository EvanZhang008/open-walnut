/**
 * The first start of a version of the Mac app on Chromium (desktop/electron/src/first-start.ts), and
 * what it takes over from the Swift app: the text size and Reduce Transparency.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const world = vi.hoisted(() => ({ dir: '', version: '1.0.0', exits: [] as number[] }))
const electron = vi.hoisted(() => () => ({
  systemPreferences: {},
  app: { getPath: () => world.dir, setPath: () => {}, setName: () => {}, getVersion: () => world.version, exit: (code: number) => { world.exits.push(code) } },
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

it('the text size and Reduce Transparency of the Swift app are taken over once, and never over a choice made here', async () => {
  const { takeOldChoices } = await start(false)
  const swift: Record<string, unknown> = { walnutPageZoom: 1.25, walnutReduceGlass: true }
  takeOldChoices((key) => swift[key] ?? 0)
  expect(state()).toEqual({ zoom: 1.25, reduceGlass: true })

  fs.writeFileSync(path.join(world.dir, 'window.json'), JSON.stringify({ zoom: 1, reduceGlass: false }))
  takeOldChoices((key) => swift[key])
  expect(state()).toEqual({ zoom: 1, reduceGlass: false })

  // Never set there: macOS answers 0 and false.
  fs.rmSync(path.join(world.dir, 'window.json'))
  takeOldChoices((_key, type) => (type === 'double' ? 0 : false))
  expect(state()).toEqual({})
})
