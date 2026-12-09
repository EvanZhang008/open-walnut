/**
 * A real Mac run (0a66ee, 2026-12-09) ABORTed at boot on one process: a /usr/bin/find the person's own LaunchAgent (a temp
 * janitor's bash script, parent launchd) ran over ~/.local/state/open-walnut/tasks. Its arguments named an open-walnut path, so the
 * snapshot listed it; outside the port holders' trees and of no kind of other work, it fell to `service`, and its exit was taken for a
 * change of the production. The production itself (the holder of 3456, its chain, Walnut.app) was the same throughout.
 *
 * The rule: a macOS tool with no write or run option (production-watch.ts systemToolOf: a sealed system folder and a tool's name) outside the
 * production's trees is other work, logged only; the process only, never what runs below it. Shells, runners and any other program
 * stay a change. The rows are the c7a0ba fixture (made up, personal paths replaced) plus the janitor's rows, with made-up pids.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { productionVerdict, snapshotFromRows, SNAPSHOT_CMD_MAX, SNAPSHOT_CUT } from '../../scripts/leader-switch/mac-judge.js'
import { parsePs } from '../../scripts/leader-switch/mac-proc.js'
import { describeOtherWork } from '../../scripts/leader-switch/mac-other-work.js'
import { classifyProcs, parseSnapshot, SYSTEM_TOOL_NAMES, systemToolOf } from '../../scripts/leader-switch/production-watch.js'

const DIR = path.resolve(import.meta.dirname, '../fixtures/mac-c7a0ba')
const base = fs.readFileSync(path.join(DIR, 'procs-before.txt'), 'utf8').trimEnd()
const PRODUCTION = new Set([29505])
const HELD = { before: true, later: [true] }
const CTX = { home: '/Users/sam', uid: '503' }
const TASK = '11111111-2222-5333-8444-555555555555'
const verdict = (before: string, later: string) => productionVerdict(before, [later], null, CTX, false, HELD, PRODUCTION, TASK)

const JANITOR = '85111 1796843247 - /bin/bash turn /bin/bash /Users/sam/.claude/skills/ops/scripts/tmp-janitor.sh'
const FIND = '86123 1796843256 85111 /usr/bin/find service find /Users/sam/.local/state/open-walnut/tasks -mindepth 2 ( -name .git -o -path *.xcarchive ) -prune -o -type d ( -name DerivedData* -o -name node_modules ) -print'
/** A process outside the production's trees whose arguments name a Walnut path, run by `program` (its first word the same). */
const outside = (pid: number, program: string, kind = 'service') => `${pid} 1796843300 85111 ${program} ${kind} ${path.basename(program)} /Users/sam/.local/state/open-walnut/tasks`
const withRows = (...rows: string[]) => [base, JANITOR, ...rows].join('\n')
const changedPids = (v: ReturnType<typeof verdict>) => (v.changed ?? []).map((c) => `${c.sign}${c.pid}`).sort()

describe('the production of run 0a66ee: a read-only macOS tool outside the production is other work', () => {
  it('red: the janitor\'s find gone (the run\'s ABORT) is logged only, as other work', () => {
    const v = verdict(withRows(FIND), withRows())
    expect(changedPids(v)).toEqual([])
    expect(v.kind).toBe('same')
    expect(v.lines.find((l) => /^- 86123 /.test(l))).toMatch(/\[other-work, logged only\]/)
  })
  it('red: such a tool that came is logged only too', () => {
    const v = verdict(withRows(), withRows(FIND))
    expect(changedPids(v)).toEqual([])
    expect(v.lines.find((l) => /^\+ 86123 /.test(l))).toMatch(/\[other-work, logged only\]/)
  })
  it('a shell, a runner of other programs, a program of another folder, or a tool not on the list outside the production is still an ABORT', () => {
    for (const program of ['/bin/bash', '/bin/sh', '/usr/bin/env', '/usr/bin/xargs', '/usr/bin/nohup', '/usr/bin/caffeinate', '/usr/bin/ssh', '/bin/rm', '/usr/bin/tar', '/usr/bin/sed', '/opt/homebrew/bin/find', '/usr/local/bin/grep', '/Users/sam/bin/find', '/usr/libexec/find']) {
      const v = verdict(withRows(outside(90001, program)), withRows())
      expect(v.kind, program).toBe('abort')
      expect(changedPids(v), program).toEqual(['-90001'])
    }
  })
  it('what runs below such a tool is not let through with it (a find -exec child)', () => {
    const child = '90002 1796843301 86123,85111 /bin/rm service rm -rf /Users/sam/.local/state/open-walnut/build-cache'
    const v = verdict(withRows(FIND, child), withRows())
    expect(v.kind).toBe('abort')
    expect(changedPids(v)).toEqual(['-90002'])
  })
  it('the production itself changing is still an ABORT with the tool beside it (the holder of 3456 gone)', () => {
    const drop = (snap: string, pid: number) => snap.split('\n').filter((l) => !l.startsWith(`${pid} `)).join('\n')
    const v = verdict(withRows(FIND), drop(withRows(), 29505))
    expect(v.kind).toBe('abort')
    expect(changedPids(v)).toContain('-29505')
    expect(changedPids(v)).not.toContain('-86123')
  })
  it('with no production known, the tool stays service (nothing is loosened)', () => {
    const procs = parseSnapshot(withRows(FIND))
    expect(classifyProcs(procs, { mac: true }).get(86123)).toBe('service')
    expect(classifyProcs(procs, { mac: true, production: PRODUCTION }).get(86123)).toBe('other-work')
  })
  it('the NOTE names it as a read-only tool of macOS and what ran it', () => {
    const procs = parseSnapshot(withRows(FIND))
    expect(describeOtherWork(procs.find((p) => p.pid === 86123)!, procs, TASK)).toBe('a macOS tool with no write or run option (find), its parent pid 85111')
  })
  it('a find with an acting primary (-delete, -exec, -ok, -fprint, -fls) is still an ABORT; one that only prints passes', () => {
    for (const act of ['-delete', '-exec rm {} ;', '-execdir rm {} +', '-ok rm {} ;', '-okdir rm {} ;', '-fprint /tmp/x', '-fprint0 /tmp/x', '-fprintf /tmp/x %p', '-fls /tmp/x']) {
      const row = `90003 1796843302 85111 /usr/bin/find service find /Users/sam/.local/state/open-walnut -name *.lock ${act}`
      const v = verdict(withRows(row), withRows())
      expect(v.kind, act).toBe('abort')
      expect(changedPids(v), act).toEqual(['-90003'])
    }
    expect(systemToolOf({ program: '/usr/bin/find', cmd: 'find /Users/sam/.local/state/open-walnut -name x-delete -print' })).toBe('find')
  })
  it('the snapshot keeps a long command whole (the janitor\'s own find runs to about 500 letters), so an acting primary at its end is seen', () => {
    const tail = Array.from({ length: 30 }, (_, i) => `-o -name pattern${i}*`).join(' ')
    const lsof = new Map([[86123, { exe: '/usr/bin/find' }]])
    const rows = (act: string) => parsePs(`  86123  85111 Wed Dec  9 11:07:36 2026   503 ??       find /Users/sam/.local/state/open-walnut/tasks -mindepth 2 ( -name .git ${tail} ) ${act}`)
    const lineOf = (act: string) => snapshotFromRows(rows(act), { uid: 503, selfPid: -1, paths: lsof }).split('\n').find((l) => l.startsWith('86123 '))!
    expect(lineOf('-print').length).toBeGreaterThan(300)
    const v = (act: string) => verdict(withRows(lineOf(act)), withRows())
    expect(v('-print').kind).toBe('same')
    expect(v('-mtime +7 -delete').kind).toBe('abort')
    expect(changedPids(v('-mtime +7 -delete'))).toEqual(['-86123'])
  })
  it('a command the snapshot cut (longer than SNAPSHOT_CMD_MAX) is no tool: its end is not known', () => {
    const long = `find /Users/sam/.local/state/open-walnut ${'-o -name x '.repeat(Math.ceil(SNAPSHOT_CMD_MAX / 11))}-print`
    const line = snapshotFromRows(parsePs(`  90004  85111 Wed Dec  9 11:07:36 2026   503 ??       ${long}`), { uid: 503, selfPid: -1, paths: new Map([[90004, { exe: '/usr/bin/find' }]]) }).split('\n').find((l) => l.startsWith('90004 '))!
    expect(line.endsWith(SNAPSHOT_CUT)).toBe(true)
    expect(verdict(withRows(line), withRows()).kind).toBe('abort')
    // The mark production-watch.ts reads is the one the snapshot writes.
    expect(systemToolOf({ program: '/usr/bin/find', cmd: `find /x -print${SNAPSHOT_CUT}` })).toBeNull()
  })
  it('a program lsof did not read (the same as its first command word, a full path) is no tool; nor one with --libxo', () => {
    const v = verdict(withRows('90005 1796843300 85111 /usr/bin/grep service /usr/bin/grep x /Users/sam/.local/state/open-walnut'), withRows())
    expect(v.kind).toBe('abort')
    expect(systemToolOf({ program: '/usr/bin/grep', cmd: 'grep x /y' })).toBe('grep')
    for (const cmd of ['ls --libxo json /y', 'ls --libxo=encoder=../x /y', 'ls --libxo:W /y']) expect(systemToolOf({ program: '/bin/ls', cmd }), cmd).toBeNull()
  })
  it('the NOTE names a tool below the person\'s own Claude session by the session', () => {
    const procs = parseSnapshot(withRows(FIND.replace(' 85111 ', ' 24676 ')))
    expect(describeOtherWork(procs.find((p) => p.pid === 86123)!, procs, TASK, undefined, new Set([24676]))).toBe('below the person\'s own Claude session (pid 24676)')
  })
  it('ratchet: the list of tools is exactly this one (a new name is a reviewed change of this test)', () => {
    expect([...SYSTEM_TOOL_NAMES].sort()).toEqual(['cat', 'cmp', 'cut', 'df', 'du', 'egrep', 'fgrep', 'find', 'grep', 'head', 'ls', 'lsof', 'md5', 'mdfind', 'pgrep', 'ps', 'readlink', 'stat', 'tail', 'tr', 'wc'])
  })
  it('ratchet: no shell, interpreter, editor or runner of other programs is ever such a tool, in any system folder', () => {
    const runners = ['sh', 'bash', 'zsh', 'dash', 'ksh', 'tcsh', 'csh', 'env', 'xargs', 'nohup', 'sudo', 'su', 'login', 'nice', 'time', 'caffeinate', 'script',
      'osascript', 'perl', 'python3', 'ruby', 'php', 'tclsh', 'expect', 'launchctl', 'open', 'arch', 'ssh', 'scp', 'sftp', 'rsync', 'curl', 'git', 'make', 'install',
      'rm', 'mv', 'cp', 'ln', 'tee', 'touch', 'sed', 'tar', 'ditto', 'chmod', 'chown', 'kill', 'killall', 'pkill', 'defaults', 'plutil', 'sqlite3', 'codesign', 'security',
      'awk', 'nawk', 'sort', 'uniq', 'diff', 'file', 'sandbox-exec', 'less', 'more', 'ed', 'dc', 'bc', 'vi', 'vim', 'screen', 'tmux', 'at', 'crontab', 'patch', 'say', 'afplay', 'shasum', 'sleep', 'date', 'mdls']
    for (const folder of ['/bin', '/usr/bin', '/sbin', '/usr/sbin']) for (const r of runners) expect(systemToolOf({ program: `${folder}/${r}`, cmd: r }), `${folder}/${r}`).toBeNull()
    expect(systemToolOf({ program: '/usr/bin/find', cmd: 'find /x -print' })).toBe('find')
  })
})
