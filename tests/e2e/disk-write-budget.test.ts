/**
 * What a real server writes to disk (src/core/observability/disk-writes.ts, the health monitor's
 * `disk.written` alarm). Only the Claude CLI is mocked.
 *
 * 2026-12-09: the live server wrote 89 GiB to the maintainer's Mac in one day, its data files no
 * larger at the end. Two kinds of write made it up: files written again with the text they
 * already held, and files written whole, many times a minute, for a small change. This is the
 * guard of the first kind and of a server that writes while nothing happens:
 *   - a server nobody uses writes next to nothing through the shared helpers in a quiet window
 *     (a new timer that saves a store every few seconds fails here, and the failure names it);
 *   - the same change asked twice writes its file once;
 *   - the server's own minute row carries what its process wrote, and the alarm is listed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-disk-write-budget'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { runningHealthMonitor } from '../../src/core/health-monitor/index.js'
import { DISK_WRITTEN_METRIC } from '../../src/core/health-monitor/collect.js'
import { diskWritesSince, diskWritesSkipped, processDiskBytesWritten } from '../../src/core/observability/disk-writes.js'
import { addTask } from '../../src/core/task-manager.js'

/** How long the server is left alone. */
const QUIET_MS = 20_000
/**
 * The most the helpers may write in the quiet window. Measured on this test at 2026-12-10: 98,880
 * bytes, one commit of the search index. A store of a megabyte saved every few seconds is over it.
 */
const QUIET_BUDGET_BYTES = 1024 * 1024
/**
 * The most the whole process may send to disk in the quiet window, by the kernel's count: what no
 * helper notes is in it too (a direct fs write, a database's pages, the log). Measured on this
 * test at 2026-12-10: 561,152 bytes. Looser than the helpers' budget: it is the test process's
 * count, the test runner's own files included.
 */
const QUIET_KERNEL_BUDGET_BYTES = 4 * 1024 * 1024

let base = ''
const snapshot = () => new Map(diskWritesSince().map((r) => [r.kind, { bytes: r.bytes, writes: r.writes }]))

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  for (let i = 0; i < 100 && !runningHealthMonitor(); i++) await new Promise((r) => setTimeout(r, 50))
  // Something to keep: a few tasks, so the stores and their exports hold rows.
  for (let i = 0; i < 5; i++) await addTask({ title: `disk budget task ${i}`, project: 'Disk Budget' })
}, 120_000)

afterAll(async () => { await stopServer() })

describe('what a real server writes to disk', () => {
  it('a server nobody uses writes next to nothing', async () => {
    // The start's own writes and the exports the new tasks asked for settle first: until the
    // helpers wrote nothing for a few seconds (a loaded machine takes longer), 40 s at most.
    for (let i = 0, last = snapshot(); i < 10; i++) {
      await new Promise((r) => setTimeout(r, 4_000))
      if (diskWritesSince(last).length === 0) break
      last = snapshot()
    }
    const before = snapshot()
    const kernelBefore = await processDiskBytesWritten()
    await new Promise((r) => setTimeout(r, QUIET_MS))
    const kernelAfter = await processDiskBytesWritten()
    const rows = diskWritesSince(before)
    const total = rows.reduce((n, r) => n + r.bytes, 0)
    const named = rows.map((r) => `${r.kind}=${r.bytes}B/${r.writes}`).join(' ')
    console.log(`[disk-write-budget] quiet ${QUIET_MS / 1000}s: ${total} bytes: ${named || '(nothing)'}`)
    expect(total, `written in a quiet ${QUIET_MS / 1000} s: ${named}`).toBeLessThanOrEqual(QUIET_BUDGET_BYTES)
    // Where the kernel says what this process wrote (macOS under Bun, Linux with /proc/self/io).
    if (kernelBefore === null || kernelAfter === null) return
    console.log(`[disk-write-budget] quiet ${QUIET_MS / 1000}s by the kernel's count: ${kernelAfter - kernelBefore} bytes`)
    expect(kernelAfter - kernelBefore, `the process's own count in a quiet ${QUIET_MS / 1000} s (the helpers noted: ${named})`).toBeLessThanOrEqual(QUIET_KERNEL_BUDGET_BYTES)
  }, 120_000)

  it('the same change asked twice writes its file once', async () => {
    const file = path.join(WALNUT_HOME, 'config', 'share', 'ui-prefs.json')
    // The same pref with the same time: the second merge leaves the file's text as it is.
    const set = () => fetch(`${base}/api/ui-prefs`, {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefs: { 'open-walnut-disk-budget-probe': { v: 'on', ts: 1_796_800_000_000 } } }),
    })
    const first = await set()
    expect(first.status, await first.clone().text()).toBeLessThan(300)
    expect(await fs.readFile(file, 'utf-8')).toContain('open-walnut-disk-budget-probe')
    const inode = (await fs.stat(file)).ino
    const skippedBefore = diskWritesSkipped().writes
    const again = await set()
    expect(again.status).toBeLessThan(300)
    // A rename gives a file a new inode: the same one is a file nobody wrote.
    expect((await fs.stat(file)).ino).toBe(inode)
    expect(diskWritesSkipped().writes).toBeGreaterThan(skippedBefore)
  }, 30_000)

  it('the minute row carries what the process wrote, and the alarm on a day of it is listed', async () => {
    const monitor = runningHealthMonitor()!
    await monitor.tick()
    const view = await (await fetch(`${base}/api/v1/health-monitor`)).json() as { alarms: Array<{ id: string }> }
    expect(view.alarms.map((a) => a.id)).toContain('disk.written')
    // Where the kernel says what this process wrote (macOS under Bun, Linux with /proc/self/io).
    if (await processDiskBytesWritten() === null) return
    const row = monitor.minuteRows[monitor.minuteRows.length - 1]
    expect(row.v[DISK_WRITTEN_METRIC]).toBeGreaterThanOrEqual(0)
  }, 30_000)
})
