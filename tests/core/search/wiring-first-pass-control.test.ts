/**
 * A test that starts the search wiring controls its first pass (src/core/search/wiring.ts
 * startSearchV2Wiring, SearchV2WiringOptions.firstPassDelayMs), never races its 15 s wall clock.
 *
 * The first pass of an index that started empty rebuilds it from its sources (tasks, sessions,
 * files), so a document written into the index with no source behind it is gone after it. That is
 * the product's intent: the index is a copy of its sources. A test that came 15 s into its run
 * (2026-12-15, thread-index-isolation at a load of 124: 133 documents, then 14) found its own
 * documents dropped by a pass it never asked for. So each test call either names the first pass's
 * delay (null: no timer, the test runs it with firstPass()) or runs on a test clock it advances.
 *
 * Real: the search wiring and its index. Mocked: constants.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-wiring-first-pass-control'))

import { EventBus } from '../../../src/core/event-bus.js'
import { searchFirstPassPending } from '../../../src/core/search/first-pass.js'
import { getSearchV2Index, startSearchV2Wiring, type SearchV2Wiring } from '../../../src/core/search/wiring.js'

let wiring: SearchV2Wiring | null = null
afterAll(async () => { await wiring?.stop() })

/** The lines of `src` that start the wiring with neither a first-pass delay nor a test clock in their case. */
function uncontrolledStarts(src: string): number[] {
  const lines = src.split('\n')
  const out: number[] = []
  lines.forEach((line, i) => {
    if (!/\bstartSearchV2Wiring\(/.test(line) || /^\s*(\*|\/\/)/.test(line) || /function startSearchV2Wiring/.test(line)) return
    if (/firstPassDelayMs/.test(line)) return
    // Its case: from the nearest `it(` / `test(` above it. A test clock set there owns the delay.
    let j = i
    while (j > 0 && !/^\s*(it|test)(\.\w+)?\(/.test(lines[j]!)) j--
    if (lines.slice(j, i).some((l) => /vi\.useFakeTimers\(/.test(l))) return
    out.push(i + 1)
  })
  return out
}

describe('the search wiring\'s first pass in tests', () => {
  it('runs when the test says, once, and rebuilds an index that started empty from its sources only', async () => {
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

  it('finds a start with no delay and no test clock, and nothing else', () => {
    expect(uncontrolledStarts(`it('a', async () => {\n  wiring = startSearchV2Wiring(bus)\n})`)).toEqual([2])
    expect(uncontrolledStarts(`it('a', async () => {\n  wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null })\n})`)).toEqual([])
    expect(uncontrolledStarts(`it('a', async () => {\n  vi.useFakeTimers()\n  wiring = startSearchV2Wiring(bus)\n})`)).toEqual([])
    // A test clock of the case before is not this case's.
    expect(uncontrolledStarts(`it('a', () => {\n  vi.useFakeTimers()\n})\nit('b', async () => {\n  wiring = startSearchV2Wiring(bus)\n})`)).toEqual([5])
  })

  it('every test that starts the wiring controls its first pass', () => {
    const root = path.join(import.meta.dirname, '..', '..')
    const bad: string[] = []
    for (const f of fs.readdirSync(root, { recursive: true }) as string[]) {
      if (!/\.(test|spec)\.ts$/.test(f) || f.includes('node_modules') || f === path.join('core', 'search', 'wiring-first-pass-control.test.ts')) continue
      const src = fs.readFileSync(path.join(root, f), 'utf8')
      if (!src.includes('startSearchV2Wiring(')) continue
      for (const line of uncontrolledStarts(src)) bad.push(`tests/${f}:${line}: ${src.split('\n')[line - 1]!.trim()}`)
    }
    expect(bad, 'pass { firstPassDelayMs: null } and run wiring.firstPass() where the test needs it, or start it on a test clock').toEqual([])
  })
})
