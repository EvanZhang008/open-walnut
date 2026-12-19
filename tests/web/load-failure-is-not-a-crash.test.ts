/**
 * A file that did not load is never a crash to heal (web/src/utils/crash-recovery.ts healCaughtError).
 *
 * The root boundary counts render crashes and, on a repeat, clears persisted UI state: the second
 * within a minute empties sessionStorage (the reload counts of the start's guard and of the
 * stale-build recovery are in it) and trims the layout to its locked columns, the third removes
 * the layout keys from localStorage, and the prefs sync deletes them on the server too. A file
 * that did not load reached the boundary as such a crash (a lazy view's chunk lost after the
 * console is up; a start's file, seen in real use), so a bad connection could delete what the
 * person had arranged, for a file no clearing can bring back.
 *
 * What says "a file did not load" is the start's guard's one list (boot-guard-inline.ts
 * isLoadError), run here as the page runs it. The browser half: boot-fault-matrix.spec.ts.
 */
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { walnutBootGuard } from '../../web/src/boot-guard-inline'
import { healCaughtError } from '../../web/src/utils/crash-recovery'
import { LAYOUT_FIELDS, encodeField } from '../../web/src/utils/layout-record'

/** A storage that tells what was done to it: the prefs sync turns a removal here into a delete on the server. */
class WatchedStorage {
  store = new Map<string, string>()
  sets: string[] = []
  removes: string[] = []
  clears = 0
  get length() { return this.store.size }
  key(i: number) { return [...this.store.keys()][i] ?? null }
  getItem(k: string) { return this.store.get(k) ?? null }
  setItem(k: string, v: string) { this.sets.push(k); this.store.set(k, v) }
  removeItem(k: string) { this.removes.push(k); this.store.delete(k) }
  clear() { this.clears++; this.store.clear() }
}

const LOAD_FAILURES = [
  new Error('Unable to preload CSS for /assets/global-styles-abcdefgh.css'),
  new TypeError('Failed to fetch dynamically imported module: http://walnut.test/assets/App-abcdefgh.js'),
  new TypeError('Importing a module script failed.'),
  new TypeError("'text/html' is not a valid JavaScript MIME type."),
  new TypeError('error loading dynamically imported module: http://walnut.test/assets/App-abcdefgh.js'),
  new Error('Stylesheet did not load after 4 tries: http://walnut.test/assets/App-abcdefgh.css'),
]
const RENDER_CRASH = new Error('Minified React error #310')

const CRASH_LOG = 'open-walnut-crash-log'
const RELOAD_COUNT = 'walnut.bootReloads'
const COLUMNS = encodeField([{ id: 'pinned', locked: true }, { id: 'open-beside-it', locked: false }])

describe('what the root boundary does with the error it caught', () => {
  let session: WatchedStorage
  let local: WatchedStorage
  const replace = vi.fn()
  const saved = { window: (globalThis as { window?: unknown }).window }

  beforeEach(() => {
    session = new WatchedStorage()
    local = new WatchedStorage()
    local.store.set(LAYOUT_FIELDS.homeColumns, COLUMNS)
    local.store.set('open-walnut-theme', 'dark')
    local.store.set('walnut-todo-panel-design', 'project')
    session.store.set('open-walnut-focus', 'task-1')
    session.store.set(RELOAD_COUNT, '[1000]')
    replace.mockClear()
    const w = {
      sessionStorage: session,
      localStorage: local,
      location: { replace, href: 'http://walnut.test/', origin: 'http://walnut.test' },
      document: { addEventListener: () => {} },
      addEventListener: () => {},
    }
    // The guard as index.html installs it: healCaughtError asks it what a lost file is.
    walnutBootGuard(w as unknown as Window)
    Object.assign(globalThis, { window: w })
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    Object.assign(globalThis, { window: saved.window })
    vi.restoreAllMocks()
  })

  it('a file that did not load, however often: not counted, nothing cleared, nothing removed for the prefs sync to delete, no reload', () => {
    const healed: boolean[] = []
    for (let round = 0; round < 6; round++) for (const error of LOAD_FAILURES) healed.push(healCaughtError(error))
    // One comparison, so a red shows all of what was done to the person's state.
    expect({
      healReloadsStarted: healed.filter(Boolean).length,
      crashesCounted: (JSON.parse(session.store.get(CRASH_LOG) ?? '[]') as unknown[]).length,
      session: { sets: session.sets, removes: session.removes, clears: session.clears },
      local: { sets: local.sets, removes: local.removes, clears: local.clears },
      reloadCount: session.store.get(RELOAD_COUNT),
      columns: local.store.get(LAYOUT_FIELDS.homeColumns),
      leftFor: replace.mock.calls.map((call) => call[0] as string),
    }).toEqual({
      healReloadsStarted: 0,
      crashesCounted: 0,
      session: { sets: [], removes: [], clears: 0 },
      local: { sets: [], removes: [], clears: 0 },
      reloadCount: '[1000]',
      columns: COLUMNS,
      leftFor: [],
    })
  })

  it('a render crash heals as before: the second in a minute empties the session and trims the layout to its locked column, the third removes the keys', () => {
    expect(healCaughtError(RENDER_CRASH)).toBe(false)
    expect(replace).not.toHaveBeenCalled()
    expect(local.store.get(LAYOUT_FIELDS.homeColumns)).toBe(COLUMNS)

    expect(healCaughtError(RENDER_CRASH)).toBe(true)
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenLastCalledWith('/')
    expect(session.store.get('open-walnut-focus')).toBeUndefined()
    expect(session.store.get(RELOAD_COUNT)).toBeUndefined()
    expect(JSON.parse(session.store.get(CRASH_LOG) ?? '[]')).toHaveLength(2)
    expect(local.store.get(LAYOUT_FIELDS.homeColumns)).toBe(encodeField([{ id: 'pinned', locked: true }]))
    expect(local.removes).toEqual([])

    expect(healCaughtError(RENDER_CRASH)).toBe(true)
    expect(replace).toHaveBeenCalledTimes(2)
    expect(local.store.get(LAYOUT_FIELDS.homeColumns)).toBe(encodeField(null))
    expect(local.removes.sort()).toEqual(['open-walnut-theme', 'walnut-todo-panel-design'])
    // The fourth gives up: the recover screen stays, with nothing more cleared.
    expect(healCaughtError(RENDER_CRASH)).toBe(false)
    expect(replace).toHaveBeenCalledTimes(2)
  })

  it('a render crash whose words only happen to say "did not load after" is a crash: counted, and the second in a minute heals', () => {
    // The guard's own words for a stylesheet past its retries are matched whole ("Stylesheet did
    // not load after"): ordinary words a component or the server may also say are not a lost file.
    const saysSo = new Error('The session did not load after 30 s')
    expect(healCaughtError(saysSo)).toBe(false)
    expect(JSON.parse(session.store.get(CRASH_LOG) ?? '[]')).toHaveLength(1)
    expect(healCaughtError(saysSo)).toBe(true)
    expect(replace).toHaveBeenCalledTimes(1)
    expect(replace).toHaveBeenLastCalledWith('/')
  })

  it('load failures between two render crashes do not add to their count', () => {
    expect(healCaughtError(RENDER_CRASH)).toBe(false)
    for (const error of LOAD_FAILURES) expect(healCaughtError(error)).toBe(false)
    expect(JSON.parse(session.store.get(CRASH_LOG) ?? '[]')).toHaveLength(1)
    expect(local.store.get(LAYOUT_FIELDS.homeColumns)).toBe(COLUMNS)
  })

  it('the root boundary asks healCaughtError, with the error it caught', () => {
    const boundary = fs.readFileSync(new URL('../../web/src/components/common/AppErrorBoundary.tsx', import.meta.url), 'utf8')
    expect(boundary).toContain('if (healCaughtError(error)) this.setState({ healing: true });')
    expect(boundary).not.toMatch(/maybeSelfHeal/)
    // The same object the import rejected with reaches the boundary: its words are what is read.
    const main = fs.readFileSync(new URL('../../web/src/main.tsx', import.meta.url), 'utf8')
    expect(main).toContain('return (() => { throw error; }) as ComponentType;')
  })
})
