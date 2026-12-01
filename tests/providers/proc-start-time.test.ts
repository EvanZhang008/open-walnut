/**
 * A macOS pid's start time through libproc, with no child process (proc-start-time.ts).
 *
 * Incident 2026-12-01: the daemon runs inside the server on the Mac, and every identity check of a
 * pid spawned `ps -p <pid> -o lstart=` on the loop thread. Under memory pressure two spawns froze the
 * server for 4.3 s and 2.2 s. The text must stay byte-equal to what ps printed, because registry
 * entries recorded by older daemons compare against it.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import fs from 'node:fs'
import { execFileSync as realExecFileSync, execSync as realExecSync } from 'node:child_process'
import { formatLstart, libprocStartTime, _setLibprocRawForTesting } from '../../src/providers/proc-start-time.js'
import { defaultReadStartTime, defaultReadStartTimes, createAsyncStartTimeReader } from '../../src/providers/daemon-core.js'
import { probeCronProcess } from '../../src/providers/daemon-cron-host.js'

/** fs stand-in for a host without /proc (macOS). */
const noProcFs = {
  readFileSync: () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) },
  existsSync: () => false,
} as unknown as typeof fs

const savedTz = process.env.TZ
function setTz(tz: string | undefined): void {
  if (tz === undefined) delete process.env.TZ
  else process.env.TZ = tz
}
afterEach(() => { setTz(savedTz) })
afterAll(() => { _setLibprocRawForTesting(undefined) })

const epoch = (iso: string): number => Date.parse(iso) / 1000

describe('formatLstart: what `ps -o lstart=` prints under LANG=C', () => {
  beforeEach(() => { setTz('UTC') })

  it('pads the day of month to two with a space, never a zero', () => {
    expect(formatLstart(epoch('2026-05-06T18:59:15Z'))).toBe('Wed May  6 18:59:15 2026')
    expect(formatLstart(epoch('2026-05-16T18:59:15Z'))).toBe('Sat May 16 18:59:15 2026')
    expect(formatLstart(epoch('2026-05-31T00:00:00Z'))).toBe('Sun May 31 00:00:00 2026')
  })

  it('pads hours, minutes and seconds with zeros', () => {
    expect(formatLstart(epoch('2026-01-02T03:04:05Z'))).toBe('Fri Jan  2 03:04:05 2026')
  })

  it('names every month and every day of the week', () => {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    for (let m = 0; m < 12; m++) {
      const text = formatLstart(Date.UTC(2026, m, 15, 12) / 1000)
      expect(text.split(' ')[1]).toBe(months[m])
    }
    // 2026-11-01 is a Sunday.
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    for (let d = 0; d < 7; d++) expect(formatLstart(Date.UTC(2026, 10, 1 + d, 12) / 1000).split(' ')[0]).toBe(days[d])
  })

  it('prints the year of the local date, across New Year in a zone ahead of UTC', () => {
    setTz('Pacific/Auckland')
    // 2026-12-31T12:00:00Z is already January 1st 2027 in New Zealand (UTC+13 in summer).
    expect(formatLstart(epoch('2026-12-31T12:00:00Z'))).toBe('Fri Jan  1 01:00:00 2027')
  })

  it('uses this process\'s time zone, as the ps child would inherit it', () => {
    const at = epoch('2026-05-06T18:59:15Z')
    setTz('UTC'); expect(formatLstart(at)).toBe('Wed May  6 18:59:15 2026')
    setTz('America/Los_Angeles'); expect(formatLstart(at)).toBe('Wed May  6 11:59:15 2026')
    setTz('Asia/Kolkata'); expect(formatLstart(at)).toBe('Thu May  7 00:29:15 2026')
  })

  it('follows daylight saving: spring forward skips 02:00, fall back repeats 01:00', () => {
    setTz('America/Los_Angeles')
    expect(formatLstart(epoch('2026-03-08T09:59:59Z'))).toBe('Sun Mar  8 01:59:59 2026')
    expect(formatLstart(epoch('2026-03-08T10:00:00Z'))).toBe('Sun Mar  8 03:00:00 2026')
    expect(formatLstart(epoch('2026-11-01T08:59:59Z'))).toBe('Sun Nov  1 01:59:59 2026')
    expect(formatLstart(epoch('2026-11-01T09:00:00Z'))).toBe('Sun Nov  1 01:00:00 2026')
  })
})

describe('libprocStartTime', () => {
  beforeEach(() => { setTz('UTC') })
  const reads = (sec: number | null, pid?: number) => (p: number) => (sec === null ? null : { pid: pid ?? p, sec })

  it('answers the ps text for a live pid', () => {
    _setLibprocRawForTesting(reads(epoch('2026-05-06T18:59:15Z')))
    expect(libprocStartTime(51731)).toBe('Wed May  6 18:59:15 2026')
  })

  it('answers undefined (ask ps) when the reader is unavailable', () => {
    _setLibprocRawForTesting(null)
    expect(libprocStartTime(51731)).toBeUndefined()
  })

  it('refuses an answer about another pid: a reused or mismatched pid never reads as the same process', () => {
    _setLibprocRawForTesting(reads(epoch('2026-05-06T18:59:15Z'), 999))
    expect(libprocStartTime(51731)).toBeUndefined()
  })

  it('a pid that is gone (ESRCH) is null; one that is alive but unreadable (EPERM) goes to ps', () => {
    _setLibprocRawForTesting(reads(null))
    const kill = vi.spyOn(process, 'kill')
    try {
      kill.mockImplementation(() => { throw Object.assign(new Error('no such process'), { code: 'ESRCH' }) })
      expect(libprocStartTime(51731)).toBeNull()
      kill.mockImplementation(() => { throw Object.assign(new Error('not permitted'), { code: 'EPERM' }) })
      expect(libprocStartTime(51731)).toBeUndefined()
      kill.mockImplementation(() => true)
      expect(libprocStartTime(51731)).toBeUndefined()
    } finally { kill.mockRestore() }
  })

  it('a reader that throws asks ps instead', () => {
    _setLibprocRawForTesting(() => { throw new Error('ffi') })
    expect(libprocStartTime(51731)).toBeUndefined()
  })

  it('a runtime env with another time zone than this process would print another text: ask ps', () => {
    _setLibprocRawForTesting(reads(epoch('2026-05-06T18:59:15Z')))
    expect(libprocStartTime(51731, { ...process.env, TZ: 'Asia/Tokyo' })).toBeUndefined()
    expect(libprocStartTime(51731, { ...process.env })).toBe('Wed May  6 18:59:15 2026')
  })

  it('never reads a pid that is not a positive integer', () => {
    const raw = vi.fn(() => ({ pid: 0, sec: 1 }))
    _setLibprocRawForTesting(raw)
    for (const pid of [0, -1, 1.5, Number.NaN]) expect(libprocStartTime(pid)).toBeUndefined()
    expect(raw).not.toHaveBeenCalled()
  })
})

describe('the daemon readers spawn no child process where libproc answers (the 2026-12-01 stall)', () => {
  const texts = new Map<number, number>([[5001, epoch('2026-05-06T18:59:15Z')], [5002, epoch('2026-11-01T09:00:00Z')]])
  beforeEach(() => {
    setTz('UTC')
    // 5001 and 5002 are live; every other pid is gone.
    _setLibprocRawForTesting((pid) => (texts.has(pid) ? { pid, sec: texts.get(pid)! } : null))
  })

  it('defaultReadStartTime reads without execSync', () => {
    const execSync = vi.fn(realExecSync)
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
    try {
      expect(defaultReadStartTime(noProcFs, 5001, { execSync })).toBe('Wed May  6 18:59:15 2026')
      expect(defaultReadStartTime(noProcFs, 777777, { execSync })).toBeNull()
    } finally { kill.mockRestore() }
    expect(execSync).not.toHaveBeenCalled()
  })

  it('defaultReadStartTimes reads without execFileSync, and leaves a gone pid out', () => {
    const execFileSync = vi.fn(realExecFileSync)
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }) })
    let got: Map<number, string>
    try { got = defaultReadStartTimes(noProcFs, [5001, 5002, 777777], { execFileSync }) } finally { kill.mockRestore() }
    expect([...got]).toEqual([[5001, 'Wed May  6 18:59:15 2026'], [5002, 'Sun Nov  1 09:00:00 2026']])
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it('the async reader answers at once without execFile', async () => {
    const execFileFn = vi.fn()
    const read = createAsyncStartTimeReader({ fs: noProcFs, execFileFn })
    expect(await read(5002)).toBe('Sun Nov  1 09:00:00 2026')
    expect(execFileFn).not.toHaveBeenCalled()
  })

  it('the cron probe on macOS answers without ps', async () => {
    const execFile = vi.fn()
    const probe = await probeCronProcess(
      { bootId: 'b', pid: 5001, startTime: 'Wed May  6 18:59:15 2026' }, 'b', 'darwin', new AbortController().signal, { execFile } as never,
    )
    expect(probe).toEqual({ status: 'alive', identity: { bootId: 'b', pid: 5001, startTime: 'Wed May  6 18:59:15 2026' } })
    expect(execFile).not.toHaveBeenCalled()
  })

})

describe('the fallback: without libproc the readers ask ps as before', () => {
  beforeEach(() => { _setLibprocRawForTesting(null) })

  it('defaultReadStartTime runs ps -p <pid> -o lstart= under LANG=C', () => {
    const execSync = vi.fn(() => 'Thu May  6 18:59:15 2026\n')
    expect(defaultReadStartTime(noProcFs, 4242, { execSync: execSync as never })).toBe('Thu May  6 18:59:15 2026')
    expect(execSync.mock.calls[0]![0]).toBe('ps -p 4242 -o lstart=')
    expect((execSync.mock.calls[0]![1] as { env: NodeJS.ProcessEnv }).env.LANG).toBe('C')
  })

  it('defaultReadStartTimes sends only the pids libproc could not read to one ps', () => {
    setTz('UTC')
    // libproc answers 4001 only; 4002 is alive but unreadable (EPERM) and goes to ps.
    _setLibprocRawForTesting((pid) => (pid === 4001 ? { pid, sec: epoch('2026-05-06T18:59:15Z') } : null))
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('perm'), { code: 'EPERM' }) })
    const execFileSync = vi.fn(() => '4002 Mon Sep 28 10:00:01 2026\n')
    let got: Map<number, string>
    try { got = defaultReadStartTimes(noProcFs, [4001, 4002], { execFileSync: execFileSync as never }) } finally { kill.mockRestore() }
    expect(execFileSync).toHaveBeenCalledTimes(1)
    expect((execFileSync.mock.calls[0] as unknown[])[1]).toEqual(['-o', 'pid=', '-o', 'lstart=', '-p', '4002'])
    expect([...got]).toEqual([[4001, 'Wed May  6 18:59:15 2026'], [4002, 'Mon Sep 28 10:00:01 2026']])
  })

  it('ps exiting 1 for a gone pid still keeps what libproc read', () => {
    setTz('UTC')
    _setLibprocRawForTesting((pid) => (pid === 4001 ? { pid, sec: epoch('2026-05-06T18:59:15Z') } : null))
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('perm'), { code: 'EPERM' }) })
    const execFileSync = vi.fn(() => { throw Object.assign(new Error('exit 1'), { stdout: '4002 Mon Sep 28 10:00:01 2026\n' }) })
    let got: Map<number, string>
    try { got = defaultReadStartTimes(noProcFs, [4001, 4002, 4003], { execFileSync: execFileSync as never }) } finally { kill.mockRestore() }
    expect([...got]).toEqual([[4001, 'Wed May  6 18:59:15 2026'], [4002, 'Mon Sep 28 10:00:01 2026']])
  })
})

// Where a Mac runs this file: libproc itself against ps itself, for live pids.
describe.skipIf(process.platform !== 'darwin')('libproc equals ps on this Mac', () => {
  it('this process and its parent read byte-equal to `ps -p <pid> -o lstart=`', () => {
    _setLibprocRawForTesting(undefined)
    for (const pid of [process.pid, process.ppid]) {
      const ps = realExecSync(`ps -p ${pid} -o lstart=`, { encoding: 'utf-8', env: { ...process.env, LANG: 'C' } }).trim()
      expect(libprocStartTime(pid)).toBe(ps)
    }
  })
})

describe('ratchet: a synchronous ps start-time read sits behind libproc', () => {
  const root = new URL('../../src/providers/', import.meta.url).pathname
  const files = fs.readdirSync(root).filter((f) => f.endsWith('.ts'))

  it('no module but daemon-core runs a synchronous ps for lstart', () => {
    const hits = files.filter((f) => f !== 'daemon-core.ts' && /exec(File)?Sync\([^)]*lstart/.test(fs.readFileSync(root + f, 'utf-8')))
    expect(hits).toEqual([])
  })

  it('each synchronous ps read in daemon-core asks libprocStartTime first', () => {
    const src = fs.readFileSync(root + 'daemon-core.ts', 'utf-8')
    for (const name of ['defaultReadStartTime', 'defaultReadStartTimes']) {
      const from = src.indexOf(`export function ${name}(`)
      const body = src.slice(from, src.indexOf('\n}\n', from))
      const ps = body.search(/execSync\(|execFileSync\(/)
      expect(ps, `${name} runs ps`).toBeGreaterThan(0)
      const fast = body.indexOf('libprocStartTime(')
      expect(fast, `${name} reads libproc`).toBeGreaterThan(0)
      expect(fast, `${name} reads libproc before ps`).toBeLessThan(ps)
    }
  })
})

describe('formatsLikePs: only a locale and a time zone this process prints as ps does', () => {
  it('trusts C, POSIX, en_US, an unset TZ and zone names', async () => {
    const { formatsLikePs } = await import('../../src/providers/proc-start-time')
    expect(formatsLikePs({})).toBe(true)
    expect(formatsLikePs({ LC_ALL: 'C' })).toBe(true)
    expect(formatsLikePs({ LC_TIME: 'en_US.UTF-8' })).toBe(true)
    expect(formatsLikePs({ TZ: 'America/Los_Angeles' })).toBe(true)
    expect(formatsLikePs({ TZ: ':Asia/Kolkata' })).toBe(true)
    expect(formatsLikePs({ TZ: 'Etc/GMT+3' })).toBe(true)
    expect(formatsLikePs({ TZ: 'UTC' })).toBe(true)
  })
  it('asks ps for another locale or a POSIX rule time zone', async () => {
    const { formatsLikePs } = await import('../../src/providers/proc-start-time')
    expect(formatsLikePs({ LC_ALL: 'zh_CN.UTF-8' })).toBe(false)
    expect(formatsLikePs({ LC_TIME: 'de_DE.UTF-8' })).toBe(false)
    expect(formatsLikePs({ TZ: 'JST-9' })).toBe(false)
    expect(formatsLikePs({ TZ: 'EST5EDT,M3.2.0,M11.1.0' })).toBe(false)
    expect(formatsLikePs({ TZ: '<+03>-3' })).toBe(false)
  })
})
