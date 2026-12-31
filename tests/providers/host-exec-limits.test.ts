/**
 * The bound on host_exec's run logs and audit (src/providers/host-exec-limits.ts, limitLogs in
 * host-exec-core.ts), with made-up files in a temp state dir. The commands are echo and tail only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ownGroups } from '../helpers/own-process-group.js'
import { guardedPath } from '../setup/exec-guard.js'
import { DAY_MS } from '../../src/lib/folder-limit.js'
import { createHostExec } from '../../src/providers/host-exec-core.js'
import { AUDIT_NAME, cutAudit, limitRunLogs, RUN_LOGS_MAX_BYTES } from '../../src/providers/host-exec-limits.js'
import { createRecall } from '../../src/providers/host-exec-recall.js'

const NOW = Date.parse('2026-06-01T00:00:00Z')
let root: string
let stateDir: string
let logs: string
let auditFile: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-exec-limits-')))
  stateDir = path.join(root, 'state')
  logs = path.join(stateDir, 'host-exec')
  auditFile = path.join(stateDir, AUDIT_NAME)
  fs.mkdirSync(logs, { recursive: true })
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

function put(name: string, ageDays: number, size = 10): void {
  const file = path.join(logs, name)
  fs.writeFileSync(file, Buffer.alloc(size, 97))
  const t = new Date(NOW - ageDays * DAY_MS)
  fs.utimesSync(file, t, t)
}
const names = () => fs.readdirSync(logs).sort()
const limit = (o: { running?: string[]; maxBytes?: number } = {}) =>
  limitRunLogs(stateDir, { running: new Set(o.running ?? []), minAgeMs: DAY_MS, now: NOW, maxBytes: o.maxBytes })

describe('limitRunLogs', () => {
  it('removes old logs and exit files, keeps young ones and names that are no run', async () => {
    for (const n of ['hx-old-1.log', 'hx-old-1.2.log', 'hx-old-1.exit', 'hx-old-1.exit.refused', 'notes.log', 'hx-old-1.txt']) put(n, 31)
    put('hx-young-1.log', 29)
    expect((await limit()).files).toBe(4)
    expect(names()).toEqual(['hx-old-1.txt', 'hx-young-1.log', 'notes.log'])
  })

  it('past the size, the oldest go first, and none a read may still ask for', async () => {
    put('hx-aaaa.log', 5, 600)
    put('hx-bbbb.log', 3, 600)
    put('hx-cccc.log', 0.5, 600)
    put('hx-dddd.log', 0.2, 600)
    await limit({ maxBytes: 1_000 })
    expect(names()).toEqual(['hx-cccc.log', 'hx-dddd.log'])
  })

  it('never the log of a run still going', async () => {
    put('hx-going.log', 90)
    put('hx-going.2.log', 90)
    put('hx-ended.log', 90)
    await limit({ running: ['hx-going'] })
    expect(names()).toEqual(['hx-going.2.log', 'hx-going.log'])
  })
})

const line = (id: string, event: string, at: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ at: new Date(at).toISOString(), event, jobId: id, ...extra }) + '\n'

describe('cutAudit', () => {
  it('past the size it keeps the newest whole lines, in a private file', async () => {
    const all = Array.from({ length: 100 }, (_, i) => line(`hx-run-${1000 + i}`, 'start', NOW - (100 - i) * 1000))
    fs.writeFileSync(auditFile, all.join(''))
    const cut = await cutAudit(auditFile, { now: NOW, maxBytes: 2_000, keepBytes: 1_000 })
    const kept = fs.readFileSync(auditFile, 'utf8')
    expect(all.join('').endsWith(kept)).toBe(true)
    expect(kept.length).toBeLessThanOrEqual(1_000)
    expect(kept.length).toBeGreaterThan(800)
    expect(kept.startsWith('{"at":')).toBe(true)
    expect(cut!.cut).toBe(all.join('').length - kept.length)
    expect(fs.statSync(auditFile).mode & 0o777).toBe(0o600)
    expect(fs.readdirSync(stateDir).sort()).toEqual([AUDIT_NAME, 'host-exec'].sort())
  })

  it('a line another process manager appends while the file is replaced is carried over', async () => {
    fs.writeFileSync(auditFile, Array.from({ length: 100 }, (_, i) => line(`hx-run-${1000 + i}`, 'start', NOW)).join(''))
    const theirs = line('hx-theirs-1', 'end', NOW)
    const rename = fs.promises.rename
    const spy = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      fs.appendFileSync(auditFile, theirs)
      await rename(from, to)
    })
    try { expect(await cutAudit(auditFile, { now: NOW, maxBytes: 2_000, keepBytes: 1_000 })).not.toBeNull() } finally { spy.mockRestore() }
    expect(fs.readFileSync(auditFile, 'utf8').endsWith(theirs)).toBe(true)
  })

  it('lines past the age go a piece at a time, and never a young one', async () => {
    const old = Array.from({ length: 50 }, (_, i) => line(`hx-old-${1000 + i}`, 'start', NOW - 40 * DAY_MS + i))
    const young = Array.from({ length: 5 }, (_, i) => line(`hx-new-${1000 + i}`, 'start', NOW - DAY_MS + i))
    fs.writeFileSync(auditFile, [...old, ...young].join(''))
    await cutAudit(auditFile, { now: NOW, stepBytes: 500 })
    const kept = fs.readFileSync(auditFile, 'utf8')
    expect(kept.endsWith(young.join(''))).toBe(true)
    expect(kept.length - young.join('').length).toBeLessThanOrEqual(1_000)
  })

  it('leaves a small young audit, a missing one and a link alone', async () => {
    expect(await cutAudit(auditFile, { now: NOW })).toBeNull()
    fs.writeFileSync(auditFile, line('hx-run-1', 'start', NOW))
    const ino = fs.statSync(auditFile).ino
    expect(await cutAudit(auditFile, { now: NOW })).toBeNull()
    expect(fs.statSync(auditFile).ino).toBe(ino)
    const link = path.join(root, 'link.jsonl')
    fs.symlinkSync(auditFile, link)
    expect(await cutAudit(link, { now: NOW, maxBytes: 0, keepBytes: 0 })).toBeNull()
  })

  it('a run whose lines were cut is still answered, and lines after the cut are read', async () => {
    const start = (id: string) => line(id, 'start', NOW - 1000, { startedAt: NOW - 1000, taskId: null, taskDir: null, cwd: '/', command: 'true', logFile: path.join(logs, `${id}.log`) })
    const end = (id: string) => line(id, 'end', NOW, { ms: 1000, exitCode: 0, bytes: 0 })
    const ids = Array.from({ length: 30 }, (_, i) => `hx-run-${1000 + i}`)
    fs.writeFileSync(auditFile, ids.map((id) => start(id) + end(id)).join(''))
    const recall = createRecall({ auditFile, stateDir, taskDirRoot: null, keepMs: DAY_MS, defaultTimeoutMs: 1000, now: () => NOW, selfPid: process.pid, alive: () => false })
    expect((await recall.get(ids[0]!))?.exitCode).toBe(0)
    expect(await recall.whileCut(() => cutAudit(auditFile, { now: NOW, maxBytes: 1_000, keepBytes: 1_000 }))).not.toBeNull()
    expect(fs.readFileSync(auditFile, 'utf8')).not.toContain(ids[0]!)
    fs.appendFileSync(auditFile, start('hx-after-1') + end('hx-after-1'))
    expect((await recall.get('hx-after-1'))?.exitCode).toBe(0)
    expect((await recall.get(ids[0]!))?.exitCode).toBe(0)
  })
})

describe('limitLogs', () => {
  it('a run that went on for months keeps its log; one that ended does not; another state dir is bounded too', async () => {
    const own = ownGroups(root)
    let shift = 0
    const core = createHostExec({
      spawn: own.spawn, killGroup: own.killGroup,
      shell: '/bin/sh', home: root, taskDirRoot: null, stateDir, now: () => Date.now() + shift,
      env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: root }, promptProbe: null,
    })
    const before = path.join(root, 'before')
    fs.mkdirSync(path.join(before, 'host-exec'), { recursive: true })
    const left = path.join(before, 'host-exec', 'hx-left-1.log')
    fs.writeFileSync(left, 'x')
    try {
      const done = await core.run({ command: 'echo hi' }) as { jobId: string; logFile: string }
      const going = await core.run({ command: 'tail -f /dev/null', background: true }) as { jobId: string; logFile: string }
      expect((await core.limitLogs([before])).files).toBe(0)
      // Past the size, a run that ended less than a day ago is still answered for, though its log was last written before that.
      fs.truncateSync(left, RUN_LOGS_MAX_BYTES + 1)
      shift = 25 * 60 * 60_000
      expect((await core.limitLogs([before])).files).toBe(0)
      expect(fs.existsSync(left)).toBe(true)
      shift = 27 * 60 * 60_000
      expect((await core.limitLogs([before])).files).toBe(1)
      fs.writeFileSync(left, 'x')
      shift = 40 * DAY_MS
      expect((await core.limitLogs([before])).files).toBe(2)
      expect(fs.existsSync(done.logFile)).toBe(false)
      expect(fs.existsSync(left)).toBe(false)
      expect(fs.existsSync(going.logFile)).toBe(true)
      await core.kill({ jobId: going.jobId })
    } finally { core.close(); own.killAll() }
  })
})
