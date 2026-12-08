/**
 * The production of a real Mac run (c7a0ba, 2026-12-08): the driver's own snapshots before the run and at its ABORT
 * (tests/fixtures/mac-c7a0ba, the run's procs-before.txt and procs-changed.txt with personal paths and host names replaced). The
 * server holding 3456 (pid 29505) was the same throughout; what came and went were its children (ssh -L forwards, the sessions'
 * hook shells, gh, its mcp and embed children, host_exec job shells, this run's own S6 job among them), a process under the
 * person's own Claude session, and Walnut.app itself, which relaunched (pid 2294 -> 93212) between the gate and the run.
 *
 * The rule: the production is the holders of 3456, 3457 and 3491, their start chain, and the desktop program Walnut.app. A
 * holder's children and everything below them are logged only; a holder or the desktop program with another pid is an ABORT.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { productionVerdict } from '../../scripts/leader-switch/mac-judge.js'
import { classifyProcs, LOG_ONLY, parseSnapshot } from '../../scripts/leader-switch/production-watch.js'

const DIR = path.resolve(import.meta.dirname, '../fixtures/mac-c7a0ba')
const before = fs.readFileSync(path.join(DIR, 'procs-before.txt'), 'utf8')
const changed = fs.readFileSync(path.join(DIR, 'procs-changed.txt'), 'utf8')
// The run's gate (preflight.txt): pid 29505 held *:3456; the deploy of 16:03 waited under this run's freeze (held).
const PRODUCTION = new Set([29505])
const HELD = { before: true, later: [true] }
const CTX = { home: '/Users/sam', uid: '503' }
const TASK = '11111111-2222-5333-8444-555555555555'
const verdict = (later: string) => productionVerdict(before, [later], null, CTX, false, HELD, PRODUCTION, TASK)
/** The ABORT snapshot with Walnut.app as it was at the gate (no relaunch). */
const lineOf = (snap: string, pid: number) => snap.split('\n').find((l) => l.startsWith(`${pid} `))!
const noRelaunch = changed.split('\n').map((l) => (l.startsWith('93212 ') ? lineOf(before, 2294) : l)).join('\n')

describe('the production of run c7a0ba: the port holders, their start chain and Walnut.app', () => {
  it('red: with the desktop program as at the gate, every change is logged only (the server\'s children, a process under a person\'s session)', () => {
    const v = verdict(noRelaunch)
    expect(v.changed ?? [], JSON.stringify(v.changed?.map((c) => `${c.sign}${c.pid} ${c.cls}`))).toEqual([])
    expect(v.kind).toBe('same')
    // The holder's own children are named as such in the log.
    expect(v.lines.find((l) => /^- 29967 /.test(l))).toMatch(/\[production-child, logged only\]/)
    expect(v.lines.find((l) => /^\+ 13154 /.test(l))).toMatch(/\[production-child, logged only\]/)
  })
  it('red: Walnut.app with another pid (the relaunch of 16:08:37Z) is still an ABORT, and only it', () => {
    const v = verdict(changed)
    expect(v.kind).toBe('abort')
    expect((v.changed ?? []).map((c) => `${c.sign}${c.pid}`).sort()).toEqual(['+93212', '-2294'])
  })
  it('red: a resident component below the holder (walnut-net, walnut-activity, the plugin-job runner) gone, or a second server or a --session-host below it, is an ABORT (review r1 A2)', () => {
    const drop = (pid: number) => noRelaunch.split('\n').filter((l) => !l.startsWith(`${pid} `)).join('\n')
    for (const pid of [29722, 29839, 30759]) {
      const v = verdict(drop(pid))
      expect(v.kind, String(pid)).toBe('abort')
      expect((v.changed ?? []).map((c) => `${c.sign}${c.pid}`), String(pid)).toEqual([`-${pid}`])
    }
    for (const cmd of ['/private/var/folders/xy/T/open-walnut-stage.1/dist-bin/walnut-darwin-arm64 /private/var/folders/xy/T/open-walnut-stage.1/dist-bin/walnut-darwin-arm64 web --port 4000', '/Applications/Walnut.app/Contents/MacOS/Walnut /Applications/Walnut.app/Contents/MacOS/Walnut --session-host -- /x']) {
      const [prog, ...rest] = cmd.split(' ')
      const v = verdict(`${noRelaunch.trimEnd()}\n99001 1796746400 29505,29499,29494,29452,38739 ${prog} service ${rest.join(' ')}\n`)
      expect(v.kind, cmd).toBe('abort')
      expect((v.changed ?? []).map((c) => `${c.sign}${c.pid}`), cmd).toEqual(['+99001'])
    }
  })
  it('red: what the server runs below it that is no resident and not of the production\'s shape is logged only: its data sync\'s git and git-remote-https, a git http-backend, an unknown program (review r3 #1: the rule is the reverse one)', () => {
    const CHAIN = '29505,29499,29494,29452,38739'
    const kids = [
      `99010 1796746400 ${CHAIN} /opt/homebrew/bin/git service git -C /Users/sam/.open-walnut/data fetch origin`,
      `99011 1796746401 99010,${CHAIN} /opt/homebrew/opt/git/libexec/git-core/git-remote-https service /opt/homebrew/opt/git/libexec/git-core/git-remote-https origin https://data.example.test/walnut/data`,
      `99012 1796746402 ${CHAIN} /usr/bin/git service git http-backend /Users/sam/.open-walnut/data`,
      `99013 1796746403 ${CHAIN} /Users/sam/bin/walnut-sync service /Users/sam/bin/walnut-sync --once`,
    ]
    const v = verdict(`${noRelaunch.trimEnd()}\n${kids.join('\n')}\n`)
    expect(v.kind, JSON.stringify(v.changed)).toBe('same')
    for (const pid of [99010, 99011, 99012, 99013]) expect(v.lines.find((l) => l.startsWith(`+ ${pid} `)), String(pid)).toMatch(/\[production-child, logged only\]/)
  })
  it('a holder gone, or one of its start chain gone, is an ABORT', () => {
    const drop = (pid: number) => changed.split('\n').filter((l) => !l.startsWith(`${pid} `)).join('\n')
    for (const pid of [29505, 29499, 38739]) {
      const v = verdict(drop(pid).split('\n').map((l) => (l.startsWith('93212 ') ? lineOf(before, 2294) : l)).join('\n'))
      expect(v.kind, String(pid)).toBe('abort')
      expect((v.changed ?? []).map((c) => `${c.sign}${c.pid}`), String(pid)).toContain(`-${pid}`)
    }
  })
  it('the classes: the holder, its chain and the desktop program are service; what is below a holder is production-child, logged only', () => {
    const procs = parseSnapshot(before)
    const c = classifyProcs(procs, { mac: true, production: PRODUCTION, runTask: TASK })
    for (const pid of [29505, 29499, 29494, 29452, 38739, 2294]) expect(c.get(pid), String(pid)).toBe('service')
    expect(LOG_ONLY.has('production-child')).toBe(true)
    // Below the holder: its short-lived kinds are production-child, its resident components stay service (review r1 A2).
    const RESIDENT = [29722, 29839, 29843, 30759]
    for (const p of procs.filter((x) => x.chain.includes(29505))) expect(c.get(p.pid), `${p.pid} ${p.cmd.slice(0, 60)}`).toBe(RESIDENT.includes(p.pid) ? 'service' : 'production-child')
    // Without a known production nothing is loosened: the same children are service.
    const bare = classifyProcs(procs, { mac: true })
    expect(bare.get(29967)).toBe('service')
  })
})
