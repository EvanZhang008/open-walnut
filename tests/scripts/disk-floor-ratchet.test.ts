/**
 * Ratchet: every recording or heavy test a committed script starts runs under the disk floor
 * (scripts/lib/disk-floor.sh).
 *
 * On 2026-12-18 one `xctrace record --all-processes` of a simulator wrote 19.6 GiB in about 15
 * minutes and took a dev Mac from 45 GiB free to 3.4 GiB, under the 5 GiB at which the Walnut
 * server stops writing. It had been checked for room once, before it started, and nothing watched
 * the disk while it recorded. The floor refuses a run without room and stops a running one, saying
 * why, once the disk falls under the floor.
 *
 * The heavy writers: an Instruments trace (`xctrace record`), a simulator video (`simctl io ...
 * recordVideo`), a Maestro flow (`maestro ... test|record|run`), a screen video (`screencapture
 * -v`), a capture with ffmpeg (`-f avfoundation`), a log archive (`log collect`), and every
 * xcodebuild build, test or platform download (through ios-native/tests/xcodebuild-bounded.sh,
 * which runs them under the floor; tests/scripts/xcodebuild-bounded-ratchet.test.ts holds every
 * script to that wrapper). The tool may be named by a variable the script sets to it
 * (MAESTRO=~/.maestro/bin/maestro, then "$MAESTRO" test).
 * A shell script's command that starts one runs it through disk-floor.sh: the floor comes first in
 * the same command (the part of the logical line between ;, &&, || and |). A Python, JavaScript or
 * TypeScript script under scripts/, ios-native/ or desktop/ that spawns one (and any screencapture,
 * which a frame loop calls once a frame) names scripts/lib/disk-floor.sh or disk-floor.mjs. A new
 * script is covered without being listed.
 * Not judged: Playwright's own videos. On the maintainer's Mac Playwright runs only through its run
 * queue, which holds the same floors (13 GiB to start, 11 GiB to go on); on a dev host or a CI
 * runner the disk is not a shared one.
 */
import { describe, expect, it, vi } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { ownGroups } from '../helpers/own-process-group'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT, logicalLines, shellFiles, tracked } from './script-lines'

const FLOOR = 'scripts/lib/disk-floor.sh'
const XCB = 'ios-native/tests/xcodebuild-bounded.sh'
const TOOLS = ['xctrace', 'simctl', 'maestro', 'screencapture', 'ffmpeg', 'log'] as const
type Tool = (typeof TOOLS)[number]
const HEAVY: Record<Tool, { what: string; heavy: RegExp }> = {
  xctrace: { what: 'an Instruments trace', heavy: /(^|\s)record(\s|$)/ },
  simctl: { what: 'a simulator video', heavy: /(^|\s)recordVideo(\s|$)/ },
  maestro: { what: 'a Maestro flow', heavy: /(^|\s)(test|record|run)(\s|$)/ },
  screencapture: { what: 'a screen video', heavy: /(^|\s)-[A-Za-z]*[vV]/ },
  ffmpeg: { what: 'an ffmpeg capture', heavy: /avfoundation/ },
  log: { what: 'a log archive', heavy: /^\s*collect(\s|$)/ },
}
// A command word: at the start, after a separator, a space, a quote, = or a path's /.
const word = (w: string) => new RegExp(`(^|[\\s;&|({=/"'\`])${w}(?![\\w.-])`, 'g')
// Where one command ends: ;, &&, ||, a pipe, or a & that sends it to the background (not >&).
const SEPARATOR = /;|&&|\|\||\||(?<![<>&])&(?![>&])/

/** The variables a script sets to the floor's path (FLOOR=.../disk-floor.sh), which run it as well. */
export function floorVars(text: string): string[] {
  return [...text.matchAll(/(^|[\s;(])([A-Za-z_][A-Za-z0-9_]*)=[^\n]*disk-floor\.sh/g)].map((m) => m[2])
}

/** The variables a script sets to one of the tools (MAESTRO=~/.maestro/bin/maestro, SIMCTL="xcrun simctl"). */
export function toolVars(text: string): Array<{ name: string; tool: Tool }> {
  const out: Array<{ name: string; tool: Tool }> = []
  for (const m of text.matchAll(/(^|[\s;(])([A-Za-z_][A-Za-z0-9_]*)=([^\n]*)/g)) {
    const value = m[3].replace(/\s+#.*$/, '').trim()
    for (const t of TOOLS) {
      if (t === 'log') continue   // too common a word to read a value by
      if (new RegExp(`(^|[\\s/"'(])${t}["')}]*$`).test(value) || new RegExp(`(^|[\\s/"'(])${t}(\\s|$)`).test(value.replace(/^["']|["']$/g, ''))) {
        out.push({ name: m[2], tool: t })
        break
      }
    }
  }
  return out
}

/** What a logical line of a shell script starts without the floor, or null. */
export function unfloored(code: string, floors: string[] = [], tools: Array<{ name: string; tool: Tool }> = []): string | null {
  const isFloor = (s: string) => s.includes('disk-floor.sh') || floors.some((v) => new RegExp(`\\$\\{?${v}\\b`).test(s))
  const hits: Array<{ at: number; end: number; tool: Tool }> = []
  for (const t of TOOLS) for (const m of code.matchAll(word(t))) hits.push({ at: m.index, end: m.index + m[0].length, tool: t })
  for (const v of tools) {
    for (const m of code.matchAll(new RegExp(`\\$\\{?${v.name}\\b\\}?`, 'g'))) hits.push({ at: m.index, end: m.index + m[0].length, tool: v.tool })
  }
  for (const h of hits) {
    const segment = code.slice(h.end).split(SEPARATOR)[0].replace(/^["'}]+/, '')
    if (!HEAVY[h.tool].heavy.test(segment)) continue
    // The floor runs it: disk-floor.sh comes first in the same command.
    const command = code.slice(0, h.at).split(SEPARATOR).pop() ?? ''
    if (isFloor(command)) continue
    return HEAVY[h.tool].what
  }
  return null
}

// In another script kind: a string literal whose command is one of them.
const SPAWNS: Array<{ what: string; test: (l: string) => boolean }> = [
  { what: 'an Instruments trace', test: (l) => /(["'`])(\S*\/)?(xcrun\s+)?xctrace\b/.test(l) && /\brecord\b/.test(l) },
  { what: 'a simulator video', test: (l) => /simctl/.test(l) && /recordVideo/.test(l) },
  { what: 'a Maestro flow', test: (l) => /(["'`])(\S*\/)?maestro(\s|["'`])/.test(l) && /(["'`\s])(test|record|run)(["'`\s])/.test(l) },
  // Not with -i: the person drags out each picture, so no loop takes them.
  { what: 'a screen capture (a frame loop takes one a frame)', test: (l) => /(["'`])(\S*\/)?screencapture(\s|["'`])/.test(l) && !/["'`\s]-i(["'`\s])/.test(l) },
  { what: 'an ffmpeg capture', test: (l) => /avfoundation/.test(l) },
  { what: 'a log archive', test: (l) => /(["'`])(\S*\/)?log(\s+|["'`]\s*,\s*["'`])collect\b/.test(l) },
]
/** What a line of a Python, JavaScript or TypeScript script spawns that the floor must watch, or null. */
export function spawnsHeavy(line: string): string | null {
  if (/^\s*(#|\/\/|\*|\/\*)/.test(line)) return null
  return SPAWNS.find((s) => s.test(line))?.what ?? null
}
const scripts = tracked.filter((f) => /^(scripts|ios-native|desktop)\//.test(f) && /\.(py|js|mjs|cjs|ts|mts)$/.test(f))

const first = (s: string) => {
  const text = s
  return logicalLines(text).map((l) => unfloored(l.code, floorVars(text), toolVars(text))).find(Boolean) ?? null
}

describe('every recording and heavy test runs under the disk floor', () => {
  it('the matcher catches each way of starting one, and leaves the floored, the light and the prose alone', () => {
    for (const s of [
      'xcrun xctrace record --template "Time Profiler" --device "$UDID" --all-processes --time-limit 900s --output "$OUT/tp.trace"',
      '/usr/bin/xcrun simctl io "$UDID" recordVideo --codec=h264 --force "$OUT/run.mp4" >/dev/null 2>&1 &',
      'maestro --udid "$UDID" test "$WORK/flows/$name.yaml" > "$WORK/$name.maestro" 2>&1',
      '"$HOME/.maestro/bin/maestro" record flow.yaml',
      'maestro --udid "$UDID" -q run - <<EOF >/dev/null 2>&1 || true',
      'screencapture -v -V 60 "$OUT/screen.mov"',
      'ffmpeg -f avfoundation -i "1:none" "$OUT/screen.mp4"',
      'log collect --last 1h --output "$OUT/sys.logarchive"',
      'bash -c "xctrace record --template Leaks --attach $PID"',
      'xctrace record \\\n  --template "Time Profiler" --all-processes',
      // Through a variable set to the tool.
      'MAESTRO="${MAESTRO_CLI:-$HOME/.maestro/bin/maestro}"\nif "$MAESTRO" --udid "$UDID" test "$2" > "$WORK/m.log" 2>&1; then :; fi',
      'XCTRACE=xctrace\n$XCTRACE record --output x.trace',
      'SIMCTL="xcrun simctl"\n$SIMCTL io booted recordVideo out.mp4',
      'MAESTRO=${MAESTRO:-$(command -v maestro || echo ~/.maestro/bin/maestro)}\n(cd "$OUT" && perl -e \'alarm shift; exec @ARGV\' 600 "$MAESTRO" --udid "$U" test flow.yaml)',
      // The floor elsewhere on the line does not run it.
      'xctrace record --output x.trace; echo disk-floor.sh',
      'bash disk-floor.sh --check && xctrace record --output x.trace',
      'bash scripts/lib/disk-floor.sh -- true; maestro test f.yaml',
    ]) expect(first(s), s).toBeTruthy()
    for (const s of [
      'bash "$REPO/scripts/lib/disk-floor.sh" --label "the L2 Maestro flow" -- maestro --udid "$UDID" test "$WORK/l2-open.yaml"',
      'FLOOR=$(cd "$(dirname "$0")/../../.." && pwd)/scripts/lib/disk-floor.sh\nbash "$FLOOR" --label x -- xcrun simctl io "$UDID" recordVideo --force "$OUT/run.mp4" >/dev/null 2>&1 &',
      'MAESTRO="$HOME/.maestro/bin/maestro"\nFLOOR="$R/scripts/lib/disk-floor.sh"\nif bash "$FLOOR" --label "a flow" -- "$MAESTRO" --udid "$UDID" test "$2" > "$W/m.log" 2>&1; then :; fi',
      'xcrun simctl io "$UDID" screenshot "$WORK/shots/$name.png"',
      'maestro --udid "$UDID" hierarchy',
      'xctrace list devices',
      'say "xctrace record took the disk"',
      '# maestro test flow.yaml',
      'xcrun simctl spawn "$UDID" log stream --style compact --predicate "process == \\"Walnut\\""',
      'pkill -INT -f "simctl io $UDID recordVideo"',
    ]) expect(first(s), s).toBeNull()
    expect(first('bash "$OTHER" -- xctrace record -o x.trace')).toBeTruthy()
    for (const s of [
      "spawn('/usr/bin/xcrun', ['xctrace', 'record', '--template', 'Time Profiler'])",
      'subprocess.run(["xcrun", "simctl", "io", udid, "recordVideo", out])',
      "execFile('maestro', ['--udid', udid, 'test', flow])",
      "spawn('ffmpeg', ['-f', 'avfoundation', '-i', ':0', wav])",
      'subprocess.run(["log", "collect", "--output", out])',
      "spawnSync('/usr/sbin/screencapture', ['-x', '-o', '-l', id, png])",
    ]) expect(spawnsHeavy(s), s).toBeTruthy()
    for (const s of [
      "const DEFAULT_CLI = path.join(os.homedir(), '.claude', 'skills', 'maestro-as-cli', 'scripts', 'maestro');",
      "spawn('/usr/bin/xcrun', ['simctl', 'io', udid, 'screenshot', png])",
      "main: 'screencapturekit-audio-capture',",
      "execFile('/usr/sbin/screencapture', ['-i', '-x', file], done)",
      '// spawn("xctrace", ["record"]) would fill the disk',
    ]) expect(spawnsHeavy(s), s).toBeNull()
  })

  it('found the files it judges', () => {
    for (const f of ['ios-native/tests/fleet/remote-run.sh', 'scripts/ios-perf-check.sh', 'scripts/ios-perf/freeze-probe.sh', 'ios-native/tests/tasks/board-e2e.sh', 'ios-native/tests/monkey/monkey.sh', XCB, FLOOR]) {
      expect(shellFiles).toContain(f)
    }
    expect(scripts).toContain('scripts/robot-user/maestro-driver.mjs')
    expect(scripts).toContain('scripts/lib/app-window-video.mjs')
  })

  it('no committed script starts one without the floor', () => {
    const found: string[] = []
    for (const f of shellFiles) {
      if (f === FLOOR) continue
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      const floors = floorVars(text)
      const tools = toolVars(text)
      for (const l of logicalLines(text)) {
        const what = unfloored(l.code, floors, tools)
        if (what) found.push(`${f}:${l.line} starts ${what} without the disk floor: run it as bash ${FLOOR} [--need-gb N] --label <what> -- <the command>`)
      }
    }
    for (const f of scripts) {
      if (f === 'scripts/lib/disk-floor.mjs') continue
      const text = fs.readFileSync(path.join(ROOT, f), 'utf8')
      if (text.includes('disk-floor.sh') || text.includes('disk-floor.mjs')) continue
      text.split('\n').forEach((line, i) => {
        const what = spawnsHeavy(line)
        if (what) found.push(`${f}:${i + 1} spawns ${what} without the disk floor: spawn bash ${FLOOR} --label <what> -- <the command>, or watch it with scripts/lib/disk-floor.mjs`)
      })
    }
    expect(found).toEqual([])
  })

  it('xcodebuild-bounded.sh runs every build, test and platform download under the floor, and a clean alone without it', () => {
    const text = fs.readFileSync(path.join(ROOT, XCB), 'utf8')
    const execs = text.split('\n').filter((l) => /^\s*(\[.*\]\s*&&\s*)?exec\s/.test(l) && /"\$real"/.test(l))
    expect(execs.length).toBeGreaterThan(0)
    // Every exec of the real xcodebuild but a query's goes through the floor.
    for (const l of execs) if (!/exec "\$real" "\$@"/.test(l) && !l.includes('disk-floor.sh')) expect(l, l).toContain('${floored[@]')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xcb-floor-'))
    try {
      const fake = path.join(dir, 'xcodebuild')
      fs.writeFileSync(fake, '#!/bin/bash\nprintf ran:; printf "%s|" "$@"\n', { mode: 0o755 })
      const free = path.join(dir, 'free')
      fs.writeFileSync(free, String(14 * 1024))   // 14 GiB: under 13 + 2 for a build
      const run = (args: string[]) => spawnSync('bash', [path.join(ROOT, XCB), ...args], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_ACTIONS: '', XCB_BOUNDED_FULL: '', XCB_BOUNDED_REAL: fake, DISK_FLOOR_FREE_MIB_FILE: free, DISK_FLOOR_START_GB: '', DISK_FLOOR_STOP_GB: '' },
      })
      const t = run(['test', '-scheme', 'W'])
      expect(t.status).toBe(75)
      expect(t.stdout).toBe('')
      expect(t.stderr).toMatch(/xcodebuild test did not start: this disk has 14\.0 GiB free, under the 15 GiB it needs/)
      expect(run(['clean', 'build', '-scheme', 'W']).status).toBe(75)
      expect(run(['-downloadPlatform', 'iOS']).stderr).toMatch(/xcodebuild -downloadPlatform did not start: .* under the 23 GiB it needs/)
      // A clean alone frees room, and a query writes nothing: both run.
      expect(run(['clean', '-scheme', 'W']).stdout).toBe('ran:clean|-scheme|W|-jobs|4|')
      expect(run(['-version']).stdout).toBe('ran:-version|')
      fs.writeFileSync(free, String(40 * 1024))
      expect(run(['build-for-testing', '-scheme', 'W']).stdout).toBe('ran:build-for-testing|-scheme|W|-jobs|4|')
      expect(run(['-downloadPlatform', 'iOS']).stdout).toBe('ran:-downloadPlatform|iOS|')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('disk-floor.sh', () => {
  const floor = path.join(ROOT, FLOOR)
  // Waits on the state itself (a file the command writes, a pid gone), never on a clock.
  async function until(f: () => boolean, ms = 5000) {
    try {
      await vi.waitFor(() => { if (!f()) throw new Error('not yet') }, { timeout: ms, interval: 50 })
      return true
    } catch {
      return false
    }
  }
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'disk-floor-'))
    const free = path.join(dir, 'free')
    const env = { ...process.env, GITHUB_ACTIONS: '', DISK_FLOOR_FREE_MIB_FILE: free, DISK_FLOOR_POLL_S: '0.1', DISK_FLOOR_GRACE_S: '2', DISK_FLOOR_START_GB: '', DISK_FLOOR_STOP_GB: '', DISK_FLOOR_REASON_FILE: path.join(dir, 'why') }
    const at = (f: string) => path.join(dir, f)
    const read = (f: string) => { try { return fs.readFileSync(at(f), 'utf8') } catch { return '' } }
    return { dir, at, read, env, setFree: (gib: number) => fs.writeFileSync(free, String(Math.round(gib * 1024))) }
  }
  // A recorder that saves on SIGINT and counts each one, with a child of its own that has no
  // handler: only a signal to the whole group ends that child.
  function recorder(dir: string): string {
    const p = path.join(dir, 'rec.pl')
    fs.writeFileSync(p, `#!/usr/bin/perl
my $kid = fork(); if (!$kid) { sleep 1 while 1; exit 0 }
open(my $k, ">", "${dir}/kid"); print $k "$kid\\n"; close $k;
my $n = 0;
$SIG{INT} = sub { $n++; open(my $f, ">>", "${dir}/ints"); print $f "INT $n\\n"; close $f };
open(my $s, ">", "${dir}/started"); close $s;
sleep 1 while !$n;
select(undef, undef, undef, 0.5);   # a second INT, if one comes, lands while it saves
open(my $f, ">", "${dir}/saved"); print $f "saved\\n"; close $f;
exit 130;
`, { mode: 0o755 })
    return p
  }
  const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

  it('starts with room, passes the exit status and stdin through, and refuses without room, saying why', () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(13.5)
      const ok = spawnSync('bash', [floor, '--label', 'the probe', '--', 'bash', '-c', 'cat; exit 3'], { encoding: 'utf8', env, input: 'piped in\n' })
      expect(ok.status).toBe(3)
      expect(ok.stdout).toBe('piped in\n')
      const no = spawnSync('bash', [floor, '--need-gb', '4', '--label', 'the probe', '--', 'touch', at('ran')], { encoding: 'utf8', env })
      expect(no.status).toBe(75)
      expect(fs.existsSync(at('ran'))).toBe(false)
      expect(no.stderr).toContain('disk-floor: the probe did not start: this disk has 13.5 GiB free, under the 17 GiB it needs to start (13 GiB floor and 4 GiB for this run)')
      expect(read('why')).toContain('the probe did not start')
      expect(spawnSync('bash', [floor, '--check', '--need-gb', '4'], { env }).status).toBe(75)
      expect(spawnSync('bash', [floor, '--check'], { env }).status).toBe(0)
      expect(spawnSync('bash', [floor, '--stop-check'], { env }).status).toBe(0)
      setFree(10.5)
      const st = spawnSync('bash', [floor, '--stop-check', '--label', 'the frames'], { encoding: 'utf8', env })
      expect(st.status).toBe(75)
      expect(st.stderr).toContain('the frames must stop: the disk fell to 10.5 GiB free while it ran, under the 11 GiB floor')
      // A CI runner nobody works on runs it as it is.
      expect(spawnSync('bash', [floor, '--need-gb', '99', '--', 'true'], { env: { ...env, GITHUB_ACTIONS: 'true' } }).status).toBe(0)
      expect(spawnSync('bash', [floor, '--'], { env }).status).toBe(64)
      expect(spawnSync('bash', [floor, '--need-gb'], { env, timeout: 5000 }).status).toBe(64)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('runs one argument as a program, never through a shell, and a missing one exits 127', () => {
    const { dir, at, env, setFree } = setup()
    try {
      setFree(30)
      fs.mkdirSync(at('sp ace'))
      fs.writeFileSync(at('sp ace/x.sh'), '#!/bin/bash\nexit 4\n', { mode: 0o755 })
      expect(spawnSync('bash', [floor, '--', at('sp ace/x.sh')], { env }).status).toBe(4)
      expect(spawnSync('bash', [floor, '--', at('no-such-tool')], { env }).status).toBe(127)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('without a disk reading it runs, and says so', () => {
    const { dir, at, env } = setup()
    try {
      const r = spawnSync('bash', [floor, '--label', 'the probe', '--', 'true'], { encoding: 'utf8', env: { ...env, DISK_FLOOR_FREE_MIB_FILE: at('missing') } })
      expect(r.status).toBe(0)
      expect(r.stderr).toContain('disk-floor: warning: cannot read the free space')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops a running command once the disk falls under the stop floor: one SIGINT to its whole group, so a recorder saves', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const p = spawn('bash', [floor, '--label', 'the trace', '--', recorder(dir)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      p.stderr.on('data', (d) => { stderr += d })
      // close, not exit: stderr is read to its end
      const done = new Promise<number | null>((r) => p.on('close', (c) => r(c)))
      expect(await until(() => fs.existsSync(at('started')) && read('kid') !== '')).toBe(true)
      expect(read('ints')).toBe('')   // 30 GiB: it records on
      setFree(10.5)
      expect(await done).toBe(75)
      expect(read('saved')).toBe('saved\n')
      expect(read('ints')).toBe('INT 1\n')   // once: a second SIGINT makes many tools abort
      expect(stderr).toContain('disk-floor: the trace was stopped: the disk fell to 10.5 GiB free while it ran, under the 11 GiB floor a run keeps')
      expect(read('why')).toContain('the trace was stopped')
      // Its child has no handler of its own: only the signal to the group, or the sweep of what
      // the group left, ended it.
      const kid = Number(read('kid'))
      expect(await until(() => !alive(kid))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  // 2026-12-18 08:17Z on the Mac: one xctrace recording held 33 to 50 GB while macOS reported memory
  // pressure warn, and swap grew 2.9 to 8.8 GB in seven minutes.
  it('stops a running command that holds DISK_FLOOR_MEM_GB while macOS reports pressure for DISK_FLOOR_MEM_HOLD_S; a pressure that is not its own stops nothing', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const level = at('level'); const mib = at('mib')
      fs.writeFileSync(level, '2'); fs.writeFileSync(mib, String(1024))
      const menv = { ...env, DISK_FLOOR_PRESSURE_FILE: level, DISK_FLOOR_GROUP_MIB_FILE: mib, DISK_FLOOR_MEM_GB: '4', DISK_FLOOR_MEM_HOLD_S: '1' }
      const p = spawn('bash', [floor, '--label', 'the trace', '--', recorder(dir)], { env: menv, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      p.stderr.on('data', (d) => { stderr += d })
      const done = new Promise<number | null>((r) => p.on('close', (c) => r(c)))
      expect(await until(() => fs.existsSync(at('started')))).toBe(true)
      // Pressure, but the run holds 1 GiB: not its own, it records on (past the hold).
      expect(await until(() => read('ints') !== '', 2500)).toBe(false)
      // It holds 6 GiB under the same pressure: stopped once the hold passed, one SIGINT, it saves.
      fs.writeFileSync(mib, String(6 * 1024))
      expect(await done).toBe(75)
      expect(read('saved')).toBe('saved\n')
      expect(read('ints')).toBe('INT 1\n')
      expect(stderr).toContain('disk-floor: the trace was stopped for memory: it held 6.0 GiB while macOS reported memory pressure warn for 1 s')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the memory floor reads the group itself (ps), does nothing at normal pressure, and DISK_FLOOR_MEM_GB=0 turns it off', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const level = at('level')
      fs.writeFileSync(level, '1')
      const menv = { ...env, DISK_FLOOR_PRESSURE_FILE: level, DISK_FLOOR_MEM_MIB: '1', DISK_FLOOR_MEM_HOLD_S: '1', DISK_FLOOR_MEM_GRACE_S: '2' }
      // Off: pressure warn and a 1 MiB floor stop nothing.
      fs.writeFileSync(level, '2')
      expect(spawnSync('bash', [floor, '--', 'bash', '-c', 'sleep 2.5; exit 3'], { env: { ...menv, DISK_FLOOR_MEM_MIB: '', DISK_FLOOR_MEM_GB: '0' } }).status).toBe(3)
      // Normal pressure: the recorder's group (over 1 MiB resident) records on.
      fs.writeFileSync(level, '1')
      const p = spawn('bash', [floor, '--label', 'the trace', '--', recorder(dir)], { env: menv, stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      p.stderr.on('data', (d) => { stderr += d })
      const done = new Promise<number | null>((r) => p.on('close', (c) => r(c)))
      expect(await until(() => fs.existsSync(at('started')))).toBe(true)
      expect(await until(() => read('ints') !== '', 2500)).toBe(false)
      // Warn: what ps reads of its own group is over the floor, so it stops.
      fs.writeFileSync(level, '2')
      expect(await done).toBe(75)
      expect(read('ints')).toBe('INT 1\n')
      expect(stderr).toContain('disk-floor: the trace was stopped for memory')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('started in the background by a script, a SIGINT to it reaches the command, which saves', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      // How ios-native/tests/fleet/remote-run.sh starts and stops its video.
      const script = `bash "${floor}" --label "the video" -- "${recorder(dir)}" & p=$!
while [ ! -e "${dir}/started" ]; do sleep 0.05; done
kill -INT $p; wait $p; echo "rc=$?" > "${dir}/rc"`
      const p = spawn('bash', ['-c', script], { env, stdio: 'ignore' })
      await new Promise((r) => p.on('exit', r))
      expect(read('saved')).toBe('saved\n')
      expect(read('ints')).toBe('INT 1\n')
      expect(read('rc')).toBe('rc=130\n')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('a SIGKILL of the floor and its caller\'s whole group still ends the command (its group\'s guard)', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      // The caller in a group of its own, as a host's stop finds it: SIGTERM, then SIGKILL to the group.
      const slow = at('slow.pl')
      fs.writeFileSync(slow, `#!/usr/bin/perl
$SIG{TERM} = 'IGNORE';
open(my $f, ">", "${dir}/pid"); print $f "$$\\n"; close $f;
sleep 1 while 1;
`, { mode: 0o755 })
      const own = ownGroups(dir)
      const caller = own.started(spawn('perl', ['-e', 'setpgrp(0, 0); exec @ARGV', 'bash', floor, '--', slow], { env, stdio: 'ignore' }))
      expect(await until(() => read('pid') !== '')).toBe(true)
      const cmd = Number(read('pid'))
      expect(own.signal(caller.pid!, 'SIGKILL')).toBe(true)
      expect(await until(() => !alive(cmd), 4000)).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the command starts only once its group\'s guard is in that group: a SIGKILL of the caller\'s group before the guard joins leaves nothing running', async () => {
    const { dir, at, read, env, setFree } = setup()
    const groupAlive = (g: number) => { try { process.kill(-g, 0); return true } catch { return false } }
    const own = ownGroups(dir)
    let g = 0
    try {
      setFree(30)
      const slow = at('slow.pl')
      fs.writeFileSync(slow, `#!/usr/bin/perl
$SIG{TERM} = 'IGNORE';
open(my $f, ">", "${dir}/pid"); print $f "$$\\n"; close $f;
sleep 1 while 1;
`, { mode: 0o755 })
      // The guard held before it joins, the window a loaded machine opened (12-22: the command ran
      // up to 98 ms before its guard joined): the guard dies with the caller's group there.
      // The script before this case had no such hook, so there the cases that use it fail at the wait
      // for the hold file; with only the hook added to that script, they failed at the checks after it.
      const caller = own.started(spawn('perl', ['-e', 'setpgrp(0, 0); exec @ARGV', 'bash', floor, '--', slow], { env: { ...env, DISK_FLOOR_GUARD_HOLD_FILE: at('hold') }, stdio: 'ignore' }))
      expect(await until(() => /\n$/.test(read('hold')))).toBe(true)
      g = Number(read('hold').split(' ')[0])
      // The command's own group exists, so the caller's group no longer holds it.
      expect(await until(() => groupAlive(g))).toBe(true)
      expect(own.signal(caller.pid!, 'SIGKILL')).toBe(true)
      expect(await until(() => !groupAlive(g), 4000)).toBe(true)
      expect(read('pid')).toBe('')
    } finally {
      if (g > 1) own.signal(g, 'SIGKILL')
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a guard that ends before it joins stops the command, which never ran, saying why', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const p = spawn('bash', [floor, '--label', 'the trace', '--', 'touch', at('ran')], { env: { ...env, DISK_FLOOR_GUARD_HOLD_FILE: at('hold') }, stdio: 'ignore' })
      const exited = new Promise<number | null>((r) => p.on('exit', (code) => r(code)))
      expect(await until(() => /\n$/.test(read('hold')))).toBe(true)
      const guard = Number(read('hold').split(' ')[1])
      expect(guard).toBeGreaterThan(1)
      process.kill(guard, 'SIGKILL')
      expect(await exited).toBe(75)
      expect(fs.existsSync(at('ran'))).toBe(false)
      expect(read('why')).toMatch(/^disk-floor: the trace was stopped: its group's guard ended/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('a guard not in the group within DISK_FLOOR_GUARD_JOIN_S stops the command, which never ran, saying why', () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const r = spawnSync('bash', [floor, '--label', 'the trace', '--', 'touch', at('ran')], {
        encoding: 'utf8', timeout: 15_000,
        env: { ...env, DISK_FLOOR_GUARD_HOLD_FILE: at('hold'), DISK_FLOOR_GUARD_JOIN_S: '1' },
      })
      expect(r.status).toBe(75)
      expect(fs.existsSync(at('ran'))).toBe(false)
      expect(read('why')).toMatch(/^disk-floor: the trace was stopped: its group's guard was not in its process group within 1 s/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)

  it('a second SIGINT to the floor goes on as SIGTERM, never as a second SIGINT', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const rec = at('slow-save.pl')
      fs.writeFileSync(rec, `#!/usr/bin/perl
$SIG{INT} = sub { open(my $f, ">>", "${dir}/sigs"); print $f "INT\\n"; close $f };
$SIG{TERM} = sub { open(my $f, ">>", "${dir}/sigs"); print $f "TERM\\n"; close $f; exit 143 };
open(my $s, ">", "${dir}/started"); close $s;
sleep 1 while 1;
`, { mode: 0o755 })
      const p = spawn('bash', [floor, '--', rec], { env, stdio: 'ignore' })
      const done = new Promise((r) => p.on('exit', r))
      expect(await until(() => fs.existsSync(at('started')))).toBe(true)
      p.kill('SIGINT')
      expect(await until(() => read('sigs') === 'INT\n')).toBe(true)
      p.kill('SIGINT')
      await done
      expect(read('sigs')).toBe('INT\nTERM\n')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a command that ignores SIGINT gets SIGTERM after the grace, and a SIGTERM to the floor reaches the command', async () => {
    const { dir, at, read, env, setFree } = setup()
    try {
      setFree(30)
      const stubborn = at('stubborn.pl')
      fs.writeFileSync(stubborn, `#!/usr/bin/perl
$SIG{INT} = 'IGNORE';
$SIG{TERM} = sub { open(my $f, ">", "${dir}/term"); print $f "term\\n"; close $f; exit 143 };
open(my $s, ">", "${dir}/started"); close $s;
sleep 1 while 1;
`, { mode: 0o755 })
      const p = spawn('bash', [floor, '--', stubborn], { env, stdio: 'ignore' })
      const done = new Promise<number | null>((r) => p.on('exit', (c) => r(c)))
      expect(await until(() => fs.existsSync(at('started')))).toBe(true)
      setFree(5)
      expect(await done).toBe(75)
      expect(read('term')).toBe('term\n')

      fs.rmSync(at('started')); fs.rmSync(at('term'))
      setFree(30)
      const q = spawn('bash', [floor, '--', stubborn], { env, stdio: 'ignore' })
      const qdone = new Promise<string | null>((r) => q.on('exit', (_c, s) => r(s)))
      expect(await until(() => fs.existsSync(at('started')))).toBe(true)
      q.kill('SIGTERM')
      // The floor ends by the signal it was sent, so the caller's shell sees it.
      expect(await qdone).toBe('SIGTERM')
      expect(read('term')).toBe('term\n')
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 20_000)
})
