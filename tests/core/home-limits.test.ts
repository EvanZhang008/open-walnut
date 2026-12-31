/**
 * src/core/home-limits.ts: the bounds on the data home's caches and logs, with made-up files in a
 * temp home.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-home-limits'))

import { HOOK_LOG_FILE, WALNUT_HOME } from '../../src/constants.js'
import {
  cutHookErrors, limitDiffSummaries, limitHomeStores, limitSessionChanges, trimSwitchLogs,
} from '../../src/core/home-limits.js'
import { DAY_MS } from '../../src/lib/folder-limit.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../src/lib/leader-clocks.js'

beforeEach(() => { fs.mkdirSync(WALNUT_HOME, { recursive: true }) })
afterEach(() => { resumeLeaderClocks(); fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

function put(rel: string, ageDays: number, size = 10): string {
  const file = path.join(WALNUT_HOME, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, Buffer.alloc(size, 97))
  const t = new Date(Date.now() - ageDays * DAY_MS)
  fs.utimesSync(file, t, t)
  return file
}
const names = (rel: string) => fs.readdirSync(path.join(WALNUT_HOME, rel)).sort()

describe.each([
  ['cache/session-changes', limitSessionChanges],
  ['cache/diff-summaries', limitDiffSummaries],
] as const)('%s', (rel, limit) => {
  it('drops what nobody used for 180 days, and keeps the young and foreign names', async () => {
    put(`${rel}/aaaa.json`, 181)
    put(`${rel}/bbbb@host-1.json`, 181)
    put(`${rel}/cccc.json.tmp-12`, 181)
    put(`${rel}/dddd.json`, 179)
    put(`${rel}/read me.txt`, 400)
    expect((await limit()).files).toBe(3)
    expect(names(rel)).toEqual(['dddd.json', 'read me.txt'])
  })

  it('past the size, the least recently used goes first', async () => {
    put(`${rel}/aaaa.json`, 3, 600)
    put(`${rel}/bbbb.json`, 2, 600)
    put(`${rel}/cccc.json`, 1, 300)
    expect(await limit(WALNUT_HOME, 1_000)).toEqual({ files: 1, bytes: 600 })
    expect(names(rel)).toEqual(['bbbb.json', 'cccc.json'])
  })
})

describe('hook-errors.log', () => {
  it('keeps its newest whole lines past the size, and is left alone under it', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `[2026-06-01] hook ${1000 + i}: failed\n`)
    fs.writeFileSync(HOOK_LOG_FILE, lines.join(''))
    expect((await cutHookErrors(HOOK_LOG_FILE, 1_000_000)).files).toBe(0)
    expect((await cutHookErrors(HOOK_LOG_FILE, 1_000, 500)).files).toBe(1)
    const kept = fs.readFileSync(HOOK_LOG_FILE, 'utf8')
    expect(lines.join('').endsWith(kept)).toBe(true)
    expect(kept.startsWith('[')).toBe(true)
    expect(kept.length).toBeLessThanOrEqual(500)
    expect(kept.length).toBeGreaterThan(400)
  })
})

describe('local/leader-switch', () => {
  it('a long server log keeps its newest part beside it; the records of the switch stay', async () => {
    const log = put('local/leader-switch/server-leader.log', 0, 900)
    fs.appendFileSync(log, 'the end')
    put('local/leader-switch/server-trial.log', 0, 50)
    put('local/leader-switch/history.json', 900, 5_000)
    expect(await trimSwitchLogs(WALNUT_HOME, 500, 100)).toEqual({ files: 1, bytes: 807 })
    expect(fs.statSync(log).size).toBe(0)
    expect(fs.readFileSync(`${log}.1`, 'utf8')).toMatch(/^a{93}the end$/)
    expect(names('local/leader-switch')).toEqual(['history.json', 'server-leader.log', 'server-leader.log.1', 'server-trial.log'])
  })

  it('never empties a file a link points at', async () => {
    const outside = put('elsewhere.txt', 0, 900)
    fs.mkdirSync(path.join(WALNUT_HOME, 'local', 'leader-switch'), { recursive: true })
    fs.symlinkSync(outside, path.join(WALNUT_HOME, 'local', 'leader-switch', 'server-leader.log'))
    expect((await trimSwitchLogs(WALNUT_HOME, 500, 100)).files).toBe(0)
    expect(fs.statSync(outside).size).toBe(900)
  })
})

describe('limitHomeStores', () => {
  it('bounds the stores of an empty home, and of one with old files', async () => {
    await limitHomeStores()
    const old = put('cache/session-changes/aaaa.json', 200)
    await limitHomeStores()
    expect(fs.existsSync(old)).toBe(false)
  })

  it('one store that fails neither throws nor stops the next', async () => {
    const next = vi.fn(async () => ({ files: 1, bytes: 1 }))
    await limitHomeStores([['bad', async () => { throw new Error('no') }], ['next', next]])
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('a store that never answers is given up, and the next one goes on', async () => {
    const next = vi.fn(async () => ({ files: 0, bytes: 0 }))
    await limitHomeStores([['away', () => new Promise(() => {})], ['next', next]], 20)
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('writes nothing once a leader switch stopped this home', async () => {
    const old = put('cache/session-changes/aaaa.json', 200)
    stopLeaderClocks()
    await limitHomeStores()
    expect(fs.existsSync(old)).toBe(true)
  })
})
