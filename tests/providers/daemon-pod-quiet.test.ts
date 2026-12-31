/** A pod's own word on whether it is idle: each kind of work, what cannot be told, and a clock that jumped over a sleep. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDaemonPodQuiet, sessionWork } from '../../src/providers/daemon-pod-quiet.js'
import type { SessionSnapshot } from '../../src/providers/daemon-fold.js'

const REST: SessionSnapshot = { v: 100, cliState: 'idle', turnActive: false, pendingPermission: null, gatingBgCount: 0, detachedBgCount: 0, teamActive: false, cronActive: false, lastResult: null, pid: 1, exitCode: null }
const T0 = 1e12

let dir: string, file: string, t: number
let session: Record<string, unknown>, snap: SessionSnapshot, programs: string | null, commands: number, others: number, kept: string | null, reads: number
let onRead: () => void
const make = () => createDaemonPodQuiet<object>({
  daemonEnv: {}, HOME_DIR: dir, sessions: new Map([['s1', session]]) as never, assembleSessionSnapshot: () => snap, deriveSessionProtection: () => ({ source: kept as never, killMs: 1 }),
  commandsRunning: () => commands, acpRunning: () => others, readPrograms: async () => { reads++; onRead(); return programs }, setInterval, logMsg: () => {}, now: () => t, quietFile: file,
})
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-')); file = path.join(dir, 'quiet'); t = T0
  session = { state: 'running', pid: 200, pendingCtrl: null, ttftSendTs: null, foldState: { v: 100 } }; snap = { ...REST }; programs = '200 91 /home/w/.local/share/claude/versions/2.1/claude -p\n'; commands = 0; others = 0; kept = null; reads = 0; onRead = () => {}
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })
type Quiet = ReturnType<typeof make>
/** Looks go by every five seconds for this long. */
const looks = async (q: Quiet, ms: number) => { for (let i = 0; i < ms; i += 5_000) { t += 5_000; await q.look() } }
const says = () => fs.existsSync(file)

describe('a pod', () => {
  it('with a session that rests and nothing else is idle, and says for how long', async () => {
    const q = make()
    await looks(q, 10 * 60_000)
    expect(says()).toBe(true)
    expect((await q.answer()).quietMs).toBeGreaterThan(9.5 * 60_000)
    // The list of programs is not read at every look.
    expect(reads).toBeLessThan(45)
  })

  const work: Array<[string, () => void]> = [
    ['a turn', () => { snap = { ...REST, turnActive: true } }],
    ['a foreground task of a turn', () => { snap = { ...REST, gatingBgCount: 1 } }],
    ['a background command', () => { snap = { ...REST, detachedBgCount: 1 } }],
    ['an agent team', () => { snap = { ...REST, teamActive: true } }],
    ['a wakeup to come', () => { snap = { ...REST, wakeupAt: T0 + 9e6 } }],
    ['a /loop', () => { snap = { ...REST, cronActive: true } }],
    ['a permission that waits', () => { session.pendingCtrl = {} }],
    ['a permission in its snapshot', () => { snap = { ...REST, pendingPermission: { requestId: 'r' } } }],
    ['a message not answered yet', () => { session.ttftSendTs = T0 }],
    ['a session that said nothing yet', () => { snap = { ...REST, v: 0 } }],
    ['a session kept for a cron on disk', () => { kept = 'cron' }],
    ['a command of another machine', () => { commands = 1 }],
    ['a session of another engine', () => { others = 1 }],
    ['a program', () => { programs += '300 200 /usr/bin/node vitest run\n' }],
    ['a program whose arguments name Claude\'s folders', () => { programs = '300 1 tail -f /tmp/claude-1000/out\n' }],
    ['a Claude Code that is no session of Walnut\'s', () => { programs += '400 95 claude -p sort the pears\n' }],
    ['programs that could not be listed', () => { programs = null }],
  ]
  it.each(work)('is at work with %s', async (_n, arrange) => {
    const q = make()
    await looks(q, 2 * 60_000)
    expect(says()).toBe(true)
    arrange()
    await looks(q, 65_000)
    expect(says()).toBe(false)
    expect((await q.answer()).quietMs).toBe(0)
  })

  it('is idle anew after a turn too short to be seen', async () => {
    const q = make()
    await looks(q, 10 * 60_000)
    session.foldState = { v: 900 }
    await looks(q, 30_000)
    expect((await q.answer()).quietMs).toBeLessThan(31_000)
  })
  it('counts nothing of the time it slept, whose clock jumped when it woke', async () => {
    const q = make()
    await looks(q, 10 * 60_000)
    t += 8 * 60 * 60_000
    expect((await q.answer()).quietMs).toBe(0)
    await looks(q, 60_000)
    expect((await q.answer()).quietMs).toBeLessThan(65_000)
  })
  it('asked by its controller, lists its programs then, not from a minute ago', async () => {
    const q = make()
    await looks(q, 10 * 60_000)
    programs = '300 200 make all\n'
    expect((await q.answer()).quietMs).toBe(0)
  })
  it('sees a program typed in a terminal within a quarter of a minute', async () => {
    const q = make()
    await looks(q, 5 * 60_000)
    programs += '300 95 make all\n'
    await looks(q, 20_000)
    expect(says()).toBe(false)
  })
  it('is at work when work comes while its programs are listed', async () => {
    const q = make()
    onRead = () => { snap = { ...REST, turnActive: true } }
    await looks(q, 5_000)
    expect(says()).toBe(false)
  })
})

/** Of a snapshot's fields, those that are no work. A new field is work until it is named here. */
const NO_WORK = new Set(['v', 'cliState', 'untoldBgCount', 'cronUntil', 'cronJobs', 'lastResult', 'pid', 'exitCode', 'streamEpoch', 'rewrittenFrom', 'rewrittenEarlier'])
it('every signal of work a snapshot has keeps a pod awake', () => {
  const src = fs.readFileSync(new URL('../../src/providers/daemon-fold.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('export interface SessionSnapshot {'), src.indexOf('\n}', src.indexOf('export interface SessionSnapshot {')))
  const fields = [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1])
  expect(fields.length).toBeGreaterThan(12)
  const on: Record<string, unknown> = { wakeupAt: T0 + 1, pendingPermission: { requestId: 'r' }, gatingBgCount: 1, detachedBgCount: 1 }
  for (const f of fields.filter((x) => !NO_WORK.has(x))) expect(sessionWork({ ...REST, [f]: on[f] ?? true }, T0), `${f} is no work to sessionWork: read it there, or name it in NO_WORK`).not.toBeNull()
})
