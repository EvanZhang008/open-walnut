/**
 * The two Mac shell scripts whose logic can be run on Linux with a scratch tree (the BSD parts of them, the real `ps` text and
 * `find` on macOS, only the first dry run shows): written-since.sh must not list a pruned folder as a written file, and
 * cleanup-recorded.sh must signal exactly the recorded process and nothing else. Both once failed here and nowhere else:
 * the first printed the pruned folder, the second compared an empty start time and never signalled anything.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { denyFolders } from '../../scripts/leader-switch/mac-sandbox.js'
import { NEVER } from '../../scripts/leader-switch/real/mac/stage.js'
import { guardedPath } from '../setup/exec-guard.js'

const MAC = path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac')
const dirs: string[] = []
const kids: number[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); for (const k of kids.splice(0)) { try { process.kill(k, 'SIGKILL') } catch { /* gone */ } } })
const tmp = (n: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ms-${n}-`))); dirs.push(d); return d }

/** written-since.sh's lines without their mtime field (`<type> <mtime> <path>` as `<type> <path>`), for the tests that read paths. */
const pathsOf = (out: string) => out.split('\n').filter(Boolean).map((l) => l.replace(/^([fl]) \d+ /, '$1 '))

describe('written-since.sh', () => {
  it('lists the files written since the marker in the named folders, not a pruned folder itself, and not the marker or its own scratch file', () => {
    const home = tmp('home')
    const mk = (rel: string, text = 'x') => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f }
    const marker = path.join(tmp('marker'), 'since')
    fs.writeFileSync(marker, '')
    const past = new Date(Date.now() - 3600_000)
    fs.utimesSync(marker, past, past)
    const old = mk('.config/old.txt'); fs.utimesSync(old, new Date(Date.now() - 7200_000), new Date(Date.now() - 7200_000))
    const written = mk('.config/new.txt')
    mk('.local/state/open-walnut/prod.log')
    mk('.local/share/open-walnut/x/y')
    mk('.local/state/other/kept.txt')
    mk('top.txt')
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = pathsOf(r.stdout)
    expect(lines).toContain(`f ${written}`)
    expect(lines).toContain(`f ${path.join(home, '.local/state/other/kept.txt')}`)
    expect(lines).toContain(`f ${path.join(home, 'top.txt')}`)
    expect(lines).not.toContain(`f ${old}`)
    // The pruned production folders are neither walked nor printed as an object themselves.
    expect(lines.filter((l) => l.includes('open-walnut'))).toEqual([])
    expect(lines.filter((l) => l.startsWith('o '))).toEqual([])
    expect(r.stdout).not.toContain(marker)
    expect(fs.existsSync(`${marker}.walk`)).toBe(false)
  })
  it('prints each file\'s mtime on its own line, `<type> <mtime> <path>`, one line a file (a second line a file would double a list the host cuts when long)', () => {
    const home = tmp('home')
    const marker = path.join(tmp('marker'), 'since')
    fs.writeFileSync(marker, '')
    const past = new Date(Date.now() - 3600_000)
    fs.utimesSync(marker, past, past)
    const f = path.join(home, '.config', 'x.txt'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x')
    const g = path.join(home, '.config', 'y.txt'); fs.writeFileSync(g, 'y')
    fs.symlinkSync(g, path.join(home, '.config', 'link'))
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    fs.utimesSync(f, at, at)
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = r.stdout.split('\n').filter(Boolean)
    expect(lines).toContain(`f ${at.getTime() / 1000} ${f}`)
    expect(lines.some((l) => /^f \d+ /.test(l) && l.endsWith(` ${g}`))).toBe(true)
    expect(lines.some((l) => /^l \d+ .*\/\.config\/link$/.test(l))).toBe(true)
    // One line a file: no line of another kind beside the files (no `m` lines), every line `<type> <mtime> <path>`.
    expect(lines.filter((l) => l.includes('/.config/'))).toHaveLength(3)
    for (const l of lines) expect(l).toMatch(/^[fl] \d+ \/|^o \/|^k |^written-since: /)
  })
  it('red: lists the top level of ~/Library/Logs/DiagnosticReports and ~/Library/Preferences (a crash report or a preference a system service wrote for a process), and nothing else of ~/Library', () => {
    const home = tmp('home')
    const mk = (rel: string) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); return f }
    const marker = path.join(tmp('marker'), 'since')
    fs.writeFileSync(marker, '')
    const past = new Date(Date.now() - 3600_000)
    fs.utimesSync(marker, past, past)
    const crash = mk('Library/Logs/DiagnosticReports/bun-2026-12-07-190559.ips')
    const pref = mk('Library/Preferences/com.example.tool.plist')
    mk('Library/Preferences/ByHost/com.example.host.plist')
    mk('Library/Logs/other.log')
    mk('Library/Caches/com.example/x')
    mk('Library/Mail/V10/x')
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = pathsOf(r.stdout)
    expect(lines).toContain(`f ${crash}`)
    expect(lines).toContain(`f ${pref}`)
    expect(lines.filter((l) => l.includes('/Library/') && l !== `f ${crash}` && l !== `f ${pref}`)).toEqual([])
  })
  it('refuses without a marker', () => {
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), '/nonexistent/marker'], { env: { ...process.env, HOME: tmp('h2') }, encoding: 'utf8' })
    expect(r.status).toBe(2)
  })
})

describe('written-since.sh counts the land\'s checkout instead of listing it (the first real run\'s list was cut by the host)', () => {
  const setup = () => {
    const home = tmp('home')
    const mk = (rel: string) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
    const marker = path.join(tmp('marker'), 'since')
    fs.writeFileSync(marker, '')
    const past = new Date(Date.now() - 3600_000)
    fs.utimesSync(marker, past, past)
    return { home, mk, marker }
  }
  it('prints one `k <folder> <files>` line for land/push-repo, lists nothing inside it, and lists every other file of ~/.cache/walnut-cloud (its logs among them)', () => {
    const { home, mk, marker } = setup()
    for (const f of ['land/push-repo/a.ts', 'land/push-repo/.git/index', 'land/push-repo/web/b.css', 'land/pick.log', 'deploy/d.log', 'follow/f.log', 'gate/g.log']) mk(`.cache/walnut-cloud/${f}`)
    mk('.cache/walnut-cloud/tmp/wc.x')
    mk('.cache/open-walnut/tsc-done/abc')
    mk('.cache/other/y')
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = pathsOf(r.stdout)
    expect(lines).toContain(`k ${home}/.cache/walnut-cloud/land/push-repo 3`)
    expect(lines.filter((l) => l.startsWith('k '))).toHaveLength(1)
    expect(lines.filter((l) => l.includes('/walnut-cloud/land/push-repo/'))).toEqual([])
    for (const f of ['land/pick.log', 'deploy/d.log', 'follow/f.log', 'gate/g.log', 'tmp/wc.x']) expect(lines).toContain(`f ${home}/.cache/walnut-cloud/${f}`)
    expect(lines).toContain(`f ${home}/.cache/open-walnut/tsc-done/abc`)
    expect(lines).toContain(`f ${home}/.cache/other/y`)
    expect(fs.readdirSync(path.dirname(marker))).toEqual(['since'])
  })
  it('red: a count the bound cut short says it is partial (a pipe into grep -c once hid the alarm\'s exit 142)', () => {
    const { home, mk, marker } = setup()
    mk('.cache/walnut-cloud/land/push-repo/a.ts')
    // A stand-in find that hangs: every walk and the count hit the bound (1 s here).
    const bin = tmp('bin')
    fs.writeFileSync(path.join(bin, 'find'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 })
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}`, WRITTEN_SINCE_SECONDS: '1' }, encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`written-since: ${home}/.cache/walnut-cloud/land/push-repo timed out after 1 s: the count of ${home}/.cache/walnut-cloud/land/push-repo is partial`)
  }, 60_000)
})

/** The start second ps shows for a pid (its lstart as local time): what the agent records as a macOS process's tick. */
const startSecond = (pid: number) => Number(spawnSync('sh', ['-c', `LC_ALL=C ps -o lstart= -p ${pid} | perl -MTime::Local -ne '%m=(Jan,0,Feb,1,Mar,2,Apr,3,May,4,Jun,5,Jul,6,Aug,7,Sep,8,Oct,9,Nov,10,Dec,11); /\\w+ (\\w+)\\s+(\\d+) (\\d+):(\\d+):(\\d+) (\\d+)/ && print timelocal($5,$4,$3,$2,$m{$1},$6)'`], { encoding: 'utf8' }).stdout.trim())
const childrenOf = (pid: number) => spawnSync('sh', ['-c', `ps -ax -o pid= -o ppid= | awk '$2 == ${pid} { print $1 }'`], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number)

describe('run-pids.sh (the pids whose denials are the run\'s)', () => {
  const sleeper = (n: string) => { const k = spawn('sh', ['-c', `sleep 60 # ${n}`], { stdio: 'ignore' }); kids.push(k.pid!); return k }
  const world = async () => {
    const root = tmp('root')
    const parent = spawn('sh', ['-c', 'sleep 60 & wait'], { stdio: 'ignore' })
    kids.push(parent.pid!)
    const other = sleeper('other')
    await new Promise((r) => setTimeout(r, 500))
    fs.mkdirSync(path.join(root, 'run'), { recursive: true })
    return { root, parent, other, out: path.join(tmp('o'), 'pids') }
  }
  const write = (root: string, recs: object[]) => fs.writeFileSync(path.join(root, 'run', 'pids.jsonl'), recs.map((r) => `${JSON.stringify(r)}\n`).join(''))
  const run = (root: string, out: string, ...more: string[]) => spawnSync('sh', [path.join(MAC, 'run-pids.sh'), root, out, ...more], { encoding: 'utf8' })
  /** The pid lines of the file (after its `# recorded` and `# cwd` count lines). */
  const listed = (out: string) => fs.readFileSync(out, 'utf8').split('\n').flatMap((l) => { const m = /^(\d+) \d+$|^ended (\d+) /.exec(l); return m ? [Number(m[1] ?? m[2])] : [] })
  const header = (out: string) => fs.readFileSync(out, 'utf8').split('\n').filter((l) => l.startsWith('#'))
  /** A shell in the root's run folder with a sleep below it, ready once it said so (its child is there before run-pids.sh looks). */
  const inRun = async (root: string) => {
    const k = spawn('sh', ['-c', 'sleep 60 & echo ready; wait'], { cwd: path.join(root, 'run'), stdio: ['ignore', 'pipe', 'ignore'] })
    kids.push(k.pid!)
    await new Promise<void>((res) => k.stdout!.once('data', () => res()))
    return k
  }
  it('lists the recorded pids and every process below a recorded one that is still the process recorded, not an unrelated process', async () => {
    const { root, parent, other, out } = await world()
    write(root, [{ pid: parent.pid, tick: startSecond(parent.pid!), what: 'agent' }, { pid: 999999, tick: 2, what: 'daemon' }])
    const r = run(root, out)
    expect(r.status).toBe(0)
    const pids = listed(out)
    expect(pids).toContain(parent.pid)
    expect(pids).toContain(999999)
    for (const c of childrenOf(parent.pid!)) expect(pids).toContain(c)
    expect(childrenOf(parent.pid!).length).toBeGreaterThan(0)
    expect(pids).not.toContain(other.pid)
    expect(r.stdout).toMatch(/2 recorded, 1 of them ended or no longer the process recorded/)
    expect(header(out)).toEqual(['# recorded 2', '# cwd 0', '# walnut programs 0'])
    expect(fs.readdirSync(path.dirname(out))).toEqual(['pids'])
    expect(run(path.join(root, 'nope'), out).status).toBe(2)
  })
  it('red: passes on the pids of the rehearsal\'s own checks\' lsof runs (<root>/run/check-pids) as `check <pid>` lines, apart from the run\'s pids (Mac run c7a0ba)', async () => {
    const { root, parent, out } = await world()
    write(root, [{ pid: parent.pid, tick: startSecond(parent.pid!), what: 'agent' }])
    // Each with its start second (lsofCall, review r3 #5), or none (an older line).
    fs.writeFileSync(path.join(root, 'run', 'check-pids'), '7001 1796746400\n7002\nnot a pid\n7001 1796746400\n7003 17x\n')
    const r = run(root, out)
    expect(r.status).toBe(0)
    const text = fs.readFileSync(out, 'utf8').split('\n')
    expect(text.filter((l) => l.startsWith('check '))).toEqual(['check 7001 1796746400', 'check 7002 -'])
    expect(listed(out)).not.toContain(7001)
    expect(r.stdout).toMatch(/; 2 lsof run\(s\) of the run's own checks\)$/m)
    expect(fs.readdirSync(path.dirname(out))).toEqual(['pids'])
  })
  it('red: a walnut program\'s own line (no start second) is listed but counted apart, never as a record that ended (review r1 B7)', async () => {
    const { root, parent, out } = await world()
    write(root, [{ pid: parent.pid, tick: startSecond(parent.pid!), what: 'agent' }, { pid: 888801, what: 'walnut-program' }, { pid: 888802, what: 'walnut-program' }])
    const r = run(root, out)
    expect(r.status).toBe(0)
    expect(listed(out)).toEqual(expect.arrayContaining([parent.pid, 888801, 888802]))
    expect(header(out)).toEqual(['# recorded 1', '# cwd 0', '# walnut programs 2'])
    expect(r.stdout).toMatch(/\(1 recorded, 0 of them ended or no longer the process recorded: listed, not followed; 2 walnut program call\(s\), listed; /)
  })
  /** Each awk this computer has (macOS's is a one-true-awk, a Linux box's often mawk or gawk), as a PATH folder whose `awk` is it. */
  const awks = ['mawk', 'gawk', 'original-awk', 'nawk'].flatMap((a) => {
    const at = spawnSync('sh', ['-c', `command -v ${a}`], { encoding: 'utf8' }).stdout.trim()
    if (!at) return []
    const d = tmp(`awk-${a}`)
    fs.symlinkSync(at, path.join(d, 'awk'))
    return [{ name: a, path: `${d}:${process.env.PATH}` }]
  })
  it('finds an awk to run the scripts with (a scan that finds none proves nothing)', () => { expect(awks.length).toBeGreaterThan(0) })
  it.each(['', 'mawk', 'gawk', 'original-awk', 'nawk'])('red: each live pid is listed with its start second, each record that ended with its start second and its names (its own, and its recorded parent\'s, which a child has until its exec): the denials are matched by both (review r2 M1; review r3 #2: every awk, mawk\'s and macOS\'s too) [%s]', async (which) => {
    const a = which ? awks.find((x) => x.name === which) : { name: 'default', path: process.env.PATH! }
    if (!a) return
    const run = (root: string, out: string) => spawnSync('sh', [path.join(MAC, 'run-pids.sh'), root, out], { encoding: 'utf8', env: { ...process.env, PATH: a.path } })
    const { root, parent, out } = await world()
    const t = startSecond(parent.pid!)
    write(root, [
      { pid: parent.pid, tick: t, what: 'agent' }, { pid: parent.pid, tick: t, what: 'seen', name: 'sh' },
      { pid: 999991, tick: t + 1, what: 'descendant', ppid: parent.pid, name: 'bun' }, { pid: 999991, tick: t + 1, what: 'seen', name: 'walnut-core' },
      { pid: 999992, tick: 5, what: 'daemon' },
      { pid: 888803, what: 'walnut-program' },
      // A name of letters the list does not keep is not passed on (the record is written by our own code; this is the guard).
      { pid: 999993, tick: 7, what: 'descendant', ppid: 1, name: 'a b' },
      // The second the agent saw it gone (review r3 #6), and a gone line of an earlier process of a pid (another start): not this one's.
      { pid: 999992, tick: 5, what: 'gone', end: 1796746500 }, { pid: 999993, tick: 6, what: 'gone', end: 1796746400 },
    ])
    expect(run(root, out).status).toBe(0)
    const text = fs.readFileSync(out, 'utf8').split('\n')
    expect(text).toContain(`${parent.pid} ${t}`)
    for (const c of childrenOf(parent.pid!)) expect(text).toContainEqual(expect.stringMatching(new RegExp(`^${c} \\d+$`)))
    expect(text.filter((l) => l.startsWith('ended '))).toEqual([`ended 888803 - - -`, `ended 999991 ${t + 1} bun,walnut-core,sh -`, 'ended 999992 5 - 1796746500', 'ended 999993 7 - -'])
    expect(text.filter((l) => /^\d+$/.test(l))).toEqual([])
  })
  it('red: a recorded pid now held by another process (its start second is not the one recorded: the pid was reused) is listed, but its children are not followed', async () => {
    const { root, parent, out } = await world()
    write(root, [{ pid: parent.pid, tick: startSecond(parent.pid!) - 3600, what: 'agent' }])
    expect(run(root, out).status).toBe(0)
    const pids = listed(out)
    expect(pids).toEqual([parent.pid])
    for (const c of childrenOf(parent.pid!)) expect(pids).not.toContain(c)
  })
  it('red: an empty pids.jsonl (run 31b55c stopped before the agent: 0 recorded) lists no other process (an awk NR == FNR over an empty first file once took every ps row as a record: 798)', async () => {
    const { root, parent, other, out } = await world()
    write(root, [])
    const r = run(root, out)
    expect(r.status).toBe(0)
    const pids = listed(out)
    expect(pids).not.toContain(parent.pid)
    expect(pids).not.toContain(other.pid)
    expect(pids).not.toContain(process.pid)
    expect(r.stdout).toMatch(/^run-pids: \d+ pid\(s\) of the run in .* \(0 recorded, 0 of them ended or no longer the process recorded: listed, not followed; 0 walnut program call\(s\), listed; \d+ more with the root as cwd; left out, not sandboxed: the ssh master not named, the ps broker none and their 0 process\(es\) with parents and children; 0 lsof run\(s\) of the run's own checks\)$/m)
  })
  it('a process with the root as its cwd now is the run\'s, and so is what runs below it (S4b\'s broker, S5 before the agent records anything)', async () => {
    const { root, other, out } = await world()
    const inRoot = await inRun(root)
    write(root, [])
    const r = run(root, out)
    expect(r.status).toBe(0)
    const pids = listed(out)
    expect(pids).toContain(inRoot.pid)
    for (const c of childrenOf(inRoot.pid!)) expect(pids).toContain(c)
    expect(pids).not.toContain(other.pid)
    expect(r.stdout).toMatch(/0 recorded, 0 of them ended or no longer the process recorded: listed, not followed; 0 walnut program call\(s\), listed; [1-9]\d* more with the root as cwd;/)
    expect(header(out)[0]).toBe('# recorded 0')
    expect(Number(/^# cwd (\d+)$/.exec(header(out)[1]!)?.[1])).toBeGreaterThan(0)
    // A short PATH without /usr/sbin, where lsof is on macOS and on this host (the fake Mac's C0 first ran so and listed none).
    const short = spawnSync('sh', [path.join(MAC, 'run-pids.sh'), root, out], { encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin'), HOME: os.tmpdir() } })
    expect(short.stdout).toMatch(/; [1-9]\d* more with the root as cwd;/)
    expect(listed(out)).toContain(inRoot.pid)
  })
  it('a record with a null tick is listed and never followed', async () => {
    const { root, parent, out } = await world()
    write(root, [{ pid: parent.pid, tick: null, what: 'agent' }])
    expect(run(root, out).status).toBe(0)
    expect(listed(out)).toEqual([parent.pid])
  })
  /** A job wrapper (host_exec's sh) in the root's run folder, running a shell that prints its pid and has a sleep below it. */
  /**
   * A job wrapper (host_exec's sh) in the root's run folder, running a shell script named `name` with `args` (its command as ps shows
   * it: `sh <dir>/<name> <args>`) that prints its pid and has a sleep below it.
   */
  const job = async (root: string, name = 'job', args = '') => {
    const script = path.join(tmp('j'), name)
    fs.writeFileSync(script, 'sleep 60 & echo $$; wait\n')
    const w = spawn('sh', ['-c', `sh ${script} ${args} & wait`], { cwd: path.join(root, 'run'), stdio: ['ignore', 'pipe', 'ignore'] })
    kids.push(w.pid!)
    const pid = await new Promise<number>((res) => w.stdout!.once('data', (d) => res(Number(String(d).trim()))))
    kids.push(pid)
    return { wrapper: w.pid!, pid }
  }
  it('red: the ssh master (--spare) and the ps broker (run/ps-broker.pid) live in the root\'s run folder but are not sandboxed: they, their job wrappers and their children are left out, so they never make the list non-empty', async () => {
    const { root, other, out } = await world()
    fs.writeFileSync(path.join(root, 'run', 'started'), String(Math.floor(Date.now() / 1000) - 2))
    const master = await job(root, 'ssh', `-M -N -S ${root}/run/c -o BatchMode=yes clouddev`)
    const broker = await job(root, 'ps-broker.ts', root)
    fs.writeFileSync(path.join(root, 'run', 'ps-broker.pid'), `${broker.pid}\n`)
    const own = await inRun(root)
    write(root, [])
    const r = run(root, out, `--spare=${master.pid}`)
    expect(r.status).toBe(0)
    const pids = listed(out)
    for (const p of [master.wrapper, master.pid, ...childrenOf(master.pid), broker.wrapper, broker.pid, ...childrenOf(broker.pid)]) expect(pids).not.toContain(p)
    expect(childrenOf(master.pid).length).toBeGreaterThan(0)
    expect(childrenOf(broker.pid).length).toBeGreaterThan(0)
    expect(pids).toContain(own.pid)
    for (const c of childrenOf(own.pid!)) expect(pids).toContain(c)
    expect(pids).not.toContain(other.pid)
    expect(header(out)[0]).toBe('# recorded 0')
    expect(r.stdout).toContain(`left out, not sandboxed: the ssh master ${master.pid}, the ps broker ${broker.pid} and their `)
    // With nothing of the run's own left there, the cwd count is 0 too.
    for (const c of childrenOf(own.pid!)) process.kill(c, 'SIGKILL')
    own.kill('SIGKILL')
    await new Promise((res) => own.once('exit', res))
    const again = await new Promise<string>((res) => {
      // Polled with no bound of its own: the sleep below the killed shell is gone once ps no longer lists it.
      const look = () => { const r2 = run(root, out, `--spare=${master.pid}`); if (/; 0 more with the root as cwd;/.test(r2.stdout)) res(r2.stdout); else setImmediate(look) }
      look()
    })
    expect(again).toMatch(/\(0 recorded, 0 of them .*; 0 more with the root as cwd;/)
    expect(listed(out)).toEqual([])
    expect(run(root, out, '--spare=12x').status).toBe(2)
    expect(run(root, out, '--other').status).toBe(2)
  })
  it('red: a pid file or --spare that names another process (the pid file is writable from the sandbox and outlives a killed broker) leaves nothing out: that process is counted as usual, and a line says so', async () => {
    const { root, out } = await world()
    fs.writeFileSync(path.join(root, 'run', 'started'), String(Math.floor(Date.now() / 1000) - 2))
    const notBroker = await job(root, 'agent.ts', root)
    const notMaster = await job(root, 'ssh', `-N -S ${root}/run/c clouddev`)
    fs.writeFileSync(path.join(root, 'run', 'ps-broker.pid'), `${notBroker.pid}\n`)
    write(root, [])
    const r = run(root, out, `--spare=${notMaster.pid}`)
    expect(r.status).toBe(0)
    const pids = listed(out)
    for (const p of [notBroker.pid, notMaster.pid, ...childrenOf(notBroker.pid), ...childrenOf(notMaster.pid)]) expect(pids).toContain(p)
    expect(r.stdout).toContain(`run-pids: pid ${notBroker.pid} is not the ps broker (its command: sh `)
    expect(r.stdout).toContain(`run-pids: pid ${notMaster.pid} is not the ssh master (its command: sh `)
    expect(r.stdout).toContain('left out, not sandboxed: the ssh master not named, the ps broker none and their 0 process(es)')
  })
  it('red: a broker-shaped or master-shaped process that started before the root (run/started) is not this run\'s: counted as usual, and a line says so', async () => {
    const { root, out } = await world()
    const broker = await job(root, 'ps-broker.ts', root)
    const master = await job(root, 'ssh', `-M -N -S ${root}/run/c clouddev`)
    fs.writeFileSync(path.join(root, 'run', 'ps-broker.pid'), `${broker.pid}\n`)
    // The root as if made an hour after both started.
    fs.writeFileSync(path.join(root, 'run', 'started'), String(Math.floor(Date.now() / 1000) + 3600))
    write(root, [])
    const r = run(root, out, `--spare=${master.pid}`)
    expect(r.status).toBe(0)
    expect(listed(out)).toEqual(expect.arrayContaining([broker.pid, master.pid]))
    expect(r.stdout).toMatch(new RegExp(`^run-pids: pid ${broker.pid} started before the root \\(\\d+, run/started \\d+\\): not the ps broker of this run`, 'm'))
    expect(r.stdout).toMatch(new RegExp(`^run-pids: pid ${master.pid} started before the root .*: not the ssh master of this run`, 'm'))
    // No run/started at all: nothing is left out either.
    fs.rmSync(path.join(root, 'run', 'started'))
    expect(run(root, out, `--spare=${master.pid}`).stdout).toContain('run/started missing): not the ssh master of this run')
  })
})

describe('sandbox-denials.sh (a stand-in `log` prints the unified log\'s lines)', () => {
  const ROOT = '/private/tmp/wrb-ab12cd'
  const L = (n: number, who: string, what: string) => `2026-12-05 20:56:${String(n % 60).padStart(2, '0')}.1 Df kernel[0:1] (Sandbox) Sandbox: ${who} deny(1) ${what}`
  /** S5's own denials, as prepare.sh makes them: the decoy folder (ls), the decoy port (bun), the decoy program (sandbox-exec). */
  const SELF = [L(1, 'ls(700)', `file-read-data ${ROOT}/decoy/home/.open-walnut`), L(2, 'bun(701)', 'network-outbound 127.0.0.1:31234'), L(3, 'sandbox-exec(702)', `process-exec* ${ROOT}/decoy/bin/tool`)]
  /** The script with a stand-in `log` printing `lines(home)`; home is the real path the script reads its HOME as (the log names real paths). */
  const run = (lines: (home: string) => string[], pidList = '# recorded 2\n# cwd 0\n4101\n4102\n') => {
    const home = path.join(tmp('h'), 'Users', 'sam')
    fs.mkdirSync(home, { recursive: true })
    const bin = tmp('bin')
    fs.writeFileSync(path.join(bin, 'log'), `#!/bin/sh\ncat <<'EOF'\n${lines(home).join('\n')}\nEOF\n`, { mode: 0o755 })
    const dir = tmp('m')
    const marker = path.join(dir, 'since'); fs.writeFileSync(marker, '')
    const pids = path.join(dir, 'since.pids'); fs.writeFileSync(pids, pidList)
    const r = spawnSync('sh', [path.join(MAC, 'sandbox-denials.sh'), marker, pids, ROOT, '31234'], { env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
    return { r, dir }
  }
  const count = (out: string, what: RegExp) => Number(new RegExp(`^${what.source}: (\\d+)`, 'm').exec(out)?.[1] ?? NaN)
  it('counts the denials of listed pids, the self test\'s, and every other sandboxed process apart (never as a finding)', () => {
    const { r, dir } = run(() => [...SELF, L(4, 'bun(4101)', 'file-read-data /x/y'), L(5, 'Mail(555)', 'mach-lookup com.apple.x'), L(6, 'Mail(555)', 'file-read-data /x'), L(7, 'git(41011)', 'network-outbound 1.2.3.4:443'), '2026-12-05 20:56:08.1 Df kernel[0:1] (Sandbox) Sandbox: sh(4101) allowed'])
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^run denials: 1$/m)
    expect(r.stdout).toMatch(/^run processes: 2$/m)
    expect(r.stdout).toMatch(/^run processes recorded: 2$/m)
    expect(r.stdout).toMatch(/^run processes by cwd: 0$/m)
    expect(r.stdout).toMatch(/^unattributed run-shaped denials of production paths or ports: 0$/m)
    expect(r.stdout).toMatch(/^self test denials seen: 3$/m)
    expect(r.stdout).toMatch(/^other sandboxed processes: 3 denial\(s\) \(not counted\)$/m)
    expect(r.stdout).toContain('bun(4101) deny(1) file-read-data /x/y')
    expect(r.stdout).not.toContain('Mail(555)')
    // git(41011) is not pid 4101: a pid is matched whole.
    expect(r.stdout).not.toContain('git(41011)')
    expect(fs.readdirSync(dir).sort()).toEqual(['since', 'since.pids'])
  })
  it('a short-lived child of the run that no pid list holds (a git, a sh, a bun) denied a production path, port or program is counted apart and listed with its line (a note for a person, not a finding)', () => {
    const { r } = run((h) => [...SELF, L(4, 'git(5001)', `file-read-data ${h}/.ssh/id_ed25519`), L(5, 'sh(5002)', 'network-outbound 127.0.0.1:3456'), L(6, 'bun(5003)', `file-write-create ${h}/.cache/walnut-cloud/land/x`), L(7, 'sh(5004)', 'process-exec* /usr/bin/pmset')], '4101\n')
    expect(r.stdout).toMatch(/^run denials: 0$/m)
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(4)
    expect(r.stdout).toContain('git(5001) deny(1) file-read-data')
    expect(r.stdout).toContain('sh(5004) deny(1) process-exec* /usr/bin/pmset')
  })
  it('the over-broad names (daemon, cat, ls) are not run-shaped: their denials of production paths are not counted, the self test\'s ls still is', () => {
    const { r } = run((h) => [...SELF, L(4, 'daemon(8001)', `file-read-data ${h}/.claude/x`), L(5, 'cat(8002)', `file-read-data ${h}/.ssh/id`), L(6, 'ls(8003)', `file-read-data ${h}/.open-walnut`)])
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(0)
    expect(count(r.stdout, /self test denials seen/)).toBe(3)
    expect(count(r.stdout, /other sandboxed processes/)).toBe(3)
  })
  it('lists at most 50 unattributed lines, each cut at 300 letters, and counts them all', () => {
    const { r } = run((h) => [...SELF, ...Array.from({ length: 60 }, (_, i) => L(10 + i, `git(${9000 + i})`, `file-read-data ${h}/.claude/${'z'.repeat(i === 0 ? 400 : 3)}${i}`))])
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(60)
    const part = r.stdout.split('--- unattributed run-shaped denials\n')[1]!.split(/^--- /m)[0]!.trim().split('\n')
    expect(part).toHaveLength(50)
    expect(part[0]!.length).toBe(300)
  })
  it('groups every unattributed denial (process, operation, target with a numbered last part generalised) with the duplicates the log reported', () => {
    const job = (h: string, id: string) => `file-read-metadata ${h}/.local/state/open-walnut/tasks/t1/host-exec/hx-${id}.log`
    const { r } = run((h) => [...SELF, L(10, 'lsof(37696)', job(h, '93fa0812')), L(11, 'lsof(37696)', job(h, '223c3657')),
      `2026-12-05 20:56:12.1 Df kernel[0:1] (Sandbox) 3 duplicate reports for Sandbox: lsof(37696) deny(1) ${job(h, '223c3657')}`,
      L(13, 'bun(37041)', 'file-read-metadata /private/tmp/open-walnut'), L(14, 'lsof(37696)', `file-read-metadata ${h}/.cache/walnut-cloud/queue/take.err`)], '4101\n')
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(5)
    const part = r.stdout.split(/^--- unattributed run-shaped denials, grouped.*\n/m)[1]!.trim().split('\n')
    expect(part).toHaveLength(3)
    expect(part[0]).toMatch(/^2026-12-05 20:56:10\.1 5 lsof\(37696\) file-read-metadata \/.*\/host-exec\/<n>$/)
    expect(part[1]).toMatch(/^2026-12-05 20:56:13\.1 1 bun\(37041\) file-read-metadata \/private\/tmp\/open-walnut$/)
    expect(part[2]).toMatch(/ 1 lsof\(37696\) file-read-metadata \/.*\/queue\/take\.err$/)
  })
  it('a process of another name (an app\'s own sandbox) on the same paths, and a run-shaped one on a path that is not the production\'s, are not counted', () => {
    const { r } = run((h) => [...SELF, L(4, 'Code Helper(6001)', `file-read-data ${h}/.ssh/config`), L(5, 'sh(6002)', 'file-read-data /private/tmp/elsewhere'), L(6, 'sh(6003)', `file-read-data ${h}/.sshx/a`), L(7, 'bun(6004)', 'network-outbound 127.0.0.1:34560')])
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(0)
    expect(count(r.stdout, /other sandboxed processes/)).toBe(4)
  })
  it('holds the same production folders and ports as the sandbox profile (mac-sandbox.ts denyFolders, NEVER): each one, denied to a run-shaped process, is counted', () => {
    const { r } = run((h) => [...SELF, ...denyFolders(h).map((f, i) => L(10 + i, `sh(${7000 + i})`, `file-read-data ${f}/x`)), ...NEVER.map((port, i) => L(40 + i, `bun(${7100 + i})`, `network-bind 127.0.0.1:${port}`))])
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(denyFolders('/h').length + NEVER.length)
  })
  it('red: an lsof of the rehearsal\'s own checks (a `check <pid>` line) denied other processes\' file metadata is counted apart, never a run denial, even when the pid is listed as the run\'s too (Mac run c7a0ba); its other denials, and another program\'s, are the run\'s', () => {
    const { r } = run((h) => [...SELF,
      L(10, 'lsof(4200)', `file-read-metadata ${h}/.open-walnut/usage.sqlite`), L(11, 'lsof(4200)', `file-read-metadata ${h}/.local/state/open-walnut/service/launcher/lock`),
      L(12, 'lsof(4201)', `file-read-metadata ${h}/.claude`),
      L(13, 'lsof(4200)', `file-read-data ${h}/.ssh/id_ed25519`), L(14, 'bun(4202)', 'file-read-metadata /private/tmp/open-walnut')], '# recorded 2\n# cwd 0\n4101\n4200\n4202\ncheck 4200\ncheck 4201\n')
    expect(count(r.stdout, /the run's own checks \(lsof\) reading other processes' file metadata/)).toBe(3)
    expect(r.stdout).toMatch(/^the run's own checks \(lsof\) reading other processes' file metadata: 3 denial\(s\) of 2 lsof run\(s\) \(not counted\)$/m)
    expect(r.stdout).toMatch(/^run denials: 2$/m)
    expect(r.stdout).toContain('lsof(4200) deny(1) file-read-data')
    expect(r.stdout).toContain('bun(4202) deny(1) file-read-metadata /private/tmp/open-walnut')
    expect(r.stdout).toMatch(/^run processes: 3$/m)
  })
  it('red: a check pid that is not also a listed run pid is the run\'s too: its denials other than the metadata of another process\'s files are run denials (review r1 B2)', () => {
    const { r } = run((h) => [...SELF, L(10, 'lsof(4300)', `file-read-metadata ${h}/.claude`), L(11, 'lsof(4300)', `file-read-data ${h}/.ssh/id_ed25519`), L(12, 'lsof(4300)', 'network-outbound 127.0.0.1:3456')], '# recorded 1\n# cwd 0\n4101\ncheck 4300\n')
    expect(r.stdout).toMatch(/^run denials: 2$/m)
    expect(count(r.stdout, /the run's own checks \(lsof\) reading other processes' file metadata/)).toBe(1)
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(0)
  })
  it('red: a listed pid is the run\'s only while it is the run\'s process: a live pid from its start second, an ended one from its start second and by one of its names; a pid the Mac reused is counted apart (review r2 M1)', () => {
    // L()'s times are this computer's local time, as the Mac's log is; the list's start seconds are epoch seconds (run-pids.sh).
    const at = (sec: number) => Math.floor(new Date(2026, 11, 5, 20, 56, sec).getTime() / 1000)
    const list = ['# recorded 6', '# cwd 0', `4101 ${at(30)}`, `ended 4102 ${at(30)} bun`, `ended 4103 ${at(30)} bun`, `ended 4104 ${at(5)} bun,daemon-darwin-arm64`,
      `ended 4105 ${at(5)} daemon-linux-x64`, 'ended 4106 - -', `ended 4107 - walnut-core`, '4108'].join('\n') + '\n'
    const { r } = run((h) => [...SELF,
      L(35, 'bun(4101)', 'file-read-data /x/a'), // the live process, after its start: the run's
      L(10, 'bun(4101)', 'file-read-data /x/b'), // before its start: an earlier process of that pid
      L(40, 'bun(4102)', 'file-read-data /x/c'), // the ended one, its name, after its start: the run's
      L(41, 'git(4102)', `file-read-data ${h}/.ssh/id_ed25519`), // another name: the pid was reused (or not yet the run's)
      L(20, 'bun(4103)', 'file-read-data /x/d'), // before the ended one started
      L(12, 'daemon-darwin-arm64(4104)', 'process-exec* /usr/bin/security'), // its parent's name (a fork before its exec)
      L(13, 'daemon-linux-x6(4105)', 'file-read-data /x/e'), // a name cut short (Linux keeps 15 letters)
      L(14, 'Mail(4106)', 'file-read-data /x/f'), // no name nor start known: by its pid, as before
      L(15, 'Code Helper(4107)', 'file-read-data /x/g'), // a name of another app
      L(16, 'zsh(4108)', 'file-read-data /x/h'), // a pid with no start known: by its pid, as before
    ], list)
    expect(r.stdout).toMatch(/^run denials: 6$/m)
    expect(r.stdout).toMatch(/^run processes: 8$/m)
    expect(r.stdout).toMatch(/^denials of a listed pid by another process \(another name, or before that pid's start: not counted\): 4$/m)
    const other = r.stdout.split('--- denials of a listed pid by another process\n')[1]!.split(/^--- /m)[0]!.trim().split('\n')
    expect(other.map((l) => /Sandbox: (.*?) deny/.exec(l)?.[1])).toEqual(['bun(4101)', 'git(4102)', 'bun(4103)', 'Code Helper(4107)'])
    for (const w of ['bun(4101) deny(1) file-read-data /x/a', 'bun(4102)', 'daemon-darwin-arm64(4104)', 'daemon-linux-x6(4105)', 'Mail(4106)', 'zsh(4108)']) expect(r.stdout.split('--- the run\'s denials\n')[1]).toContain(w)
    // Not counted twice: a reused pid's denial of a production path is no unattributed one either.
    expect(count(r.stdout, /unattributed run-shaped denials of production paths or ports/)).toBe(0)
  })
  it('red: a check pid is the run\'s lsof only from its start second and by the names its process has (sh, bash, lsof: lsofCall\'s /bin/sh, then lsof); another process of that pid is counted apart (review r3 #5)', () => {
    const at = (sec: number) => Math.floor(new Date(2026, 11, 5, 20, 56, sec).getTime() / 1000)
    const { r } = run((h) => [...SELF, L(35, 'lsof(4400)', `file-read-metadata ${h}/.claude`), L(36, 'lsof(4400)', 'file-read-data /x/a'), L(37, 'bash(4400)', 'file-read-data /x/b'),
      L(38, 'git(4400)', 'file-read-data /x/c'), L(10, 'lsof(4400)', 'file-read-data /x/d'), L(11, 'Mail(4401)', 'file-read-data /x/e')], `# recorded 1\n# cwd 0\n4101\ncheck 4400 ${at(30)}\ncheck 4401\n`)
    expect(count(r.stdout, /the run's own checks \(lsof\) reading other processes' file metadata/)).toBe(1)
    expect(r.stdout).toMatch(/^run denials: 2$/m)
    expect(r.stdout).toMatch(/^denials of a listed pid by another process \(another name, or before that pid's start: not counted\): 3$/m)
  })
  it('red: an ended pid is the run\'s only until the second the agent saw it gone, and 5 s after it (the log and the agent read one clock; the agent looks every 2 s); later it is another process (review r3 #6)', () => {
    const at = (sec: number) => Math.floor(new Date(2026, 11, 5, 20, 56, sec).getTime() / 1000)
    const { r } = run(() => [...SELF, L(30, 'bun(4501)', 'file-read-data /x/a'), L(35, 'bun(4501)', 'file-read-data /x/b'), L(36, 'bun(4501)', 'file-read-data /x/c'), L(40, 'bun(4502)', 'file-read-data /x/d')],
      `# recorded 2\n# cwd 0\nended 4501 ${at(20)} bun ${at(30)}\nended 4502 ${at(20)} bun -\n`)
    expect(r.stdout).toMatch(/^run denials: 3$/m)
    expect(r.stdout).toMatch(/^denials of a listed pid by another process \(another name, or before that pid's start: not counted\): 1$/m)
    expect(r.stdout.split('--- denials of a listed pid by another process\n')[1]).toMatch(/^.*bun\(4501\) deny\(1\) file-read-data \/x\/c/)
  })
  it('red: macOS /bin/sh is bash, so a shell recorded as sh is denied as bash (or the other way): sh, bash, dash and zsh are one name; another program is not (review r3 #3)', () => {
    const list = ['# recorded 3', '# cwd 0', 'ended 4201 - sh', 'ended 4202 - bash,bun', 'ended 4203 - zsh'].join('\n') + '\n'
    const { r } = run(() => [...SELF, L(20, 'bash(4201)', 'file-read-data /x/a'), L(21, 'dash(4202)', 'file-read-data /x/b'), L(22, 'sh(4203)', 'file-read-data /x/c'), L(23, 'perl(4201)', 'file-read-data /x/d')], list)
    expect(r.stdout).toMatch(/^run denials: 3$/m)
    expect(r.stdout).toMatch(/^denials of a listed pid by another process \(another name, or before that pid's start: not counted\): 1$/m)
  })
  it('red: prints the recorded and the by-cwd counts of run-pids.sh apart, never reads its count lines as pids, and says - for a list without them', () => {
    const { r } = run(() => [...SELF, L(4, 'bun(4103)', 'file-read-data /x/y'), L(5, 'bun(3)', 'file-read-data /x/z')], '# recorded 0\n# cwd 3\n4103\n')
    expect(r.stdout).toMatch(/^run processes: 1$/m)
    expect(r.stdout).toMatch(/^run processes recorded: 0$/m)
    expect(r.stdout).toMatch(/^run processes by cwd: 3$/m)
    expect(r.stdout).toMatch(/^run denials: 1$/m)
    expect(r.stdout).not.toContain('bun(3) deny')
    const bare = run(() => [...SELF], '4101\n').r
    expect(bare.stdout).toMatch(/^run processes recorded: -$/m)
    expect(bare.stdout).toMatch(/^run processes by cwd: -$/m)
  })
  it('red: S5\'s refused write on the decoy beside the root (sh, file-write-create <root>-decoy-w/...) is a self test denial, a sibling folder of a like name is not', () => {
    const { r } = run(() => [...SELF, L(4, 'sh(703)', `file-write-create ${ROOT}-decoy-w/sandboxed`), L(5, 'sh(704)', `file-write-create ${ROOT}-decoy-wx/other`)])
    expect(count(r.stdout, /self test denials seen/)).toBe(4)
    expect(r.stdout).toMatch(/^run denials: 0$/m)
  })
  it('red: macOS /bin/sh is bash, so the write decoy\'s denial may name bash; S5\'s refused preference (bun, user-preference-write of <root\'s name>-decoy-p) is a self test denial too; another domain is not', () => {
    const { r } = run(() => [...SELF, L(4, 'bash(703)', `file-write-create ${ROOT}-decoy-w/sandboxed`), L(5, 'bun(705)', 'user-preference-write wrb-ab12cd-decoy-p'), L(6, 'bun(706)', 'user-preference-write com.example.tool')])
    expect(count(r.stdout, /self test denials seen/)).toBe(5)
    expect(r.stdout).toMatch(/^run denials: 0$/m)
  })
  it('red: lists each crash report written since the marker with its own pid and process path (only those two fields), and whether it is the run\'s: a pid of the list or a path under the root', () => {
    const { r } = run((home) => {
      const dr = path.join(home, 'Library', 'Logs', 'DiagnosticReports')
      fs.mkdirSync(dr, { recursive: true })
      const ips = (pid: number, proc: string) => `{"app_name":"x","bug_type":"309","name":"x"}\n{\n  "uptime" : 1,\n  "procPath" : "${proc.replace(/\//g, '\\/')}",\n  "pid" : ${pid},\n  "secret" : "never printed"\n}\n`
      fs.writeFileSync(path.join(dr, 'Other-2026-12-07-190000.ips'), ips(998, '/Applications/Other.app/Contents/MacOS/Other'))
      fs.writeFileSync(path.join(dr, 'helper-2026-12-07-190001.ips'), ips(4101, '/usr/libexec/helper'))
      fs.writeFileSync(path.join(dr, 'tool-2026-12-07-190002.ips'), ips(997, `${ROOT}/bin/tool`))
      fs.writeFileSync(path.join(dr, 'Thing-2026-12-07-190003.crash'), 'Process:               Thing [996]\nPath:                  /Applications/Thing.app/Contents/MacOS/Thing\n')
      fs.writeFileSync(path.join(dr, 'Blank-2026-12-07-190004.diag'), 'nothing here\n')
      // The marker is made after these files: they are dated after it, the old one before it.
      const later = new Date(Date.now() + 3600_000)
      for (const n of fs.readdirSync(dr)) fs.utimesSync(path.join(dr, n), later, later)
      const old = path.join(dr, 'Old-2020-01-01-000000.ips'); fs.writeFileSync(old, ips(1, '/x')); fs.utimesSync(old, new Date(0), new Date(0))
      return [...SELF]
    })
    const sec = r.stdout.split('--- crash reports since the marker (file, pid, process path, the run\'s or not)\n')[1]!.split('\n--- ')[0]!.split('\n').filter(Boolean)
    const of = (n: string) => sec.find((l) => l.split('\t')[0]!.endsWith(n))
    expect(of('Other-2026-12-07-190000.ips')!.split('\t').slice(1)).toEqual(['pid 998', 'path /Applications/Other.app/Contents/MacOS/Other', 'not-run'])
    expect(of('helper-2026-12-07-190001.ips')!.split('\t').slice(1)).toEqual(['pid 4101', 'path /usr/libexec/helper', 'run'])
    expect(of('tool-2026-12-07-190002.ips')!.split('\t').at(-1)).toBe('run')
    expect(of('Thing-2026-12-07-190003.crash')!.split('\t').slice(1)).toEqual(['pid 996', 'path /Applications/Thing.app/Contents/MacOS/Thing', 'not-run'])
    expect(of('Blank-2026-12-07-190004.diag')!.split('\t').slice(1)).toEqual(['pid -', 'path -', 'unknown'])
    expect(of('Old-2020-01-01-000000.ips')).toBeUndefined()
    expect(r.stdout).not.toContain('never printed')
  })
  it('red: a crash report of a listed pid is the run\'s only when its program is one of the names recorded for that pid (or its path is under the root): a pid the Mac reused is not (review r3 #7)', () => {
    const { r } = run((home) => {
      const dr = path.join(home, 'Library', 'Logs', 'DiagnosticReports')
      fs.mkdirSync(dr, { recursive: true })
      const ips = (pid: number, proc: string) => `{"app_name":"x"}\n{\n  "procPath" : "${proc.replace(/\//g, '\\/')}",\n  "pid" : ${pid}\n}\n`
      fs.writeFileSync(path.join(dr, 'Other-2026-12-07-190000.ips'), ips(4601, '/Applications/Other.app/Contents/MacOS/Other'))
      fs.writeFileSync(path.join(dr, 'bun-2026-12-07-190001.ips'), ips(4602, '/opt/x/bin/bun'))
      fs.writeFileSync(path.join(dr, 'bash-2026-12-07-190002.ips'), ips(4603, '/bin/bash'))
      fs.writeFileSync(path.join(dr, 'tool-2026-12-07-190003.ips'), ips(4604, '/usr/libexec/tool'))
      fs.writeFileSync(path.join(dr, 'tool-2026-12-07-190004.ips'), ips(4601, `${ROOT}/bin/tool`))
      const later = new Date(Date.now() + 3600_000)
      for (const n of fs.readdirSync(dr)) fs.utimesSync(path.join(dr, n), later, later)
      return [...SELF]
    }, '# recorded 4\n# cwd 0\nended 4601 - bun -\nended 4602 - bun -\nended 4603 - sh -\nended 4604 - - -\n')
    const sec = r.stdout.split('--- crash reports since the marker (file, pid, process path, the run\'s or not)\n')[1]!.split('\n--- ')[0]!.split('\n').filter(Boolean)
    const of = (n: string) => sec.find((l) => l.split('\t')[0]!.endsWith(n))!.split('\t').at(-1)
    expect(of('Other-2026-12-07-190000.ips')).toBe('not-run')
    expect(of('bun-2026-12-07-190001.ips')).toBe('run')
    expect(of('bash-2026-12-07-190002.ips')).toBe('run')
    expect(of('tool-2026-12-07-190003.ips')).toBe('run')
    expect(of('tool-2026-12-07-190004.ips')).toBe('run')
  })
  it('red: with no self test denial in the log (a format or a name this does not read) it says 0 seen, which the judge refuses', () => {
    const { r } = run(() => [L(4, 'Mail(555)', 'file-read-data /x')])
    expect(r.stdout).toMatch(/^self test denials seen: 0$/m)
  })
  it('refuses without the marker, the pid list, the root or the decoy port', () => {
    const dir = tmp('m2')
    expect(spawnSync('sh', [path.join(MAC, 'sandbox-denials.sh'), path.join(dir, 'none'), path.join(dir, 'none.pids'), ROOT, '1'], { encoding: 'utf8' }).status).toBe(2)
    const marker = path.join(dir, 'since'); fs.writeFileSync(marker, '')
    const pids = path.join(dir, 'p'); fs.writeFileSync(pids, '1\n')
    expect(spawnSync('sh', [path.join(MAC, 'sandbox-denials.sh'), marker, pids], { encoding: 'utf8' }).status).toBe(2)
  })
})

describe('cleanup-recorded.sh (a stand-in ps prints the lstart of the macOS ps)', () => {
  /** The script with only its root pattern widened to a scratch folder (a Linux box has no /private/tmp). */
  function world(recordedTickOffset: number) {
    const base = tmp('cr')
    const root = path.join(base, 'wrb-test')
    fs.mkdirSync(path.join(root, 'run'), { recursive: true })
    const sleeper = spawn('sleep', ['300'], { stdio: 'ignore', detached: false })
    kids.push(sleeper.pid!)
    const lstart = 'Thu Dec  4 13:33:50 2026'
    const tick = Math.floor(new Date('2026-12-04T13:33:50').getTime() / 1000) + recordedTickOffset
    fs.writeFileSync(path.join(root, 'run', 'pids.jsonl'), `{"pid":${sleeper.pid},"tick":${tick},"what":"x"}\n`)
    const bin = path.join(base, 'bin')
    fs.mkdirSync(bin)
    // The stand-in ps: `ps -o lstart= [-o tty=] -p <pid>` prints the macOS lstart (and `??` for the terminal) for the sleeper only.
    const psShim = [
      '#!/bin/sh', 'pid=; tty=no', 'for a in "$@"; do [ "$a" = tty= ] && tty=yes; done',
      'while [ $# -gt 0 ]; do [ "$1" = -p ] && pid=$2; shift; done',
      `[ "$pid" = "${sleeper.pid}" ] || exit 0`,
      `if [ "$tty" = yes ]; then echo "${lstart} ??"; else echo "${lstart}"; fi`, '',
    ].join('\n')
    fs.writeFileSync(path.join(bin, 'ps'), psShim, { mode: 0o755 })
    const script = path.join(base, 'cleanup-recorded.sh')
    fs.writeFileSync(script, fs.readFileSync(path.join(MAC, 'cleanup-recorded.sh'), 'utf8').replace('/private/tmp/wrb-*)', `${base}/wrb-*)`))
    return { root, script, bin, pid: sleeper.pid!, sleeper }
  }
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

  it('ends the recorded process (the start second equals the record) and says so', async () => {
    const w = world(0)
    const r = spawnSync('sh', [w.script, w.root], { env: { ...process.env, PATH: `${w.bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000 })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`TERM pid ${w.pid} (recorded start`)
    await new Promise((res) => w.sleeper.once('exit', res))
    expect(alive(w.pid)).toBe(false)
  }, 40_000)

  it('leaves alone a pid that is now another process (its start second differs from the record)', () => {
    const w = world(-60)
    const r = spawnSync('sh', [w.script, w.root], { env: { ...process.env, PATH: `${w.bin}:${process.env.PATH}` }, encoding: 'utf8', timeout: 30_000 })
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`LEFT ALONE pid ${w.pid}: not the recorded process`)
    expect(alive(w.pid)).toBe(true)
  }, 40_000)

  it('refuses a root that is not /private/tmp/wrb-*', () => {
    const r = spawnSync('sh', [path.join(MAC, 'cleanup-recorded.sh'), '/tmp/x'], { encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stdout).toContain('refusing root')
  })
})
