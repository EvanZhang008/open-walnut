/**
 * A process that ends in the middle of a turn never says that turn finished: every exit handler's own
 * SESSION_RESULT carries `processDied` unless a result of that turn was read (tests/e2e/cut-turn-lost-host.test.ts
 * has the case and what follows from it). A new exit handler, or one that says a turn's end by itself, fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cut-turn-says-so'))

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js'
import { setStartDeathHandler } from '../../src/core/sessions/start-recovery.js'
import { noteHostLinkDown, noteHostLinkUp } from '../../src/providers/host-link-ledger.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

interface Inner {
  [key: string]: unknown
  handleQuietProcessExit(): void
  handleProcessDeath(): void
  handleStreamLine(line: string, v?: number): void
}
const HANDLERS = ['handleQuietProcessExit', 'handleProcessDeath'] as const
const order: string[] = []
let results: Array<Record<string, unknown>> = []
let offers: Array<[string, number]> = []
let n = 0

function midTurn(over: Record<string, unknown> = {}): Inner {
  const s = new ClaudeCodeSession('', 'proj', '/bin/true') as unknown as Inner
  Object.assign(s, {
    claudeSessionId: `cut-${++n}`, _host: 'pier', _active: true, _processStatus: 'running', pid: 4242, _readOffset: 700, _exitCode: 0,
    _transport: { isRemote: true, hasPipe: false, fileSize: 700, imageCache: new Map(), processInbound: (t: string) => t, renameForSession: () => {}, deletePipe: () => {}, stopTail: () => {}, flushTail: () => {}, writeRaw: () => true },
    ...over,
  })
  return s
}
const resultLine = (sid: unknown): string => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_ms: 5, result: 'done', session_id: sid, total_cost_usd: 0.01, usage: {} })

beforeEach(() => {
  results = []; offers = []; order.length = 0
  for (const name of ['persistSessionRecord', 'refreshAppliedSettings', 'getContextUsage', 'getModelCatalog']) {
    vi.spyOn(ClaudeCodeSession.prototype as never, name as never).mockResolvedValue(null as never)
  }
  bus.subscribe('main-ai', (e) => { if (e.name === EventNames.SESSION_RESULT) { order.push('result'); results.push(e.data as Record<string, unknown>) } })
  setStartDeathHandler({ take: () => false, withdraw: () => {}, owns: () => false, takeCut: (sid, readTo) => { order.push('offer'); offers.push([sid, readTo]); return true } })
})
afterEach(async () => {
  noteHostLinkUp('pier')
  setStartDeathHandler(null)
  await endKeptWork()
  bus.clear()
  vi.restoreAllMocks()
})

describe.each(HANDLERS)('%s', (handler) => {
  it('says a turn with no result was cut', () => {
    midTurn()[handler]()
    expect(results).toMatchObject([{ isError: false, processDied: true }])
  })

  it('after the turn\'s result says nothing more', () => {
    const s = midTurn()
    s.handleStreamLine(resultLine(s.claudeSessionId), 800)
    s[handler]()
    expect(results).toHaveLength(1)
    expect(results[0].processDied).toBeUndefined()
  })

  it('offers the turn to restart recovery before its end is said, only when the host was out of contact', () => {
    midTurn({ _host: 'inland' })[handler]()
    expect(offers).toEqual([])
    noteHostLinkDown('pier', Date.now() - 60_000)
    order.length = 0
    const s = midTurn()
    s[handler]()
    expect(offers).toEqual([[s.claudeSessionId, 700]])
    expect(order).toEqual(['offer', 'result'])
  })
})

describe('a quiet exit that cut no turn', () => {
  it('completes a turn whose result waited for background work, as that result said', () => {
    midTurn({ _deferredOutcome: { isError: false, resultText: 'done' } }).handleQuietProcessExit()
    expect(results).toHaveLength(1)
    expect(results[0].processDied).toBeUndefined()
  })

  it('is no cut turn while a person\'s Stop is on its way, and is one after an old Stop', () => {
    midTurn({ _stopByPerson: true, _interruptPromise: Promise.resolve() }).handleQuietProcessExit()
    midTurn({ _stopByPerson: true }).handleQuietProcessExit()
    expect(results.map((r) => r.processDied)).toEqual([undefined, true])
  })

  it('is no cut turn with no turn open', () => {
    midTurn({ _processStatus: 'idle' }).handleQuietProcessExit()
    expect(results.every((r) => r.processDied === undefined)).toBe(true)
  })
})

describe('the end of a cut turn read afterwards', () => {
  it('counts once, and only past what was read when the process was found gone', () => {
    const s = midTurn()
    s.handleQuietProcessExit()
    s.handleStreamLine(resultLine(s.claudeSessionId), 650)
    expect(results).toHaveLength(1)
    s.handleStreamLine(resultLine(s.claudeSessionId), 900)
    s.handleStreamLine(resultLine(s.claudeSessionId), 900)
    expect(results.map((r) => r.processDied)).toEqual([true, undefined])
  })
})

it('every exit handler is held to it', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/providers/claude-code-session.ts'), 'utf-8')
  const named = [...src.matchAll(/^ {2}private (handle\w*(?:Exit|Death))\(/gm)].map((m) => m[1]).sort()
  // handleRemoteProcessExit says a session:error, never a result.
  expect(named).toEqual([...HANDLERS, 'handleRemoteProcessExit'].sort())
  const at = src.indexOf('  private handleRemoteProcessExit(')
  expect(src.slice(at, src.indexOf('\n  }\n', at))).not.toContain('SESSION_RESULT')
})
