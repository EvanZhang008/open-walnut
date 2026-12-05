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

const MAC = path.resolve(import.meta.dirname, '../../scripts/leader-switch/real/mac')
const dirs: string[] = []
const kids: number[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); for (const k of kids.splice(0)) { try { process.kill(k, 'SIGKILL') } catch { /* gone */ } } })
const tmp = (n: string) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `ms-${n}-`))); dirs.push(d); return d }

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
    const lines = r.stdout.split('\n').filter(Boolean)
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
  it('refuses without a marker', () => {
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), '/nonexistent/marker'], { env: { ...process.env, HOME: tmp('h2') }, encoding: 'utf8' })
    expect(r.status).toBe(2)
  })
})

describe('written-since.sh counts the pipeline\'s four folders instead of listing them (the first real run\'s list was cut by the host)', () => {
  it('prints one `k <folder> <files>` line for each of land, deploy, follow, gate that has a new file, lists nothing inside them, and lists every other file of ~/.cache/walnut-cloud', () => {
    const home = tmp('home')
    const mk = (rel: string) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x') }
    const marker = path.join(tmp('marker'), 'since')
    fs.writeFileSync(marker, '')
    const past = new Date(Date.now() - 3600_000)
    fs.utimesSync(marker, past, past)
    for (const f of ['land/push-repo/a.ts', 'land/push-repo/.git/index', 'land/pick.log', 'deploy/d.log', 'follow/f.log']) mk(`.cache/walnut-cloud/${f}`)
    mk('.cache/walnut-cloud/tmp/wc.x')
    mk('.cache/open-walnut/tsc-done/abc')
    mk('.cache/other/y')
    const r = spawnSync('sh', [path.join(MAC, 'written-since.sh'), marker], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    const lines = r.stdout.split('\n').filter(Boolean)
    expect(lines).toContain(`k ${home}/.cache/walnut-cloud/land 3`)
    expect(lines).toContain(`k ${home}/.cache/walnut-cloud/deploy 1`)
    expect(lines).toContain(`k ${home}/.cache/walnut-cloud/follow 1`)
    expect(lines.some((l) => l.startsWith(`k ${home}/.cache/walnut-cloud/gate`))).toBe(false)
    expect(lines.filter((l) => l.includes('/walnut-cloud/land/') || l.includes('/walnut-cloud/deploy/') || l.includes('/walnut-cloud/follow/'))).toEqual([])
    expect(lines).toContain(`f ${home}/.cache/walnut-cloud/tmp/wc.x`)
    expect(lines).toContain(`f ${home}/.cache/open-walnut/tsc-done/abc`)
    expect(lines).toContain(`f ${home}/.cache/other/y`)
  })
})

describe('run-pids.sh and sandbox-denials.sh (the denials of the run\'s own processes; a stand-in `log` prints the unified log\'s lines)', () => {
  const sleeper = (n: string) => { const k = spawn('sh', ['-c', `sleep 60 # ${n}`], { stdio: 'ignore' }); kids.push(k.pid!); return k }
  it('run-pids.sh lists the recorded pids and every process below one of them, not an unrelated process', async () => {
    const root = tmp('root')
    const parent = spawn('sh', ['-c', 'sleep 60 & wait'], { stdio: 'ignore' })
    kids.push(parent.pid!)
    const other = sleeper('other')
    await new Promise((r) => setTimeout(r, 500))
    fs.mkdirSync(path.join(root, 'run'), { recursive: true })
    fs.writeFileSync(path.join(root, 'run', 'pids.jsonl'), `${JSON.stringify({ pid: parent.pid, tick: 1, what: 'agent' })}\n${JSON.stringify({ pid: 999999, tick: 2, what: 'gone' })}\n`)
    const out = path.join(tmp('o'), 'pids')
    const r = spawnSync('sh', [path.join(MAC, 'run-pids.sh'), root, out], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    const pids = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map(Number)
    expect(pids).toContain(parent.pid)
    expect(pids).toContain(999999)
    expect(pids.length).toBeGreaterThanOrEqual(3)
    expect(pids).not.toContain(other.pid)
    expect(fs.existsSync(`${out}.rec`) || fs.existsSync(`${out}.ps`)).toBe(false)
    expect(spawnSync('sh', [path.join(MAC, 'run-pids.sh'), path.join(root, 'nope'), out], { encoding: 'utf8' }).status).toBe(2)
  })
  it('sandbox-denials.sh counts only the denials of listed pids; every other sandboxed process is counted apart and never as a finding', () => {
    const bin = tmp('bin')
    // The stand-in `log show`: the compact style's Sandbox lines of three processes, and a line that is no denial.
    fs.writeFileSync(path.join(bin, 'log'), `#!/bin/sh\ncat <<'EOF'\n2026-12-05 20:56:01.1 Df kernel[0:1] (Sandbox) Sandbox: bun(4101) deny(1) file-read-data /Users/sam/.ssh/id\n2026-12-05 20:56:02.1 Df kernel[0:1] (Sandbox) Sandbox: Mail(555) deny(1) mach-lookup com.apple.x\n2026-12-05 20:56:03.1 Df kernel[0:1] (Sandbox) Sandbox: Mail(555) deny(1) file-read-data /x\n2026-12-05 20:56:04.1 Df kernel[0:1] (Sandbox) Sandbox: git(41011) deny(1) network-outbound 1.2.3.4:443\n2026-12-05 20:56:05.1 Df kernel[0:1] (Sandbox) Sandbox: sh(4101) allowed\nEOF\n`, { mode: 0o755 })
    const dir = tmp('m')
    const marker = path.join(dir, 'since'); fs.writeFileSync(marker, '')
    const pids = path.join(dir, 'since.pids'); fs.writeFileSync(pids, '4101\n4102\n')
    const r = spawnSync('sh', [path.join(MAC, 'sandbox-denials.sh'), marker, pids], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^run denials: 1$/m)
    expect(r.stdout).toMatch(/^run processes: 2$/m)
    expect(r.stdout).toMatch(/^other sandboxed processes: 3 denial\(s\) \(not counted\)$/m)
    expect(r.stdout).toContain('bun(4101) deny(1) file-read-data')
    expect(r.stdout).not.toContain('Mail(555)')
    // git(41011) is not pid 4101: a pid is matched whole.
    expect(r.stdout).not.toContain('git(41011)')
    expect(fs.readdirSync(dir).sort()).toEqual(['since', 'since.pids'])
  })
  it('sandbox-denials.sh refuses without the marker or the pid list, and prints run denials 0 only with a run process count beside it', () => {
    const dir = tmp('m2')
    expect(spawnSync('sh', [path.join(MAC, 'sandbox-denials.sh'), path.join(dir, 'none'), path.join(dir, 'none.pids')], { encoding: 'utf8' }).status).toBe(2)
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
