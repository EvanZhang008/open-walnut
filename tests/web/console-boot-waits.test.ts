/**
 * The console's first render waits for nothing the server answers (web/src/console-boot.ts).
 *
 * 2026-12-12: the Mac app opened after a wake with the server stalling for seconds; the window
 * held the launch logo for 34 s because the mount waited for the sign-in probe, then for
 * /api/ui-prefs and /api/drafts. The class is "the first paint waits for a network answer".
 *
 * Two guards: a start against a server that never answers lists every request it makes before the
 * mount (a new one fails here, so whoever adds it decides it is not waited for), and the mount
 * still happens; main.tsx's boot mounts only through whenMountReady and never awaits anything else.
 */
import fs from 'node:fs'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

class MapStorage {
  m = new Map<string, string>()
  get length(): number { return this.m.size }
  key(i: number): string | null { return [...this.m.keys()][i] ?? null }
  getItem(k: string): string | null { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string): void { this.m.set(k, String(v)) }
  removeItem(k: string): void { this.m.delete(k) }
}

let started: string[] = []

function page(seed: Record<string, string>) {
  const local = new MapStorage()
  for (const [k, v] of Object.entries(seed)) local.m.set(k, v)
  const win = Object.assign(new EventTarget(), {
    location: { hash: '', pathname: '/', search: '', protocol: 'http:', port: '3456', host: 'localhost:3456', origin: 'http://localhost:3456', href: 'http://localhost:3456/', reload: vi.fn() },
  })
  const doc = Object.assign(new EventTarget(), { cookie: '', visibilityState: 'visible', hidden: false })
  Object.assign(globalThis, { Storage: MapStorage, localStorage: local, sessionStorage: new MapStorage(), window: win, document: doc, history: { state: null, replaceState: () => {} } })
  started = []
  // The server never answers: every request stays open until its own deadline aborts it.
  vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    started.push(new URL(url, 'http://localhost:3456').pathname)
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')))
    })
  }))
}

/** What a returning browser holds: its last sign-in answer, its prefs and their stamps, a draft. */
const RETURNING = {
  'walnut.signInAnswer': 'app',
  'open-walnut-home-todo-visible': 'true',
  'open-walnut-ui-prefs-sync-meta': JSON.stringify({ 'open-walnut-home-todo-visible': 1 }),
  'draft:task:t1': 'half a thought',
  'walnut-drafts-meta': JSON.stringify({ 'draft:task:t1': 1 }),
}

/**
 * Every request a start makes before its first render, by path. Adding one here is a choice:
 * the mount must still not wait for it (the test below proves it does not).
 */
const STARTED_BEFORE_MOUNT = ['/api/drafts', '/api/ui-prefs', '/api/v1/me']

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the first render waits for no answer', () => {
  it('names one wait only: the app code and its stylesheets', async () => {
    page(RETURNING)
    const { MOUNT_WAITS } = await import('../../web/src/console-boot')
    expect([...MOUNT_WAITS]).toEqual(['app code and stylesheets'])
  })

  it('a returning browser against a server that never answers: mounts, having only started its requests', async () => {
    page(RETURNING)
    const { startSignInGate, whenMountReady } = await import('../../web/src/console-boot')
    const Shell = () => null
    let mounted: unknown = null
    startSignInGate({
      pairing: false,
      boot: () => { void whenMountReady(Promise.resolve(Shell)).then((s) => { mounted = s }) },
      showSignIn: () => { throw new Error('a slow server is never the sign-in page') },
      noAnswerWords: () => {},
    })
    // Microtasks only: no timer runs, so no deadline has passed and no answer came.
    await vi.advanceTimersByTimeAsync(0)
    expect(mounted).toBe(Shell)
    expect([...new Set(started)].sort()).toEqual(STARTED_BEFORE_MOUNT)
  })

  it('a first run against a server that never answers: no console and no sign-in page, the logo keeps asking', async () => {
    page({})
    const { startSignInGate } = await import('../../web/src/console-boot')
    const boot = vi.fn()
    const showSignIn = vi.fn()
    startSignInGate({ pairing: false, boot, showSignIn, noAnswerWords: () => {} })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(boot).not.toHaveBeenCalled()
    expect(showSignIn).not.toHaveBeenCalled()
    expect(started.filter((p) => p === '/api/v1/me').length).toBeGreaterThanOrEqual(3)
  })
})

/**
 * A first run has no copy to draw from, and has heard the server once already (its sign-in
 * answer): it reads the prefs before its render and is drawn once. 2026-12-12: drawn on defaults
 * and mounted again when the prefs answered, it lost what its first mount held (/open-ref's
 * reference, a press in flight).
 */
describe('a first run reads its prefs before its one render', () => {
  const PREFS_KEY = 'open-walnut-home-todo-visible'
  /** A server whose prefs answer the test gives by hand; every other request stays open. */
  function prefsServer() {
    let answer: (r: Response) => void = () => {}
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const path = new URL(url, 'http://localhost:3456').pathname
      started.push(path)
      return new Promise<Response>((resolve, reject) => {
        if (path === '/api/ui-prefs' && (init?.method ?? 'GET') === 'GET') answer = resolve
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation timed out.', 'TimeoutError')))
      })
    }))
    return { answer: (prefs: Record<string, { v: string; ts: number }>) => answer(new Response(JSON.stringify({ prefs }), { status: 200, headers: { 'content-type': 'application/json' } })) }
  }
  async function mountOf(start: 'stored-answer' | 'server-answer') {
    const { whenMountReady } = await import('../../web/src/console-boot')
    const Shell = () => null
    const state = { mounted: false }
    void whenMountReady(Promise.resolve(Shell), start).then(() => { state.mounted = true })
    await vi.advanceTimersByTimeAsync(0)
    return state
  }

  it('names that wait', async () => {
    page({})
    const { FIRST_RUN_WAITS } = await import('../../web/src/console-boot')
    expect([...FIRST_RUN_WAITS]).toEqual(['the user\'s prefs, at most BOOT_TIMEOUT_MS'])
  })

  it('the sign-in answer came, nothing stored: the mount waits for the prefs, and they are in storage when it renders', async () => {
    page({})
    const server = prefsServer()
    const state = await mountOf('server-answer')
    expect(state.mounted).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(state.mounted).toBe(false)
    server.answer({ [PREFS_KEY]: { v: 'false', ts: 7 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.mounted).toBe(true)
    expect(localStorage.getItem(PREFS_KEY)).toBe('false')
  })

  it('the prefs do not answer: the mount goes on at BOOT_TIMEOUT_MS, never later', async () => {
    page({})
    prefsServer()
    const { BOOT_TIMEOUT_MS } = await import('../../web/src/utils/ui-prefs-retry')
    const state = await mountOf('server-answer')
    await vi.advanceTimersByTimeAsync(BOOT_TIMEOUT_MS - 1)
    expect(state.mounted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.mounted).toBe(true)
  })

  it('signed in again on a browser that holds prefs: mounts at the answer, on its own copy', async () => {
    page({ [PREFS_KEY]: 'true', 'open-walnut-ui-prefs-sync-meta': JSON.stringify({ [PREFS_KEY]: 1 }) })
    prefsServer()
    expect((await mountOf('server-answer')).mounted).toBe(true)
  })

  it('told "signed in" with nothing stored: mounts at once (the start never waits for the server)', async () => {
    page({ 'walnut.signInAnswer': 'app' })
    prefsServer()
    expect((await mountOf('stored-answer')).mounted).toBe(true)
  })

  it('the gate says which start it is: the stored answer, or the server\'s', async () => {
    page({ 'walnut.signInAnswer': 'app' })
    const boot = await import('../../web/src/console-boot')
    const timers = { setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>) }
    const stored = vi.fn()
    boot.startSignInGate({ pairing: false, boot: stored, showSignIn: () => {}, noAnswerWords: () => {} }, { resolve: () => new Promise(() => {}), ...timers })
    await vi.advanceTimersByTimeAsync(0)
    expect(stored.mock.calls).toEqual([['stored-answer']])
    localStorage.removeItem('walnut.signInAnswer')
    const answered = vi.fn()
    boot.startSignInGate({ pairing: false, boot: answered, showSignIn: () => {}, noAnswerWords: () => {} }, { resolve: () => Promise.resolve('app' as const), ...timers })
    await vi.advanceTimersByTimeAsync(0)
    expect(answered.mock.calls).toEqual([['server-answer']])
  })
})

describe('main.tsx boots through console-boot only', () => {
  const main = fs.readFileSync(new URL('../../web/src/main.tsx', import.meta.url), 'utf8')
  const bootApp = main.slice(main.indexOf('function bootApp(start: BootStart): void {'))

  it('the sign-in decision is console-boot\'s: main.tsx never asks the probe itself', () => {
    expect(main).toContain('startSignInGate(')
    expect(main).not.toMatch(/resolveSignInGate\(/)
  })

  it('the app mounts inside whenMountReady, and bootApp awaits nothing else before it', () => {
    const mountAt = bootApp.indexOf('createRoot(document.getElementById(\'root\')!, {')
    expect(mountAt).toBeGreaterThan(0)
    const before = bootApp.slice(0, mountAt)
    expect(main).toContain('function bootApp(start: BootStart): void {')
    expect(before).toContain('whenMountReady(shown, start).then(')
    // The only promise chains before the mount: the app code's own (shown) and whenMountReady.
    expect(before.match(/\.then\(/g) ?? []).toHaveLength(2)
    expect(before).not.toMatch(/\bawait\b|Promise\.(all|allSettled|race|any)\(/)
    expect(before).not.toMatch(/initUiPrefsSync\(|initDraftSync\(/)
  })
})
