/**
 * A test that starts the search wiring controls its first pass (src/core/search/wiring.ts
 * startSearchV2Wiring, SearchV2WiringOptions.firstPassDelayMs), never races its 15 s wall clock.
 *
 * The first pass of an index that started empty rebuilds it from its sources (tasks, sessions,
 * files), and its forced thread sweep syncs every node the thread index holds, so a document written
 * into either index with no source behind it can be gone after it. That is the product's intent: the
 * index is a copy of its sources. A test that came 15 s into its run (2026-12-15,
 * thread-index-isolation at a load of 124: 133 documents, then 14) found its own documents dropped by
 * a pass it never asked for. So:
 *   - each test call of startSearchV2Wiring names the delay as null (no timer: the test runs it with
 *     firstPass()) or 0, or runs in a block (its it/test/beforeEach/beforeAll) that put setTimeout on
 *     a test clock first;
 *   - a test file that boots the server (startServer) and writes documents into its search or thread
 *     index directly names the server's delay the same way (ServerOptions.searchFirstPassDelayMs).
 * Not covered: a test that writes documents through a name the scan does not follow back to
 * getSearchV2Index() or getThreadSearchIndex() (a helper in another file, an index passed in).
 *
 * Real: the search wiring and its index. Mocked: constants.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-wiring-first-pass-control'))

import { EventBus } from '../../../src/core/event-bus.js'
import { searchFirstPassPending } from '../../../src/core/search/first-pass.js'
import { getSearchV2Index, resetSearchV2IndexForTests, startSearchV2Wiring, type SearchV2Wiring } from '../../../src/core/search/wiring.js'

let wiring: SearchV2Wiring | null = null
afterEach(async () => {
  await wiring?.stop()
  wiring = null
  vi.restoreAllMocks()
})

/** The text between the parentheses of the call whose `(` is at `open`, across lines. */
function argsAt(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open + 1, i)
  }
  return src.slice(open + 1)
}

const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length
const BLOCK = /^\s*(?:it|test|beforeEach|beforeAll|afterEach|afterAll)(?:\.\w+)?\(/
const isComment = (line: string) => /^\s*(\*|\/\*|\/\/)/.test(line)
/** A delay that leaves no wall clock to race: null (the test runs the pass) or 0 (it runs at once). */
const DELAY_OK = (opt: string) => (args: string) => new RegExp(String.raw`\b${opt}\s*:\s*(?:null|0)\s*[,}]`).test(args)

/** The calls of `fn` in `src` (line numbers) whose arguments fail `ok`, with no test clock in their block when `clockCounts`. */
function badCalls(src: string, fn: string, ok: (args: string) => boolean, clockCounts: boolean): number[] {
  const lines = src.split('\n')
  const out: number[] = []
  for (const m of src.matchAll(new RegExp(String.raw`\b${fn}\(`, 'g'))) {
    const line = lineOf(src, m.index)
    const text = lines[line - 1]!
    if (isComment(text) || new RegExp(String.raw`function ${fn}\(`).test(text)) continue
    if (ok(argsAt(src, m.index + fn.length))) continue
    if (clockCounts) {
      // Its block: from the nearest it/test/before/after above it. A test clock set there owns the delay.
      let j = line - 1
      while (j > 0 && !BLOCK.test(lines[j]!)) j--
      const from = lines.slice(0, j).join('\n').length
      const block = src.slice(from, m.index)
      const clocks = [...block.matchAll(/vi\.useFakeTimers\(/g)].map((c) => argsAt(block, c.index + 'vi.useFakeTimers'.length))
      if (clocks.some((a) => a.trim() === '' || /toFake\s*:\s*\[[^\]]*['"]setTimeout['"]/.test(a))) continue
    }
    out.push(line)
  }
  return out
}

/** The test calls of startSearchV2Wiring (or startSearchV2WiringWhenUnlocked, which calls it) that leave its first pass to its wall clock. */
function uncontrolledStarts(src: string): number[] {
  return ['startSearchV2Wiring', 'startSearchV2WiringWhenUnlocked']
    .flatMap((fn) => badCalls(src, fn, DELAY_OK('firstPassDelayMs'), true))
    .sort((a, b) => a - b)
}

/** In a file that writes into the server's search or thread index directly, the startServer calls that leave its first pass to the clock. */
function uncontrolledServers(src: string): number[] {
  const held = [...src.matchAll(/\b(?:const|let|var)\s+(\w+)\s*=\s*(?:getSearchV2Index|getThreadSearchIndex)\(\)/g)].map((m) => m[1]!)
  const writes = new RegExp(String.raw`(?:(?:getSearchV2Index|getThreadSearchIndex)\(\)${held.length ? `|\\b(?:${held.join('|')})` : ''})\.(?:upsert|remove)\(`)
  if (!writes.test(src)) return []
  return badCalls(src, 'startServer', DELAY_OK('searchFirstPassDelayMs'), false)
}

describe('the search wiring\'s first pass in tests', () => {
  it('runs when the test says, once, and rebuilds an index that started empty from its sources only', async () => {
    resetSearchV2IndexForTests()
    wiring = startSearchV2Wiring(new EventBus(), { firstPassDelayMs: null })
    expect(searchFirstPassPending()).toBe(true)
    getSearchV2Index().upsert({ kind: 'task', ref: 'task-no-source', title: 'Prune the pear tree', updatedAt: Date.now() })
    const run = wiring.firstPass()
    expect(wiring.firstPass()).toBe(run)
    await run
    expect(searchFirstPassPending()).toBe(false)
    // No task of the store is behind it: the rebuild leaves it out.
    expect(getSearchV2Index().getDoc('task', 'task-no-source')).toBeNull()
  })

  it('a wiring stopped while its first pass builds leaves no sweep timer behind, and a stopped one runs none', async () => {
    resetSearchV2IndexForTests()
    // The index a pass builds: read as empty, whatever the case before left in its file.
    const index = getSearchV2Index()
    vi.spyOn(index, 'hasDocs').mockReturnValue(false)
    wiring = startSearchV2Wiring(new EventBus(), { firstPassDelayMs: null })
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let entered!: () => void
    const building = new Promise<void>((r) => { entered = r })
    const rebuildAll = index.rebuildAll.bind(index)
    const built = vi.spyOn(index, 'rebuildAll').mockImplementation(async (docs) => { entered(); await gate; return rebuildAll(docs) })
    const run = wiring.firstPass()
    // The pass is in its build: stopped there.
    await building
    await wiring.stop()
    wiring = null
    const intervals = vi.spyOn(globalThis, 'setInterval')
    release()
    await run
    expect(intervals).not.toHaveBeenCalled()
    // Stopped before its first pass: it runs none.
    const early = startSearchV2Wiring(new EventBus(), { firstPassDelayMs: null })
    await early.stop()
    await early.firstPass()
    expect(built).toHaveBeenCalledTimes(1)
  })

  it('finds a start or a server that leaves the first pass to its clock, and nothing else', () => {
    const start = (body: string) => uncontrolledStarts(`it('a', async () => {\n${body}\n})`)
    expect(start('  wiring = startSearchV2Wiring(bus)')).toEqual([2])
    expect(start('  wiring = startSearchV2Wiring(bus, { firstPassDelayMs: 15_000 })')).toEqual([2])
    expect(start('  wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null })')).toEqual([])
    expect(start('  startSearchV2WiringWhenUnlocked(bus, {}, started)')).toEqual([2])
    expect(start('  startSearchV2WiringWhenUnlocked(bus, { firstPassDelayMs: null }, started)')).toEqual([])
    expect(start('  wiring = startSearchV2Wiring(bus, { firstPassDelayMs: 0 })')).toEqual([])
    expect(start('  wiring = startSearchV2Wiring(bus, {\n    firstPassDelayMs: null,\n  })')).toEqual([])
    expect(start('  vi.useFakeTimers()\n  wiring = startSearchV2Wiring(bus)')).toEqual([])
    expect(start("  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })\n  wiring = startSearchV2Wiring(bus)")).toEqual([])
    expect(start("  vi.useFakeTimers({\n    toFake: ['Date', 'setTimeout'],\n  })\n  wiring = startSearchV2Wiring(bus)")).toEqual([])
    // A clock that leaves setTimeout real is none.
    expect(start("  vi.useFakeTimers({ toFake: ['Date'] })\n  wiring = startSearchV2Wiring(bus)")).toEqual([3])
    // A clock of the block before is not this block's; a beforeEach's call is judged in its own block.
    expect(uncontrolledStarts("it('a', () => {\n  vi.useFakeTimers()\n})\nit('b', async () => {\n  wiring = startSearchV2Wiring(bus)\n})")).toEqual([5])
    expect(uncontrolledStarts("beforeEach(() => {\n  wiring = startSearchV2Wiring(bus)\n})\nit('b', () => {\n  vi.useFakeTimers()\n})")).toEqual([2])
    expect(uncontrolledStarts("beforeEach(() => {\n  vi.useFakeTimers()\n  wiring = startSearchV2Wiring(bus)\n})")).toEqual([])

    const writes = 'const index = getThreadSearchIndex()\nindex.upsert({ kind: \'thread\' })'
    expect(uncontrolledServers(`server = await startServer({ port: 0, dev: true })\n${writes}`)).toEqual([1])
    expect(uncontrolledServers(`server = await startServer({ port: 0, dev: true, searchFirstPassDelayMs: null })\n${writes}`)).toEqual([])
    expect(uncontrolledServers('server = await startServer({ port: 0, dev: true })\ngetSearchV2Index().upsert({ kind: \'task\' })')).toEqual([1])
    // A server whose index the test only reads, or another index it made itself.
    expect(uncontrolledServers('server = await startServer({ port: 0, dev: true })\nexpect(getSearchV2Index().getDoc(\'task\', id)).toBeNull()')).toEqual([])
    expect(uncontrolledServers('server = await startServer({ port: 0, dev: true })\nsrc = createSearchIndex({})\nsrc.upsert({ kind: \'task\' })')).toEqual([])
  })

  it('every test that starts the wiring, or a server whose index it writes, controls its first pass', () => {
    const root = path.join(import.meta.dirname, '..', '..')
    const bad: string[] = []
    for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
      const rel = `tests/${f.split(path.sep).join('/')}`
      if (!/\.(test|spec)\.ts$/.test(f) || f.includes('node_modules') || rel === 'tests/core/search/wiring-first-pass-control.test.ts') continue
      const src = fs.readFileSync(path.join(root, f), 'utf8')
      const lines = src.split('\n')
      if (/\bstartSearchV2Wiring(?:WhenUnlocked)?\(/.test(src)) for (const line of uncontrolledStarts(src)) bad.push(`${rel}:${line}: ${lines[line - 1]!.trim()}`)
      if (src.includes('startServer(')) for (const line of uncontrolledServers(src)) bad.push(`${rel}:${line}: ${lines[line - 1]!.trim()}`)
    }
    expect(bad, 'pass firstPassDelayMs (or searchFirstPassDelayMs to startServer) as null and run the pass where the test needs it, or 0, or start it on a test clock').toEqual([])
  })
})
