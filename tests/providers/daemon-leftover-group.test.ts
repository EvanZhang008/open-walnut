/**
 * A CLI's process group left without its leader (daemon-leftover-group.ts): the proof that it is the
 * session's own, and the stop's SIGTERM then SIGKILL only of a proven group.
 *
 * 2026-12-14: a restart of a session whose CLI had just exited with code 1 was refused, "process group
 * still exists without its original leader; stop confirmation is pending", and nothing ever ended that
 * group on a service host. Every signal here goes to a stub; the real group is
 * daemon-stop-leftover-group-twins-e2e.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cliStartMs, createDaemonLeftoverGroup, exitSeenOf, leftoverGroupVerdict, psGroupMembers,
  type GroupMember, type LeftoverSession,
} from '../../src/providers/daemon-leftover-group.js'

const at = (iso: string) => Date.parse(iso)
// ps lstart, C locale, in this process's time zone, as psGroupMembers keeps it.
const lstart = (iso: string) => new Date(iso).toString().replace(/^(\w{3}) (\w{3}) (\d{2}) (\d{4}) ([\d:]{8}).*$/, '$1 $2 $3 $5 $4').replace(/ 0(\d) /, ' $1 ')
const member = (pid: number, iso: string): GroupMember => ({ pid, start: lstart(iso), command: 'sleep 117' })

const CLI_START = '2026-12-14T18:28:12.000Z'
const EXIT = at('2026-12-14T18:28:19.642Z')

describe('leftoverGroupVerdict', () => {
  it('proves a group whose member started between the CLI and its watched exit', () => {
    expect(leftoverGroupVerdict([member(501, '2026-12-14T18:28:13Z')], at(CLI_START), EXIT)).toEqual({ ours: true })
    // Members born after the exit (a background shell's child) are ours too once one member predates it.
    expect(leftoverGroupVerdict([member(501, '2026-12-14T18:28:13Z'), member(502, '2026-12-14T18:40:00Z')], at(CLI_START), EXIT)).toEqual({ ours: true })
  })

  it('a member started in the second of the exit counts (ps prints whole seconds)', () => {
    expect(leftoverGroupVerdict([member(501, '2026-12-14T18:28:19Z')], at(CLI_START), EXIT)).toEqual({ ours: true })
  })

  it('refuses a group of the same id made after the exit: the id was reused (2026-12-11, a CLI pid that led a kubectl group two days later)', () => {
    expect(leftoverGroupVerdict([member(35794, '2026-12-14T18:30:00Z')], at(CLI_START), EXIT)).toEqual({ ours: false, why: 'no_member_from_before_exit' })
  })

  it('refuses a member older than the CLI', () => {
    expect(leftoverGroupVerdict([member(501, '2026-12-14T18:28:13Z'), member(400, '2026-12-14T18:20:00Z')], at(CLI_START), EXIT)).toEqual({ ours: false, why: 'member_older_than_cli' })
  })

  it('proves nothing without a watched exit, a CLI start, members or a readable start', () => {
    const one = [member(501, '2026-12-14T18:28:13Z')]
    expect(leftoverGroupVerdict(one, at(CLI_START), null)).toEqual({ ours: false, why: 'exit_not_watched' })
    expect(leftoverGroupVerdict(one, null, EXIT)).toEqual({ ours: false, why: 'cli_start_unknown' })
    expect(leftoverGroupVerdict([], at(CLI_START), EXIT)).toEqual({ ours: false, why: 'no_members_listed' })
    expect(leftoverGroupVerdict([{ pid: 501, start: 'garbled', command: 'x' }], at(CLI_START), EXIT)).toEqual({ ours: false, why: 'member_start_unread' })
  })
})

describe('cliStartMs', () => {
  it('reads ps lstart text, and Linux clock ticks against the boot time', () => {
    expect(cliStartMs(lstart(CLI_START), null)).toBe(at(CLI_START))
    expect(cliStartMs('123456', 1_797_000_000)).toBe(1_797_000_000_000 + 1_234_560)
  })
  it('null when it cannot tell: no record, ticks with no boot time, a thread marker', () => {
    expect(cliStartMs(null, 1)).toBeNull()
    expect(cliStartMs('123456', null)).toBeNull()
    expect(cliStartMs('thread-of-77', 1)).toBeNull()
  })
})

describe('exitSeenOf', () => {
  it('the reap time of a death the daemon watched', () => {
    expect(exitSeenOf({ state: 'dead', exitedAt: EXIT, exitReason: 'proc-exit' })).toBe(EXIT)
    expect(exitSeenOf({ state: 'running', exitedAt: null, exitReason: null })).toBe('unreaped')
  })
  it('no time for a death found late or a reap of a pid that was not ours', () => {
    expect(exitSeenOf({ state: 'dead', exitedAt: EXIT, exitReason: 'reconcile-dead' })).toBeNull()
    expect(exitSeenOf({ state: 'dead', exitedAt: EXIT, exitReason: 'pid-recycled' })).toBeNull()
    expect(exitSeenOf({ state: 'dead', exitedAt: null, exitReason: 'proc-exit' })).toBeNull()
  })
})

describe('psGroupMembers', () => {
  it('keeps the members of the asked group, with pid, start and command', async () => {
    const out = '  501   500 Mon Dec 14 18:28:13 2026 sleep 117\n  502   777 Mon Dec 14 18:28:13 2026 other\n  503   500 Mon Dec  4 08:00:00 2026 /bin/sh -c x\n'
    const run = ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => { cb(null, out) }) as never
    expect(await psGroupMembers(500, run, {})).toEqual([
      { pid: 501, start: 'Mon Dec 14 18:28:13 2026', command: 'sleep 117' },
      { pid: 503, start: 'Mon Dec 4 08:00:00 2026', command: '/bin/sh -c x' },
    ])
  })
  it('null when ps gives no answer', async () => {
    const run = ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => { cb(new Error('timeout'), '') }) as never
    expect(await psGroupMembers(500, run, {})).toBeNull()
  })
})

describe('endLeftoverGroup', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(EXIT + 400) })
  afterEach(() => { vi.useRealTimers() })

  function world(o: { members?: GroupMember[] | null; pgid?: number | null; diesOn?: 'SIGTERM' | 'SIGKILL' | 'never' } = {}) {
    let alive = true
    const signals: string[] = []
    const logs: string[] = []
    const leftover = createDaemonLeftoverGroup({
      isProcessGroupAlive: () => alive,
      killProcessGroup: (_pid, signal) => { signals.push(signal); if (o.diesOn === signal || (!o.diesOn && signal === 'SIGTERM')) alive = false },
      groupMembers: async () => (o.members === undefined ? [member(501, '2026-12-14T18:28:13Z')] : o.members),
      bootTimeSec: async () => null,
      readPgidFile: async () => (o.pgid === undefined ? 33310 : o.pgid),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      logMsg: (_level, msg) => { logs.push(msg) },
    })
    const session = { state: 'dead', exitedAt: EXIT as number | null, exitReason: 'proc-exit' as string | null }
    const s: LeftoverSession = { sid: 's1', pid: 33310, startTime: lstart(CLI_START), pgidPath: '/streams/s1.pgid', exitSeen: () => exitSeenOf(session), isCurrent: () => true }
    const run = async () => { const p = leftover.endLeftoverGroup(s); await vi.runAllTimersAsync(); return p }
    return { run, signals, logs, session, s }
  }

  it('a proven group is sent SIGTERM and answered ended once it is gone', async () => {
    const w = world()
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    expect(w.signals).toEqual(['SIGTERM'])
  })

  it('a proven group that outlives SIGTERM gets SIGKILL after the proof is read again', async () => {
    const w = world({ diesOn: 'SIGKILL' })
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    expect(w.signals).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it('a group that outlives SIGKILL too is answered as survived, naming its pids', async () => {
    const w = world({ diesOn: 'never' })
    expect(await w.run()).toMatchObject({ noop: true, reason: 'leftover_group_survived', leftoverPids: [501] })
    expect(w.signals).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it.each([
    ['its pgid file names another group', { pgid: 4 }, 'pgid_file_mismatch'],
    ['ps gives no answer', { members: null }, 'members_unread'],
    ['its members came after the exit (a reused id)', { members: [member(9, '2026-12-14T18:35:00Z')] }, 'no_member_from_before_exit'],
  ] as const)('not signalled when %s, and the answer names the pids so a restart goes ahead', async (_what, o, detail) => {
    const w = world(o as Parameters<typeof world>[0])
    const answer = await w.run()
    expect(answer).toMatchObject({ noop: true, reason: 'leftover_group_not_proven', detail })
    expect(w.signals).toEqual([])
    expect(w.logs.some((m) => m.includes('not ended'))).toBe(true)
  })

  it('not signalled when the exit was not watched (found late by a reconcile)', async () => {
    const w = world()
    w.session.exitReason = 'reconcile-dead'
    expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'exit_not_watched' })
    expect(w.signals).toEqual([])
  })

  it('waits for the reap of a CLI just gone, then proves the group by its time', async () => {
    const w = world()
    w.session.state = 'running'
    w.session.exitedAt = null
    setTimeout(() => { w.session.state = 'dead'; w.session.exitedAt = EXIT }, 300)
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
  })
})
