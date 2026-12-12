/**
 * The sign-in gate's start (web/src/console-boot.ts): only an answer decides, and a slow or away
 * server never turns into "Sign in to Walnut". 2026-12-12: the Mac app opened right after a wake
 * with the server stalling for seconds; with every answer slower than the probe's 5 s deadline a
 * start never got past the sign-in page.
 *
 * The scenarios, each with its own test: signed in + slow, signed in + server down, signed out +
 * fast, signed out + slow, signed out mid-session, signed out by the person, first run with no
 * stored answer, last answer a refusal + no answer, a code being traded.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

type Gate = 'app' | 'sign-in' | 'probe-failed'

let store: Map<string, string>

function page() {
  store = new Map()
  vi.stubGlobal('window', { location: { hash: '', pathname: '/', search: '', protocol: 'http:', port: '3456', reload: vi.fn() } })
  vi.stubGlobal('history', { state: null, replaceState: () => {} })
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('document', { cookie: '' })
}

const ANSWER_KEY = 'walnut.signInAnswer'

interface Host { boot: ReturnType<typeof vi.fn>; showSignIn: ReturnType<typeof vi.fn>; noAnswerWords: ReturnType<typeof vi.fn>; pairing: boolean }
function host(pairing = false): Host {
  return { boot: vi.fn(), showSignIn: vi.fn(), noAnswerWords: vi.fn(), pairing }
}

/** A resolver the test answers by hand, recording each ask's deadline. */
function manualResolver() {
  const asks: Array<{ timeoutMs: number; answer: (g: Gate) => void }> = []
  const resolve = (timeoutMs: number) => new Promise<Gate>((r) => { asks.push({ timeoutMs, answer: r }) })
  return { asks, resolve }
}

const fakeTimers = { setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms), clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>) }

async function load() {
  const boot = await import('../../web/src/console-boot')
  const unpaired = await import('../../web/src/api/unpaired')
  return { ...boot, ...unpaired }
}

beforeEach(() => {
  vi.resetModules()
  vi.unstubAllGlobals()
  vi.useFakeTimers()
  page()
})
afterEach(() => { vi.useRealTimers() })

describe('startSignInGate', () => {
  it('signed in + slow: a browser last told "signed in" mounts the console before any answer', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await Promise.resolve()
    expect(h.boot).toHaveBeenCalledTimes(1)
    expect(r.asks).toHaveLength(1)
    // The answer, 8 s later, says the same: nothing more happens.
    await vi.advanceTimersByTimeAsync(8_000)
    r.asks[0]!.answer('app')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.boot).toHaveBeenCalledTimes(1)
    expect(h.showSignIn).not.toHaveBeenCalled()
    expect(h.noAnswerWords).not.toHaveBeenCalled()
  })

  it('signed in + server down: no answer keeps the console, never the sign-in page, and asks again with longer deadlines', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate, PROBE_DEADLINES_MS, REPROBE_WAIT_MS } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    for (let i = 0; i < 6; i++) {
      await vi.advanceTimersByTimeAsync(0)
      r.asks[i]!.answer('probe-failed')
      await vi.advanceTimersByTimeAsync(REPROBE_WAIT_MS)
    }
    expect(r.asks.map((a) => a.timeoutMs).slice(0, 6)).toEqual([...PROBE_DEADLINES_MS, PROBE_DEADLINES_MS.at(-1), PROBE_DEADLINES_MS.at(-1)])
    expect(h.boot).toHaveBeenCalledTimes(1)
    expect(h.showSignIn).not.toHaveBeenCalled()
    expect(store.get(ANSWER_KEY)).toBe('app')
  })

  it('signed out + fast: a refusal at the first answer is this browser\'s answer; a console up goes by the refusal\'s listener', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate, noteAuthRefusal } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await Promise.resolve()
    noteAuthRefusal({ code: 'not_paired' })
    r.asks[0]!.answer('sign-in')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(ANSWER_KEY)).toBe('sign-in')
    // The console it mounted is main.tsx's to take down (leaveConsoleIfSignedOut); no second root.
    expect(h.showSignIn).not.toHaveBeenCalled()
  })

  it('signed out + fast, no stored answer: the sign-in page alone, no console', async () => {
    const { startSignInGate } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await Promise.resolve()
    expect(h.boot).not.toHaveBeenCalled()
    r.asks[0]!.answer('sign-in')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.showSignIn).toHaveBeenCalledWith(false)
    expect(h.boot).not.toHaveBeenCalled()
    expect(store.get(ANSWER_KEY)).toBe('sign-in')
  })

  it('signed out + slow: the refusal 8 s in still ends signed out, after asks with no answer', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate, REPROBE_WAIT_MS } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(5_000)
    r.asks[0]!.answer('probe-failed')
    await vi.advanceTimersByTimeAsync(REPROBE_WAIT_MS)
    r.asks[1]!.answer('sign-in')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(ANSWER_KEY)).toBe('sign-in')
    expect(r.asks).toHaveLength(2)
  })

  it('signed out mid-session (a token refused, a browser removed): the stored answer is cleared, so the next start draws nothing stored', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate, noteAuthRefusal } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    r.asks[0]!.answer('app')
    await vi.advanceTimersByTimeAsync(0)
    expect(store.get(ANSWER_KEY)).toBe('app')
    noteAuthRefusal({ code: 'token_refused' })
    expect(store.get(ANSWER_KEY)).toBe('sign-in')
    // The next start of this browser: no console before the answer.
    vi.resetModules()
    const next = await load()
    const h2 = host()
    const r2 = manualResolver()
    next.startSignInGate(h2, { resolve: r2.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(0)
    expect(h2.boot).not.toHaveBeenCalled()
  })

  it('signed out by the person in this browser: the stored answer is cleared there too', async () => {
    store.set(ANSWER_KEY, 'app')
    const { rememberSignInAnswer, lastSignInAnswer } = await import('../../web/src/api/sign-in-gate')
    // OwnDeviceSignOut.tsx calls this beside clearDeviceToken, before its reload.
    rememberSignInAnswer('sign-in')
    expect(lastSignInAnswer()).toBe('sign-in')
    const source = (await import('node:fs')).readFileSync(new URL('../../web/src/components/settings/sections/cloud/OwnDeviceSignOut.tsx', import.meta.url), 'utf8')
    expect(source).toMatch(/clearDeviceToken\(\);\s*\n(?:\s*\/\/.*\n)*\s*rememberSignInAnswer\('sign-in'\);/)
  })

  it('first run, no stored answer, no answer: the launch logo stays, its words come after 10 s and go at the first answer', async () => {
    const { startSignInGate, NO_ANSWER_WORDS_MS, REPROBE_WAIT_MS } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(5_000)
    r.asks[0]!.answer('probe-failed')
    await vi.advanceTimersByTimeAsync(NO_ANSWER_WORDS_MS - 5_000)
    expect(h.noAnswerWords).toHaveBeenCalledWith(true)
    expect(h.showSignIn).not.toHaveBeenCalled()
    expect(h.boot).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(REPROBE_WAIT_MS)
    r.asks[1]!.answer('app')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.noAnswerWords).toHaveBeenLastCalledWith(false)
    expect(h.boot).toHaveBeenCalledTimes(1)
    expect(store.get(ANSWER_KEY)).toBe('app')
  })

  it('first run answered within 10 s: no words at all', async () => {
    const { startSignInGate, NO_ANSWER_WORDS_MS } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(3_000)
    r.asks[0]!.answer('app')
    await vi.advanceTimersByTimeAsync(NO_ANSWER_WORDS_MS)
    expect(h.noAnswerWords).not.toHaveBeenCalled()
  })

  it('a browser last refused, with no answer now: the sign-in page with its "did not answer" line (D5)', async () => {
    store.set(ANSWER_KEY, 'sign-in')
    const { startSignInGate } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.boot).not.toHaveBeenCalled()
    // The sign-in page at once, before any answer; its "did not answer" line once a probe gets none.
    expect(h.showSignIn).toHaveBeenCalledWith(false)
    r.asks[0]!.answer('probe-failed')
    await vi.advanceTimersByTimeAsync(0)
    expect(h.showSignIn).toHaveBeenLastCalledWith(true)
    expect(h.noAnswerWords).not.toHaveBeenCalled()
  })

  it('a refusal heard before the console is up (another request, the socket) shows the sign-in page at once', async () => {
    const { startSignInGate, noteAuthRefusal } = await load()
    const h = host()
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.showSignIn).not.toHaveBeenCalled()
    noteAuthRefusal({ code: 'token_refused' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.showSignIn).toHaveBeenCalledWith(false)
    expect(store.get(ANSWER_KEY)).toBe('sign-in')
    // Its words never come: the page has its answer.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.noAnswerWords).not.toHaveBeenCalled()
    expect(h.boot).not.toHaveBeenCalled()
  })

  it('a probe that throws is no answer: it asks again', async () => {
    const { startSignInGate, REPROBE_WAIT_MS } = await load()
    const h = host()
    let calls = 0
    const resolve = () => { calls++; return calls === 1 ? Promise.reject(new Error('boom')) : Promise.resolve('app' as const) }
    startSignInGate(h, { resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(REPROBE_WAIT_MS)
    expect(calls).toBe(2)
    expect(h.boot).toHaveBeenCalledTimes(1)
  })

  it('a code being traded never boots on the stored answer: the trade answers first', async () => {
    store.set(ANSWER_KEY, 'app')
    const { startSignInGate } = await load()
    const h = host(true)
    const r = manualResolver()
    startSignInGate(h, { resolve: r.resolve, ...fakeTimers })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.boot).not.toHaveBeenCalled()
  })
})

describe('the real probe against a slow server', () => {
  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }

  it('a server answering in 8 s gets in on the second ask, with no sign-in page', async () => {
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(json(200, { kind: 'human' })), 8_000)
      init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('timed out', 'TimeoutError')) })
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { startSignInGate } = await load()
    const h = host()
    startSignInGate(h)
    await vi.advanceTimersByTimeAsync(5_000 + 4_000 + 8_000)
    expect(h.boot).toHaveBeenCalledTimes(1)
    expect(h.showSignIn).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(store.get(ANSWER_KEY)).toBe('app')
  })

  it('a busy or broken server (429, 5xx) is no answer, never a console and never "signed out"', async () => {
    for (const status of [429, 500, 503]) {
      vi.resetModules()
      page()
      vi.stubGlobal('fetch', vi.fn(async () => json(status, { error: 'busy' })))
      const { resolveSignInGate } = await import('../../web/src/api/sign-in-gate')
      expect(await resolveSignInGate(), String(status)).toBe('probe-failed')
    }
  })

  it('a 403 with the primary code is a refusal, as a 401 is', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(403, { code: 'not_paired' })))
    const { resolveSignInGate } = await import('../../web/src/api/sign-in-gate')
    expect(await resolveSignInGate()).toBe('sign-in')
  })
})
