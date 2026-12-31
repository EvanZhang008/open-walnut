/**
 * The alarms of a host removed from the settings end with it (src/core/health-monitor/gone-hosts.ts).
 * 2026-12-31: every deleted pod left "Remote host stays down, no data" and a disk gauge behind, 480 of
 * 1,040 alarms, for good.
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUILTIN_ALARMS } from '../../../src/core/health-monitor/alarms.js'
import { MinuteCollector } from '../../../src/core/health-monitor/collect.js'
import { HealthMonitor } from '../../../src/core/health-monitor/engine.js'
import { goneHosts, hostOfLabels } from '../../../src/core/health-monitor/gone-hosts.js'
import { HealthStore } from '../../../src/core/health-monitor/store.js'
import type { TellTaskInput } from '../../../src/core/health-monitor/types.js'

const START = Date.parse('2026-12-31T10:00:30Z')
let dir: string
let running: HealthMonitor[] = []
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gone-hosts-')) })
afterEach(async () => {
  for (const m of running) { m.stop(); await m.flushed() }
  running = []
  await fs.rm(dir, { recursive: true, force: true })
})

async function monitor(hosts: Set<string>, clock: { now: number }) {
  const collector = new MinuteCollector({
    dataDir: dir, statfs: async () => ({ bsize: 1024 ** 3, bavail: 200, bfree: 200, blocks: 400 }),
    fdCount: async () => 10, memoryPressure: () => 'normal', sshCertExpiring: async () => false, rssBytes: () => 1, diskWrittenSinceLast: async () => null,
  })
  const told: TellTaskInput[] = []
  const m = new HealthMonitor({
    store: new HealthStore(dir), collector, pid: 1, now: () => clock.now, exitTraceFile: null,
    fixMode: async () => 'start', autoFix: async () => ({ ok: true, detail: 'dialled' }),
    openFixTask: async () => ({ taskId: 'task-1', started: true }), isTaskOpen: async () => true,
    tellTask: async (i) => { told.push(i); return { delivered: true, started: false, detail: 'told' } },
    reopenFixTask: async () => ({ delivered: true, started: true, detail: 'reopened' }),
    goneHosts: async (names) => new Set(names.filter((n) => !hosts.has(n))),
  })
  await m.start({ clock: false })
  running.push(m)
  const minutes = async (n: number) => { for (let i = 0; i < n; i++) { clock.now += 60_000; await m.tick() } }
  return { m, collector, told, minutes }
}
const about = (m: HealthMonitor, host: string) => Object.keys(m.alarms).filter((id) => id.includes(host))

describe('a host removed for good', () => {
  it('takes its alarms and gauges with it, whatever state they are in; the others stay', async () => {
    const hosts = new Set(['pod-a', 'box-b'])
    const { m, collector, told, minutes } = await monitor(hosts, { now: START })
    for (const h of hosts) {
      collector.setGauge(`host.down{host=${h}}`, 1)
      collector.setGauge(`replica.disk_full{target=host:${h}}`, 0)
    }
    await minutes(75)
    expect(m.alarms['host.down{host=pod-a}']?.state).toBe('ALARM')
    expect(m.alarms['host.down{host=pod-a}']?.fixTaskId).toBe('task-1')

    hosts.delete('pod-a')
    await minutes(1)
    expect(about(m, 'pod-a')).toEqual([])
    expect(collector.gaugeKeys().filter((k) => k.includes('pod-a'))).toEqual([])
    expect(told.filter((t) => t.text.includes('pod-a was removed'))).toHaveLength(1)
    expect(about(m, 'box-b')).toHaveLength(2)
    expect(m.alarms['host.down{host=box-b}']?.state).toBe('ALARM')
    // The minute rows of the last hours still name it: they bring nothing back.
    await minutes(5)
    expect(about(m, 'pod-a')).toEqual([])
    expect(told.filter((t) => t.text.includes('pod-a'))).toHaveLength(1)
  })

  it('one removed while no server watched goes at the next start, and its rows bring nothing back', async () => {
    const hosts = new Set(['pod-a'])
    const clock = { now: START }
    const first = await monitor(hosts, clock)
    first.collector.setGauge('host.down{host=pod-a}', 1)
    await first.minutes(35)
    first.m.stop(); await first.m.flushed(); running = []
    hosts.delete('pod-a')
    const second = await monitor(hosts, clock)
    expect(about(second.m, 'pod-a')).toHaveLength(1)
    await second.minutes(3)
    expect(about(second.m, 'pod-a')).toEqual([])
  })
})

describe('which hosts are gone', () => {
  const rows = (merged: string[], stored: string[] | null) => ({
    merged: async () => Object.fromEntries(merged.map((h) => [h, {}])), stored: async () => stored && Object.fromEntries(stored.map((h) => [h, {}])),
  })
  it('only one with no row anywhere; a list that cannot be read decides nothing', async () => {
    expect([...await goneHosts(['pod-a', 'pod-b', 'pod-c'], rows(['pod-a'], ['pod-b']))]).toEqual(['pod-c'])
    expect((await goneHosts(['pod-c'], rows([], null))).size).toBe(0)
    expect((await goneHosts(['pod-c'], { merged: async () => { throw new Error('config') }, stored: async () => ({}) })).size).toBe(0)
  })
  it('a series names a host by host=<alias> or target=host:<alias>, never this machine, the companion or a route', () => {
    expect(hostOfLabels({ host: 'pod-a' })).toBe('pod-a')
    expect(hostOfLabels({ target: 'host:pod-a' })).toBe('pod-a')
    for (const l of [{ host: '__local__' }, { host: '/host-copy', cap: 'x' }, { target: 'companion' }, { op: 'task_get' }, undefined]) expect(hostOfLabels(l)).toBeNull()
  })
  // The class guard: a host-labelled alarm under another label name would outlive its host again.
  it('every built-in alarm about one host names it in a label this reads', () => {
    for (const d of BUILTIN_ALARMS) {
      for (const label of [...d.metric.matchAll(/(\w+)=\*/g)].map((m) => m[1]!)) {
        if (/host|target|machine|pod|alias/i.test(label)) expect(['host', 'target'], `${d.id}: ${label}`).toContain(label)
      }
    }
  })
})
