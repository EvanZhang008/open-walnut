/**
 * The process readers of the Mac rehearsal (scripts/leader-switch/mac-proc.ts): the macOS parsers on saved-shape output, and
 * the Linux provider on this machine's own /proc (which is how the cleanup's logic is tested with real processes).
 * What only a Mac shows: the real lstart text of this macOS and lsof's -F output (design/mac-step-commands.md).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { darwinProvider, isUnder, linuxProvider, listenersUnderRoot, parseLsofListen, parseLsofPaths, parsePs, runCandidates, startKeyOf, underRoot, type ProcProvider } from '../../scripts/leader-switch/mac-proc.js'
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
    expect(calls[1]).toBe('/usr/sbin/lsof -nP -iTCP -sTCP:LISTEN -Fpn')
  })
  it('runs ps as psProgram names it (WALNUT_PS_PROGRAM: the rehearsal root\'s plain copy on a Mac)', () => {
    const calls: string[] = []
    const was = process.env.WALNUT_PS_PROGRAM
    process.env.WALNUT_PS_PROGRAM = '/private/tmp/wrb-ab12cd/bin/ps'
    try { darwinProvider((file) => { calls.push(file); return '' }).list() } finally { if (was === undefined) delete process.env.WALNUT_PS_PROGRAM; else process.env.WALNUT_PS_PROGRAM = was }
    expect(calls).toEqual(['/private/tmp/wrb-ab12cd/bin/ps'])
  })
  it('asks lsof about the given pids only, and about none when the list is empty', () => {
    const calls: string[] = []
    const p = darwinProvider((file, args) => { calls.push(`${file} ${args.join(' ')}`); return 'p7\nn127.0.0.1:4000\n' })
    expect(p.listeners([])).toEqual([])
    expect(calls).toEqual([])
    expect(p.listeners([7, 9])).toEqual([{ pid: 7, addr: '127.0.0.1:4000' }])
    expect(calls).toEqual(['/usr/sbin/lsof -a -p 7,9 -nP -iTCP -sTCP:LISTEN -Fpn'])
  })
})

describe('runCandidates: the processes lsof is asked about (the run\'s, not every process: run 312589\'s lsof was refused other processes\' files)', () => {
  const row = (pid: number, ppid: number, cmd: string) => ({ pid, ppid, start: 1, uid: 501, tty: '', cmd })
  const rows = [row(1, 0, 'launchd'), row(50, 1, '/Applications/Walnut.app/Contents/MacOS/Walnut'), row(100, 1, '/private/tmp/wrb-1/bin/bun machine-agent.ts'),
    row(101, 100, 'daemon --start'), row(102, 101, '/bin/sh -c x'), row(200, 1, '/private/tmp/wrb-1/code/dist/daemon-binaries/daemon-darwin-arm64'), row(300, 1, '/tmp/wrb-1/bin/bun server')]
  it('holds the agent, everything below it and every process whose command names the root (as given or resolved), nothing else', () => {
    expect(runCandidates(rows, 100, ['/private/tmp/wrb-1', '/tmp/wrb-1'])).toEqual([100, 101, 102, 200, 300])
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
