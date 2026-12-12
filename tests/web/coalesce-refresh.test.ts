/**
 * coalesceRefresh: a burst of "reload" signals becomes one reload (N2-10). One Update on
 * the Plugins page used to fetch the registry four times inside a second: the POST's own
 * reload, the plugins-changed event, and a WS runtime-changed per plugin the server
 * reloaded. Each signal here is a `request()`; the reload is the counted `run`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REFRESH_HOLD_MAX_MS, coalesceRefresh, holdRefreshes } from '../../web/src/utils/coalesce-refresh'

describe('coalesceRefresh', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('four requests inside the window run once, and every caller resolves when that run ends', async () => {
    const run = vi.fn(async () => undefined)
    const c = coalesceRefresh(run, 250)
    const done = [c.request(), c.request(), c.request(), c.request()]
    expect(run).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(249)
    expect(run).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(1)
    await expect(Promise.all(done)).resolves.toHaveLength(4)
  })

  it('a request during a run schedules exactly one more run after it, never a parallel one', async () => {
    let release: () => void = () => undefined
    const run = vi.fn(() => new Promise<void>((resolve) => { release = resolve }))
    const c = coalesceRefresh(run, 100)
    void c.request()
    await vi.advanceTimersByTimeAsync(100)
    expect(run).toHaveBeenCalledTimes(1)
    // The list is mid-fetch when two more changes land.
    const late = c.request()
    void c.request()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(1)
    expect(run).toHaveBeenCalledTimes(2)
    release()
    await expect(late).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('a failing run still resolves its callers and does not poison the next request', async () => {
    const run = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined)
    const c = coalesceRefresh(run, 50)
    const first = c.request()
    await vi.advanceTimersByTimeAsync(50)
    await expect(first).resolves.toBeUndefined()
    const second = c.request()
    await vi.advanceTimersByTimeAsync(50)
    await expect(second).resolves.toBeUndefined()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('cancel drops a pending timer', async () => {
    const run = vi.fn(async () => undefined)
    const c = coalesceRefresh(run, 50)
    void c.request()
    c.cancel()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(0)
  })
})

describe('holdRefreshes: a change the page makes costs one reload, however its signals spread', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** A reload that takes `ms`, counted. */
  const slowRun = (ms: number) => vi.fn(() => new Promise<void>((r) => setTimeout(r, ms)))

  // 2026-11-29, plugin-update-layout N2-10 on a loaded box: the server's "reloaded-all" event,
  // its "reloaded" event 260 ms later, then the Update's own answer: three reloads of each list.
  const updateTimeline = async (c: ReturnType<typeof coalesceRefresh>, release?: () => void) => {
    void c.request() // WS plugin:runtime-changed reloaded-all
    await vi.advanceTimersByTimeAsync(260)
    void c.request() // WS plugin:runtime-changed reloaded
    await vi.advanceTimersByTimeAsync(160)
    release?.() // the POST's answer
    void c.request() // the page's own emitPluginsChanged + reload
    await vi.advanceTimersByTimeAsync(2_000)
  }

  it('without a hold, those signals cost three reloads (the failure)', async () => {
    const run = slowRun(100)
    await updateTimeline(coalesceRefresh(run, 250, { group: 'g-unheld' }))
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('with the change held until its answer, they cost one, and the run starts after the answer', async () => {
    const run = slowRun(100)
    const c = coalesceRefresh(run, 250, { group: 'g-held' })
    const release = holdRefreshes('g-held')
    void c.request()
    await vi.advanceTimersByTimeAsync(260)
    void c.request()
    await vi.advanceTimersByTimeAsync(160)
    expect(run).toHaveBeenCalledTimes(0)
    release()
    const own = c.request()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(run).toHaveBeenCalledTimes(1)
    await expect(own).resolves.toBeUndefined()
  })

  it('a signal that trails the answer inside the window joins the same reload', async () => {
    const run = slowRun(100)
    const c = coalesceRefresh(run, 250, { group: 'g-trail' })
    const release = holdRefreshes('g-trail')
    void c.request()
    release()
    void c.request()
    await vi.advanceTimersByTimeAsync(5)
    void c.request() // the socket frame after the HTTP answer
    await vi.advanceTimersByTimeAsync(2_000)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a run already going when the hold starts finishes; what came during the hold runs once after the release', async () => {
    const run = slowRun(300)
    const c = coalesceRefresh(run, 50, { group: 'g-busy' })
    void c.request()
    await vi.advanceTimersByTimeAsync(60)
    expect(run).toHaveBeenCalledTimes(1)
    const release = holdRefreshes('g-busy')
    void c.request()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(1)
    release()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('two holds of one group: the reload waits for both; another group is never held', async () => {
    const run = vi.fn(async () => undefined)
    const other = vi.fn(async () => undefined)
    const c = coalesceRefresh(run, 50, { group: 'g-two' })
    const free = coalesceRefresh(other, 50, { group: 'g-free' })
    const a = holdRefreshes('g-two')
    const b = holdRefreshes('g-two')
    void c.request()
    void free.request()
    a()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(0)
    expect(other).toHaveBeenCalledTimes(1)
    b()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a coalescer cancelled while held (the page unmounted) does not run at the release', async () => {
    const run = vi.fn(async () => undefined)
    const c = coalesceRefresh(run, 50, { group: 'g-gone' })
    const release = holdRefreshes('g-gone')
    void c.request()
    c.cancel()
    release()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(0)
  })

  it('a change whose answer never comes holds the lists no longer than REFRESH_HOLD_MAX_MS', async () => {
    const run = vi.fn(async () => undefined)
    const c = coalesceRefresh(run, 50, { group: 'g-lost' })
    holdRefreshes('g-lost')
    void c.request()
    await vi.advanceTimersByTimeAsync(REFRESH_HOLD_MAX_MS - 1)
    expect(run).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(100)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('every plugin change the page makes holds the plugin lists (N2-10, class guard)', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, '../../web/src', file), 'utf8')
  /** The argument text of each call of `name(` in `src` (balanced parentheses). */
  const callsOf = (src: string, name: string) => {
    const out: string[] = []
    const re = new RegExp(`(?<![\\w.])${name}\\(`, 'g')
    for (let m = re.exec(src); m; m = re.exec(src)) {
      let depth = 1
      let i = m.index + m[0].length
      for (; i < src.length && depth > 0; i++) depth += src[i] === '(' ? 1 : src[i] === ')' ? -1 : 0
      out.push(src.slice(m.index + m[0].length, i - 1))
    }
    return out
  }

  it('the Apps page store sends no change with a bare fetch: each goes through pluginChangeFetch', () => {
    const src = read('components/apps-page/usePluginStore.ts')
    const changes = callsOf(src, 'fetch').filter((args) => /method\s*:/.test(args))
    expect(changes).toEqual([])
    expect(callsOf(src, 'pluginChangeFetch').length).toBeGreaterThan(0)
  })

  it('each reload of the plugin lists is in the held group', () => {
    for (const file of ['components/apps-page/usePluginStore.ts', 'plugins/loader.ts']) {
      const calls = callsOf(read(file), 'coalesceRefresh')
      expect(calls.length, file).toBeGreaterThan(0)
      for (const args of calls) expect(args, file).toContain('PLUGIN_REFRESH_GROUP')
    }
  })
})

describe('shownOnly: a hidden page reads nothing for its readers, and reads once when shown', () => {
  let state = 'visible'
  const listeners: Array<() => void> = []
  const setVisibility = (next: 'visible' | 'hidden') => { state = next; for (const cb of [...listeners]) cb() }
  let fresh: typeof import('../../web/src/utils/coalesce-refresh')
  beforeEach(async () => {
    vi.useFakeTimers()
    state = 'visible'
    listeners.length = 0
    vi.stubGlobal('document', {
      get visibilityState() { return state },
      addEventListener: (name: string, cb: () => void) => { if (name === 'visibilitychange') listeners.push(cb) },
      removeEventListener: () => {},
    })
    // Fresh modules: page-visibility wires its listener once per module.
    vi.resetModules()
    fresh = await import('../../web/src/utils/coalesce-refresh')
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('ten requests while hidden run nothing, then once when the page shows', async () => {
    const run = vi.fn(async () => undefined)
    const c = fresh.coalesceRefresh(run, 50, { shownOnly: true })
    setVisibility('hidden')
    for (let i = 0; i < 10; i += 1) { void c.request(); await vi.advanceTimersByTimeAsync(400) }
    expect(run).toHaveBeenCalledTimes(0)
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(50)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('a visible page reads as before, and cancel drops the wait for the page to show', async () => {
    const run = vi.fn(async () => undefined)
    const c = fresh.coalesceRefresh(run, 50, { shownOnly: true })
    void c.request()
    await vi.advanceTimersByTimeAsync(50)
    expect(run).toHaveBeenCalledTimes(1)
    setVisibility('hidden')
    void c.request()
    await vi.advanceTimersByTimeAsync(500)
    c.cancel()
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('shownOnly as a switch asked each time: off, a hidden page reads as before; on, it waits', async () => {
    const run = vi.fn(async () => undefined)
    let on = false
    const c = fresh.coalesceRefresh(run, 50, { shownOnly: () => on })
    setVisibility('hidden')
    void c.request()
    await vi.advanceTimersByTimeAsync(50)
    expect(run).toHaveBeenCalledTimes(1)
    on = true
    void c.request()
    await vi.advanceTimersByTimeAsync(500)
    expect(run).toHaveBeenCalledTimes(1)
    setVisibility('visible')
    await vi.advanceTimersByTimeAsync(50)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('without shownOnly a hidden page still reads (the readers that must keep reading)', async () => {
    const run = vi.fn(async () => undefined)
    const c = fresh.coalesceRefresh(run, 50)
    setVisibility('hidden')
    void c.request()
    await vi.advanceTimersByTimeAsync(50)
    expect(run).toHaveBeenCalledTimes(1)
  })
})
