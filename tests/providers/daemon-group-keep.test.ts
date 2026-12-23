/**
 * A session's group signals leave alone the person's own terminal service (daemon-process-groups.ts).
 *
 * 2026-12-23: a session's shell sourced a start-up file that starts `shpool daemon` when none runs. The
 * service sat in the CLI's process group, so the first SIGINT of a stop, an idle reap or the clean-up
 * after an exit would have ended it with every terminal open in it. No test here sends a real signal:
 * `kill` and the process table are stubs.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { psProgram } from '../../src/utils/ps-program.js'
import { createDaemonProcessGroups, keptMembers, parseProcessRows, PROCESS_TABLE_ARGS, statRow, type ProcessRow } from '../../src/providers/daemon-process-groups.js'

const CLI = 4000
const row = (pid: number, ppid: number, pgid: number, o: { tty?: boolean; zombie?: boolean; name?: string } = {}): ProcessRow => ({ pid, ppid, pgid, tty: o.tty ?? false, zombie: o.zombie ?? false, name: o.name ?? 'node' })
const cli = row(CLI, 1, CLI, { name: 'claude' })
const mcp = row(4010, CLI, CLI)
const service = row(4020, 1, CLI, { name: 'shpool' })
const terminal = row(4021, 4020, 4021, { tty: true, name: 'zsh' })

describe('keptMembers', () => {
  it('keeps a terminal service that runs on its own, with a terminal open or none, and its helpers', () => {
    expect(keptMembers([cli, mcp, service, terminal], CLI)).toEqual({ kept: [4020], others: [CLI, 4010] })
    expect(keptMembers([cli, service], CLI)).toEqual({ kept: [4020], others: [CLI] })
    expect(keptMembers([cli, service, row(4023, 4020, CLI), row(4024, 4023, 4024, { tty: true })], CLI)).toEqual({ kept: [4020, 4023], others: [CLI] })
  })

  it('keeps one whose starting shell still runs once a terminal is open in it', () => {
    const shell = row(4030, CLI, CLI, { name: 'zsh' }), started = row(4031, 4030, CLI, { name: 'shpool' })
    expect(keptMembers([cli, shell, started, row(4032, 4031, 4032, { tty: true })], CLI)).toEqual({ kept: [4031], others: [CLI, 4030] })
  })

  it('ends the same program as a client under the session\'s shell', () => {
    const shell = row(4030, CLI, CLI, { name: 'zsh' })
    expect(keptMembers([cli, shell, row(4031, 4030, CLI, { name: 'shpool' })], CLI).kept).toEqual([])
  })

  it('ends a job of the session with a terminal of its own, its starter gone, the CLI alive or not', () => {
    const job = row(4030, 1, CLI, { name: 'script' }), pty = row(4031, 4030, 4031, { tty: true })
    expect(keptMembers([cli, job, pty], CLI)).toEqual({ kept: [], others: [CLI, 4030] })
    expect(keptMembers([job, pty], CLI)).toEqual({ kept: [], others: [4030] })
  })

  it('counts no zombie', () => {
    expect(keptMembers([row(CLI, 1, CLI, { zombie: true, name: 'claude' }), service], CLI)).toEqual({ kept: [4020], others: [] })
  })

  it('survives a parent loop in a torn read', () => {
    expect(keptMembers([cli, row(5, 6, CLI, { name: 'shpool' }), row(6, 5, CLI), row(7, 6, 7, { tty: true })], CLI).others).toEqual([CLI])
  })

  it('reads ps on Linux and macOS, and /proc', () => {
    expect(parseProcessRows('   12     1    12 ?        Ss   tmux: server\n  345    12   345 pts/3    Z    zsh\n junk\n')).toEqual([row(12, 1, 12, { name: 'tmux: server' }), row(345, 12, 345, { tty: true, zombie: true, name: 'zsh' })])
    expect(parseProcessRows('   12     1    12 ??       Ss   /opt/homebrew/bin/shpool\n  345    12   345 ttys003  S+   -zsh\n')).toEqual([row(12, 1, 12, { name: 'shpool' }), row(345, 12, 345, { tty: true, name: '-zsh' })])
    expect(statRow('12', '12 (tmux: server) S 1 12 12 0 -1')).toEqual(row(12, 1, 12, { name: 'tmux: server' }))
    expect(statRow('13', '13 (a) b) Z 12 13 13 34816 13')).toEqual(row(13, 12, 13, { tty: true, zombie: true, name: 'a) b' }))
  })

  it('this machine\'s own ps answers those columns', () => {
    const rows = parseProcessRows(String(execFileSync(psProgram(), [...PROCESS_TABLE_ARGS], { encoding: 'utf-8' })))
    expect(rows.find((r) => r.pid === process.pid)).toMatchObject({ ppid: process.ppid })
  })
})

/** A machine whose processes end on the signals named in `endsOn` (default: any), read by a stub table. */
function world(rows: ProcessRow[], o: { endsOn?: string[]; unread?: boolean; firstReads?: ProcessRow[][]; lookMs?: number } = {}) {
  let live = [...rows]
  const sent: Array<[number, string]> = []
  const kill = (target: number, signal: NodeJS.Signals | 0) => {
    const hit = live.filter((r) => (target < 0 ? r.pgid === -target : r.pid === target))
    if (hit.length === 0) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    if (signal === 0) return
    sent.push([target, signal])
    if (!o.endsOn || o.endsOn.includes(signal)) live = live.filter((r) => !hit.includes(r))
  }
  const table = () => (o.unread ? null : o.firstReads?.shift() ?? [...live])
  const noChild = (() => { throw new Error('no child in this test') }) as never
  const groups = createDaemonProcessGroups({
    logMsg: () => {}, setTimeout, execFileSync: noChild, execFile: noChild, kill, processTable: async () => { if (o.lookMs) await new Promise((r) => setTimeout(r, o.lookMs)); return table() }, processTableNow: table,
  })
  /** What a caller that polls the group reads in the end: each ask a second after the one before. */
  const poll = async (until: boolean) => {
    let alive = !until
    for (let i = 0; i < 4 && alive !== until; i++) {
      vi.setSystemTime(Date.now() + 1_100)
      alive = groups.isProcessGroupAlive(CLI)
      for (let t = 0; t < 20; t++) await Promise.resolve()
    }
    return alive
  }
  const aliveInTheEnd = () => poll(false)
  const aliveAgain = () => poll(true)
  return { groups, sent, aliveInTheEnd, aliveAgain, end: (pid: number) => { live = live.filter((r) => r.pid !== pid) }, add: (r: ProcessRow) => { live.push(r) }, pids: () => live.map((r) => r.pid) }
}

describe('a session group\'s signals', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('reach every member but the person\'s service, before the call answers, and the group then reads as gone', async () => {
    const w = world([cli, mcp, service, terminal])
    expect(await w.groups.killProcessGroup(CLI, 'SIGINT')).toBe(true)
    expect(w.sent).toEqual([[CLI, 'SIGINT'], [4010, 'SIGINT']])
    expect(w.pids()).toEqual([4020, 4021])
    expect(await w.aliveInTheEnd()).toBe(false)
  })

  it('a process the CLI started on its way out keeps the group alive and gets the next signal', async () => {
    const w = world([cli, mcp, service, terminal])
    await w.groups.killProcessGroup(CLI, 'SIGINT')
    w.add(row(4040, 1, CLI)) // an exit hook, forked after the look
    expect(await w.aliveInTheEnd()).toBe(true)
    await w.groups.killProcessGroup(CLI, 'SIGTERM')
    expect(w.sent.at(-1)).toEqual([4040, 'SIGTERM'])
    expect(await w.aliveInTheEnd()).toBe(false)
  })

  it('a daemon that never looked at a leaderless group finds the service alone in it by itself', async () => {
    const w = world([service, terminal])
    expect(w.groups.isProcessGroupAlive(CLI)).toBe(true)
    expect(await w.aliveInTheEnd()).toBe(false)
    expect(w.sent).toEqual([])
    w.end(4020)
    expect(w.groups.isProcessGroupAlive(CLI)).toBe(false)
  })

  it('a child forked while the table was read, its parent gone since, still counts', async () => {
    const child = row(4041, 1, CLI)
    const w = world([service, terminal, child], { firstReads: [[service, terminal]] })
    expect(await w.aliveInTheEnd()).toBe(true)
  })

  it('gone is never the last word: a session process seen later counts again', async () => {
    const w = world([service, terminal])
    expect(await w.aliveInTheEnd()).toBe(false)
    w.add(row(4042, 1, CLI))
    expect(await w.aliveAgain()).toBe(true)
  })

  it('the kill ladder waits from each signal, so a slow look lets none overtake another', async () => {
    const w = world([cli, mcp], { endsOn: ['SIGKILL'], lookMs: 3_000 })
    w.groups.killSessionProcessGroup(CLI, 's')
    await vi.advanceTimersByTimeAsync(3_000)
    expect(w.sent.map(([, s]) => s)).toEqual(['SIGINT'])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(w.sent.map(([, s]) => s)).toEqual(['SIGINT'])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(w.sent.map(([, s]) => s)).toEqual(['SIGINT', 'SIGTERM'])
    await vi.advanceTimersByTimeAsync(4_999)
    expect(w.sent).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(w.sent.map(([, s]) => s)).toEqual(['SIGINT', 'SIGTERM', 'SIGKILL'])
  })

  it('a group of the session alone takes the one group signal as before', async () => {
    const w = world([cli, mcp])
    await w.groups.killProcessGroup(CLI, 'SIGTERM')
    expect(w.sent).toEqual([[-CLI, 'SIGTERM']])
    expect(w.groups.isProcessGroupAlive(CLI)).toBe(false)
    expect(await w.groups.killProcessGroup(CLI, 'SIGTERM')).toBe(false)
    expect(await world([cli]).groups.killProcessGroup(1, 'SIGTERM')).toBe(false)
  })

  it('a process table nobody can read sends the signal to the CLI alone, never to the group', async () => {
    const w = world([cli, service, terminal], { unread: true })
    expect(await w.groups.killProcessGroup(CLI, 'SIGINT')).toBe(true)
    expect(await w.groups.killProcessGroup(CLI, 'SIGTERM')).toBe(false)
    expect(w.sent).toEqual([[CLI, 'SIGINT']])
    expect(await w.aliveInTheEnd()).toBe(true)
  })

  it('with the CLI gone and the table unread since, goes by the last look', async () => {
    const o = { endsOn: ['SIGKILL'], unread: false }
    const w = world([cli, mcp, service, terminal], o)
    await w.groups.killProcessGroup(CLI, 'SIGINT')
    w.end(CLI); o.unread = true
    await w.groups.killProcessGroup(CLI, 'SIGKILL')
    expect(w.pids()).toEqual([4020, 4021])
  })

  it('the isolated-dir exit, which cannot wait, spares the service too', () => {
    const w = world([cli, mcp, service, terminal])
    expect(w.groups.killProcessGroupNow(CLI, 'SIGINT')).toBe(true)
    expect(w.pids()).toEqual([4020, 4021])
    expect(w.groups.runningGroupsSync([CLI])).toEqual([])
  })
})

describe('guard: every caller waits for the signal it asked for', () => {
  // How many signals a file may send is tests/core/signal-call-ratchet.test.ts's.
  const dir = path.resolve(__dirname, '../../src/providers')
  const code = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => !/^\s*(\*|\/\/)/.test(l))
  const calls = fs.readdirSync(dir).filter((f) => /^(daemon-|acp-daemon).*\.ts$/.test(f))
    .flatMap((f) => code(f).filter((l) => /\b(killProcessGroup|killProcessGroupFn|signalProcessGroup|signalGroupOnly)\(/.test(l) && !/\bfunction /.test(l)).map((l) => `${f}: ${l.trim()}`))

  it('awaits it, keeps the promise for a later wait, or says it does not', () => {
    expect(calls.length).toBeGreaterThan(15)
    expect(calls.filter((l) => !/(\bawait|\bvoid|\bconst sent =) (killProcessGroup|killProcessGroupFn|signalProcessGroup|signalGroupOnly)\(/.test(l))).toEqual([])
  })

  it('the engine workers\' signals are the same ones', () => {
    expect(code('daemon-standalone.ts').join('\n')).toContain('groups: { kill: killProcessGroup, alive: isProcessGroupAlive }')
  })
})
