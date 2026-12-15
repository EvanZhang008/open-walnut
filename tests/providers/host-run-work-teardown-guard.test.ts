/**
 * A host-run session's work that runs on after the call that started it (a send's task side once
 * the host took the lines, a start's task link after its answer) ends before a test's teardown
 * removes the store (tests/helpers/host-run-work.ts).
 *
 * 2026-12-15, host-judged-send-attachments.test.ts in a container batch at load 79: the first test's
 * send handed its line to the fake host and ended; its task side (noteHostSessionSend) opened
 * sessions.sqlite while probeTeardown removed the folder ("session-db open failed ... disk I/O
 * error", "the task side of a send failed"), and the next test's setup failed with "The legacy
 * session history could not be read (disk I/O error)".
 *
 * The class: every test file that hands lines to a fake leader side and removes its store between
 * tests waits for that work in its teardown, through probeTeardown (which does) or settleHostRunWork.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-host-run-work-teardown-guard'))

import { WALNUT_HOME } from '../../src/constants.js'
import { probeSetup, probeTeardown } from '../helpers/runner-probe-harness.js'
import { inOrder } from '../../src/providers/host-judged-send.js'

const open = (ms: number) => new Promise<'open'>((r) => setTimeout(() => r('open'), ms))

function testFiles(repo: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (entry.name.endsWith('.test.ts')) out.set(path.relative(repo, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(repo, 'tests'))
  return out
}

/** Installs a fake leader side (anything but null), so lines go to a host through host-judged-send.ts. */
const FAKE_SIDE = /_setActiveLeaderSideForTesting\(\s*(?!null\s*\))\S/
/** Removes its store between tests: the harness teardown, or a removal of WALNUT_HOME in a test hook. */
const REMOVES_STORE_PER_TEST = (text: string) => /\bprobeTeardown\(/.test(text) || (/\b(?:beforeEach|afterEach)\(/.test(text) && /\brm\(\s*WALNUT_HOME\b/.test(text))
const WAITS = /\b(?:probeTeardown|settleHostRunWork)\(/

describe('a host-run session\'s work ends before the store goes', () => {
  it('probeTeardown waits for a send\'s work still running, and the store is there until it ends', async () => {
    await probeSetup()
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    let storeAtEnd: boolean | null = null
    void inOrder('30000000-0000-4000-8000-0000000000e1', async () => { await gate; storeAtEnd = fs.existsSync(WALNUT_HOME) })
    const down = probeTeardown().then(() => 'down' as const)
    expect(await Promise.race([down, open(150)])).toBe('open')
    release()
    expect(await down).toBe('down')
    expect(storeAtEnd).toBe(true)
    expect(fs.existsSync(WALNUT_HOME)).toBe(false)
  })

  it('the shared teardown settles the host-run work before it removes the store', () => {
    const harness = fs.readFileSync(path.join(process.cwd(), 'tests/helpers/runner-probe-harness.ts'), 'utf8')
    const body = harness.slice(harness.indexOf('export async function probeTeardown'))
    expect(body.indexOf('await settleHostRunWork()')).toBeGreaterThan(0)
    expect(body.indexOf('await settleHostRunWork()')).toBeLessThan(body.indexOf('fs.rm(WALNUT_HOME'))
    const helper = fs.readFileSync(path.join(process.cwd(), 'tests/helpers/host-run-work.ts'), 'utf8')
    expect(helper).toMatch(/await _settleHostJudgedSendForTesting\(\)/)
    expect(helper).toMatch(/await hostStartWorkIdle\(\)/)
  })

  it('every test file that hands lines to a fake host and removes its store between tests waits for that work', () => {
    const files = [...testFiles(process.cwd())].filter(([, text]) => FAKE_SIDE.test(text) && REMOVES_STORE_PER_TEST(text))
    // The scan finds the files it is about (12 on 2026-12-15): none found would prove nothing.
    expect(files.length).toBeGreaterThanOrEqual(8)
    const missing = files.filter(([, text]) => !WAITS.test(text)).map(([rel]) => rel)
    expect(missing, 'await settleHostRunWork() (tests/helpers/host-run-work.ts) in the teardown, before the store goes').toEqual([])
  })
})
