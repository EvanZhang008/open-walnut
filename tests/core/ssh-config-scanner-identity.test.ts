/**
 * The ssh config scan's cache answers only while every file the scan read is the same file,
 * unchanged (src/core/file-stamp.ts: device, inode, size, mtime, ctime), and in one read scope its
 * callers share one check. An edit, a replace or a delete is seen by the next scan, even one that
 * kept the old mtime; a file changed a moment ago is never kept. Calls counted with spies, no clock.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { _resetScanCacheForTest, scanSshConfig } from '../../src/core/ssh-config-scanner.js'
import { _setStampSettledForTest } from '../../src/core/file-stamp.js'
import { withReadScope } from '../../src/core/read-scope.js'

let dir: string
let file: string
let calls: Record<string, number> = {}

const OLD = new Date('2026-01-02T03:04:05Z')
const names = async () => [...(await scanSshConfig(file)).keys()].sort()
/** Write `text`, then put the mtime back to OLD: an edit no mtime shows. */
function writeKeepingMtime(at: string, text: string): void {
  fs.writeFileSync(at, text)
  fs.utimesSync(at, OLD, OLD)
}

/**
 * Wait until the filesystem's clock has passed `at`'s ctime (a few ms at most): an edit from here on
 * gets a later ctime, as every edit made after a kept text settled does in use (file-stamp.ts). Here
 * the texts are kept a moment after they were written (settled 0), within one timestamp tick.
 */
function afterCtimeOf(at: string): void {
  const probe = path.join(dir, '.tick')
  const was = fs.statSync(at).ctimeMs
  do fs.writeFileSync(probe, '')
  while (fs.statSync(probe).ctimeMs <= was)
}

beforeEach(() => {
  _resetScanCacheForTest()
  _setStampSettledForTest(0)
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-sshcfg-identity-'))
  file = path.join(dir, 'config')
  writeKeepingMtime(file, 'Host aaaa\n  HostName 10.0.0.1\n')
  calls = {}
  for (const fn of ['stat', 'readFile'] as const) {
    const real = (fsp[fn] as (...a: unknown[]) => Promise<unknown>).bind(fsp)
    vi.spyOn(fsp, fn as 'stat').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).startsWith(dir)) calls[fn] = (calls[fn] ?? 0) + 1
      return real(...args)
    }) as never)
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  _setStampSettledForTest(null)
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('the ssh config scan answers from its cache only while the files are the ones it read', () => {
  it('a warm scan stats each file it read once and reads none', async () => {
    expect(await names()).toEqual(['aaaa'])
    calls = {}
    expect(await names()).toEqual(['aaaa'])
    expect(calls).toEqual({ stat: 1 })
  })

  it('an edit in place of the same size that kept the old mtime is seen by the next scan', async () => {
    expect(await names()).toEqual(['aaaa'])
    afterCtimeOf(file)
    writeKeepingMtime(file, 'Host bbbb\n  HostName 10.0.0.1\n')
    expect(await names()).toEqual(['bbbb'])
  })

  it('a file replaced by rename that kept the old mtime and size is seen by the next scan', async () => {
    expect(await names()).toEqual(['aaaa'])
    const tmp = path.join(dir, 'config.new')
    writeKeepingMtime(tmp, 'Host cccc\n  HostName 10.0.0.1\n')
    fs.renameSync(tmp, file)
    expect(await names()).toEqual(['cccc'])
  })

  it('a deleted file is seen by the next scan', async () => {
    expect(await names()).toEqual(['aaaa'])
    fs.rmSync(file)
    expect(await names()).toEqual([])
  })

  it('an included file edited, replaced or deleted is seen by the next scan', async () => {
    fs.mkdirSync(path.join(dir, 'conf.d'))
    const inc = path.join(dir, 'conf.d', 'shed')
    writeKeepingMtime(inc, 'Host dddd\n  HostName 10.0.0.2\n')
    writeKeepingMtime(file, `Include ${path.join(dir, 'conf.d', '*')}\n`)
    expect(await names()).toEqual(['dddd'])
    afterCtimeOf(inc)
    writeKeepingMtime(inc, 'Host eeee\n  HostName 10.0.0.2\n')
    expect(await names()).toEqual(['eeee'])
    const tmp = path.join(dir, 'shed.new')
    writeKeepingMtime(tmp, 'Host ffff\n  HostName 10.0.0.2\n')
    fs.renameSync(tmp, inc)
    expect(await names()).toEqual(['ffff'])
    fs.rmSync(inc)
    expect(await names()).toEqual([])
  })

  it('a file changed a moment ago is not kept: each scan reads it until it settles', async () => {
    _setStampSettledForTest(null)
    fs.writeFileSync(file, 'Host gggg\n  HostName 10.0.0.1\n')
    expect(await names()).toEqual(['gggg'])
    calls = {}
    expect(await names()).toEqual(['gggg'])
    expect(calls.readFile).toBe(1)
  })

  it('in one read scope the scans share one check; the next scope sees an edit made meanwhile', async () => {
    expect(await names()).toEqual(['aaaa'])
    calls = {}
    await withReadScope(async () => {
      expect(await names()).toEqual(['aaaa'])
      expect(await names()).toEqual(['aaaa'])
      expect(await names()).toEqual(['aaaa'])
    })
    expect(calls).toEqual({ stat: 1 })
    await withReadScope(async () => {
      expect(await names()).toEqual(['aaaa'])
      afterCtimeOf(file)
      writeKeepingMtime(file, 'Host hhhh\n  HostName 10.0.0.1\n')
    })
    expect(await withReadScope(() => names())).toEqual(['hhhh'])
  })
})
