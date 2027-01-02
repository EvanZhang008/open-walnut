/**
 * The parsed-transcript caches let go of what nobody read for a while (src/core/history-cache-idle.ts):
 * the parse cache, the answers kept from hosts, the parsed windows and the tail windows. Each keeps
 * the entry read last, whatever its age, and a pressure shed reaches the parsed windows too.
 * Guard: remove an idle age or the shed and the matching test here fails.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-history-cache-idle'))

import {
  HISTORY_CACHE_IDLE_MS, HISTORY_CACHE_WINDOWED_IDLE_MS, _historyCacheGetForTesting, _historyCacheSetForTesting, _historyCacheStateForTesting,
  _resetHistoryCacheForTesting, dropIdleHistoryCache, setHistoryCacheShedding,
} from '../../src/core/session-history.js'
import {
  PARSED_WINDOW_IDLE_MS, _resetParsedWindowsForTests, dropIdleParsedWindows, keepParsedWindow, keptParsedWindow, parsedWindowKey, parsedWindowsState,
} from '../../src/core/history-window-parsed.js'
import {
  TAIL_WINDOW_IDLE_MS, _resetTailWindowsForTesting, dropIdleTailWindows, readTailWindowRead, tailWindowsUse, type TailReader,
} from '../../src/core/history-tail-window.js'
import {
  KEPT_ANSWER_IDLE_MS, KEPT_ONE_OFF_IDLE_MS, _readHistoryHereForTesting, _resetHostHistoryReadsForTesting, dropIdleKeptHostHistory,
  keptHostHistoryUse, noteHostReadsHistory, setHostHistoryCaller, viaJudgingHost,
} from '../../src/core/sessions/host-history-reads.js'
import { _resetJudgeOfForTesting, noteHostJudged } from '../../src/core/sessions/judge-of.js'
import { describeHistoryCaches, sweepIdleHistoryCaches } from '../../src/core/history-cache-idle.js'
import type { SessionHistoryMessage } from '../../src/core/session-history.js'

const MIN = 60_000
const later = (ms: number) => Date.now() + ms + 1_000

const msg = (text: string): SessionHistoryMessage => ({ role: 'user', text, timestamp: '2026-11-30T08:00:00Z' } as SessionHistoryMessage)
const entry = (chars: number, windowed = false) => ({ mtimeMs: 1, messages: [msg('Acme kickoff')], approxChars: chars, ...(windowed ? { windowed: true } : {}) })

beforeEach(async () => {
  _resetHistoryCacheForTesting()
  _resetParsedWindowsForTests()
  _resetTailWindowsForTesting()
  _resetJudgeOfForTesting()
  await _resetHostHistoryReadsForTesting()
})

describe('parse cache', () => {
  it('drops a whole parse unread for its idle age and a windowed one only after its longer age, never the newest', () => {
    _historyCacheSetForTesting('whole', entry(100))
    _historyCacheSetForTesting('windowed', entry(100, true))
    _historyCacheSetForTesting('newest', entry(100))
    expect(dropIdleHistoryCache(later(HISTORY_CACHE_IDLE_MS - 5 * MIN))).toBe(0)
    expect(dropIdleHistoryCache(later(HISTORY_CACHE_IDLE_MS))).toBe(1)
    expect(_historyCacheStateForTesting().keys).toEqual(['windowed', 'newest'])
    expect(dropIdleHistoryCache(later(HISTORY_CACHE_WINDOWED_IDLE_MS * 10))).toBe(1)
    expect(_historyCacheStateForTesting().keys).toEqual(['newest'])
    expect(_historyCacheStateForTesting().chars).toBe(100)
  })

  it('a read renews an entry: the polled session stays however old its parse is', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const start = Date.parse('2026-11-30T08:00:00Z')
      vi.setSystemTime(start)
      _historyCacheSetForTesting('polled', entry(100))
      _historyCacheSetForTesting('forgotten', entry(100))
      _historyCacheSetForTesting('forgotten-too', entry(100))
      vi.setSystemTime(start + HISTORY_CACHE_IDLE_MS * 2 / 3)
      expect(_historyCacheGetForTesting('polled')).toBeDefined()
      _historyCacheSetForTesting('fresh', entry(100))
      vi.setSystemTime(start + HISTORY_CACHE_IDLE_MS * 4 / 3)
      expect(dropIdleHistoryCache()).toBe(2)
      expect(_historyCacheStateForTesting().keys).toEqual(['polled', 'fresh'])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('kept host answers', () => {
  const SID = '60000000-0000-4000-8000-0000000000b1'
  const HOST = 'devbox'
  const answered = (member: string) => ({ k: 'full', version: `v-${member}`, chars: 1_000, wire: { k: 'v', value: { member } } })

  async function readAll(): Promise<void> {
    _readHistoryHereForTesting(false)
    setHostHistoryCaller(async (_host, body) => answered(body.member))
    noteHostReadsHistory(HOST, 'answers')
    noteHostJudged(SID, HOST)
    for (const [member, args] of [['readSessionHistoryRange', [0, 10]], ['readSessionHistoryTail', [4096, {}]], ['readSessionBody', [100]], ['extractPlanContent', []]] as const) {
      await viaJudgingHost(SID, HOST, member, [...args], async () => null)
    }
  }
  const held = () => [...keptHostHistoryUse().byMember.keys()].sort()

  it('a reader asked once per exact arguments goes in minutes, a polled one only after half an hour, the newest never', async () => {
    await readAll()
    expect(held()).toEqual(['extractPlanContent', 'readSessionBody', 'readSessionHistoryRange', 'readSessionHistoryTail'])
    expect(dropIdleKeptHostHistory(later(KEPT_ONE_OFF_IDLE_MS))).toBe(2)
    expect(held()).toEqual(['extractPlanContent', 'readSessionHistoryTail'])
    expect(dropIdleKeptHostHistory(later(KEPT_ANSWER_IDLE_MS - KEPT_ONE_OFF_IDLE_MS))).toBe(0)
    expect(dropIdleKeptHostHistory(later(KEPT_ANSWER_IDLE_MS))).toBe(1)
    expect(held()).toEqual(['extractPlanContent'])
  })

  it('the memory sample names what is kept by reader', async () => {
    await readAll()
    expect(await describeHistoryCaches()).toContain('kept [')
    expect(await describeHistoryCaches()).toContain('readSessionHistoryRange:1/0MB')
  })
})

describe('parsed windows', () => {
  const FILE = '__local__\u0000/home/acme/.claude/projects/x/s.jsonl\u0000ino-7:1700000000'
  const MB = 1024 * 1024
  const keyOf = (n: number) => parsedWindowKey(FILE, n * 4 * MB, (n + 1) * 4 * MB, [])

  it('drops a window unread for its idle age, keeps the newest', () => {
    keepParsedWindow(keyOf(0), [msg('old page')], 4 * MB)
    keepParsedWindow(keyOf(1), [msg('newest page')], 4 * MB)
    expect(dropIdleParsedWindows(later(PARSED_WINDOW_IDLE_MS - MIN))).toBe(0)
    expect(dropIdleParsedWindows(later(PARSED_WINDOW_IDLE_MS))).toBe(1)
    expect(keptParsedWindow(keyOf(0))).toBeUndefined()
    expect(keptParsedWindow(keyOf(1))).toHaveLength(1)
    expect(dropIdleParsedWindows(later(PARSED_WINDOW_IDLE_MS * 100))).toBe(0)
  })

  it('memory pressure cuts them to a quarter of the budget (the parse cache had no say over them before)', () => {
    for (let n = 0; n < 4; n++) keepParsedWindow(keyOf(n), [msg(`window ${n}`)], 5 * MB)
    expect(parsedWindowsState().entries).toBe(4)
    const shed = setHistoryCacheShedding(true)
    expect(shed.windowsDropped).toBe(parsedWindowsState().stats.drops.shed)
    expect(parsedWindowsState().entries).toBe(1)
    expect(keptParsedWindow(keyOf(3))).toHaveLength(1)
    setHistoryCacheShedding(false)
    for (let n = 0; n < 4; n++) keepParsedWindow(keyOf(n), [msg(`window ${n}`)], 5 * MB)
    expect(parsedWindowsState().entries).toBe(4)
  })
})

describe('tail windows', () => {
  /** A file in memory, read to EOF the way the daemon reader reads it. */
  const file = (text: string): TailReader & { st: () => { mtimeMs: number; size: number } } => {
    const data = Buffer.from(text)
    return {
      st: () => ({ mtimeMs: 1, size: data.length }),
      async readFileRangeBuffer(_p: string, start: number) { return { buf: Buffer.from(data.subarray(start)), fileSize: data.length } },
    }
  }
  const parse = async (t: string) => t.split('\n').filter(Boolean)

  it('drops a window unread for its idle age, keeps the newest', async () => {
    const f = file('{"n":1}\n{"n":2}\n')
    await readTailWindowRead('old', f, '/a.jsonl', f.st(), 1000, parse)
    await readTailWindowRead('new', f, '/b.jsonl', f.st(), 1000, parse)
    expect(tailWindowsUse().entries).toBe(2)
    expect(dropIdleTailWindows(later(TAIL_WINDOW_IDLE_MS - MIN))).toBe(0)
    expect(dropIdleTailWindows(later(TAIL_WINDOW_IDLE_MS))).toBe(1)
    expect(tailWindowsUse().entries).toBe(1)
    expect(dropIdleTailWindows(later(TAIL_WINDOW_IDLE_MS * 100))).toBe(0)
  })
})

describe('the sweep', () => {
  it('runs every cache at one time', async () => {
    _historyCacheSetForTesting('a', entry(10))
    _historyCacheSetForTesting('b', entry(10))
    keepParsedWindow('w1', [msg('x')], 10)
    keepParsedWindow('w2', [msg('y')], 10)
    const out = await sweepIdleHistoryCaches(later(3 * 60 * 60_000))
    expect(out).toMatchObject({ parsed: 1, windows: 1, kept: 0, tail: 0 })
  })
})
