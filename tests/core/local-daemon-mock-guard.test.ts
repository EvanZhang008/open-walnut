/**
 * A test that starts a server never writes the local process manager's object by hand.
 *
 * The server's boot calls that object, and calls more of it over time: a mock with the methods of
 * its day fails the whole file at the next one (twice: `otherServiceHolding`, `dirStart`). Such a
 * test keeps the real object and stills only what starts a program: localDaemonNeverStarts
 * (tests/helpers/local-daemon-never-starts.ts), or its own mock spread over `importOriginal`.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../..')
const MOCK = /vi\.mock\(\s*'[^']*providers\/local-daemon\.js'\s*,\s*([^\n]*)/

/** Why this file's mock of the local process manager is one written by hand, or null. Pure. */
function writtenByHand(text: string): string | null {
  const how = MOCK.exec(text)?.[1]
  if (how === undefined || !/\bawait startServer\(/.test(text)) return null
  return /localDaemonNeverStarts|importOriginal/.test(how) ? null : how.trim()
}

function mocksIt(): string[] {
  return execFileSync('git', ['grep', '-l', 'providers/local-daemon.js', '--', 'tests/*.test.ts', 'tests/*.test.tsx'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n').filter(Boolean).filter((f) => f !== 'tests/core/local-daemon-mock-guard.test.ts')
}

describe('the local process manager in a test that starts a server', () => {
  it('sees a mock written by hand, and the two ways that keep the real object', () => {
    const file = (how: string) => `vi.mock('../../src/providers/local-daemon.js', ${how}\n}))\nawait startServer({ port: 0 })`
    expect(writtenByHand(file('() => ({'))).toBe('() => ({')
    expect(writtenByHand(file('localDaemonNeverStarts)'))).toBeNull()
    expect(writtenByHand(file('async (importOriginal) => ({'))).toBeNull()
    expect(writtenByHand("vi.mock('../../src/providers/local-daemon.js', () => ({\n}))")).toBeNull()
  })

  it('is the real object, stilled', () => {
    const files = mocksIt()
    expect(files).toContain('tests/e2e/ephemeral-inherited-pids.test.ts')
    const byHand = files.filter((f) => writtenByHand(fs.readFileSync(path.join(ROOT, f), 'utf8')))
    expect(byHand, 'use localDaemonNeverStarts (tests/helpers/local-daemon-never-starts.ts)').toEqual([])
  })
})
