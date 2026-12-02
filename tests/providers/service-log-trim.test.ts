/**
 * The session daemon's service logs stay bounded (service-log-trim.ts). 2026-12-02: clouddev's
 * daemon-service.err.log had grown to 365 MB, since nothing ever shortened it.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SERVICE_STDERR_LOG_NAME, SERVICE_STDOUT_LOG_NAME, trimServiceLog, trimServiceLogs,
} from '../../src/providers/service-log-trim.js'

const ROOT = path.resolve(__dirname, '../..')
let dir = ''
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-log-trim-')) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}\n`).join('')

describe('trimServiceLog (the daemon\'s own trim)', () => {
  it('a log past the cap keeps its tail in .1 and is emptied in place; an open appending writer goes on at the start', async () => {
    const f = path.join(dir, SERVICE_STDERR_LOG_NAME)
    fs.writeFileSync(f, lines(200))
    const fd = fs.openSync(f, 'a')
    try {
      expect(await trimServiceLog(f, 500, 100)).toBe(true)
      expect(fs.readFileSync(`${f}.1`, 'utf8')).toBe(lines(200).slice(-100))
      expect(fs.statSync(f).size).toBe(0)
      fs.writeSync(fd, 'after\n')
      expect(fs.readFileSync(f, 'utf8')).toBe('after\n')
    } finally { fs.closeSync(fd) }
  })
  it('a log under the cap, or none, is left alone', async () => {
    const f = path.join(dir, SERVICE_STDOUT_LOG_NAME)
    fs.writeFileSync(f, lines(5))
    expect(await trimServiceLog(f, 500, 100)).toBe(false)
    expect(fs.readFileSync(f, 'utf8')).toBe(lines(5))
    expect(await trimServiceLog(path.join(dir, 'none.log'), 500, 100)).toBe(false)
    expect(await trimServiceLogs(dir)).toEqual([])
  })
})

describe('every writer of the service logs is bounded (guard)', () => {
  const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
  it('the files that name the logs are the known writers, and each trims them', () => {
    const names = /daemon-service\.(?:err|out)\.log|SERVICE_STD(?:ERR|OUT)_LOG_NAME/
    const found = execFileSync('git', ['-C', ROOT, 'ls-files', 'src'], { encoding: 'utf8' }).split('\n')
      .filter((f) => /\.(ts|sh|mjs|js)$/.test(f) && names.test(read(f)))
      .sort()
    // A new file here writes the logs somewhere else, or writes another log of the service: bound it
    // (trimServiceLogs reads the state dir's two) and list it.
    expect(found).toEqual([
      'src/providers/daemon-service-boot-script.ts',
      'src/providers/daemon-service-config.ts',
      'src/providers/service-launcher-script.ts',
      'src/providers/service-log-trim.ts',
    ])
    // Each writer appends in the service's state dir, the dir the daemon trims.
    expect(read('src/providers/service-launcher-script.ts')).toContain('>>"$STATE/daemon-service.out.log" 2>>"$STATE/daemon-service.err.log"')
    expect(read('src/providers/daemon-service-boot-script.ts')).toContain(">>${file('daemon-service.out.log')} 2>>${file('daemon-service.err.log')}")
    expect(read('src/providers/daemon-service-config.ts')).toContain('path.join(checked.stateDir, STDERR_LOG_NAME)')
    // The service runs with its state dir named (WALNUT_DAEMON_STATE_DIR), and trims it now and every hour.
    expect(read('src/providers/daemon-standalone.ts')).toMatch(/if \(SERVICE_MODE && DAEMON_STATE_DIR\) \{\n\s*const trimLogs = \(\) => void trimServiceLogs\(DAEMON_STATE_DIR\)/)
  })
})
