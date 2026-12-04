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
