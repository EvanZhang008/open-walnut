/**
 * The page script's first question to the background (packages/browser-extension/src/page-start.ts).
 * Safari can lose a `page-init` question. A script that asks only once then stays off for good, and
 * the popup's Fill does nothing on that tab until it is loaded again, so the script must ask again.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ASK_AGAIN_MS, LOST_MS, pageStarter } from '../../../packages/browser-extension/src/page-start'

type R = { ok: boolean; n?: number }
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A background that loses the first `lost` questions. */
function setup(lost: number, live = () => true) {
  let asked = 0
  const got: number[] = []
  const start = pageStarter<R>(async () => (++asked <= lost ? { ok: false } : { ok: true, n: asked }), (r) => r.ok, (r) => { got.push(r.n!) }, live)
  return { start, got, asked: () => asked }
}
const ALL = ASK_AGAIN_MS.reduce((a, b) => a + b, 0)

describe('the page script asks until the background answers', () => {
  it.each(ASK_AGAIN_MS.map((_, i) => i + 1))('%i question(s) lost: the next one starts the page', async (lost) => {
    const s = setup(lost)
    await s.start()
    expect(s.got).toEqual([])
    await vi.advanceTimersByTimeAsync(ALL + 10)
    expect(s.got).toEqual([lost + 1])
    await vi.advanceTimersByTimeAsync(ALL * 3)
    expect(s.asked()).toBe(lost + 1)
  })

  it('an answer at once is asked for once', async () => {
    const s = setup(0)
    await s.start()
    expect(s.got).toEqual([1])
    await vi.advanceTimersByTimeAsync(ALL * 3)
    expect(s.asked()).toBe(1)
  })

  it('a background that never answers is asked a few times, never for good; a later start asks at once', async () => {
    const s = setup(ASK_AGAIN_MS.length + 1)
    await s.start()
    await vi.advanceTimersByTimeAsync(ALL * 10)
    expect(s.asked()).toBe(ASK_AGAIN_MS.length + 1)
    await s.start()
    expect(s.got).toHaveLength(1)
  })

  it('a copy left behind by an update stops asking', async () => {
    const s = setup(9, () => false)
    await s.start()
    await vi.advanceTimersByTimeAsync(ALL * 3)
    expect(s.asked()).toBe(1)
  })

  it('a question whose promise never settles is lost too: the next one starts the page', async () => {
    let asked = 0
    const got: R[] = []
    const start = pageStarter<R>(() => (++asked === 1 ? new Promise(() => {}) : Promise.resolve({ ok: true, n: asked })), (r) => r.ok, (r) => { got.push(r) }, () => true)
    void start()
    await vi.advanceTimersByTimeAsync(LOST_MS + ASK_AGAIN_MS[0] + 10)
    expect(got).toEqual([{ ok: true, n: 2 }])
  })

  it('an answer that is only slow (a long vault list) starts the page, and nothing is asked after it', async () => {
    let asked = 0
    const got: R[] = []
    const start = pageStarter<R>(() => { asked++; return asked === 1 ? new Promise((r) => setTimeout(() => r({ ok: true, n: 1 }), LOST_MS + 500)) : Promise.resolve({ ok: true, n: asked }) }, (r) => r.ok, (r) => { got.push(r) }, () => true)
    void start()
    await vi.advanceTimersByTimeAsync((LOST_MS + ALL) * 3)
    expect(got).toEqual([{ ok: true, n: 1 }])
    expect(asked).toBe(1)
  })

  it('an answer to an older question never starts the page after a newer one did', async () => {
    const answers: Array<(r: R) => void> = []
    const got: R[] = []
    const start = pageStarter<R>(() => new Promise((r) => { answers.push(r) }), (r) => r.ok, (r) => { got.push(r) }, () => true)
    void start(); void start()
    answers[1]({ ok: true, n: 2 }); answers[0]({ ok: true, n: 1 })
    await vi.advanceTimersByTimeAsync(ALL * 2)
    expect(got).toEqual([{ ok: true, n: 2 }])
  })
})

describe('the content script (read from its source)', () => {
  const content = fs.readFileSync(path.join(process.cwd(), 'packages/browser-extension/src/content.ts'), 'utf8')
  it('asks `page-init` for its start only through the starter', () => {
    const line = content.split('\n').filter((l) => /type: 'page-init', top:/.test(l))
    expect(line).toHaveLength(1)
    expect(line[0]).toContain('pageStarter(')
  })
  // The class: every message that refuses while the script is off, for something the person asked for, starts it first.
  it('every case that refuses while off is one that starts the script first', () => {
    const cases = content.slice(content.indexOf('function onAsked(')).split(/\n    case '/).slice(1)
    const refuses = cases.filter((c) => /fillsHere\([^)]*\)\) \{ sendResponse|if \(cs\.off \|\|[^\n]*sendResponse/.test(c.split('\n    case ')[0])).map((c) => c.slice(0, c.indexOf("'")))
    const first = /STARTS_FIRST = new Set\(\[([^\]]*)\]/.exec(content)![1].match(/[\w-]+/g)
    expect(refuses.sort()).toEqual([...first!].sort())
  })
})
