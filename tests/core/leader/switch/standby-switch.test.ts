/**
 * A switch that stopped after the old home's server stopped for it, as that home's standby shows and resumes it
 * (src/core/leader/switch/standby-switch.ts): the view each stop gets, the keys it offers, the gates on a key, the
 * verdict file the resume before the commit goes on (check-verdict.ts), and that the standby itself writes nothing in
 * the home when a key is pressed (the command it spawns is stubbed here, so nothing runs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const spawned: Array<{ cmd: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string; detached?: boolean; unref: boolean; child: EventEmitter }> = []
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (cmd: string, args: string[], o: { env: NodeJS.ProcessEnv; cwd?: string; detached?: boolean }) => {
      const child = new EventEmitter() as EventEmitter & { pid: number; unref(): void }
      const at = spawned.push({ cmd, args, env: o.env, cwd: o.cwd, detached: o.detached, unref: false, child }) - 1
      child.pid = 424242
      child.unref = () => { spawned[at]!.unref = true }
      return child
    },
  }
})

const { recoveryOf, keyRefusal, standbySwitchDoor } = await import('../../../../src/core/leader/switch/standby-switch.js')
const { writeCheckVerdict, readCheckVerdict, verdictRefusal } = await import('../../../../src/core/leader/switch/check-verdict.js')
const { checkVerdictFile, standbyCommandLog } = await import('../../../../src/core/leader/switch/machine-id.js')
const { writeMarker } = await import('../../../../src/core/leader/switch/records.js')
import type { RecoveryInput } from '../../../../src/core/leader/switch/standby-switch.js'
import type { WindowSwitchFacts } from '../../../../src/core/leader/switch/window-switch.js'
import type { HandedOverMarker } from '../../../../src/core/leader/switch/records.js'

const T0 = Date.parse('2026-12-02T21:40:00Z')
/** A Walnut id as auth.json keeps one (32 hex). */
const WALNUT_ID = 'a1'.repeat(16)
const marker = (o: Partial<HandedOverMarker> = {}): HandedOverMarker => ({ switchId: 'sw1', to: 'machine-b', state: 'switching', handover: 7, ...o } as HandedOverMarker)
const facts = (o: Partial<WindowSwitchFacts> = {}): WindowSwitchFacts => ({
  id: 'sw1', to: 'machine-b', step: 'wait-target', running: false, cancellable: false, committed: false, handover: 7, cancelAsked: false,
  startedAt: new Date(T0).toISOString(), startedBy: null, rollbackWhy: null, refused: null, cancelTooLate: null,
  last: { step: 'wait-target', at: new Date(T0 + 20_000).toISOString() }, stoppedAt: null, ...o,
})
const handoverRecord = { number: 7, kind: 'handover' as const, holder: 'machine-a', by: 'machine-a', from: 'machine-a', to: 'machine-b' }
const commitRecord = { number: 8, kind: 'grant' as const, holder: 'machine-b', by: 'machine-b' }
const input = (o: Partial<RecoveryInput> = {}): RecoveryInput => ({
  marker: marker(), facts: facts(), live: { record: handoverRecord as never, known: true, at: T0 + 60_000 }, gate: null, host: 'cloud-box', command: null, now: T0 + 60_000, ...o,
})

describe('how long Walnut has been down', () => {
  // The design's section 5: the standby page says it while the switch is under way or stopped, from the record's stop.
  it('from the record\'s switch stop, in every view a switch shows; past the commit only since when this computer stopped; none before the stop', async () => {
    const { standbyPage } = await import('../../../../src/core/leader/switch/standby-page.js')
    const stoppedAt = new Date(T0 + 10_000).toISOString()
    const pageOf = (r: ReturnType<typeof recoveryOf>) => standbyPage({ home: '/h', leader: 'machine-b', leaderDoors: [], switchId: 'sw1', message: 'm', marker: marker() } as never, { on: true, recovery: r!, person: true }, T0 + 17_000)
    for (const f of [facts({ running: true, stoppedAt }), facts({ stoppedAt })]) {
      const r = recoveryOf(input({ facts: f }))!
      expect(r.downSince, r.phase).toBe(T0 + 10_000)
      expect(pageOf(r)).toContain(`<p id="rec-down">Walnut has been down <span data-down-since="${T0 + 10_000}">7 s</span>.</p>`)
    }
    // Accepted: the new leader may run by now, so "down" would not be true.
    const committed = recoveryOf(input({ facts: facts({ committed: true, stoppedAt }) }))!
    expect(committed.phase).toBe('stopped-committed')
    expect(pageOf(committed)).toContain(`<p id="rec-down">Walnut on this computer stopped <span data-down-since="${T0 + 10_000}">7 s</span> ago.</p>`)
    expect(pageOf(committed)).not.toContain('Walnut has been down')
    // A Finish running after the commit: still only since when this computer stopped.
    const finishing = recoveryOf(input({ facts: facts({ committed: true, running: true, stoppedAt }) }))!
    expect([finishing.phase, finishing.downCommitted]).toEqual(['running', true])
    expect(pageOf(finishing)).not.toContain('Walnut has been down')
    expect(recoveryOf(input())!.downSince).toBeNull()
    const none = standbyPage({ home: '/h', leader: 'machine-b', leaderDoors: [], switchId: 'sw1', message: 'm', marker: marker() } as never, { on: true, recovery: recoveryOf(input())!, person: true })
    expect(none).not.toContain('rec-down')
  })
})

describe('the help a caller with no key reads names no key', () => {
  // The page draws keys for the person at this machine only; anyone else read "Finish the switch completes it" or
  // "Request cancellation rolls it back" with no such key (review of the step order, 2026-12-04).
  const LABELS = /Recheck and resume|Finish the switch|Request cancellation/
  const cases: Array<[string, RecoveryInput]> = [
    ['committed', input({ facts: facts({ committed: true }) })],
    ['stopped past the handover', input()],
    ['stopped at the handover', input({ facts: facts({ step: 'handover', cancellable: true }) })],
    ['stopped, the gate closed', input({ gate: { code: 'unchecked', why: 'no check found the way back' } })],
    ['stopped at the handover, the gate closed', input({ facts: facts({ step: 'handover', cancellable: true }), gate: { code: 'unchecked', why: 'no check found the way back' } })],
    ['the leader unknown', input({ live: { record: null, known: false, at: T0 } })],
  ]
  for (const [name, i] of cases) {
    it(name, () => {
      const r = recoveryOf(i)!
      const elsewhere = r.keys.length ? (r.helpElsewhere === undefined ? r.help : r.helpElsewhere) : r.help
      expect(elsewhere ?? '').not.toMatch(LABELS)
    })
  }
})

describe('the view of a stopped switch on the standby', () => {
  it('stopped before the commit, the way back found: Recheck and resume, and no cancel past the handover', () => {
    const r = recoveryOf(input())!
    expect(r).toMatchObject({ phase: 'stopped', word: 'Waits for you', title: 'The switch to cloud-box stopped at step 4 of 5.', text: 'Walnut stopped here, and cloud-box has not taken over yet.', keys: ['resume'], command: null })
    expect(r.help).toBe('Recheck and resume goes on only if it is safe. Cancelling is no longer offered: once Walnut stopped here, cloud-box may take over at any moment.')
    // The steps in their order: step 4 of 5 is the fourth row.
    expect(r.steps.map((s) => `${s.state}:${s.key}`)).toEqual(['done:preflight', 'done:handover', 'done:stop-source', 'now:wait-target', 'next:hand-off'])
  })

  it('stopped at the handover (the server restarted into the standby): Recheck and resume, and Request cancellation', () => {
    const r = recoveryOf(input({ facts: facts({ step: 'handover', cancellable: true }) }))!
    expect(r.keys).toEqual(['resume', 'cancel'])
    expect(r.text).toBe('It is not committed: the witnesses have not accepted cloud-box.')
    expect(r.help).toBe('Recheck and resume goes on only if it is safe; Request cancellation rolls it back. Neither loses anything.')
  })

  it('the gate closed: no resume key, the command and this computer instead, with the reason', () => {
    const r = recoveryOf(input({ gate: { code: 'unchecked', why: 'this computer keeps no readiness check of that switch that found the way back' } }))!
    expect(r.keys).toEqual([])
    expect(r.command).toBe('walnut leader switch --resume')
    expect(r.help).toBe('Resuming is not offered here: this computer keeps no readiness check of that switch that found the way back. On this computer, run the command.')
  })

  it('committed by its record, or by the witnesses where the record missed it: only Finish the switch', () => {
    for (const i of [input({ facts: facts({ committed: true }) }), input({ live: { record: commitRecord as never, known: true, at: T0 } })]) {
      const r = recoveryOf(i)!
      expect(r).toMatchObject({ phase: 'stopped-committed', title: 'The witnesses accepted cloud-box, but the switch stopped at step 4 of 5.', keys: ['finish'], command: null })
      expect(r.help).toBe('cloud-box may run your main Walnut now; the switch still has to finish here, and it can no longer be cancelled. Finish the switch completes it.')
    }
    // A later record of another machine is no commit of this switch's target.
    expect(recoveryOf(input({ live: { record: { ...commitRecord, holder: 'machine-c', by: 'machine-c' } as never, known: true, at: T0 } }))!.phase).toBe('stopped')
  })

  it("no majority answered: Can't verify the leader, never a cancel, a resume only past the gate", () => {
    const open = recoveryOf(input({ live: { record: null, known: false, at: T0 }, facts: facts({ step: 'handover', cancellable: true }) }))!
    expect(open).toMatchObject({ phase: 'cant-verify', word: "Can't verify the leader", title: "Can't verify the leader", keys: ['resume'] })
    expect(open.text).toBe("We can't confirm which machine holds permission: the switch to cloud-box stopped at step 2 of 5. Cancel isn't available.")
    expect(open.help).toBe('Select Recheck and resume to check again and continue if it is safe. This stopped job does not resume on its own.')
    const closed = recoveryOf(input({ live: null, gate: { code: 'unchecked', why: 'no check' } }))!
    expect(closed).toMatchObject({ phase: 'cant-verify', keys: [], command: 'walnut leader switch --resume' })
  })

  it('the job runs: its step, no key, and the command that shows it; a command a key started: asked while it lives', () => {
    const running = recoveryOf(input({ facts: facts({ running: true }) }))!
    expect(running).toMatchObject({ phase: 'running', title: 'Moving your main Walnut to cloud-box: step 4 of 5.', keys: [], command: 'walnut leader switch --status' })
    expect(running.help).toMatch(/^No action needed: this page updates by itself\. /)
    const asked = recoveryOf(input({ command: { kind: 'resume', at: T0 + 55_000, pid: 9, exit: null, last: null } }))!
    expect(asked).toMatchObject({ phase: 'asked', title: 'Resuming the switch to cloud-box.', keys: [], command: null })
    // Still alive past 30 s and its job never took the lock: still no key, and the command that says where it stands.
    const late = recoveryOf(input({ command: { kind: 'resume', at: T0, pid: 9, exit: null, last: null } }))!
    expect(late).toMatchObject({ phase: 'asked', keys: [], command: 'walnut leader switch --status' })
    expect(late.help).toMatch(/It has not reached the switch job yet\.$/)
    expect(late.key).not.toBe(asked.key)
    // Ended without going through: the view as before, with the command's last line.
    const exit = { code: 1, signal: null, at: T0 + 30_000 }
    const ended = recoveryOf(input({ command: { kind: 'resume', at: T0 + 25_000, pid: 9, exit, last: 'refused: the copy is 9 min behind' } }))!
    expect(ended).toMatchObject({ phase: 'stopped', keys: ['resume'], ended: 'The last command ended: refused: the copy is 9 min behind.' })
    // A command that could not start says so, with or without a last line.
    const failed = recoveryOf(input({ command: { kind: 'resume', at: T0 + 25_000, pid: null, exit: { code: null, signal: null, error: 'spawn walnut ENOENT', at: T0 + 30_000 }, last: null } }))!
    expect(failed).toMatchObject({ phase: 'stopped', keys: ['resume'], ended: 'The command could not start: spawn walnut ENOENT.' })
    // Once the record moved on after it (a resume from the command line), the old ending is not shown.
    const later = recoveryOf(input({ facts: facts({ last: { step: 'wait-target', at: new Date(T0 + 40_000).toISOString() } }), command: { kind: 'resume', at: T0 + 25_000, pid: 9, exit, last: 'refused: x' } }))!
    expect(later.ended).toBeNull()
  })

  it('handed over (the hand-off wrote its marker): no key at all, the command only', () => {
    const r = recoveryOf(input({ marker: marker({ state: 'handed-over', commit: 8 }), facts: facts({ step: 'hand-off', committed: true }) }))!
    expect(r).toMatchObject({ phase: 'handed-over', keys: [], command: 'walnut leader switch --resume' })
    expect(keyRefusal('resume', r)).toMatchObject({ code: 'handed_over' })
    expect(keyRefusal('cancel', r)).toMatchObject({ code: 'handed_over' })
  })

  it("the record does not read: the status command only; a rolling back that stopped: the command only", () => {
    expect(recoveryOf(input({ facts: null }))).toMatchObject({ phase: 'unread', keys: [], command: 'walnut leader switch --status' })
    expect(recoveryOf(input({ facts: facts({ id: 'other' }) }))).toMatchObject({ phase: 'unread' })
    expect(recoveryOf(input({ facts: facts({ step: 'restore' }) }))).toMatchObject({ phase: 'rolling-back', keys: [], command: 'walnut leader switch --resume' })
  })

  it('nothing to show: a switch that ended, a takeover, a torn marker', () => {
    expect(recoveryOf(input({ facts: facts({ step: 'done', committed: true }) }))).toBeNull()
    expect(recoveryOf(input({ facts: facts({ step: 'rolled-back' }) }))).toBeNull()
    expect(recoveryOf(input({ marker: marker({ takeover: true }) }))).toBeNull()
    expect(recoveryOf(input({ marker: { torn: true } as unknown as HandedOverMarker }))).toBeNull()
  })

  it('a key the view does not offer is refused with its reason', () => {
    expect(keyRefusal('cancel', recoveryOf(input()))).toMatchObject({ code: 'not_cancellable' })
    expect(keyRefusal('cancel', recoveryOf(input({ facts: facts({ committed: true }) })))).toMatchObject({ code: 'committed' })
    expect(keyRefusal('cancel', recoveryOf(input({ live: null })))).toMatchObject({ code: 'unsure' })
    expect(keyRefusal('resume', recoveryOf(input({ gate: { code: 'not_ready', why: 'x' } })))).toMatchObject({ code: 'not_ready' })
    expect(keyRefusal('resume', recoveryOf(input({ facts: facts({ running: true }) })))).toMatchObject({ code: 'switch_running' })
    expect(keyRefusal('resume', null)).toMatchObject({ code: 'no_switch' })
    expect(keyRefusal('resume', recoveryOf(input()))).toBeNull()
    expect(keyRefusal('resume', recoveryOf(input({ facts: facts({ committed: true }) })))).toBeNull()
  })
})

describe('the readiness verdict kept for a resume (check-verdict.ts)', () => {
  let root: string
  let home: string
  let env: NodeJS.ProcessEnv
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-verdict-'))
    home = path.join(root, 'home')
    fs.mkdirSync(home)
    env = { WALNUT_MACHINE_ID_FILE: path.join(root, 'state', 'machine-id') }
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  const check = (o: Record<string, unknown> = {}) => ({ id: 'c1', host: 'cloud-box', machine: 'machine-b', startedAt: T0 - 60_000, finishedAt: T0 - 30_000, rows: [], verdict: 'ready' as const, ...o })

  it('is written beside the instance lock, never in the home, and only for a finished check', async () => {
    writeCheckVerdict(home, 'walnut-1', check({ finishedAt: undefined, verdict: undefined }) as never, env)
    expect(await readCheckVerdict(home, env)).toBeNull()
    writeCheckVerdict(home, 'walnut-1', check() as never, env)
    expect(checkVerdictFile(home, env).startsWith(path.join(root, 'state'))).toBe(true)
    expect(fs.readdirSync(home)).toEqual([])
    expect(await readCheckVerdict(home, env)).toEqual({ v: 1, walnutId: 'walnut-1', host: 'cloud-box', machine: 'machine-b', verdict: 'ready', finishedAt: T0 - 30_000 })
    fs.writeFileSync(checkVerdictFile(home, env), '{"v":1,"walnutId":3}')
    expect(await readCheckVerdict(home, env)).toBeNull()
  })

  it("counts only this Walnut's check of the switch's target, finished within 10 minutes before the switch started, that found the way back", () => {
    const v = { v: 1 as const, walnutId: 'walnut-1', host: 'cloud-box', machine: 'machine-b', verdict: 'ready' as const, finishedAt: T0 - 30_000 }
    const sw = { to: 'machine-b', startedAt: new Date(T0).toISOString() }
    expect(verdictRefusal({ verdict: v, walnutId: 'walnut-1', sw })).toBeNull()
    expect(verdictRefusal({ verdict: null, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'unchecked' })
    expect(verdictRefusal({ verdict: v, walnutId: 'walnut-2', sw })).toMatchObject({ code: 'unchecked' })
    expect(verdictRefusal({ verdict: v, walnutId: null, sw })).toMatchObject({ code: 'unchecked' })
    expect(verdictRefusal({ verdict: { ...v, machine: 'machine-c' }, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'unchecked' })
    // A check finished after the switch started is not the one it started on; one older than 10 minutes before is another switch's.
    expect(verdictRefusal({ verdict: { ...v, finishedAt: T0 + 1 }, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'unchecked' })
    expect(verdictRefusal({ verdict: { ...v, finishedAt: T0 - 10 * 60_000 - 1 }, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'unchecked' })
    expect(verdictRefusal({ verdict: { ...v, finishedAt: T0 - 10 * 60_000 }, walnutId: 'walnut-1', sw })).toBeNull()
    expect(verdictRefusal({ verdict: { ...v, verdict: 'one-way' }, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'not_ready' })
    expect(verdictRefusal({ verdict: { ...v, verdict: 'refused' }, walnutId: 'walnut-1', sw })).toMatchObject({ code: 'not_ready' })
  })
})

describe('the standby\'s keys (standbySwitchDoor)', () => {
  let root: string
  let home: string
  let env: NodeJS.ProcessEnv
  const PORT = 4455
  const person = { socket: { remoteAddress: '127.0.0.1', localPort: PORT }, headers: { host: `127.0.0.1:${PORT}` } }
  const known = async () => ({ record: handoverRecord as never, known: true, at: Date.now() })

  beforeEach(() => {
    spawned.length = 0
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'standby-keys-'))
    home = path.join(root, 'home')
    fs.mkdirSync(path.join(home, 'local', 'leader-switch'), { recursive: true })
    fs.writeFileSync(path.join(root, 'machine-id'), 'machine-a\n')
    env = { WALNUT_MACHINE_ID_FILE: path.join(root, 'machine-id'), HOME: root, LANG: 'C.UTF-8', WALNUT_SESSION_ID: 'a-session', CLAUDECODE: '1', WALNUT_TASK_DIR: '/tmp/task' }
    fs.writeFileSync(path.join(home, 'config.yaml'), 'experimental:\n  switchable_leader: true\n')
    fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ devices: [], instanceId: WALNUT_ID }))
    const startedAt = new Date(Date.now() - 60_000).toISOString()
    fs.writeFileSync(path.join(home, 'local', 'leader-switch', 'switch-state.json'), JSON.stringify({ id: 'sw1', from: 'machine-a', to: 'machine-b', step: 'wait-target', handover: 7, startedAt, log: [{ step: 'wait-target', at: startedAt }] }))
    writeMarker(home, { switchId: 'sw1', to: 'machine-b', state: 'switching', handover: 7, at: startedAt })
    writeCheckVerdict(home, WALNUT_ID, { id: 'c1', host: 'machine-b', machine: 'machine-b', startedAt: Date.now() - 120_000, finishedAt: Date.now() - 90_000, rows: [], verdict: 'ready' }, env)
  })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  function snapshot(dir: string): Record<string, string> {
    const out: Record<string, string> = {}
    const walk = (d: string) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else { const st = fs.statSync(p); out[path.relative(dir, p)] = `${fs.readFileSync(p).toString('base64')}:${st.mtimeMs}:${st.mode}` }
      }
    }
    walk(dir)
    return out
  }

  it('the person at this machine resumes: the command as typed, on a clean start\'s env, and the home stays byte for byte as it was', async () => {
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const before = snapshot(home)
    const a = await door.press('resume', person)
    expect(a).toMatchObject({ status: 202, body: { started: true, kind: 'resume', pid: 424242 } })
    expect(snapshot(home)).toEqual(before)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.args.slice(-5)).toEqual(['leader', 'switch', '--resume', '--home', path.resolve(home)])
    // Its own process group, not waited for: a standby that ends as the switch goes on (its service mode moved) takes
    // neither the command nor its job along.
    expect(spawned[0]).toMatchObject({ detached: true, unref: true })
    // No session identity of the process that runs the standby reaches the command, and it runs on this home.
    for (const k of ['WALNUT_SESSION_ID', 'CLAUDECODE', 'WALNUT_TASK_DIR', 'WALNUT_MACHINE_ID_FILE']) expect(spawned[0]!.env).not.toHaveProperty(k)
    expect(spawned[0]!.env).toMatchObject({ HOME: root, LANG: 'C.UTF-8', OPEN_WALNUT_HOME: path.resolve(home) })
    // Its lines go to its own log outside the home; its working folder is not in the home.
    expect(fs.existsSync(standbyCommandLog(home, env))).toBe(true)
    expect(standbyCommandLog(home, env).startsWith(home)).toBe(false)
    expect(path.relative(home, spawned[0]!.cwd!).startsWith('..')).toBe(true)
    // Asked: a second press waits for that command, however long it runs.
    expect(await door.press('resume', person)).toMatchObject({ status: 409, body: { code: 'busy' } })
    expect((await door.view() as { recovery: { phase: string } }).recovery.phase).toBe('asked')
    expect(spawned).toHaveLength(1)
  })

  it('two presses at once start one command; once it ended, the view gives its key back with how it ended', async () => {
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const [a, b] = await Promise.all([door.press('resume', person), door.press('resume', person)])
    expect([a!.status, b!.status].sort()).toEqual([202, 409])
    expect(spawned).toHaveLength(1)
    // A spawn that fails emits 'error' (and may emit 'exit' too): one ending, said on the page.
    spawned[0]!.child.emit('error', new Error('spawn walnut ENOENT'))
    spawned[0]!.child.emit('exit', null, null)
    await vi.waitFor(async () => expect((await door.view() as { recovery: { ended: string | null } }).recovery.ended).toBe('The command could not start: spawn walnut ENOENT.'))
    expect(await door.view()).toMatchObject({ on: true, recovery: { phase: 'stopped', keys: ['resume'] } })
    expect(await door.press('resume', person)).toMatchObject({ status: 202 })
    expect(spawned).toHaveLength(2)
  })

  it('the home\'s config does not read: no view and no key, as with the experiment off', async () => {
    fs.writeFileSync(path.join(home, 'config.yaml'), 'experimental: {switchable_leader: true\n')
    const door = standbySwitchDoor({ home, env, liveRead: known })
    expect(await door.view()).toEqual({ on: false })
    expect(await door.page(person)).toBeUndefined()
    expect(await door.press('resume', person)).toBeNull()
    expect(spawned).toHaveLength(0)
  })

  it('the command log starts over past 1 MB, its last run kept beside it', async () => {
    const log = standbyCommandLog(home, env)
    fs.mkdirSync(path.dirname(log), { recursive: true })
    fs.writeFileSync(log, 'x'.repeat(1024 * 1024 + 1))
    const door = standbySwitchDoor({ home, env, liveRead: known })
    expect(await door.press('resume', person)).toMatchObject({ status: 202 })
    expect(fs.statSync(log).size).toBe(0)
    expect(fs.statSync(`${log}.1`).size).toBe(1024 * 1024 + 1)
  })

  it('a cancel the view does not offer (past the handover) is refused before anything runs, and the home is unchanged', async () => {
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const before = snapshot(home)
    expect(await door.press('cancel', person)).toMatchObject({ status: 409, body: { code: 'not_cancellable' } })
    expect(spawned).toHaveLength(0)
    expect(snapshot(home)).toEqual(before)
  })

  it('a cancel at the handover is the command\'s --cancel, and the standby writes no cancel request itself', async () => {
    const st = JSON.parse(fs.readFileSync(path.join(home, 'local', 'leader-switch', 'switch-state.json'), 'utf8'))
    fs.writeFileSync(path.join(home, 'local', 'leader-switch', 'switch-state.json'), JSON.stringify({ ...st, step: 'handover' }))
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const before = snapshot(home)
    expect(await door.press('cancel', person)).toMatchObject({ status: 202 })
    expect(spawned[0]!.args.slice(-5)).toEqual(['leader', 'switch', '--cancel', '--home', path.resolve(home)])
    expect(snapshot(home)).toEqual(before)
  })

  it('a session, a caller off this machine and a page of another site are refused; the experiment off answers nothing', async () => {
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const refused = [
      { ...person, headers: { ...person.headers, 'x-walnut-caller-sid': 'a-session' } },
      { ...person, headers: { ...person.headers, 'x-walnut-origin': 'remote-http' } },
      { socket: { remoteAddress: '10.0.0.5', localPort: PORT }, headers: { host: `10.0.0.1:${PORT}` } },
      { ...person, headers: { ...person.headers, origin: 'http://evil.example' } },
    ]
    for (const req of refused) expect(await door.press('resume', req)).toMatchObject({ status: 403, body: { code: 'person_at_this_machine' } })
    fs.writeFileSync(path.join(home, 'config.yaml'), 'experimental:\n  switchable_leader: false\n')
    expect(await door.press('resume', person)).toBeNull()
    expect(await door.page(person)).toBeUndefined()
    expect(spawned).toHaveLength(0)
  })

  it('the gate closes without a verdict of this switch: no resume key, refused with its reason', async () => {
    fs.rmSync(checkVerdictFile(home, env))
    const door = standbySwitchDoor({ home, env, liveRead: known })
    const page = await door.page(person)
    expect(page).toMatchObject({ on: true, person: true, recovery: { phase: 'stopped', keys: [], command: 'walnut leader switch --resume' } })
    expect(await door.press('resume', person)).toMatchObject({ status: 409, body: { code: 'not_ready' } })
    expect(spawned).toHaveLength(0)
  })
})
