/**
 * A CLI's process group left without its leader (daemon-leftover-group.ts): the proof that it is the
 * session's own, and the stop's SIGTERM then SIGKILL only of a proven group.
 *
 * 2026-12-14: a restart of a session whose CLI had just exited with code 1 was refused, "process group
 * still exists without its original leader; stop confirmation is pending", and nothing ever ended that
 * group on a service host. Every signal here goes to a stub; the real group is
 * daemon-stop-leftover-group-twins-e2e.test.ts's.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cliStartMs, createDaemonLeftoverGroup, exitSeenOf, leftoverGroupVerdict, lstartMs, memberStartMs, nearZoneChange, parsePgid, psGroupMembers, ticksToMs,
  type GroupMember, type LeftoverSession,
} from '../../src/providers/daemon-leftover-group.js'
import { formatLstart } from '../../src/providers/proc-start-time.js'

const at = (iso: string) => Date.parse(iso)
const CLI_START = at('2026-12-14T18:28:12.000Z')
const EXIT = at('2026-12-14T18:28:19.642Z')

describe('leftoverGroupVerdict', () => {
  it('proves a group whose member started between the CLI and its watched exit', () => {
    expect(leftoverGroupVerdict([at('2026-12-14T18:28:13Z')], CLI_START, EXIT)).toEqual({ ours: true })
    // Members born after the exit (a background shell's child) are ours too once one member predates it.
    expect(leftoverGroupVerdict([at('2026-12-14T18:28:13Z'), at('2026-12-14T18:40:00Z')], CLI_START, EXIT)).toEqual({ ours: true })
  })

  it('refuses a group of the same id made after the exit: the id was reused (2026-12-11, a CLI pid that led a kubectl group two days later)', () => {
    expect(leftoverGroupVerdict([at('2026-12-14T18:30:00Z')], CLI_START, EXIT)).toEqual({ ours: false, why: 'no_member_from_before_exit' })
  })

  // Round 2: starts are whole seconds rounded down and the orphan poll stamps the exit up to a second
  // late, so a member read a hair before the exit may have started just after it (a reused id).
  it('counts a member only a whole second before the watched exit', () => {
    expect(leftoverGroupVerdict([EXIT - 1_000], CLI_START, EXIT)).toEqual({ ours: true })
    expect(leftoverGroupVerdict([EXIT - 999], CLI_START, EXIT)).toEqual({ ours: false, why: 'no_member_from_before_exit' })
    expect(leftoverGroupVerdict([EXIT], CLI_START, EXIT)).toEqual({ ours: false, why: 'no_member_from_before_exit' })
  })

  it('refuses a member older than the CLI', () => {
    expect(leftoverGroupVerdict([at('2026-12-14T18:28:13Z'), at('2026-12-14T18:20:00Z')], CLI_START, EXIT)).toEqual({ ours: false, why: 'member_older_than_cli' })
  })

  it('proves nothing without a watched exit, a CLI start, members or a readable start', () => {
    const one = [at('2026-12-14T18:28:13Z')]
    expect(leftoverGroupVerdict(one, CLI_START, null)).toEqual({ ours: false, why: 'exit_not_watched' })
    expect(leftoverGroupVerdict(one, null, EXIT)).toEqual({ ours: false, why: 'cli_start_unknown' })
    expect(leftoverGroupVerdict([], CLI_START, EXIT)).toEqual({ ours: false, why: 'no_members_listed' })
    expect(leftoverGroupVerdict([null], CLI_START, EXIT)).toEqual({ ours: false, why: 'member_start_unread' })
  })
})

describe('exitSeenOf reads only the exit the daemon watched', () => {
  it('the watched exit time, or unreaped', () => {
    expect(exitSeenOf({ state: 'dead', exitWatchedAt: EXIT })).toBe(EXIT)
    expect(exitSeenOf({ state: 'running' })).toBe('unreaped')
  })
  // Round 1 read the reason text, and reapSession appends "+turn-complete" or "+intentional-stop",
  // so a death found late read as watched.
  it.each(['idle-scan-missed-exit+turn-complete', 'reconcile-dead+intentional-stop', 'stop-confirmed', 'stop-left-group', 'proc-exit'])(
    'no time for a reap with no watched exit, whatever its reason says (%s)', (exitReason) => {
      expect(exitSeenOf({ state: 'dead', exitedAt: EXIT, exitReason } as { state: string; exitWatchedAt?: number })).toBeNull()
    })
})

describe('start times', () => {
  it('Linux clock ticks against the boot time; null without one', () => {
    expect(ticksToMs('123456', 1_797_000_000)).toBe(1_797_000_000_000 + 1_234_560)
    expect(ticksToMs('123456', null)).toBeNull()
    expect(ticksToMs('thread-of-77', 1)).toBeNull()
  })
  it('a member start from the async reader: Linux ticks, else the listing\'s lstart text', async () => {
    const m: GroupMember = { pid: 501, start: formatLstart(CLI_START / 1000), startText: '', command: 'x' }
    expect(await memberStartMs(m, 1_797_000_000, async () => '123456')).toBe(1_797_000_000_000 + 1_234_560)
    expect(await memberStartMs(m, null, async () => formatLstart(CLI_START / 1000))).toBe(CLI_START)
    expect(await memberStartMs(m, null, async () => null)).toBeNull()
  })
  it('the CLI start: the spawn time, else its recorded start (an adopted session on macOS keeps lstart text)', () => {
    expect(cliStartMs(CLI_START, 'ignored', null)).toBe(CLI_START)
    expect(cliStartMs(undefined, '123456', 1_797_000_000)).toBe(1_797_000_000_000 + 1_234_560)
    expect(cliStartMs(undefined, formatLstart(CLI_START / 1000), null)).toBe(CLI_START)
    expect(cliStartMs(undefined, null, null)).toBeNull()
  })
  it('lstart text only in its own shape (Date.parse reads a year into anything)', () => {
    expect(lstartMs(formatLstart(CLI_START / 1000))).toBe(CLI_START)
    expect(lstartMs('thread-of-77')).toBeNull()
  })
  it('a .pgid file holds a group id or nothing', () => {
    expect(parsePgid('33310\n')).toBe(33310)
    for (const text of ['', '1', '0', '12abc', '-5', ' ']) expect(parsePgid(text)).toBeNull()
  })

  describe('near a daylight saving change', () => {
    const saved = process.env.TZ
    beforeAll(() => { process.env.TZ = 'America/Los_Angeles' })
    afterAll(() => { if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved })
    it('a local wall time within an hour of the change is not read (it may name two instants)', () => {
      // The zone took: winter and summer offsets differ.
      expect(new Date('2026-01-15T12:00:00Z').getTimezoneOffset()).not.toBe(new Date('2026-07-15T12:00:00Z').getTimezoneOffset())
      const change = at('2026-11-01T09:00:00Z') // 02:00 PDT -> 01:00 PST
      expect(nearZoneChange(change - 30 * 60_000)).toBe(true)
      expect(lstartMs(formatLstart((change - 30 * 60_000) / 1000))).toBeNull()
      expect(lstartMs(formatLstart((change + 3 * 3_600_000) / 1000))).toBe(change + 3 * 3_600_000)
    })
  })
})

describe('psGroupMembers', () => {
  it('keeps the members of the asked group, with pid, start (and as printed) and command, ps asked in this zone', async () => {
    const out = '  501   500 Mon Dec 14 18:28:13 2026 sleep 117\n  502   777 Mon Dec 14 18:28:13 2026 other\n  503   500 Mon Dec  4 08:00:00 2026 /bin/sh -c x\n'
    let env: Record<string, string> = {}
    const run = ((_f: string, _a: string[], o: { env: Record<string, string> }, cb: (e: Error | null, out: string) => void) => { env = o.env; cb(null, out) }) as never
    expect(await psGroupMembers(500, run, { TZ: 'Elsewhere/Zone' })).toEqual([
      { pid: 501, start: 'Mon Dec 14 18:28:13 2026', startText: 'Mon Dec 14 18:28:13 2026', command: 'sleep 117' },
      { pid: 503, start: 'Mon Dec 4 08:00:00 2026', startText: 'Mon Dec  4 08:00:00 2026', command: '/bin/sh -c x' },
    ])
    expect(env.TZ).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone)
    expect(env.LC_ALL).toBe('C')
  })
  // The budget pause writes this text to disk, and an older server read back after a rollback compares it as is.
  it('envZone keeps the env\'s own zone, for the budget pause\'s recorded text', async () => {
    let env: Record<string, string | undefined> = {}
    const run = ((_f: string, _a: string[], o: { env: Record<string, string> }, cb: (e: Error | null, out: string) => void) => { env = o.env; cb(null, '') }) as never
    await psGroupMembers(500, run, { TZ: 'Elsewhere/Zone' }, 5_000, { envZone: true })
    expect(env.TZ).toBe('Elsewhere/Zone')
    await psGroupMembers(500, run, {}, 5_000, { envZone: true })
    expect(env.TZ).toBeUndefined()
  })
  it('null when ps gives no answer', async () => {
    const run = ((_f: string, _a: string[], _o: unknown, cb: (e: Error | null, out: string) => void) => { cb(new Error('timeout'), '') }) as never
    expect(await psGroupMembers(500, run, {})).toBeNull()
  })
})

describe('endLeftoverGroup', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(EXIT + 400) })
  afterEach(() => { vi.useRealTimers() })

  const member = (pid: number): GroupMember => ({ pid, start: 'ignored', startText: 'ignored', command: 'sleep 117' })
  // Starts come as Linux ticks since BOOT, as the daemon's async reader gives them there.
  const BOOT = 1_797_000_000
  const ticksOf = (ms: number) => String((ms - BOOT * 1000) / 10)
  function world(o: {
    members?: GroupMember[] | null; pgid?: number | null; diesOn?: 'SIGTERM' | 'SIGKILL' | 'never'
    starts?: Record<number, number | null>; gone?: number[]; diesOnTerm?: number[]; kept?: number[]; ownCli?: number[] | null; otherCli?: number[]
  } = {}) {
    let alive = true
    let looked = false
    const signals: string[] = []
    const logs: string[] = []
    const starts: Record<number, number | null> = { ...o.starts }
    const gone = new Set(o.gone ?? [])
    const leftover = createDaemonLeftoverGroup({
      // As the real one: a group with only kept members left reads as gone once looked at.
      isProcessGroupAlive: () => alive && !(looked && o.members !== null && (o.members ?? [member(501)]).every((m) => o.kept?.includes(m.pid))),
      killProcessGroup: (_pid, signal) => {
        signals.push(signal)
        if (o.diesOn === signal || (!o.diesOn && signal === 'SIGTERM')) alive = false
        // A member that dies on the SIGTERM but the next listing still names it (ps raced its exit).
        if (signal === 'SIGTERM') for (const pid of o.diesOnTerm ?? []) { starts[pid] = null; gone.add(pid) }
      },
      lookAtGroup: async () => { looked = true; return { kept: o.kept ?? [] } },
      groupMembers: async () => (o.members === undefined ? [member(501)] : o.members),
      readStartTimeAsync: async (pid) => {
        const ms = pid in starts ? starts[pid]! : at('2026-12-14T18:28:13Z')
        return ms === null ? null : ticksOf(ms)
      },
      pidGone: (pid) => gone.has(pid),
      bootTimeSec: async () => BOOT,
      readPgidFile: async () => (o.pgid === undefined ? 33310 : o.pgid),
      cliIn: async () => {
        const ours = o.ownCli === undefined ? [] : o.ownCli
        return ours && { ours, running: [...ours, ...(o.otherCli ?? [])] }
      },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      logMsg: (_level, msg) => { logs.push(msg) },
    })
    const session: { state: string; exitWatchedAt?: number; exitedAt?: number; exitReason?: string } = { state: 'dead', exitWatchedAt: EXIT }
    const s: LeftoverSession = { sid: 's1', pid: 33310, startTime: null, spawnTs: CLI_START, pgidPath: '/streams/s1.pgid', exitSeen: () => exitSeenOf(session), isCurrent: () => true }
    const run = async (deadline = Date.now() + 8_000) => { const p = leftover.endLeftoverGroup(s, deadline); await vi.runAllTimersAsync(); return p }
    return { run, signals, logs, session, s, leftover, end: () => { alive = false } }
  }

  it('a proven group is sent SIGTERM and answered ended once it is gone', async () => {
    const w = world()
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    expect(w.signals).toEqual(['SIGTERM'])
  })

  it('a group with only the person\'s own service left counts as exited; one beside the session\'s is not named ended', async () => {
    const only = world({ kept: [501] })
    expect(await only.run()).toEqual({ noop: true, reason: 'already_exited' })
    expect(only.signals).toEqual([])
    const beside = world({ members: [member(501), member(502)], kept: [502] })
    expect(await beside.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
  })

  it('a proven group that outlives SIGTERM gets SIGKILL after the proof is read again', async () => {
    const w = world({ diesOn: 'SIGKILL' })
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    expect(w.signals).toEqual(['SIGTERM', 'SIGKILL'])
  })

  // Round 2: a member that exits between the listing and the read failed the whole proof.
  it('a TERM-ignoring member beside a sibling that died on the SIGTERM still gets SIGKILL', async () => {
    const w = world({ members: [member(501), member(502)], diesOn: 'SIGKILL', diesOnTerm: [502] })
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501, 502] })
    expect(w.signals).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it('a member gone before the first read is skipped; a live one unread still fails the proof', async () => {
    const skipped = world({ members: [member(501), member(502)], starts: { 502: null }, gone: [502] })
    expect(await skipped.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501, 502] })
    const live = world({ members: [member(501), member(502)], starts: { 502: null } })
    expect(await live.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'member_start_unread' })
    expect(live.signals).toEqual([])
  })

  it('a member under the CLI\'s own pid leads a reused group: not signalled', async () => {
    const w = world({ members: [member(33310), member(501)] })
    expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'leader_pid_reused' })
    expect(w.signals).toEqual([])
  })

  it('an adopted session with no spawn time is proven against its recorded lstart start', async () => {
    const w = world()
    w.s.spawnTs = undefined
    w.s.startTime = formatLstart(CLI_START / 1000)
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
  })

  it('a group that outlives SIGKILL too is answered as survived, naming its pids', async () => {
    const w = world({ diesOn: 'never' })
    expect(await w.run()).toMatchObject({ noop: true, reason: 'leftover_group_survived', leftoverPids: [501] })
    expect(w.signals).toEqual(['SIGTERM', 'SIGKILL'])
  })

  it.each([
    ['its pgid file names another group', { pgid: 4 }, 'pgid_file_mismatch'],
    ['ps gives no answer', { members: null }, 'members_unread'],
    ['its members came after the exit (a reused id)', { starts: { 501: at('2026-12-14T18:35:00Z') } }, 'no_member_from_before_exit'],
    ['a member start cannot be read', { starts: { 501: null } }, 'member_start_unread'],
  ] as const)('not signalled when %s, and the answer names the pids so a restart goes ahead', async (_what, o, detail) => {
    const w = world(o as Parameters<typeof world>[0])
    expect(await w.run()).toMatchObject({ noop: true, reason: 'leftover_group_not_proven', detail, ...(detail === 'members_unread' ? {} : { leftoverPids: [501] }) })
    expect(w.signals).toEqual([])
    expect(w.logs.some((m) => m.includes('not ended'))).toBe(true)
  })

  // 2026-12-29: a launcher ended while the CLI it ran lived on; after a restart of the server no exit was
  // watched, and that CLI kept every start of the session refused until someone ended it by hand.
  it('an exit nobody watched is proven by the session\'s own CLI in the group, and by nothing less', async () => {
    const unwatched = (o: Parameters<typeof world>[0]) => { const w = world(o); delete w.session.exitWatchedAt; return w }
    const own = unwatched({ members: [member(501), member(502)], ownCli: [502] })
    expect(await own.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501, 502] })
    expect(own.signals).toEqual(['SIGTERM'])
    for (const o of [
      { ownCli: [] }, { ownCli: null },
      // Named by the guard's read, gone or spared by the listing: no member stands for the CLI.
      { ownCli: [999] }, { members: [member(501), member(502)], kept: [502], ownCli: [502] },
    ]) {
      const w = unwatched(o)
      expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'exit_not_watched' })
      expect(w.signals).toEqual([])
    }
    // A server that no longer lists the session knows no start time; the CLI is proof without it.
    const unlisted = unwatched({ ownCli: [501] })
    unlisted.s.spawnTs = undefined
    expect(await unlisted.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    // Every other check still holds beside it.
    const older = unwatched({ ownCli: [501], starts: { 501: CLI_START - 60_000 } })
    expect(await older.run()).toMatchObject({ detail: 'member_older_than_cli' })
    const reused = unwatched({ ownCli: [501], pgid: 4 })
    expect(await reused.run()).toMatchObject({ detail: 'pgid_file_mismatch' })
    expect([...older.signals, ...reused.signals]).toEqual([])
  })

  // The launcher ended within the second it started the CLI in: no member predates the watched exit by one.
  it('a watched exit no member predates by a second is proven by the session\'s own CLI', async () => {
    const w = world({ starts: { 501: at('2026-12-14T18:28:19Z') }, ownCli: [501] })
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
  })

  it('with no stop asked, only a group that still holds a CLI of the session is ended', async () => {
    const ask = async (w: ReturnType<typeof world>) => { const p = w.leftover.endLeftCli(w.s); await vi.runAllTimersAsync(); return p }
    // The watched exit proves the group; the CLI need not carry the id (a launcher that clears the environment).
    const cli = world({ otherCli: [501] })
    expect(await ask(cli)).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
    // A job the session left running, and a table nobody could read: left alone, and not a word in the log.
    for (const o of [{}, { ownCli: null }]) {
      const job = world(o)
      expect(await ask(job)).toBeNull()
      expect([job.signals, job.logs]).toEqual([[], []])
    }
  })

  it('it runs after a moment, in the session\'s turn; what ended by itself or was replaced is left alone', async () => {
    const turns: string[] = []
    const inTurn = async (work: () => Promise<unknown>) => { turns.push('in'); await work(); turns.push('out') }
    const w = world({ ownCli: [501] })
    w.leftover.endLeftCliInTurn(w.s, inTurn, 2_000)
    await vi.advanceTimersByTimeAsync(1_900)
    expect([w.signals, turns]).toEqual([[], []])
    await vi.runAllTimersAsync()
    expect(w.signals).toEqual(['SIGTERM'])
    expect(turns).toEqual(['in', 'out'])
    const gone = world({ ownCli: [501] })
    gone.leftover.endLeftCliInTurn(gone.s, inTurn, 2_000)
    gone.end()
    const replaced = world({ ownCli: [501] })
    replaced.leftover.endLeftCliInTurn({ ...replaced.s, isCurrent: () => false }, inTurn)
    await vi.runAllTimersAsync()
    expect([...gone.signals, ...replaced.signals]).toEqual([])
    expect(turns).toEqual(['in', 'out'])
  })

  it('a death found late, its reason suffixed by the reap, is not proven', async () => {
    const w = world()
    delete w.session.exitWatchedAt
    Object.assign(w.session, { exitedAt: EXIT, exitReason: 'idle-scan-missed-exit+turn-complete' })
    expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'exit_not_watched' })
    expect(w.signals).toEqual([])
  })

  // Round 1: a failed proof reaped as stop-confirmed, and the next stop proved a foreign group against that reap.
  it('a stop not proven, its reap, then a second stop: still not proven, nothing signalled', async () => {
    const w = world()
    w.session.state = 'running'
    delete w.session.exitWatchedAt
    expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'exit_not_watched' })
    // What the stop then does (daemon-session-stop.ts endLeftover): a reap that watched no exit.
    Object.assign(w.session, { state: 'dead', exitedAt: Date.now(), exitReason: 'stop-left-group' })
    expect(await w.run()).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'exit_not_watched' })
    expect(w.signals).toEqual([])
  })

  it('waits for the reap of a CLI just gone, then proves the group by its watched exit', async () => {
    const w = world()
    w.session.state = 'running'
    delete w.session.exitWatchedAt
    setTimeout(() => { w.session.state = 'dead'; w.session.exitWatchedAt = EXIT }, 300)
    expect(await w.run()).toEqual({ reason: 'leftover_group_ended', endedPids: [501] })
  })

  it('a deadline already past (the stop waited in line) signals nothing', async () => {
    const w = world()
    expect(await w.run(Date.now() - 1)).toMatchObject({ reason: 'leftover_group_not_proven', detail: 'out_of_time' })
    expect(w.signals).toEqual([])
  })
})
