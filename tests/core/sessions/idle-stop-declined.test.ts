/**
 * The idle reap's memory of refused stops (src/core/sessions/idle-stop-declined.ts), on its own:
 * a lasting hold is never shortened by a passing refusal of the same process, a lasting refusal is
 * said once per process even across a passing one, and a prune that drops something writes the file.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { IdleStopDeclined, IDLE_REAP_RETRY_BACKOFF_MS, IDLE_REAP_LASTING_BACKOFF_MS } from '../../../src/core/sessions/idle-stop-declined.js'

const MIN = 60_000
const T0 = 1_800_000_000_000
let dir: string
let file: string

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-idle-declined-'))
  file = path.join(dir, 'cache', 'idle-stop-declined.json')
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const onDisk = () => JSON.parse(fs.readFileSync(file, 'utf8')).sessions as Record<string, Record<string, unknown>>

describe('IdleStopDeclined', () => {
  it('a passing refusal of a process under a lasting hold keeps the hold', async () => {
    const d = new IdleStopDeclined(file)
    await d.load(T0)
    expect((await d.note('s1', 4242, true, T0)).retryInMs).toBe(IDLE_REAP_LASTING_BACKOFF_MS)
    const passing = await d.note('s1', 4242, false, T0 + 10 * MIN)
    expect(passing.retryInMs).toBe(IDLE_REAP_LASTING_BACKOFF_MS - 10 * MIN)
    expect(d.holds('s1', 4242, T0 + IDLE_REAP_RETRY_BACKOFF_MS + 11 * MIN)).toBe(true)
    expect(onDisk().s1).toMatchObject({ pid: 4242, at: T0, lasting: true })
  })

  it('a lasting refusal is said once per process, also after a passing one replaced it', async () => {
    const d = new IdleStopDeclined(file)
    await d.load(T0)
    expect((await d.note('s1', 4242, true, T0)).say).toBe(true)
    // Past the hold, the daemon answers a passing refusal (a turn), then the lasting one again.
    await d.note('s1', 4242, false, T0 + IDLE_REAP_LASTING_BACKOFF_MS + MIN)
    const again = new IdleStopDeclined(file) // a restart in between
    await again.load(T0 + IDLE_REAP_LASTING_BACKOFF_MS + 2 * MIN)
    expect((await again.note('s1', 4242, true, T0 + IDLE_REAP_LASTING_BACKOFF_MS + 40 * MIN)).say).toBe(false)
    // Another process of the session is said again.
    expect((await again.note('s1', 4243, true, T0 + IDLE_REAP_LASTING_BACKOFF_MS + 41 * MIN)).say).toBe(true)
  })

  it('a passing refusal holds its 30 minutes, and a tick end that drops it writes the file', async () => {
    const d = new IdleStopDeclined(file)
    await d.load(T0)
    await d.note('s1', 4242, false, T0)
    expect(d.holds('s1', 4242, T0 + IDLE_REAP_RETRY_BACKOFF_MS - MIN)).toBe(true)
    expect(d.holds('s1', 4242, T0 + IDLE_REAP_RETRY_BACKOFF_MS)).toBe(false)
    expect(onDisk().s1).toBeDefined()
    await d.tidy(T0 + IDLE_REAP_RETRY_BACKOFF_MS + MIN)
    expect(onDisk().s1).toBeUndefined()
  })

  it('an unreadable or foreign file starts empty', async () => {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ v: 1, sessions: { s1: { pid: 'x', at: T0, lasting: true }, s2: { pid: 1, at: T0, lasting: true } } }))
    const d = new IdleStopDeclined(file)
    await d.load(T0 + MIN)
    expect(d.holds('s1', 4242, T0 + MIN)).toBe(false)
    expect(d.holds('s2', 1, T0 + MIN)).toBe(false)
  })
})
