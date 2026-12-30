/**
 * desktop/apply-update.sh cut off at every step: whatever happens to it, one whole app that starts is
 * at the target. Each program the script runs is a stand-in that counts the calls; at one of them it
 * fails, or the script is killed there. The script itself is the real one, on temp folders.
 * WALNUT_APPLY_FAULTS=all tries every single step (minutes); the normal run takes a part of them.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { guardedPath } from '../setup/exec-guard.js'

const SCRIPT = path.resolve(import.meta.dirname, '../../desktop/apply-update.sh')
const SH = process.env.WALNUT_APPLY_SHELL?.split(' ') ?? ['/bin/sh']
const ALL = process.env.WALNUT_APPLY_FAULTS === 'all'
const dirs: string[] = []
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** What the new app does once opened. The process has the app's own command line, as `ps` shows it (`cat`, for it has no argument). */
const NEW_APP = {
  starts: '(exec -a "$exe" /bin/cat <> "$dir/fifo") & echo $! >> "$dir/pids"; /bin/sleep 0.1; /bin/rm -f "$dir/starting"',
  // An uncaught error at load, or a crash: it is gone at once.
  ends: 'exit 0',
  hangs: '(exec -a "$exe" /bin/cat <> "$dir/fifo") & echo $! >> "$dir/pids"',
  // Closed by the person while the drafts of the old app move in, before any window.
  quits: '/bin/rm -f "$dir/starting"',
}
type NewApp = keyof typeof NEW_APP

/**
 * fail: that one call does nothing and fails. renames-fail: every rename from then on. kill: the child that
 * works is killed there, instead of the call or right after it. kill-shell: the shell above it.
 * kill-both: both, as when the Mac loses power. stop: SIGTERM, as at a shutdown.
 */
type Fault = 'none' | 'fail' | 'renames-fail' | 'kill' | 'kill-after' | 'kill-shell' | 'kill-both' | 'stop'

const TOOLS = ['mv', 'perl', 'rm', 'ls', 'ps', 'sleep']
const REAL = Object.fromEntries(TOOLS.map((t) => [t, ['/bin', '/usr/bin'].map((d) => `${d}/${t}`).find((f) => fs.existsSync(f))!]))

/** Not one that ended and waits to be read. */
const running = (pid: number): boolean => {
  try { process.kill(pid, 0) } catch { return false }
  try { return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')) } catch { return process.platform !== 'linux' }
}

async function update(newApp: NewApp, fault: Fault, at: number, env: Record<string, string> = {}, sh = SH) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'apply-faults-'))
  dirs.push(dir)
  const apps = path.join(dir, 'Apps')
  const target = path.join(apps, 'Walnut.app')
  const staged = path.join(apps, '.Walnut-1.1.0.app')
  for (const [app, version] of [[target, '1.0.0'], [staged, '1.1.0']] as const) {
    fs.mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true })
    for (const f of ['version', 'MacOS/Walnut', 'last']) fs.writeFileSync(path.join(app, 'Contents', f), version)
  }
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  for (const tool of TOOLS) {
    fs.writeFileSync(path.join(bin, tool), `#!/bin/bash
dir=${dir}; echo ${tool} >> $dir/calls; n=$(/usr/bin/wc -l < $dir/calls)
real() { ${tool === 'sleep' ? '/bin/sleep 0.02' : `${REAL[tool]} "$@"`}; }
shell() { while [ ! -s $dir/shell ]; do /bin/sleep 0.01; done; cat $dir/shell; }
${tool === 'mv' || tool === 'perl' ? `[ "$FAULT" = renames-fail ] && [ $n -ge $AT ] && exit 1` : ''}
[ $n -eq $AT ] || { real "$@"; exit; }
work=$(/usr/bin/pgrep -P $(shell) | head -1)
echo $work > $dir/work
case $FAULT in
  fail) exit 1 ;;
  kill) kill -9 $work; exit 1 ;;
  kill-after) real "$@"; kill -9 $work ;;
  kill-shell) kill -9 $(shell); real "$@" ;;
  kill-both) kill -9 $(shell) $work; exit 1 ;;
  stop) kill -TERM $(shell); real "$@" ;;
  *) real "$@" ;;
esac
`, { mode: 0o755 })
  }
  const opener = path.join(dir, 'open')
  fs.writeFileSync(opener, `#!/bin/bash
dir=${dir}; for app; do :; done; exe="$app/Contents/MacOS/Walnut"
[ -d "$app" ] || exit 1
v=$(cat "$app/Contents/version"); echo $v >> $dir/opened; mkdir $dir/opened-$v; mkfifo $dir/fifo 2>/dev/null
[ $v = 1.0.0 ] || { ${NEW_APP[newApp]}; } > /dev/null 2>&1
`, { mode: 0o755 })
  const app = spawn('/bin/sleep', ['0.05'], { stdio: 'ignore' })
  const log = path.join(dir, 'log')
  const child = spawn(sh[0], [...sh.slice(1), SCRIPT, String(app.pid), target, staged, log], {
    stdio: 'ignore',
    env: {
      ...process.env, PATH: guardedPath([bin], '/usr/bin:/bin'), FAULT: fault, AT: String(at), OPEN_WALNUT_HOME: path.join(dir, 'no-home'),
      WALNUT_APPLY_UPDATE_OPEN: opener, WALNUT_APPLY_UPDATE_STARTING: path.join(dir, 'starting'), WALNUT_APPLY_UPDATE_VERSION: '1.1.0',
      WALNUT_APPLY_UPDATE_MISSING_LOOKS: '3', WALNUT_APPLY_UPDATE_START_LOOKS: '8', WALNUT_APPLY_UPDATE_APP_TICKS: '20', ...env,
    },
  })
  const ended = new Promise<number | null>((r) => child.once('exit', (code) => r(code)))
  fs.writeFileSync(path.join(dir, 'shell.tmp'), String(child.pid))
  fs.renameSync(path.join(dir, 'shell.tmp'), path.join(dir, 'shell'))
  const status = await ended
  const read = (f: string): string[] => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').filter(Boolean) } catch { return [] } }
  // A child whose shell was killed goes on by itself, and is done when it ends. (No pid: that call was never reached.)
  const work = Number(read('work')[0] ?? 0)
  if (fault === 'kill-shell' || fault === 'kill-both') while (work > 1 && running(work)) await wait(50)
  const whole = (name: string): string => {
    const parts = ['version', 'MacOS/Walnut', 'last'].map((f) => { try { return fs.readFileSync(path.join(apps, name, 'Contents', f), 'utf8') } catch { return 'missing' } })
    return new Set(parts).size === 1 && fs.readdirSync(path.join(apps, name)).join() === 'Contents' ? parts[0] : `broken: ${parts.join()}`
  }
  const names = fs.readdirSync(apps)
  const runs = read('pids').filter((p) => running(Number(p)))
  for (const p of runs) process.kill(Number(p), 'SIGKILL')
  return {
    status, calls: read('calls').length, tool: read('calls')[at - 1] ?? '', target: names.includes('Walnut.app') ? whole('Walnut.app') : 'none',
    beside: names.filter((n) => n !== 'Walnut.app'), kept: names.filter((n) => n.includes('.previous-')).map(whole),
    opened: read('opened'), failed: read('starting.failed')[0] ?? null, waits: fs.existsSync(path.join(dir, 'starting')), runs: runs.length, log: read('log').join('\n'),
    openedOnFullDisk: fs.readdirSync(dir).filter((n) => n.startsWith('opened-')).map((n) => n.slice(7)).sort(),
  }
}

afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

/** Runs of the script side by side, so that a step's wait costs the others nothing. */
async function each(steps: number[], run: (at: number) => Promise<void>): Promise<void> {
  const rest = [...steps]
  await Promise.all(Array.from({ length: 6 }, async () => { for (let at = rest.shift(); at !== undefined; at = rest.shift()) await run(at) }))
}

describe('with nothing in its way', () => {
  it('keeps a new app that starts, or that the person quits before its first window', async () => {
    for (const app of ['starts', 'quits'] as const) {
      const u = await update(app, 'none', 0)
      expect(u, app).toMatchObject({ status: 0, target: '1.1.0', beside: [], opened: ['1.1.0'], failed: null })
    }
  })

  it('takes out one that ends at once, or hangs with nothing on the screen', async () => {
    for (const app of ['ends', 'hangs'] as const) {
      const u = await update(app, 'none', 0)
      expect(u, app).toMatchObject({ status: 1, target: '1.0.0', beside: [], opened: ['1.1.0', '1.0.0'], failed: '1.1.0', waits: false, runs: 0 })
    }
  })
})

const FAULTS: Array<[NewApp, Fault]> = [
  ['starts', 'fail'], ['starts', 'kill'], ['starts', 'kill-after'], ['starts', 'kill-shell'], ['starts', 'kill-both'], ['starts', 'stop'], ['starts', 'renames-fail'],
  ['ends', 'fail'], ['ends', 'kill'], ['ends', 'kill-after'], ['ends', 'kill-shell'], ['ends', 'kill-both'], ['ends', 'stop'], ['ends', 'renames-fail'],
  ['hangs', 'kill'], ['hangs', 'stop'], ['hangs', 'fail'], ['quits', 'kill'], ['quits', 'stop'], ['quits', 'fail'],
]
describe('a new app that', () => {
  it.each(FAULTS)('%s, and %s at each step: one whole app that starts is in place', async (newApp, fault) => {
    const { calls } = await update(newApp, 'none', 0)
    const every = Array.from({ length: calls }, (_, i) => i + 1)
    const stride = ALL ? 1 : Math.ceil(calls / 14)
    await each(every.filter((n) => n % stride === (FAULTS.findIndex(([a, f]) => a === newApp && f === fault) % stride)), async (at) => {
      const u = await update(newApp, fault, at)
      const what = `${fault} at call ${at} (${u.tool}) of ${calls}\n${JSON.stringify(u, null, 1)}`
      const good = newApp === 'starts' || newApp === 'quits'
      expect(['1.0.0', '1.1.0'], what).toContain(u.target)
      if (fault === 'kill-both') return
      if (fault === 'renames-fail') {
        // The old app cannot come back: it stays whole beside the new one, and is the one opened.
        if (!good && u.target === '1.1.0') expect([u.kept, u.opened.at(-1), u.status, u.failed], what).toEqual([['1.0.0'], '1.0.0', 1, '1.1.0'])
        return
      }
      if (!good) expect(u.target, what).toBe('1.0.0')
      // Nothing of an app that was taken out runs on, and the person is left with an open app.
      if (u.target === '1.0.0') expect(u.runs, what).toBe(0)
      // Its shell killed before it began: nothing was done, and nobody is left to open the app.
      if (fault !== 'stop' && !(fault === 'kill-shell' && u.log === '')) expect(u.opened.at(-1) ?? 'none', what).toBe(u.target)
      if (fault !== 'fail') expect(u.beside.filter((n) => n !== '.Walnut-1.1.0.app'), what).toEqual([])
    })
  }, ALL ? 600_000 : 60_000)

  it('starts, on a Mac where two apps cannot change places in one step: two renames, and the same end', async () => {
    const { calls } = await update('ends', 'none', 0)
    for (const app of ['starts', 'ends'] as const) {
      await each(Array.from({ length: ALL ? calls + 6 : 12 }, (_, i) => i + 1), async (at) => {
        const u = await update(app, 'kill', at, { PERL5OPT: '-MNoSuchModule' })
        expect(u.target, `${app}, killed at ${at} (${u.tool})\n${JSON.stringify(u, null, 1)}`).toBe(app === 'starts' && u.target === '1.1.0' ? '1.1.0' : '1.0.0')
      })
    }
  }, ALL ? 600_000 : 60_000)
})

describe('a disk with no room', () => {
  it('for the file the new app answers with: nothing is changed, and the app that was there is opened again', async () => {
    const u = await update('starts', 'none', 0, { WALNUT_APPLY_UPDATE_STARTING: '/no-such-folder/starting' })
    expect(u).toMatchObject({ status: 1, target: '1.0.0', opened: ['1.0.0'], failed: null })
    expect(u.log).toContain('a full disk?')
  })

  it('for a single byte (every write fails, folders and renames still work): the same two ends', async () => {
    const full = ['/bin/bash', '-c', 'trap "" XFSZ; ulimit -f 0; exec "$@"', 'full', ...SH]
    expect(await update('quits', 'none', 0, {}, full)).toMatchObject({ status: 0, target: '1.1.0', beside: [], openedOnFullDisk: ['1.1.0'], log: '' })
    expect(await update('ends', 'none', 0, {}, full)).toMatchObject({ status: 1, target: '1.0.0', beside: [], openedOnFullDisk: ['1.0.0', '1.1.0'], log: '' })
  })
})
