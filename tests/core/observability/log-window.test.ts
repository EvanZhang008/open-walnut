/**
 * Evidence reads of the logs (log-window.ts) read only the window and decode only the lines that
 * hold a needle. An incident bundle used to read the two dated server logs three times and every
 * daemon log line by line, a JS string a line: on 2026-12-06 09:04Z one bundle grew the server by
 * 0.8 GB, and the same reads in a process of the server's live size grew it by 1.3 GB.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-log-window'))
vi.mock('../../../src/lib/daemon-dir.js', async (orig) => {
  const real = await orig<typeof import('../../../src/lib/daemon-dir.js')>()
  const { LOG_DIR } = await import('../../../src/constants.js')
  return { ...real, localDaemonDirChoice: () => ({ dir: LOG_DIR, explicit: true }) }
})

import { LOG_DIR } from '../../../src/constants.js'
import { grepLogLines, logWindowBytesRead } from '../../../src/core/observability/log-window.js'

const SID = 'sid-5d0e7c1a-window'
const HOUR = 3_600_000
const scratch = path.join(LOG_DIR, 'log-window-scratch')

/** A dated JSON log of `hours` hours ending now, a line every `stepMs`; every 7th line names SID. */
function datedLog(file: string, hours: number, stepMs: number): string[] {
  const now = Date.now()
  const lines: string[] = []
  for (let t = now - hours * HOUR, i = 0; t <= now; t += stepMs, i++) {
    const who = i % 7 === 0 ? `"sessionId":"${SID}",` : ''
    lines.push(`{"time":"${new Date(t).toISOString()}","level":"info",${who}"message":"line ${i}","pad":"${'p'.repeat(i % 50)}"}`)
  }
  fs.writeFileSync(file, lines.join('\n') + '\n')
  return lines
}

const timeOf = (l: string): number => { const m = /"time":"([^"]+)"/.exec(l); return m ? Date.parse(m[1]) : NaN }

beforeAll(() => fs.mkdirSync(scratch, { recursive: true }))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

describe('a log read for evidence', () => {
  it('finds every needle line, across read boundaries, the same as reading line by line', async () => {
    const file = path.join(scratch, 'small.log')
    const lines = datedLog(file, 1, 2_000)
    const want = lines.filter((l) => l.includes(SID))
    for (const chunkBytes of [400, 1000, 4096]) {
      expect(await grepLogLines(file, { needles: [SID], chunkBytes })).toEqual(want)
    }
    // No needle: every line; a keep test on top.
    expect(await grepLogLines(file, { chunkBytes: 400 })).toEqual(lines)
    expect(await grepLogLines(file, { chunkBytes: 400, keep: (l) => l.includes('line 1') })).toEqual(lines.filter((l) => l.includes('line 1')))
  })

  it('a line holding two needles comes once; a needle no line holds gives nothing', async () => {
    const file = path.join(scratch, 'two.log')
    fs.writeFileSync(file, 'a warn and an error\nonly warn\nnothing\nonly error')
    expect(await grepLogLines(file, { needles: ['warn', 'error'], chunkBytes: 32 })).toEqual(['a warn and an error', 'only warn', 'only error'])
    expect(await grepLogLines(file, { needles: ['absent'] })).toEqual([])
  })

  it('a line longer than one read is skipped and the lines after it still come; the last line needs no newline', async () => {
    const file = path.join(scratch, 'long.log')
    fs.writeFileSync(file, `first ${SID}\n${'x'.repeat(5000)} ${SID}\nthird ${SID}\nlast ${SID}`)
    expect(await grepLogLines(file, { needles: [SID], chunkBytes: 1024 })).toEqual([`first ${SID}`, `third ${SID}`, `last ${SID}`])
  })

  it('a normal line right after a skipped long one is read, even when it runs past the read', async () => {
    const file = path.join(scratch, 'after-long.log')
    // The long line's last read ends inside the short line after it.
    const long = 'L'.repeat(3000)
    fs.writeFileSync(file, `${long} ${SID}\n${'s'.repeat(150)} ${SID}\nend ${SID}\n`)
    for (const chunkBytes of [1024, 1100, 1500]) {
      expect(await grepLogLines(file, { needles: [SID], chunkBytes })).toEqual([`${'s'.repeat(150)} ${SID}`, `end ${SID}`])
    }
  })

  it('an empty needle matches every line, as includes does', async () => {
    const file = path.join(scratch, 'empty-needle.log')
    fs.writeFileSync(file, 'a\nb\n')
    expect(await grepLogLines(file, { needles: [''] })).toEqual(['a', 'b'])
  })

  it('a missing file gives nothing and throws nothing', async () => {
    expect(await grepLogLines(path.join(scratch, 'none.log'), { needles: [SID], sinceMs: 0 })).toEqual([])
  })

  it('a time window keeps exactly its lines and reads a small part of a day\'s log', async () => {
    const file = path.join(scratch, 'day.log')
    const lines = datedLog(file, 24, 1_000)
    const size = fs.statSync(file).size
    const since = Date.now() - HOUR
    const before = logWindowBytesRead()
    const got = await grepLogLines(file, { needles: [SID], sinceMs: since })
    const read = logWindowBytesRead() - before
    expect(got).toEqual(lines.filter((l) => l.includes(SID) && timeOf(l) >= since))
    // The last hour is a twenty-fourth of the file: the read is that, a search, and a chunk.
    expect(read).toBeLessThan(size / 24 + 2 * 1024 * 1024)
    expect(size).toBeGreaterThan(8 * 1024 * 1024)
  })

  it('a line with no time inside the window is kept, as before', async () => {
    const file = path.join(scratch, 'untimed.log')
    const now = Date.now()
    fs.writeFileSync(file, [
      `{"time":"${new Date(now - 3 * HOUR).toISOString()}","m":"old ${SID}"}`,
      `{"time":"${new Date(now - 60_000).toISOString()}","m":"new ${SID}"}`,
      `untimed ${SID}`,
    ].join('\n'))
    const got = await grepLogLines(file, { needles: [SID], sinceMs: now - HOUR })
    expect(got.map((l) => l.replace(/.*(old|new|untimed).*/, '$1'))).toEqual(['new', 'untimed'])
  })
})

describe('an incident bundle reads the logs through the window', () => {
  it('copies the window\'s lines of the session, reads under a tenth of the dated log, and skips day-old daemon logs', async () => {
    const day = new Date().toISOString().slice(0, 10)
    const dated = path.join(LOG_DIR, `open-walnut-${day}.log`)
    const lines = datedLog(dated, 24, 1_000)
    const fresh = path.join(LOG_DIR, 'daemon-d-1-fresh.log')
    const stale = path.join(LOG_DIR, 'daemon-d-2-stale.log')
    fs.writeFileSync(fresh, `daemon fresh ${SID}\nother\n`)
    fs.writeFileSync(stale, `daemon stale ${SID}\n`)
    const old = (Date.now() - 3 * 24 * HOUR) / 1000
    fs.utimesSync(stale, old, old)
    try {
      const { captureBundle } = await import('../../../src/core/observability/bundle.js')
      const before = logWindowBytesRead()
      const dir = await captureBundle(SID)
      const read = logWindowBytesRead() - before
      const since = Date.now() - HOUR
      const server = fs.readFileSync(path.join(dir, 'server.log.txt'), 'utf-8').split('\n')
      // The capture's clock ran a moment before this one: compare on the lines both windows hold.
      expect(server.filter((l) => l.includes('"message":"line ') && timeOf(l) >= since)).toEqual(lines.filter((l) => l.includes(SID) && timeOf(l) >= since))
      const daemon = fs.readFileSync(path.join(dir, 'daemon.log.txt'), 'utf-8')
      expect(daemon).toContain(`daemon fresh ${SID}`)
      expect(daemon).not.toContain('daemon stale')
      // Three window passes over the dated log (server lines, turn lines; the host pass has no host).
      expect(read).toBeLessThan(fs.statSync(dated).size / 10 + 3 * 2 * 1024 * 1024)
    } finally {
      for (const f of [dated, fresh, stale]) fs.rmSync(f, { force: true })
    }
  })

  it('no evidence reader in observability reads a file line by line again', () => {
    const dir = path.resolve(__dirname, '../../../src/core/observability')
    const offenders = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).filter((f) => {
      const src = fs.readFileSync(path.join(dir, f), 'utf-8')
      return /createInterface\(|createReadStream\(/.test(src)
    })
    // A new member reads a whole log into strings: read it through grepLogLines instead.
    expect(offenders).toEqual([])
  })
})
