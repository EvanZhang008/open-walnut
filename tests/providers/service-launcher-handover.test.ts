/**
 * The service launcher's handover (request mode=handover, src/providers/service-launcher-script.ts;
 * the server's side is src/web/handover/), EXECUTED by dash and by bash in POSIX mode against a stub
 * pair that speaks the marks: the old one's ready mark says handover=1, the new one starts beside it
 * with WALNUT_HANDOVER_FROM, asks it to let go (a file the stub old one watches), and the old one
 * writes its leaving mark and exits on its own.
 *
 *   commit: the new one is ready, the old one ended without a TERM, the new one is current;
 *   keep-old: the new one ends before the old one let go: the old one serves on, as current;
 *   put-back: the new one ends after the old one let go: the good version starts again;
 *   no handover=1: the switch stops the old one first, as before;
 *   an old one that let go and lingers is KILLed;
 *   a new one that ends right after go, the old one still stopping: no hand-back, the good version again;
 *   a second switch while the handover's old one still ends waits for it, never starts beside it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { HANDOVER_FAILED_EXIT, renderLauncherScript } from '../../src/providers/service-launcher-script.js'
import { guardedPath } from '../setup/exec-guard.js'
import { loadScaled } from '../helpers/load-timeout-scale.js'

const SHELLS = [['dash', '/bin/dash'], ['bash --posix', '/bin/bash']].filter(([, bin]) => fs.existsSync(bin!))
const stretch = (seconds: number) => Math.ceil(loadScaled(seconds * 1000) / 1000)
const CLOCKS = { stall: stretch(4), trial: stretch(6), probation: stretch(30), tick: 0.2, stopWait: 3 }

let dir: string
let state: string
let home: string
let L: string
const children: ChildProcess[] = []
const read = (file: string): string => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
function kv(file: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of read(file).split('\n')) { const at = line.indexOf('='); if (at > 0) out[line.slice(0, at)] = line.slice(at + 1) }
  return out
}

/**
 * A stub server. As an old one (no WALNUT_HANDOVER_FROM): ready with handover=1 unless its mode says
 * `plain`; once `$d/go.<pid>` appears it writes its leaving mark and exits 0 (`linger`: it stays, TERM
 * ignored). As a new one, by its mode: `good` asks the old one to let go, waits for it to end, then is
 * ready; `early` exits 1 before asking; `refused` exits HANDOVER_FAILED_EXIT before asking (its takeover
 * failed); `late` asks, waits for the old one to end, then exits 1;
 * `goexit` asks and exits 1 once the old one wrote its leaving mark (it is still stopping).
 */
function stub(name: string, mode = 'good'): string {
  const exe = path.join(dir, name)
  fs.writeFileSync(path.join(dir, `${name}.mode`), `${mode}\n`)
  fs.writeFileSync(exe, [
    '#!/bin/sh',
    `d='${dir}'; n='${name}'`,
    'echo "$n $$ ${WALNUT_HANDOVER_FROM:-}" >> "$d/runs"',
    'm=$(cat "$d/$n.mode")',
    'if [ "$m" = linger ]; then trap "" TERM; else trap \'echo "$n $$ term" >> "$d/events"; exit 0\' TERM; fi',
    'beat() { echo "$(date +%s) 0 $$" > "$WALNUT_LAUNCHER_DIR/hb.$$" && mv -f "$WALNUT_LAUNCHER_DIR/hb.$$" "$WALNUT_LAUNCHER_DIR/heartbeat"; }',
    'from=${WALNUT_HANDOVER_FROM:-}',
    'if [ -n "$from" ]; then',
    '  [ "$m" = early ] && { /bin/sleep 0.3; exit 1; }',
    `  [ "$m" = refused ] && { /bin/sleep 0.3; exit ${HANDOVER_FAILED_EXIT}; }`,
    '  : > "$d/go.$from"',
    '  [ "$m" = goexit ] && { while [ ! -f "$d/left.$from" ]; do /bin/sleep 0.05; done; exit 1; }',
    '  while kill -0 "$from" 2>/dev/null && [ -d "$d" ]; do case $(ps -o stat= -p "$from" 2>/dev/null) in *Z*) break;; esac; beat; /bin/sleep 0.1; done',
    '  [ "$m" = late ] && exit 1',
    'fi',
    'h=; [ "$m" = plain ] || h="handover=1"',
    'printf "pid=%s\\n%s\\n" $$ "$h" > "$WALNUT_LAUNCHER_DIR/ready"',
    'while [ -d "$d" ]; do',
    '  beat',
    '  if [ -f "$d/go.$$" ] && [ ! -f "$d/left.$$" ]; then',
    '    printf "pid=%s\\nreason=handover\\n" $$ > "$WALNUT_LAUNCHER_DIR/leaving"; : > "$d/left.$$"',
    '    [ "$m" = linger ] || { echo "$n $$ let-go" >> "$d/events"; /bin/sleep 1; exit 0; }',
    '  fi',
    '  /bin/sleep 0.2',
    'done',
    '',
  ].join('\n'), { mode: 0o700 })
  return exe
}

function writeLauncher(seed: string): string {
  const file = path.join(state, 'walnut-launcher.sh')
  const text = renderLauncherScript({
    platform: 'linux', home, executable: seed, args: ['--service'], runtimeDir: path.join(dir, 'runtime'), stateDir: state, path: '/usr/bin:/bin',
  }, { backend: 'systemd', self: file, clocks: CLOCKS })
  fs.writeFileSync(file, text, { mode: 0o700 })
  return file
}

let shell = '/bin/dash'
let shellArgs: string[] = []
function launch(script: string): void {
  children.push(spawn(shell, [...shellArgs, script], { stdio: 'ignore', detached: true, env: { HOME: home, PATH: guardedPath([], '/usr/bin:/bin') } }))
}
const runs = (name?: string) => read(path.join(dir, 'runs')).trim().split('\n').filter(Boolean).map((l) => l.split(' '))
  .map(([n, pid, from]) => ({ name: n!, pid: Number(pid), from: from ?? '' })).filter((r) => name === undefined || r.name === name)
const alive = (pid: number): boolean => {
  if (!(pid > 1)) return false
  const st = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim()
  return st !== '' && !st.startsWith('Z')
}
const live = (name?: string) => runs(name).filter((r) => alive(r.pid))
const events = () => read(path.join(dir, 'events'))
const result = () => kv(path.join(L, 'result'))
const launcherState = () => kv(path.join(L, 'state'))
const log = () => read(path.join(L, 'launcher.log'))

let waitingFor: string | null = null
async function until(test: () => boolean, what: string): Promise<void> {
  waitingFor = what
  while (!test()) await new Promise((r) => setTimeout(r, 50))
  waitingFor = null
}

function request(exe: string, mode = 'handover'): string {
  const id = `r${Math.random().toString(16).slice(2, 10)}`
  const body = { id, op: 'switch', exe, prepared: '1', at: String(Math.floor(Date.now() / 1000)), build: path.basename(exe), mode }
  fs.writeFileSync(path.join(L, 'request.tmp'), Object.entries(body).map(([k, v]) => `${k}=${v}\n`).join(''))
  fs.renameSync(path.join(L, 'request.tmp'), path.join(L, 'request'))
  return id
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-launcher-ho-'))
  state = path.join(dir, 'state')
  home = path.join(dir, 'home')
  L = path.join(state, 'launcher')
  for (const d of [state, home]) fs.mkdirSync(d, { mode: 0o700 })
})

afterEach(() => {
  if (waitingFor !== null) console.error(`still waiting for ${waitingFor}; log:\n${log()}\nruns: ${read(path.join(dir, 'runs'))}`)
  waitingFor = null
  fs.writeFileSync(path.join(state, 'daemon-boot.stop'), 'stop\n')
  for (const child of children.splice(0)) {
    if (child.pid && child.pid > 1) { try { process.kill(-child.pid, 'SIGKILL') } catch { /* gone */ } }
  }
  for (const r of runs()) {
    let command = ''
    try { command = execFileSync('ps', ['-o', 'command=', '-p', String(r.pid)], { encoding: 'utf8' }).trim() } catch { continue }
    if (command.includes(dir)) { try { process.kill(r.pid, 'SIGKILL') } catch { /* gone */ } }
  }
  fs.rmSync(dir, { recursive: true, force: true })
})

describe.each(SHELLS)('the service launcher\'s handover under %s', (_label, bin) => {
  beforeEach(() => {
    shell = bin!
    shellArgs = bin!.endsWith('bash') ? ['--posix'] : []
  })

  it('commit: the new version starts beside the old one, which lets go and ends without a TERM', async () => {
    const v1 = stub('v1'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready with handover=1')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    const v2run = runs('v2')[0]!
    expect(v2run.from).toBe(String(old.pid))
    await until(() => !alive(old.pid), 'the old one ended')
    expect(events()).toContain(`v1 ${old.pid} let-go`)
    expect(events()).not.toContain('term')
    expect(launcherState()).toMatchObject({ current: v2, good: v1, phase: 'probation' })
    await until(() => !fs.existsSync(path.join(L, 'handover.prev')), 'the old one reaped')
    expect(log()).toMatch(/switching from .* by a handover/)
    expect(log()).toMatch(/the previous version \(pid \d+\) ended after the handover/)
    expect(runs('v1').length).toBe(1)
  }, 60_000)

  it('keep-old: a new version that ends before the old one let go leaves the old one serving, as current', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'early')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id, 'an answer')
    expect(result()).toMatchObject({ outcome: 'failed' })
    expect(result().reason).toMatch(/before the old one let go; the old version kept serving/)
    expect(alive(old.pid)).toBe(true)
    expect(launcherState()).toMatchObject({ current: v1, good: v1, phase: 'committed' })
    expect(read(path.join(L, 'service.pid')).split('\n')[0]).toBe(String(old.pid))
    // Refused for a day, as any version that dies in its trial (the next deploy does not hand over to it again),
    // and no second v1 was started.
    expect(result().reason).toMatch(/refused for a day/)
    expect(read(path.join(L, 'bad'))).toContain(v2)
    await new Promise((r) => setTimeout(r, 1_500))
    expect(runs('v1').length).toBe(1)
    expect(alive(old.pid)).toBe(true)
    // Its ready mark is back: the next deploy can hand over again.
    expect(kv(path.join(L, 'ready'))).toMatchObject({ pid: String(old.pid), handover: '1' })
  }, 60_000)

  it('keep-old, the takeover itself failed (HANDOVER_FAILED_EXIT): the version is not refused, and the next switch to it runs', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'refused')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id, 'an answer')
    expect(result()).toMatchObject({ outcome: 'failed' })
    expect(result().reason).toMatch(new RegExp(`exited with ${HANDOVER_FAILED_EXIT} before the old one let go; the old version kept serving$`))
    expect(read(path.join(L, 'bad'))).toBe('')
    expect(alive(old.pid)).toBe(true)
    // Asked again: a switch, not a refusal (it is not in bad).
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready again')
    const again = request(v2)
    await until(() => result().id === again, 'the second answer')
    expect(result().outcome).not.toBe('refused')
    expect(alive(old.pid)).toBe(true)
  }, 60_000)

  it('put-back: a new version that ends after the old one let go: the good version starts again', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'late')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id, 'an answer')
    expect(result()).toMatchObject({ outcome: 'rolledback' })
    expect(alive(old.pid)).toBe(false)
    await until(() => { const l = live('v1'); return l.length === 1 && l[0]!.pid !== old.pid }, 'v1 started again')
    expect(launcherState()).toMatchObject({ current: v1, phase: 'committed' })
  }, 60_000)

  it('an old version whose ready mark says no handover: the switch stops it first, as before', async () => {
    const v1 = stub('v1', 'plain'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).pid !== undefined, 'v1 ready')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
    expect(events()).toContain(`v1 ${old.pid} term`)
    expect(runs('v2')[0]!.from).toBe('')
    expect(log()).not.toMatch(/by a handover/)
  }, 60_000)

  it('an old version that let go and lingers is KILLed K_STOP s later', async () => {
    const v1 = stub('v1', 'linger'); const v2 = stub('v2')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    fs.writeFileSync(path.join(dir, 'v2.mode'), 'good\n')
    // v2 waits for v1 to end: v1 lingers, so v2 is ready only once the launcher KILLed it.
    const id = request(v2)
    await until(() => !alive(old.pid), 'the lingering old one KILLed')
    expect(log()).toMatch(/still runs 3 s after it let go: KILL/)
    await until(() => result().id === id && result().outcome === 'committed', 'commit')
  }, 60_000)

  it('a new version that ends right after go, the old one still stopping: no hand-back; the good version starts again once it ended', async () => {
    const v1 = stub('v1'); const v2 = stub('v2', 'goexit')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    const id = request(v2)
    await until(() => result().id === id, 'an answer')
    expect(result().outcome).toBe('rolledback')
    expect(result().reason ?? '').not.toMatch(/kept serving/)
    expect(log()).not.toMatch(/serves on/)
    await until(() => live('v1').some((r) => r.pid !== old.pid), 'v1 started again')
    // Never beside the old one: it had ended before the good version started again.
    expect(alive(old.pid)).toBe(false)
    expect(launcherState()).toMatchObject({ current: v1, phase: 'committed' })
  }, 60_000)

  it('a second switch while the handover\'s old version still ends waits for it, and is never started beside it', async () => {
    const v1 = stub('v1', 'linger'); const v2 = stub('v2'); const v3 = stub('v3')
    launch(writeLauncher(v1))
    await until(() => kv(path.join(L, 'ready')).handover === '1', 'v1 ready')
    const old = live('v1')[0]!
    request(v2)
    await until(() => runs('v2').length === 1 && fs.existsSync(path.join(dir, `left.${old.pid}`)), 'the handover under way, the old one let go')
    const id3 = request(v3, 'plain')
    await until(() => runs('v3').length === 1, 'v3 started')
    expect(alive(old.pid)).toBe(false)
    await until(() => result().id === id3 && result().outcome === 'committed', 'v3 committed')
  }, 90_000)
})
