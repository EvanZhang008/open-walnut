/**
 * The daemon's resume records and resume command (src/providers/host-resume-core.ts):
 * how a host starts a stopped session again for a trigger fire, and how the
 * companion's bridgeResume builds its command.
 *
 * Why: the idle reaper stops a quiet CLI after two hours, so an overnight fire
 * finds its session stopped, and on 2026-10-09 one waited six hours for the Mac.
 * The command must be the session's own (its model, prompt, mode), and must be a
 * resume the CLI accepts: a fresh start's `--session-id` beside `--resume` is
 * refused by the CLI unless it forks.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostResume } from '../../src/providers/host-resume-core.js'
import { MODE_CLI } from '../../src/providers/daemon-core.js'

let dir: string
let now = 1_000_000
const logs: Array<{ level: string; msg: string }> = []
const live = new Set<string>()

function make() {
  return createHostResume({ fs, path, dir, now: () => now, log: (level, msg) => { logs.push({ level, msg }) }, modeCli: MODE_CLI, live: (sid) => live.has(sid) })
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-host-resume-'))
  fs.rmSync(dir, { recursive: true })
  now = Date.UTC(2026, 9, 10)
  logs.length = 0
  live.clear()
})
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'

describe('resumeArgs', () => {
  const hr = () => make()

  it('turns a fresh start into a resume the CLI accepts, keeping everything else', () => {
    const fresh = ['claude', '-p', '--output-format', 'stream-json', '--model', 'opus', '--permission-mode', 'default',
      '--session-id', SID, '--append-system-prompt', 'You are a Walnut session.', '--settings', '{"env":{"A":"1"}}',
      '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio']
    const args = hr().resumeArgs(fresh, SID, 'plan')
    expect(args).not.toContain('--session-id')
    expect(args.filter((a) => a === SID)).toEqual([SID])
    expect(args.slice(-2)).toEqual(['--resume', SID])
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
    expect(args[1]).toBe('--allow-dangerously-skip-permissions')
    expect(args[args.indexOf('--model') + 1]).toBe('opus')
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('You are a Walnut session.')
    expect(args[args.indexOf('--settings') + 1]).toBe('{"env":{"A":"1"}}')
    expect(args[0]).toBe('claude')
    expect(fresh).toContain('--session-id') // the input is not changed
  })

  it('drops the bare bypass flag, which would select bypass over the mode', () => {
    const args = hr().resumeArgs(['claude', '--dangerously-skip-permissions', '--permission-mode', 'bypassPermissions'], SID, 'default')
    expect(args).not.toContain('--dangerously-skip-permissions')
    expect(args).toContain('--allow-dangerously-skip-permissions')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('default')
  })

  it('an unnamed engine default stays unnamed on an offline resume', () => {
    const args = hr().resumeArgs(['claude', '-p'], SID, 'bypass')
    expect(args).not.toContain('--permission-mode')
    expect(args).toContain('--resume')
  })
  it('a mode chosen after an unnamed start is pinned, so a resume keeps it', () => {
    const pinned = hr().pinMode(['claude', '-p'], 'plan')
    const args = hr().resumeArgs(pinned, SID, 'plan')
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('plan')
    expect(hr().pinMode(['claude', '-p', '--permission-mode', 'plan'], 'default').filter(a => a === '--permission-mode')).toHaveLength(1)
  })
  it('a fork resumes as itself: its own id, no fork flag, no session-id', () => {
    const fork = ['claude', '--resume', 'parent-id', '--fork-session', '--session-id', SID]
    const args = hr().resumeArgs(fork, SID, 'accept')
    expect(args).toEqual(['claude', '--allow-dangerously-skip-permissions', '--resume', SID, '--permission-mode', 'acceptEdits'])
  })

  it('a resume command is rewritten to this sid, and running it twice changes nothing more', () => {
    const once = hr().resumeArgs(['claude', '--allow-dangerously-skip-permissions', '--resume', 'old', '--permission-mode', 'plan'], SID, 'plan')
    expect(once).toEqual(['claude', '--allow-dangerously-skip-permissions', '--resume', SID, '--permission-mode', 'plan'])
    expect(hr().resumeArgs(once, SID, 'plan')).toEqual(once)
  })

  it('an unknown mode keeps the command\'s own; a flag left without its value gets one', () => {
    expect(hr().resumeArgs(['claude', '--permission-mode', 'plan'], SID, 'nonsense')).toContain('plan')
    const args = hr().resumeArgs(['claude', '--resume'], SID, undefined)
    expect(args.slice(-2)).toEqual(['--resume', SID])
    expect(args.filter((a) => a === '--resume')).toHaveLength(1)
  })
})

describe('resume records', () => {
  it('keeps a record per session, private to the user, and reads it back whole', () => {
    const hr = make()
    hr.remember(SID, { args: ['claude', '--session-id', SID], cwd: '/work/repo', mode: 'plan', home: '/data/walnut', task: 'mtask-1' })
    const file = path.join(dir, `${SID}.json`)
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    expect(hr.recall(SID)).toMatchObject({ v: 1, sid: SID, args: ['claude', '--session-id', SID], cwd: '/work/repo', mode: 'plan', home: '/data/walnut', task: 'mtask-1' })
    // A fresh instance (a restarted daemon) reads the same.
    expect(make().recall(SID)?.mode).toBe('plan')
    // A later write (a mode change, the end of the session) replaces it.
    hr.remember(SID, { args: ['claude', '--session-id', SID], cwd: '/work/repo', mode: 'default' })
    expect(hr.recall(SID)?.mode).toBe('default')
    expect(fs.readdirSync(dir)).toEqual([`${SID}.json`])
  })

  it('a write that names no Walnut keeps the Walnut and task the record already names', () => {
    const hr = make()
    hr.remember(SID, { args: ['claude'], cwd: '/work/repo', mode: 'default', home: '/data/walnut', task: 'mtask-1' })
    // A session this daemon adopted after a restart has no spawn origin in memory.
    hr.remember(SID, { args: ['claude'], cwd: '/work/repo', mode: 'plan' })
    expect(hr.recall(SID)).toMatchObject({ mode: 'plan', home: '/data/walnut', task: 'mtask-1' })
    // A spawn for another Walnut replaces both.
    hr.remember(SID, { args: ['claude'], cwd: '/work/repo', home: '/data/other' })
    expect(hr.recall(SID)?.home).toBe('/data/other')
    expect(hr.recall(SID)?.task).toBeUndefined()
  })

  it('refuses what it could not use: a bad id, no command, no folder, a command too large', () => {
    const hr = make()
    hr.remember('../escape', { args: ['claude'], cwd: '/x' })
    hr.remember(SID, { args: [], cwd: '/x' })
    hr.remember(SID, { args: ['claude'], cwd: '' })
    expect(fs.existsSync(dir) ? fs.readdirSync(dir) : []).toEqual([])
    expect(hr.recall('../escape')).toBeNull()
    // A command too large is not kept, but who started the session is: an older start may name another Walnut.
    hr.remember(SID, { args: ['claude'], cwd: '/x', home: '/w/first' })
    hr.remember(SID, { args: ['claude', 'x'.repeat(600 * 1024)], cwd: '/x', home: '/w/second' })
    expect(logs.some((l) => l.msg.includes('too large'))).toBe(true)
    expect(hr.recall(SID)).toBeNull()
    expect(hr.originOf(SID)).toEqual({ home: '/w/second' })
  })

  it('a damaged or foreign record reads as none', () => {
    const hr = make()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${SID}.json`), '{"v":1,"sid":')
    expect(hr.recall(SID)).toBeNull()
    fs.writeFileSync(path.join(dir, `${SID}.json`), JSON.stringify({ v: 1, sid: 'someone-else', args: ['claude'], cwd: '/x', at: now }))
    expect(hr.recall(SID)).toBeNull()
    fs.writeFileSync(path.join(dir, `${SID}.json`), JSON.stringify({ v: 1, sid: SID, args: [1], cwd: '/x', at: now }))
    expect(hr.recall(SID)).toBeNull()
  })

  const DAY = 24 * 60 * 60 * 1000
  /** The record's file as untouched since `days` ago. */
  function untouched(sid: string, days: number): string {
    const file = path.join(dir, `${sid}.json`)
    const t = (now - days * DAY) / 1000
    fs.utimesSync(file, t, t)
    return file
  }

  it('a record untouched for 30 days gives up its command and goes on naming its Walnut and task', async () => {
    const hr = make()
    hr.remember(SID, { args: ['claude', '--settings', 'x'.repeat(200_000)], cwd: '/x', home: '/w/home', task: 'mtask-1' })
    now += 31 * DAY
    const file = untouched(SID, 31)
    const touched = fs.statSync(file).mtimeMs
    expect(hr.recall(SID)).toBeNull()
    expect(await hr.prune()).toBe(0)
    expect(fs.statSync(file).size).toBeLessThan(1_000)
    // Its age goes on from its last real touch, not from the prune.
    expect(fs.statSync(file).mtimeMs).toBeCloseTo(touched, -1)
    expect(hr.recall(SID)).toBeNull()
    expect(hr.originOf(SID)).toEqual({ home: '/w/home', task: 'mtask-1' })
    // A start of it writes the command again, and a write that names no Walnut keeps the one it had.
    hr.remember(SID, { args: ['claude'], cwd: '/x' })
    expect(hr.recall(SID)).toMatchObject({ args: ['claude'], home: '/w/home', task: 'mtask-1' })
  })

  it('a record untouched for half a year goes', async () => {
    const hr = make()
    hr.remember(SID, { args: ['claude'], cwd: '/x', home: '/w/home' })
    now += 182 * DAY
    untouched(SID, 182)
    expect(await hr.prune()).toBe(0)
    expect(hr.originOf(SID)).toEqual({ home: '/w/home' })
    now += 2 * DAY
    const file = untouched(SID, 184)
    expect(hr.originOf(SID)).toBeNull()
    await hr.prune()
    expect(fs.existsSync(file)).toBe(false)
  })

  it('the stop kept beside a session stays when its command goes, and is the first look at it', async () => {
    const hr = make()
    const mark = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', at: now, found: { pid: 4242, startTime: '900' } }
    const big = ['claude', 'x'.repeat(8_000)]
    hr.remember(SID, { args: big, cwd: '/w' })
    hr.noteStop(SID, mark)
    hr.noteStop(SID, { ...mark, at: now + 5_000, found: null })
    expect(hr.stopOf(SID)).toEqual(mark)
    // A command too large to keep: the record is written without it.
    hr.remember(SID, { args: ['claude', 'x'.repeat(600_000)], cwd: '/w' })
    expect([hr.recall(SID), hr.stopOf(SID)]).toEqual([null, mark])
    // One a prune takes out.
    hr.remember(SID, { args: big, cwd: '/w' })
    fs.utimesSync(path.join(dir, `${SID}.json`), now / 1000, now / 1000)
    now += 31 * 24 * 60 * 60 * 1000
    await hr.prune()
    expect(JSON.parse(fs.readFileSync(path.join(dir, `${SID}.json`), 'utf8')).args).toEqual([])
    expect(hr.stopOf(SID)).toEqual(mark)
  })

  it('a session with no record keeps its stop all the same, until a prune takes it by age', async () => {
    const hr = make()
    const mark = { id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', at: now, found: null }
    hr.noteStop(SID, mark)
    expect(make().stopOf(SID)).toEqual(mark)
    expect([hr.recall(SID), hr.originOf(SID)]).toEqual([null, null])
    // A record made later takes it over.
    hr.remember(SID, { args: ['claude'], cwd: '/w' })
    expect(JSON.parse(fs.readFileSync(path.join(dir, `${SID}.json`), 'utf8')).stop).toEqual(mark)
    for (const f of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, f), now / 1000, now / 1000)
    now += 184 * 24 * 60 * 60 * 1000
    await hr.prune()
    expect(fs.readdirSync(dir)).toEqual([])
  })

  // Before the boot adopted the running sessions every one counts as running: a prune then removes
  // nothing, and must not use up the day's turn, or a host restarted daily would never prune.
  it('the day\'s prune waits for the boot to know what runs', async () => {
    let known = false
    const hr = createHostResume({
      fs, path, dir, now: () => now, log: () => {}, modeCli: MODE_CLI, live: () => !known, liveKnown: () => known,
    })
    hr.remember('old', { args: ['claude'], cwd: '/x' })
    const file = untouched('old', 200)
    hr.remember(SID, { args: ['claude'], cwd: '/x' })
    expect(fs.existsSync(file)).toBe(true)
    known = true
    hr.remember(SID, { args: ['claude'], cwd: '/x' })
    await vi.waitFor(() => expect(fs.existsSync(file)).toBe(false))
  })

  // A count of 300 lasted five days on a busy host: sessions quiet for a week lost the record that
  // says whose they are, and the host then refused their stop.
  it('no record goes for how many there are', async () => {
    const hr = make()
    for (let i = 0; i < 1_000; i++) hr.remember(`s${String(i).padStart(4, '0')}`, { args: ['claude'], cwd: '/x', home: '/w/home' })
    untouched('s0000', 29)
    expect(await hr.prune()).toBe(0)
    expect(fs.readdirSync(dir)).toHaveLength(1_000)
    expect(hr.recall('s0000')).toMatchObject({ home: '/w/home' })
  })

  it('a running session keeps its whole record past half a year, until it ends', async () => {
    const hr = make()
    live.add(SID)
    hr.remember(SID, { args: ['claude', 'x'.repeat(10_000)], cwd: '/x', home: '/w/home' })
    now += 200 * DAY
    untouched(SID, 200)
    await hr.prune()
    expect(hr.recall(SID)).toMatchObject({ home: '/w/home' })
    live.clear()
    expect(hr.recall(SID)).toBeNull()
    await hr.prune()
    expect(fs.existsSync(path.join(dir, `${SID}.json`))).toBe(false)
  })
})
