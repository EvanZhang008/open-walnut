/**
 * A teardown that closes a store first ends the work its test set off (endKeptWork), never sleeps a
 * fixed time and hopes: 2026-12-22, a switch parked by task-move.test.ts looked at its session again
 * after the 30 ms its teardown slept, opened tasks.sqlite as the folder went, and failed a run on a busy
 * host. The looks of every TurnEndWait and a fork's title are kept work, so one call covers them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TurnEndWait } from '../../src/core/sessions/turn-end-wait'
import { endKeptWork } from '../helpers/end-kept-work'
import { callsOf } from '../helpers/source-calls'

const TESTS = path.resolve(__dirname, '..')
const CLOSES = /\bclose\w*Db\w*\(/
const SLEEPS = /setTimeout\(\w+, [\d_]+\)/

export const sleepsThenCloses = (source: string, file: string): boolean =>
  ['afterEach', 'afterAll'].flatMap((hook) => callsOf(source, hook, file)).some((c) => {
      const slept = c.search(SLEEPS)
      return slept >= 0 && slept < c.search(CLOSES)
    })

describe('a teardown that closes a store', () => {
  it('never sleeps a fixed time before it, in any test file', () => {
    const found: string[] = []
    for (const f of fs.readdirSync(TESTS, { recursive: true, encoding: 'utf8' })) {
      if (!f.endsWith('.test.ts') || f.includes('node_modules')) continue
      const s = fs.readFileSync(path.join(TESTS, f), 'utf8')
      // Parsed only where both words stand: few files have them.
      if (/\bafter(?:Each|All)\(/.test(s) && CLOSES.test(s) && SLEEPS.test(s) && sleepsThenCloses(s, f)) found.push(f)
    }
    expect(found, 'end the work instead: await endKeptWork() (tests/helpers/end-kept-work.ts); work it does not know becomes kept work (src/lib/kept-work.ts)').toEqual([])
  })

  it('the scan finds the shape, and leaves a sleep in a test alone', () => {
    const close = 'closeTaskDb();'
    expect(sleepsThenCloses(`afterEach(async () => { await new Promise((r) => setTimeout(r, 30)); ${close} })`, 'a.ts')).toBe(true)
    // A pause between tries at removing the folder, after the close, is no wait for work.
    expect(sleepsThenCloses(`afterEach(async () => { ${close} await new Promise((r) => setTimeout(r, 50)) })`, 'a.ts')).toBe(false)
    expect(sleepsThenCloses(`afterEach(() => { ${close} })\nit('x', async () => { await new Promise((r) => setTimeout(r, 30)) })`, 'a.ts')).toBe(false)
  })
})

describe('a wait for a turn\'s end', () => {
  afterEach(() => { vi.useRealTimers() })

  const waiter = (asked: () => Promise<{ askedAt: number } | null>, firstLookMs: number) => new TurnEndWait<object>({
    name: `teardown-guard-${firstLookMs}`, limits: { maxMs: 60_000, backgroundMs: 60_000 } as never, queue: false, firstLookMs,
    asked, act: async () => {},
  })

  it('a look still due is cancelled by a test\'s end, and its wait with it', async () => {
    const asked = vi.fn(async () => null)
    const w = waiter(asked, 300)
    w.watch('sid-due', {})
    await vi.waitFor(() => expect(w.has('sid-due')).toBe(true))
    await endKeptWork()
    expect(w.has('sid-due')).toBe(false)
    await w.settled()
    expect(asked).not.toHaveBeenCalled()
  })

  it('a look that runs is waited out by a test\'s end', async () => {
    let answer = (): void => {}
    const reading = new Promise<void>((r) => { answer = r })
    const w = waiter(async () => { await reading; return null }, 0)
    w.watch('sid-runs', {})
    let ended = false
    const end = endKeptWork().then(() => { ended = true })
    await new Promise((r) => setImmediate(r))
    expect(ended).toBe(false)
    answer()
    await end
    expect(w.has('sid-runs')).toBe(false)
  })
})
