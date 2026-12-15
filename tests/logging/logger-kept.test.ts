/**
 * The server's dated log is written in the kept log dir and linked from LOG_DIR (src/lib/kept-log-dir.ts),
 * so a reboot that empties /tmp keeps it and every reader of LOG_DIR/open-walnut-<date>.log still finds it.
 * Here the kept folder is a separate temp dir, as on a production server.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

const kept = vi.hoisted(() => {
  const p = require('node:path') as typeof import('node:path')
  const o = require('node:os') as typeof import('node:os')
  return p.join(o.tmpdir(), `walnut-kept-server-${process.pid}-${Date.now()}`)
})
vi.mock('../../src/constants.js', () => createMockConstants('walnut-logger-kept', { SERVER_LOG_DIR: kept }))

import { closeHeldLog, flushLogBuffer, logFilePath, todayFileName, writeLogEntry } from '../../src/logging/logger.js'
import fsp from 'node:fs/promises'
import { keepServerLogs } from '../../src/core/observability/kept-logs.js'
import { LOG_DIR, LOG_PREFIX } from '../../src/constants.js'

const entry = (message: string) => ({ time: new Date().toISOString(), level: 'info' as const, subsystem: 'test', message })

beforeEach(async () => {
  await closeHeldLog()
  fs.rmSync(LOG_DIR, { recursive: true, force: true })
  fs.rmSync(kept, { recursive: true, force: true })
})
afterAll(() => { fs.rmSync(kept, { recursive: true, force: true }) })

describe('the server log lives in the kept folder', () => {
  it('holds the day file open between flushes: many flushes open it once and never append by path', async () => {
    // 2026-12-15: an append that opens and closes the file writes its last 16 KB page at the close
    // on macOS, so a flush every 2 s cost about 0.9 GB a day for 0.15 GB of lines.
    const open = vi.spyOn(fsp, 'open')
    const append = vi.spyOn(fsp, 'appendFile')
    try {
      for (let i = 0; i < 6; i++) {
        writeLogEntry(entry(`line ${i}`))
        await flushLogBuffer()
      }
      expect(open.mock.calls.filter((c) => String(c[0]).endsWith(todayFileName()))).toHaveLength(1)
      expect(append).not.toHaveBeenCalled()
    } finally { open.mockRestore(); append.mockRestore() }
    const lines = fs.readFileSync(logFilePath(), 'utf8').trim().split('\n').map((l) => JSON.parse(l).message)
    expect(lines).toEqual(['line 0', 'line 1', 'line 2', 'line 3', 'line 4', 'line 5'])
  })

  it('a held file removed under it (pruned by hand) is made again at the next flush, never written unseen', async () => {
    writeLogEntry(entry('before'))
    await flushLogBuffer()
    fs.rmSync(path.join(kept, todayFileName()))
    writeLogEntry(entry('after'))
    await flushLogBuffer()
    expect(fs.readFileSync(logFilePath(), 'utf8')).toContain('"message":"after"')
    expect(fs.readFileSync(path.join(kept, todayFileName()), 'utf8')).not.toContain('"message":"before"')
  })

  it('writes the kept file and links it from LOG_DIR, where readers look', async () => {
    writeLogEntry(entry('first'))
    await flushLogBuffer()
    const name = todayFileName()
    expect(fs.lstatSync(logFilePath()).isSymbolicLink()).toBe(true)
    expect(fs.readlinkSync(logFilePath())).toBe(path.join(kept, name))
    expect(fs.readFileSync(path.join(kept, name), 'utf8')).toContain('"message":"first"')
    // A reader of the old path reads through the link.
    expect(fs.readFileSync(logFilePath(), 'utf8')).toContain('"message":"first"')
  })

  it('after a reboot emptied LOG_DIR, the next write links the day again and the kept lines are still there', async () => {
    writeLogEntry(entry('before'))
    await flushLogBuffer()
    fs.rmSync(LOG_DIR, { recursive: true, force: true }) // the reboot
    writeLogEntry(entry('after'))
    await flushLogBuffer()
    const text = fs.readFileSync(logFilePath(), 'utf8')
    expect(text).toContain('"message":"before"')
    expect(text).toContain('"message":"after"')
  })

  it('keeps appending to a real day file an older release wrote today, and moves it once the day is over', async () => {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const name = todayFileName()
    fs.writeFileSync(path.join(LOG_DIR, name), '{"message":"old release"}\n')
    writeLogEntry(entry('new release'))
    await flushLogBuffer()
    expect(fs.lstatSync(path.join(LOG_DIR, name)).isFile()).toBe(true)
    expect(fs.readFileSync(path.join(LOG_DIR, name), 'utf8')).toContain('new release')
    // Today's file is never moved while it may be written...
    expect(await keepServerLogs(LOG_DIR, kept, LOG_PREFIX, name)).toBe(0)
    // ...and once it is another day's, it moves and its link takes its place.
    expect(await keepServerLogs(LOG_DIR, kept, LOG_PREFIX, `${LOG_PREFIX}2999-01-01.log`)).toBe(1)
    expect(fs.lstatSync(path.join(LOG_DIR, name)).isSymbolicLink()).toBe(true)
    const moved = fs.readFileSync(path.join(kept, name), 'utf8').split('\n').filter(Boolean)
    expect(moved[0]).toBe('{"message":"old release"}')
    expect(moved[1]).toContain('"message":"new release"')
  })

  it('links every kept day back into LOG_DIR, so a glob over LOG_DIR sees the days before the reboot', async () => {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.mkdirSync(kept, { recursive: true })
    for (const [i, d] of ['2026-12-08', '2026-12-09'].entries()) {
      const f = path.join(kept, `${LOG_PREFIX}${d}.log`)
      fs.writeFileSync(f, `{"day":"${d}"}\n`)
      const t = new Date(Date.parse(`${d}T23:00:00Z`) + i)
      fs.utimesSync(f, t, t)
    }
    fs.writeFileSync(path.join(kept, 'not-a-log.txt'), 'x')
    await keepServerLogs(LOG_DIR, kept, LOG_PREFIX, `${LOG_PREFIX}2026-12-10.log`)
    const linked = fs.readdirSync(LOG_DIR).filter((f) => fs.lstatSync(path.join(LOG_DIR, f)).isSymbolicLink()).sort()
    expect(linked).toEqual([`${LOG_PREFIX}2026-12-08.log`, `${LOG_PREFIX}2026-12-09.log`])
    expect(fs.readFileSync(path.join(LOG_DIR, `${LOG_PREFIX}2026-12-08.log`), 'utf8')).toBe('{"day":"2026-12-08"}\n')
    // Each link carries its file's time, so GNU `ls -t` (which does not follow links) sorts the days right.
    for (const d of ['2026-12-08', '2026-12-09']) {
      const name = `${LOG_PREFIX}${d}.log`
      expect(Math.floor(fs.lstatSync(path.join(LOG_DIR, name)).mtimeMs)).toBe(Math.floor(fs.statSync(path.join(kept, name)).mtimeMs))
    }
  })
})
