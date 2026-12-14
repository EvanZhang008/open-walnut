/**
 * Experiment threads_list_hidden reaches the history parse as an argument (the server's copy of the
 * switch, src/core/sessions/thread-list-switch.ts), and every cache of a parse keys on it
 * (src/core/session-history.ts cacheKey, src/core/history-disk-cache.ts): a flip parses again, and
 * off after on answers today's rows byte for byte, from memory and from the disk cache. The growth
 * path never joins a tail parsed with one value to a prefix parsed with the other.
 *
 * Against the real read pipeline over a temp CLAUDE_HOME and disk cache; the daemon reader is the
 * local mock. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-history-list-hidden', {
  HISTORY_CACHE_DIR: path.join(os.tmpdir(), `walnut-history-list-hidden-${Date.now()}-${Math.random().toString(36).slice(2)}`, 'cache', 'history'),
}))
vi.mock('../../src/core/daemon-file-reader.js', async () => {
  const { mockLocalDaemonReader } = await import('../helpers/mock-local-daemon-reader.js')
  return mockLocalDaemonReader()
})

import { CLAUDE_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js'
import {
  encodeProjectPath,
  parseSessionMessages,
  readSessionHistory,
  getCachedSessionHistory,
  _resetHistoryCacheForTesting,
  _historyCacheStateForTesting,
} from '../../src/core/session-history.js'
import { flushHistoryCacheWrites, readHistoryCache, writeHistoryCache } from '../../src/core/history-disk-cache.js'
import { _setThreadListHiddenForTest } from '../../src/core/sessions/thread-list-switch.js'

const CWD = '/tmp/list-hidden-project'
const opts = { skipSubagents: true }
const LIST = 'The beds are dug.\n\nth-00000000aa01: needs | wire or wood for the trellis | unknown\nth-00000000aa02: answered | title Seed order | seeds ordered | unknown'

beforeEach(async () => {
  await fs.rm(CLAUDE_HOME, { recursive: true, force: true })
  await fs.rm(HISTORY_CACHE_DIR, { recursive: true, force: true })
  await fs.mkdir(HISTORY_CACHE_DIR, { recursive: true })
  await fs.mkdir(CLAUDE_HOME, { recursive: true })
  _resetHistoryCacheForTesting()
  _setThreadListHiddenForTest(false)
})
afterEach(async () => {
  _setThreadListHiddenForTest(false)
  flushHistoryCacheWrites()
  await new Promise((r) => setTimeout(r, 20))
  await fs.rm(CLAUDE_HOME, { recursive: true, force: true }).catch(() => {})
})
afterAll(async () => {
  await fs.rm(path.dirname(path.dirname(HISTORY_CACHE_DIR)), { recursive: true, force: true }).catch(() => {})
})

const jsonl = (sid: string) => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)
async function write(sid: string, lines: unknown[]) {
  await fs.mkdir(path.dirname(jsonl(sid)), { recursive: true })
  await fs.writeFile(jsonl(sid), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}
async function append(sid: string, lines: unknown[]) {
  await fs.appendFile(jsonl(sid), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const t = new Date(Date.now() + 2_000 + Math.floor(Math.random() * 50_000))
  await fs.utimes(jsonl(sid), t, t)
}
let n = 0
const at = () => new Date(Date.UTC(2026, 11, 14, 9, 0, n)).toISOString()
const user = (text: string) => ({ type: 'user', uuid: `u-${++n}`, timestamp: at(), message: { role: 'user', content: text } })
const reply = (text: string) => ({ type: 'assistant', uuid: `a-${++n}`, timestamp: at(), message: { id: `msg_${n}`, role: 'assistant', content: [{ type: 'text', text }] } })
const texts = (rows: Array<{ role: string; text: string }>) => rows.filter((m) => m.role === 'assistant').map((m) => m.text)
const cold = async (sid: string, on: boolean) => parseSessionMessages(await fs.readFile(jsonl(sid), 'utf8'), on ? { threadListHidden: true } : undefined)

describe('threads_list_hidden: the history cache keys on the switch', () => {
  it('in memory: off, on, off again parses again each time, and off after on is today\'s rows byte for byte', async () => {
    const sid = 'aaaaaaaa-1111-4111-8111-000000000001'
    await write(sid, [user('How is the garden?'), reply(LIST)])
    const off = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(texts(off).join('\n')).toContain('th-00000000aa01')

    _setThreadListHiddenForTest(true)
    const on = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(texts(on)).toEqual(['The beds are dug.'])
    // Two entries, one per value: the off one is not overwritten by the on parse.
    expect(_historyCacheStateForTesting().keys.sort()).toEqual([sid, `${sid}#lh`])

    _setThreadListHiddenForTest(false)
    const again = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(JSON.stringify(again)).toBe(JSON.stringify(off))
    expect(JSON.stringify(again)).toBe(JSON.stringify(await cold(sid, false)))
  })

  it('the degraded copy right after a flip: the parse read the other way, never none (review r3)', async () => {
    const sid = 'aaaaaaaa-1111-4111-8111-000000000005'
    await write(sid, [user('How is the garden?'), reply(LIST)])
    const off = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    _setThreadListHiddenForTest(true)
    // No read with it on yet (its host is down): the copy parsed off answers.
    expect(JSON.stringify(getCachedSessionHistory(sid))).toBe(JSON.stringify(off))
    const on = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(texts(on)).toEqual(['The beds are dug.'])
    // Once read on, that parse answers first.
    expect(JSON.stringify(getCachedSessionHistory(sid))).toBe(JSON.stringify(on))
    _setThreadListHiddenForTest(false)
    expect(JSON.stringify(getCachedSessionHistory(sid))).toBe(JSON.stringify(off))
  })

  it('from the disk cache: an entry parsed on never answers a read off after a restart', async () => {
    const sid = 'aaaaaaaa-1111-4111-8111-000000000002'
    await write(sid, [user('How is the garden?'), reply(LIST)])
    _setThreadListHiddenForTest(true)
    const on = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(texts(on)).toEqual(['The beds are dug.'])
    // The read queues its disk write a tick after it returns: flush until it is there.
    await vi.waitFor(async () => (flushHistoryCacheWrites(), expect((JSON.parse(await fs.readFile(path.join(HISTORY_CACHE_DIR, `${sid}.json`), 'utf8'))).listHidden).toBe(true)))

    // A restart: memory gone, the disk entry is the parse with it on.
    _resetHistoryCacheForTesting()
    _setThreadListHiddenForTest(false)
    const off = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(JSON.stringify(off)).toBe(JSON.stringify(await cold(sid, false)))
    expect(texts(off).join('\n')).toContain('th-00000000aa01')
    // Written off, the entry is today's shape: no field for the switch.
    await vi.waitFor(async () => (flushHistoryCacheWrites(), expect('listHidden' in JSON.parse(await fs.readFile(path.join(HISTORY_CACHE_DIR, `${sid}.json`), 'utf8'))).toBe(false)))
  })

  it('growth: a tail appended after a flip is never joined to a prefix parsed with the other value', async () => {
    const sid = 'aaaaaaaa-1111-4111-8111-000000000003'
    await write(sid, [user('How is the garden?'), reply(LIST)])
    await readSessionHistory(sid, CWD, undefined, undefined, opts)
    _setThreadListHiddenForTest(true)
    await append(sid, [user('And the lights?'), reply(`Wired.\n\nth-00000000aa04: done | garden lights | unknown\nth-00000000aa01: needs | trellis | unknown`)])
    const on = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(JSON.stringify(on)).toBe(JSON.stringify(await cold(sid, true)))
    // Grown again with the switch still on: the incremental tail parses on, as its prefix did.
    await append(sid, [user('Water?'), reply('Watered.\n\nth-00000000aa06: done | water | unknown\nth-00000000aa01: needs | trellis | unknown')])
    const grown = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(JSON.stringify(grown)).toBe(JSON.stringify(await cold(sid, true)))
    expect(texts(grown).join('\n')).not.toContain('th-')

    // Off again, after growth while on: the off entry is stale, so the read is today's whole parse.
    _setThreadListHiddenForTest(false)
    await append(sid, [user('Done?'), reply('Yes.')])
    const off = await readSessionHistory(sid, CWD, undefined, undefined, opts)
    expect(JSON.stringify(off)).toBe(JSON.stringify(await cold(sid, false)))
    expect(texts(off).join('\n')).toContain('th-00000000aa06')
  })
})

describe('threads_list_hidden: readHistoryCache answers only the value it was written with', () => {
  it('a pending write and a written file both miss for the other value', async () => {
    const sid = 'aaaaaaaa-1111-4111-8111-000000000004'
    const rows = [{ role: 'assistant' as const, text: 'The beds are dug.', timestamp: '2026-12-14T09:00:00.000Z' }]
    writeHistoryCache(sid, rows, 1, undefined, 10, undefined, true)
    expect(await readHistoryCache(sid)).toBeNull()
    expect((await readHistoryCache(sid, true))?.messages).toEqual(rows)
    flushHistoryCacheWrites()
    await vi.waitFor(() => fs.access(path.join(HISTORY_CACHE_DIR, `${sid}.json`)))
    expect(await readHistoryCache(sid, false)).toBeNull()
    expect((await readHistoryCache(sid, true))?.messages).toEqual(rows)

    writeHistoryCache(sid, rows, 2, undefined, 10)
    flushHistoryCacheWrites()
    await vi.waitFor(async () => expect((await readHistoryCache(sid))?.messages).toEqual(rows))
    expect(await readHistoryCache(sid, true)).toBeNull()
  })
})
