import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ephemeralStartTimeoutMs, failedStartLines } from '../../src/commands/ephemeral-start.js'

describe('how long the ephemeral launcher waits for its server', () => {
  it('is 90 seconds unless WALNUT_EPHEMERAL_START_SECONDS says otherwise', () => {
    expect(ephemeralStartTimeoutMs({})).toBe(90_000)
    expect(ephemeralStartTimeoutMs({ WALNUT_EPHEMERAL_START_SECONDS: '300' })).toBe(300_000)
    expect(ephemeralStartTimeoutMs({ WALNUT_EPHEMERAL_START_SECONDS: ' 120 ' })).toBe(120_000)
  })

  it('keeps the default for anything unreadable, and caps at 15 minutes', () => {
    for (const v of ['', '0', '-5', 'abc', '10m', '1.5', 'Infinity']) {
      expect(ephemeralStartTimeoutMs({ WALNUT_EPHEMERAL_START_SECONDS: v })).toBe(90_000)
    }
    expect(ephemeralStartTimeoutMs({ WALNUT_EPHEMERAL_START_SECONDS: '100000' })).toBe(900_000)
  })
})

describe('what the launcher says about a server that did not start', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  const dir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eph-start-')); dirs.push(d); return d }

  it('gives the last lines of the newest server log, each line cut to a readable length', async () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'open-walnut-2026-12-15.log'), 'old day\n')
    const rows = Array.from({ length: 30 }, (_, i) => `{"message":"row ${i}"}`)
    rows.push(`{"message":"${'x'.repeat(1000)}"}`)
    fs.writeFileSync(path.join(d, 'open-walnut-2026-12-16.log'), `${rows.join('\n')}\n`)
    const lines = await failedStartLines(d, true, 5)
    expect(lines[0]).toBe('ephemeral: the server process was still running when the launcher gave up')
    expect(lines[1]).toContain('the last 5 lines of the server\'s log')
    expect(lines[1]).toContain('open-walnut-2026-12-16.log')
    expect(lines.slice(2, 6)).toEqual(['  {"message":"row 26"}', '  {"message":"row 27"}', '  {"message":"row 28"}', '  {"message":"row 29"}'])
    expect(lines[6].length).toBeLessThan(420)
    expect(lines[6].endsWith('...')).toBe(true)
    expect(lines.join('\n')).not.toContain('old day')
  })

  it('says when the server wrote no log, or its dir is gone', async () => {
    const d = dir()
    fs.writeFileSync(path.join(d, 'ephemeral-server.pid'), '1\n')
    const lines = await failedStartLines(d, false)
    expect(lines[0]).toBe('ephemeral: the server process had ended (or ps did not answer) when the launcher gave up')
    expect(lines[1]).toContain('the server wrote no log in')
    const gone = await failedStartLines(path.join(d, 'missing'), false)
    expect(gone[1]).toContain('the server wrote no log in')
  })

  it('the launcher prints them before it removes the dir, and gives the reason on stdout', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../src/commands/web-ephemeral.ts'), 'utf8')
    const at = src.indexOf('await failedStartLines(runtimeDir')
    const json = src.indexOf('console.log(JSON.stringify({ error: true, reason }))')
    const removed = src.indexOf('removeEphemeralRuntimeDirsNow(runtimeDir)', at)
    expect(at).toBeGreaterThan(0)
    expect(json).toBeGreaterThan(at)
    expect(removed).toBeGreaterThan(json)
    expect(src).toContain('const POLL_TIMEOUT_MS = ephemeralStartTimeoutMs()')
  })
})
