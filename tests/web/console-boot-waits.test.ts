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

describe('main.tsx boots through console-boot only', () => {
  const main = fs.readFileSync(new URL('../../web/src/main.tsx', import.meta.url), 'utf8')
  const bootApp = main.slice(main.indexOf('function bootApp(): void {'))

  it('the sign-in decision is console-boot\'s: main.tsx never asks the probe itself', () => {
    expect(main).toContain('startSignInGate(')
    expect(main).not.toMatch(/resolveSignInGate\(/)
  })

  it('the app mounts inside whenMountReady, and bootApp awaits nothing else before it', () => {
    const mountAt = bootApp.indexOf('createRoot(document.getElementById(\'root\')!, {')
    expect(mountAt).toBeGreaterThan(0)
    const before = bootApp.slice(0, mountAt)
    expect(before).toContain('whenMountReady(shown).then(')
    // The only promise chains before the mount: the app code's own (shown) and whenMountReady.
    expect(before.match(/\.then\(/g) ?? []).toHaveLength(2)
    expect(before).not.toMatch(/\bawait\b|Promise\.(all|allSettled|race|any)\(/)
    expect(before).not.toMatch(/initUiPrefsSync\(|initDraftSync\(/)
  })
})
