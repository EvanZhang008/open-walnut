/**
 * The process readers of the Mac rehearsal (scripts/leader-switch/mac-proc.ts): the macOS parsers on saved-shape output, and
 * the Linux provider on this machine's own /proc (which is how the cleanup's logic is tested with real processes).
 * What only a Mac shows: the real lstart text of this macOS and lsof's -F output (design/mac-step-commands.md).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { darwinProvider, isUnder, linuxProvider, listenersUnderRoot, LSOF_RECORDER, lsofCall, lsofProgram, parseLsofListen, parseLsofPaths, parsePs, runCandidates, startKeyOf, underRoot, type ProcProvider } from '../../scripts/leader-switch/mac-proc.js'
import { PS_PROD } from '../helpers/mac-fixtures.js'

const kids: ChildProcess[] = []
const dirs: string[] = []
afterEach(() => { for (const k of kids.splice(0)) try { k.kill('SIGKILL') } catch { /* gone */ }; for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('parsePs (macOS ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command=)', () => {
  it('reads pid, parent, start second, uid, terminal and the whole command', () => {
    const rows = parsePs(PS_PROD)
    expect(rows.map((r) => r.pid)).toEqual([101, 102, 110, 200, 300])
    expect(rows[0]).toMatchObject({ pid: 101, ppid: 1, uid: 501, tty: '', cmd: '/Users/sam/.local/share/open-walnut/daemon/versions/aaa111/daemon --service' })
    expect(rows[4]!.tty).toBe('ttys001')
    expect(rows[2]!.start).toBeGreaterThan(rows[0]!.start)
  })
  it('gives the same start second for the same lstart text and a later one for a later start', () => {
    const [a, b] = parsePs('  5 1 Thu Dec  4 13:33:50 2026 501 ?? /bin/a\n  6 1 Thu Dec  4 13:33:51 2026 501 ?? /bin/b')
    expect(b!.start - a!.start).toBe(1)
  })
  it('reads a negative uid (macOS nobody is -2), as the first real gate printed it', () => {
    const rows = parsePs('  791     1 Thu Nov 12 10:26:15 2026        -2 ??       /usr/sbin/distnoted agent')
    expect(rows).toEqual([expect.objectContaining({ pid: 791, ppid: 1, uid: -2, tty: '', cmd: '/usr/sbin/distnoted agent' })])
  })
  it('leaves out a line it cannot read (a header, a blank)', () => {
    expect(parsePs('  PID  PPID STARTED\n\n garbage')).toEqual([])
  })
})

describe('lsof -F parsers', () => {
  it('reads cwd and the first program of each pid', () => {
    const m = parseLsofPaths('p10\nfcwd\nn/private/tmp/wrb-ab12cd/code\nftxt\nn/private/tmp/wrb-ab12cd/bin/bun\nftxt\nn/usr/lib/dyld\np11\nfcwd\nn/\n')
    expect(m.get(10)).toEqual({ cwd: '/private/tmp/wrb-ab12cd/code', exe: '/private/tmp/wrb-ab12cd/bin/bun' })
    expect(m.get(11)).toEqual({ cwd: '/' })
  })
  it('reads each listener under its pid, wildcard and IPv6 included', () => {
    expect(parseLsofListen('p110\nn127.0.0.1:3456\nn*:3457\np120\nn[::1]:8080\n')).toEqual([{ pid: 110, addr: '127.0.0.1:3456' }, { pid: 110, addr: '*:3457' }, { pid: 120, addr: '[::1]:8080' }])
  })
  it('the darwin provider runs only ps and lsof by their absolute paths (a stand-in records them)', () => {
    const calls: string[] = []
    const p = darwinProvider((file, args) => { calls.push(`${file} ${args.join(' ')}`); return file === '/bin/ps' ? PS_PROD : 'p110\nn127.0.0.1:3456\n' })
    expect(p.list()).toHaveLength(5)
    expect(p.listeners()).toEqual([{ pid: 110, addr: '127.0.0.1:3456' }])
    expect(p.paths([])).toEqual(new Map())
    expect(calls[0]).toBe('/bin/ps -ax -o pid= -o ppid= -o lstart= -o uid= -o tty= -o command=')
    expect(calls[1]).toBe(`${lsofProgram()} -nP -iTCP -sTCP:LISTEN -Fpn`)
  })
  it('runs ps as psProgram names it (WALNUT_PS_PROGRAM: the rehearsal root\'s plain copy on a Mac)', () => {
    const calls: string[] = []
    const was = process.env.WALNUT_PS_PROGRAM
    process.env.WALNUT_PS_PROGRAM = '/private/tmp/wrb-ab12cd/bin/ps'
    try { darwinProvider((file) => { calls.push(file); return '' }).list() } finally { if (was === undefined) delete process.env.WALNUT_PS_PROGRAM; else process.env.WALNUT_PS_PROGRAM = was }
    expect(calls).toEqual(['/private/tmp/wrb-ab12cd/bin/ps'])
  })
  it('red: with WALNUT_REHEARSAL_CHECK_PIDS (the Mac shape\'s agent), each lsof runs through /bin/sh, which records its own pid there and execs lsof as that pid (Mac run c7a0ba)', () => {
    expect(lsofCall('/usr/sbin/lsof', ['-a', '-p', '7'], {})).toEqual({ file: '/usr/sbin/lsof', args: ['-a', '-p', '7'] })
    expect(lsofCall('/usr/sbin/lsof', ['-a'], { WALNUT_REHEARSAL_CHECK_PIDS: 'relative' })).toEqual({ file: '/usr/sbin/lsof', args: ['-a'] })
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lsofcall-'))
    dirs.push(d)
    const rec = path.join(d, 'check-pids')
    // A stand-in lsof that prints its own pid and its arguments.
    const fake = path.join(d, 'lsof')
    fs.writeFileSync(fake, '#!/bin/sh\necho "$$ $*"\n', { mode: 0o755 })
    const c = lsofCall(fake, ['-a', '-p', '7,9', '-d', 'cwd,txt', '-Fpfn'], { WALNUT_REHEARSAL_CHECK_PIDS: rec })
    expect(c.file).toBe('/bin/sh')
    const out = spawnSync(c.file, c.args, { encoding: 'utf8' }).stdout.trim()
    const [pid, ...args] = out.split(' ')
    expect(args.join(' ')).toBe('-a -p 7,9 -d cwd,txt -Fpfn')
    // Its pid and its start second (review r3 #5: sandbox-denials.sh counts a denial of that pid only from then on).
    const [rpid, at] = fs.readFileSync(rec, 'utf8').trim().split(' ')
    expect(rpid).toBe(pid)
    expect(Math.abs(Number(at) - Date.now() / 1000)).toBeLessThan(3600)
    // The darwin provider runs its lsof that way.
    const was = process.env.WALNUT_REHEARSAL_CHECK_PIDS
    process.env.WALNUT_REHEARSAL_CHECK_PIDS = rec
    const calls: string[] = []
    try { darwinProvider((file, a) => { calls.push(`${file} ${a.slice(0, 3).join(' ')}`); return '' }).paths([7]) } finally { if (was === undefined) delete process.env.WALNUT_REHEARSAL_CHECK_PIDS; else process.env.WALNUT_REHEARSAL_CHECK_PIDS = was }
    expect(calls).toEqual([`/bin/sh -c ${LSOF_RECORDER} ${rec}`])
  })
  it('asks lsof about the given pids only, and about none when the list is empty', () => {
    const calls: string[] = []
    const p = darwinProvider((file, args) => { calls.push(`${file} ${args.join(' ')}`); return 'p7\nn127.0.0.1:4000\n' })
    expect(p.listeners([])).toEqual([])
    expect(calls).toEqual([])
    expect(p.listeners([7, 9])).toEqual([{ pid: 7, addr: '127.0.0.1:4000' }])
    expect(calls).toEqual([`${lsofProgram()} -a -p 7,9 -nP -iTCP -sTCP:LISTEN -Fpn`])
  })
  it('finds lsof where a Linux keeps it (Debian and Ubuntu: /usr/bin), else on PATH; a Mac\'s is /usr/sbin/lsof', () => {
    if (process.platform === 'darwin') { expect(lsofProgram()).toBe('/usr/sbin/lsof'); return }
    expect(lsofProgram((p) => p === '/usr/bin/lsof')).toBe('/usr/bin/lsof')
    expect(lsofProgram((p) => p === '/usr/sbin/lsof' || p === '/usr/bin/lsof')).toBe('/usr/sbin/lsof')
    expect(lsofProgram(() => false)).toBe('lsof')
  })
  it('reads one process\'s start key with ps -p alone: its lstart second, null when ps says it is gone (exit 1)', () => {
    const calls: string[] = []
    const p = darwinProvider((file, args, o) => {
      calls.push(`${args.join(' ')}`)
      if (args.includes('77')) return ' Thu Dec  4 13:33:50 2026\n'
      if ((o?.okCodes ?? [0]).includes(1)) return ''
      throw new Error('not asked')
    })
    expect(startKeyOf(77, p)).toBe(Math.floor(Date.parse('Thu Dec 4 13:33:50 2026') / 1000))
    expect(startKeyOf(78, p)).toBeNull()
    expect(calls).toEqual(['-o lstart= -p 77', '-o lstart= -p 78'])
  })
})

describe('runCandidates: the processes lsof is asked about (the run\'s, not every process: run 312589\'s lsof was refused other processes\' files)', () => {
  const row = (pid: number, ppid: number, cmd: string) => ({ pid, ppid, start: 1, uid: 501, tty: '', cmd })
  const rows = [row(1, 0, 'launchd'), row(50, 1, '/Applications/Walnut.app/Contents/MacOS/Walnut'), row(100, 1, '/private/tmp/wrb-1/bin/bun machine-agent.ts'),
    row(101, 100, 'daemon --start'), row(102, 101, '/bin/sh -c x'), row(200, 1, '/private/tmp/wrb-1/code/dist/daemon-binaries/daemon-darwin-arm64'), row(300, 1, '/tmp/wrb-1/bin/bun server')]
  it('holds the agent, everything below it and every process whose command names the root (as given or resolved), nothing else', () => {
    expect(runCandidates(rows, 100, ['/private/tmp/wrb-1', '/tmp/wrb-1'])).toEqual([100, 101, 102, 200, 300])
  })
  it('holds a process the run recorded that left the agent\'s tree and whose command does not name the root, with its children; a recorded pid gone is not asked', () => {
    const more = [...rows, row(400, 1, 'node worker.js'), row(401, 400, 'sh -c y'), row(500, 1, 'unrelated')]
    expect(runCandidates(more, 100, ['/private/tmp/wrb-1'], [400, 999])).toEqual([100, 101, 102, 200, 400, 401])
  })
  it('listenersUnderRoot hands lsof only those pids', () => {
    const asked: Array<number[] | undefined> = []
    const p: ProcProvider = { name: 'darwin', list: () => rows, paths: () => new Map([[101, { cwd: '/private/tmp/wrb-1/machine' }]]), listeners: (pids) => { asked.push(pids); return [{ pid: 101, addr: '127.0.0.1:5000' }] } }
    expect(listenersUnderRoot('/private/tmp/wrb-1', p, { self: 100 })).toEqual([{ pid: 101, addr: '127.0.0.1:5000', cmd: 'daemon --start' }])
    expect(asked).toEqual([[100, 101, 102, 200]])
  })
})

describe('the Linux provider (this machine, real processes)', () => {
  it('finds a child by its working directory, its start key stays the same, and its listener is under the root', async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mp-')))
    dirs.push(root)
    const child = spawn(process.execPath, ['-e', "require('net').createServer().listen(0,'127.0.0.1',()=>console.log('up'));setTimeout(()=>{},60000)"], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    kids.push(child)
    await new Promise<void>((r) => child.stdout!.once('data', () => r()))
    const p = linuxProvider()
    expect(underRoot(child.pid!, root, p)).toBe(true)
    expect(underRoot(process.pid, root, p)).toBe(false)
    const k1 = startKeyOf(child.pid!, p)
    expect(k1).toBeGreaterThan(0)
    expect(startKeyOf(child.pid!, p)).toBe(k1)
    const ls = listenersUnderRoot(root, p)
    expect(ls.some((l) => l.pid === child.pid && /^127\.0\.0\.1:\d+$/.test(l.addr))).toBe(true)
    expect(p.list().find((r) => r.pid === child.pid)?.uid).toBe(process.getuid?.())
    expect(startKeyOf(2_000_000_000, p)).toBeNull()
  })
  it('isUnder is a path prefix on a folder boundary', () => {
    expect(isUnder('/a/b/c', '/a/b')).toBe(true)
    expect(isUnder('/a/bc', '/a/b')).toBe(false)
    expect(isUnder(undefined, '/a/b')).toBe(false)
  })
})
