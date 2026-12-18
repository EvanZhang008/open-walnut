/**
 * A notification store write nobody awaits is kept work, and a test of the log-error bridge waits
 * on that work, never on the clock.
 *
 * 2026-12-17, a land's guard run at load 140: log-error-bridge.test.ts failed 3 of 56. Its feed poll
 * gave up after 5 s on cards the bridge was still writing (behind a cold dynamic import), and one of
 * those writes then landed in a later test's feed after its beforeEach had wiped the store (the card
 * of task 'mq8c-97e0' where 'task:t2' was expected). The bridge writes in the background
 * (log-error-bridge.ts): that write is kept store work (src/lib/kept-work.ts), so each test's end
 * waits it out (tests/setup/kept-work-end.ts) and a test waits for it with endKeptWork.
 *
 * The class, both halves:
 *   - src: no notification store write is dropped bare (bareNotificationWrites,
 *     tests/helpers/kept-work-scan.ts): a call with `void` or as a statement, or an async IIFE
 *     dropped the same way whose body writes. KNOWN_BARE are the ones older than this guard; it only
 *     shrinks.
 *   - every test file that installs the bridge has no fixed sleep (fixedSleepArg,
 *     tests/core/fixed-sleep-detect.ts): a poll that sleeps each round and gives up, and a sleep
 *     before a "nothing arrived" check, both wait on the clock for work they can await.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { bareNotificationWrites } from '../../helpers/kept-work-scan.js'
import { BASE_SLEEPS, fixedSleepArg, sleepHelperNames } from '../fixed-sleep-detect.js'

/** Bare writes this guard found when it landed, by file: a count may only go down. */
const KNOWN_BARE: Readonly<Record<string, number>> = {
  'src/core/integration-loader.ts': 1, // a plugin's recovery after a good sync
  'src/core/session-tracker.ts': 2, // a permission card expired, a dead session's cards expired
  'src/web/server.ts': 3, // the reconcile interval, a permission card resolved, unloaded plugins' cards at boot
}

const repo = process.cwd()

function sources(dir: string, test: (rel: string) => boolean): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      const rel = path.relative(repo, full).split(path.sep).join('/')
      if (test(rel)) out.set(rel, fs.readFileSync(full, 'utf8'))
    }
  }
  walk(path.join(repo, dir))
  return out
}

/** The fixed sleeps in a test file, by any name it gives one, as `line N: ms`. */
function fixedSleeps(text: string): string[] {
  const names = [...BASE_SLEEPS, ...sleepHelperNames(text)]
  return text.split('\n').flatMap((line, i) => {
    const ms = fixedSleepArg(line, names)
    return ms ? [`line ${i + 1}: ${ms}`] : []
  })
}

describe('a notification store write nobody awaits is kept', () => {
  it('the scan finds each bare shape and passes each held one', () => {
    expect(bareNotificationWrites('void upsertNotification(card)')).toEqual(['line 1: upsertNotification('])
    expect(bareNotificationWrites('function f() {\n  addNotification(card).catch(() => {})\n}')).toEqual(['line 2: addNotification('])
    expect(bareNotificationWrites('setInterval(() => { expireStaleErrorNotifications().catch(() => {}) }, 1000)'))
      .toEqual(['line 1: expireStaleErrorNotifications('])
    // The bridge before this guard: the write is awaited inside an async IIFE nobody holds.
    expect(bareNotificationWrites('void (async () => {\n  await upsertNotification(card).then(raise)\n})().catch(warn);'))
      .toEqual(['line 1: an async IIFE'])

    expect(bareNotificationWrites('void keepStoreWork((async () => {\n  await upsertNotification(card)\n})().catch(warn));')).toEqual([])
    expect(bareNotificationWrites('async function f() { await upsertNotification(card) }')).toEqual([])
    expect(bareNotificationWrites('const f = () => addNotification(card)')).toEqual([])
    expect(bareNotificationWrites('return recoverNotifications(keys)')).toEqual([])
    expect(bareNotificationWrites('export async function upsertNotification(given) {}')).toEqual([])
    expect(bareNotificationWrites('// void upsertNotification(card)')).toEqual([])
  })

  it('no source file drops one, beyond the ones older than this guard', () => {
    const found: Record<string, number> = {}
    const where: string[] = []
    for (const [rel, text] of sources('src', (rel) => /\.tsx?$/.test(rel))) {
      const bare = bareNotificationWrites(text)
      if (bare.length === 0) continue
      found[rel] = bare.length
      where.push(...bare.map((b) => `${rel} ${b}`))
    }
    // The bridge is the file this guard is for: none there, ever.
    expect(Object.keys(found).filter((rel) => rel.startsWith('src/core/notifications/')), where.join('\n')).toEqual([])
    // A new one: keep it (keepStoreWork, src/lib/kept-work.ts). One fixed: lower its count here.
    expect(found, where.join('\n')).toEqual(KNOWN_BARE)
  })
})

describe('a test of the log-error bridge never waits on the clock', () => {
  it('the scan finds the poll that gives up and the sleep before a check', () => {
    const poll = 'for (let i = 0; i < 200; i++) {\n    await new Promise(r => setTimeout(r, 25));\n    if (done()) return\n  }'
    expect(fixedSleeps(poll)).toEqual(['line 2: 25'])
    expect(fixedSleeps('const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))\nawait pause(150)\nexpect(feed).toHaveLength(0)'))
      .toEqual(['line 2: 150'])
    expect(fixedSleeps('await endKeptWork()\nawait vi.waitFor(() => expect(x).toBe(1))')).toEqual([])
  })

  it('has no fixed sleep in any file that installs it', () => {
    const installers = sources('tests', (rel) => rel.endsWith('.test.ts'))
    for (const [rel, text] of installers) if (!/\binstallLogErrorNotifications\(/.test(text)) installers.delete(rel)
    expect(installers.has('tests/core/notifications/log-error-bridge.test.ts')).toBe(true)
    const found = [...installers].flatMap(([rel, text]) => fixedSleeps(text).map((s) => `${rel} ${s}`))
    // Wait on the bridge's kept work instead: `await endKeptWork()` (tests/helpers/end-kept-work.ts).
    expect(found).toEqual([])
  })
})
