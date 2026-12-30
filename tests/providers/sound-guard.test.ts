/**
 * Both sound guards against one case table (sound-guard-cases.ts): the Bash
 * PreToolUse hook (src/providers/sound-guard-hook.ts), run for real as the exact
 * command string Walnut puts in `--settings`, through every POSIX shell on this
 * machine, and the TypeScript judge host_exec runs on the server
 * (src/providers/sound-guard.ts). A case the twins disagree on fails here.
 *
 * MACHINE SAFETY: nothing here plays a sound; the hook only reads its stdin,
 * and every command below is data in that JSON.
 */
import { beforeAll, describe, it, expect } from 'vitest'
import { execFile, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { guardedPath } from '../setup/exec-guard.js'
import { HOOK_SHELLS, asSh } from '../helpers/hook-shells.js'
import { timeBase } from '../helpers/wall-clock-cures.js'
import { SOUND_AWK_PROGRAM, SOUND_GUARD_COMMAND, screenGateEndCommand, soundGuardCommand, soundGuardHooks } from '../../src/providers/sound-guard-hook.js'
import { judgeLine, soundGuardOn, soundRisk } from '../../src/providers/sound-guard.js'
import { ALWAYS_PLAYS, INPUT_OVER_SSH, INPUT_PREFIX, INPUT_PROGRAMS, INPUT_REASON_VAR, INPUT_VERB_TOOLS, OPEN_FRONT, OSA_FRONT } from '../../src/providers/sound-rules.js'
import { FRONT_CASES, INPUT_CASES, SOUND_CASES } from './sound-guard-cases.js'

const SHELLS = HOOK_SHELLS

interface HookRun { status: number | null; stdout: string; stderr: string }
type HookResult = HookRun & { reason: string }

const hookInput = (command: string) => JSON.stringify({
  session_id: 's', transcript_path: '/x.jsonl', cwd: '/home/u', permission_mode: 'bypassPermissions',
  hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command, description: 'd' }, tool_use_id: 't',
})
const HOOK_ENV = { PATH: guardedPath([], '/usr/bin:/bin'), HOME: '/home/u' }

/**
 * The hook as every session gets it, but for its screen gate: here the machine always has a reading and
 * nobody has touched it for a day, so a command with a reason passes on any machine the tests run on
 * (the real gate reads this machine's own keyboard and mouse). The gate itself: screen-gate.test.ts.
 */
const GATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sound-guard-gate-'))
const HOOK = soundGuardCommand({ platform: 'true', idleProbe: 'echo 86400', dir: GATE_DIR })
const GATED_HOOK = soundGuardCommand({ platform: 'true', idleProbe: 'echo 3', dir: path.join(GATE_DIR, 'in-use') })

function readHook(r: HookRun): HookResult {
  let reason = ''
  if (r.stdout) {
    const out = JSON.parse(r.stdout) as { hookSpecificOutput: { hookEventName: string; permissionDecision: string; permissionDecisionReason: string } }
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse')
    expect(out.hookSpecificOutput.permissionDecision).toBe('deny')
    reason = out.hookSpecificOutput.permissionDecisionReason
  }
  return { ...r, reason }
}

/** At most this many hook processes at once, for the whole file. */
const SPAWN_LIMIT = 6
let spawning = 0
const waiting: Array<() => void> = []
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (spawning >= SPAWN_LIMIT) await new Promise<void>((r) => waiting.push(r))
  spawning++
  try { return await fn() } finally { spawning--; waiting.shift()?.() }
}

function spawnHook(shell: string, command: string, hook = HOOK): Promise<HookRun> {
  return new Promise((resolve, reject) => {
    const c = execFile(asSh(shell), ['-c', hook], { encoding: 'utf8', env: HOOK_ENV, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const status = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      if (err && status === null) reject(err)
      else resolve({ status, stdout, stderr })
    })
    c.stdin!.end(hookInput(command))
  })
}

/**
 * The hook, run for real. It only reads its stdin, so one shell and command always give one
 * answer: each pair is spawned once per file, a few at a time, and never synchronously
 * (2026-11-11: about 1,400 spawnSync calls in a row held the worker's event loop for minutes on a
 * loaded Mac, past one test's 15 s timeout and vitest's own worker RPC timeout).
 */
const hookRuns = new Map<string, Promise<HookRun>>()
async function run(shell: string, command: string, hook = HOOK): Promise<HookResult> {
  const key = `${shell}\0${command}\0${hook === HOOK ? '' : hook}`
  let r = hookRuns.get(key)
  if (!r) { r = slot(() => spawnHook(shell, command, hook)); hookRuns.set(key, r) }
  return readHook(await r)
}

/** Starts every command at once (bounded by the slots), so each case's own test reads a finished run. */
async function runAll(shell: string, commands: Iterable<string>): Promise<void> {
  await Promise.all([...commands].map((c) => run(shell, c)))
}
const PREFETCH_MS = 600_000

describe.each(SHELLS)('sound guard hook under %s', (shell) => {
  beforeAll(() => runAll(shell, SOUND_CASES.map(([c]) => c)), PREFETCH_MS)
  it.each(SOUND_CASES)('%j -> refused=%s', async (command, refused) => {
    const r = await run(shell, command)
    expect(r.status).toBe(0)
    if (refused) {
      expect(r.reason).toMatch(/^Walnut refused this command: it would make sound on the machine it runs on \(.+\)\./)
      expect(r.reason).toContain('say -o out.aiff')
      expect(r.reason).toContain('virtual audio device')
    } else {
      expect(r.stdout).toBe('')
    }
  })

  it('carries exactly the awk program it was built from', () => {
    const from = HOOK.indexOf('\n  p=') + 1
    const word = HOOK.slice(from, HOOK.indexOf('\n  msg=', from))
    const r = spawnSync(asSh(shell), ['-c', word + "\nprintf '%s' \"$p\""], { encoding: 'utf8', env: { PATH: guardedPath([], '/usr/bin:/bin') } })
    expect(r.stdout).toBe(SOUND_AWK_PROGRAM)
  })

  it('refuses a command too long to parse when it names any program that can make sound', async () => {
    const big = "cat > data.txt <<'EOF'\n" + 'x '.repeat(60_000) + '\nEOF\n'
    expect((await run(shell, big)).stdout).toBe('')
    for (const tail of ['say done', 'afplay x.wav', 'mpv a.mp3', 'pactl set-sink-volume @DEFAULT_SINK@ 50%']) {
      expect((await run(shell, big + tail)).reason).toMatch(/too long to check/)
    }
  })

  it('answers a long command quickly', async () => {
    const lines = (n: number) => 'cat > n.md <<EOF\n' + 'word $(date) say play volume\n'.repeat(n) + 'EOF\n'
    // 3,000 lines held beside 300, both through the same hook spawned fresh on this machine now: the
    // spawn costs both alike, and a check linear in its input costs at most ten times as much on ten
    // times the lines (2026-12-03: about 9x), a rescan per line about a hundred. A one-word command is
    // no base: a CI runner spawns dash in 2 ms and a busy dev host in 36, against the same awk work.
    // The sides are timed in turn, best of three, so a busy machine slows both alike.
    let long = Infinity
    let short = Infinity
    for (let round = 0; round < 3; round++) {
      long = Math.min(long, await timeBase(async () => expect((await run(shell, lines(3000) + 'ls')).stdout).toBe(''), 1))
      short = Math.min(short, await timeBase(async () => expect((await run(shell, lines(300) + 'ls')).stdout).toBe(''), 1))
    }
    expect(long).toBeLessThan(30 * short)
    expect((await run(shell, lines(3000) + 'afplay x.wav')).reason).toMatch(/\(afplay\)/)
  })
})

describe('sound guard on the server (host_exec)', () => {
  it.each(SOUND_CASES)('%j -> refused=%s', (command, refused) => {
    expect(soundRisk(command) !== null).toBe(refused)
  })

  it('names what it found the way the hook does', async () => {
    if (SHELLS.length) await runAll(SHELLS[0], SOUND_CASES.filter(([, refused]) => refused).map(([c]) => c))
    for (const [command, refused] of SOUND_CASES) {
      if (!refused || SHELLS.length === 0) continue
      const hook = (await run(SHELLS[0], command)).reason.match(/runs on \((.+?)\)\. The person/)?.[1]
      expect({ command, what: soundRisk(command) }).toEqual({ command, what: hook })
    }
  })
})

describe('the rule set', () => {
  // A new player added to the list is refused by both twins with no further code.
  it.each(ALWAYS_PLAYS.map((p) => [p]))('always refuses %s', async (p) => {
    expect(soundRisk(`${p} x.wav`)).toBe(p)
    if (SHELLS.length) expect((await run(SHELLS[0], `${p} x.wav`)).reason).toContain(`(${p})`)
  })
})

describe('real foreground input (a tool such as cliclick takes over the pointer and keyboard of a screen in use)', () => {
  const INPUT_REFUSAL = /^Walnut refused this command: it would send real input \((.+?)\) to the screen of (this|another) machine/
  const OVER_SSH = /to the screen of another machine over ssh/
  describe.each(SHELLS)('the hook under %s', (shell) => {
    beforeAll(() => runAll(shell, INPUT_CASES.map(([c]) => c)), PREFETCH_MS)
    it.each(INPUT_CASES)('%j -> refused=%s', async (command, refused) => {
      const r = await run(shell, command)
      expect(r.status).toBe(0)
      if (refused) {
        expect(r.reason).toMatch(INPUT_REFUSAL)
        // Over ssh the way on is host_exec; on this machine, a reason.
        expect(r.reason).toContain(OVER_SSH.test(r.reason) ? 'Run the command on that machine with host_exec' : "WALNUT_INPUT_REASON='<why, 10+ characters>'")
        expect(OVER_SSH.test(r.reason)).toBe(/(^| )ssh /.test(command))
      } else expect(r.stdout).toBe('')
    })
  })
  it.each(INPUT_CASES)('on the server: %j -> refused=%s', (command, refused) => {
    const what = soundRisk(command)
    expect(what !== null).toBe(refused)
    if (what) expect(what.startsWith(INPUT_PREFIX)).toBe(true)
  })
  it('both twins name the same thing', async () => {
    if (SHELLS.length) await runAll(SHELLS[0], INPUT_CASES.filter(([, refused]) => refused).map(([c]) => c))
    for (const [command, refused] of INPUT_CASES) {
      if (!refused || SHELLS.length === 0) continue
      const reason = (await run(SHELLS[0], command)).reason
      expect({ command, what: soundRisk(command) }).toEqual({ command, what: INPUT_PREFIX + (OVER_SSH.test(reason) ? INPUT_OVER_SSH : '') + reason.match(INPUT_REFUSAL)?.[1] })
    }
  })
  // A new input program added to the list is refused by both twins with no further code, and the case table names it.
  it.each(INPUT_PROGRAMS.map((p) => [p]))('always refuses %s, and the case table lists it', async (p) => {
    expect(soundRisk(`${p} x`)).toBe(INPUT_PREFIX + p)
    if (SHELLS.length) expect((await run(SHELLS[0], `${p} x`)).reason).toMatch(new RegExp(`\\(${p}\\) to the screen`))
    expect(INPUT_CASES.some(([c, refused]) => refused && new RegExp(`(^|[ /|"])${p}( |$)`).test(c))).toBe(true)
  })
  // A screen tool judged by its verb: the table shows one of its acts refused and one of its reads let through.
  it.each(Object.keys(INPUT_VERB_TOOLS).map((p) => [p]))('%s: an act is refused and a read is not, and the case table lists both', (p) => {
    const named = (refused: boolean) => INPUT_CASES.some(([c, r]) => r === refused && new RegExp(`(^|[ /])${p} `).test(c) && !c.includes(INPUT_REASON_VAR))
    expect({ act: named(true), read: named(false) }).toEqual({ act: true, read: true })
  })
})

/**
 * The class guard (2026-12-02: three tasks drove a Mac its person was using, each with a reason of
 * its own on the line): whatever the guard knows as input, a reason does not let it through. It
 * comes back gated, and the screen gate on the machine decides. A rule added to the guard that
 * returns its hit without going through the gate fails here, in both twins.
 */
describe('input with a reason is gated, never just allowed', () => {
  const wrapped = (command: string) => `${INPUT_REASON_VAR}='the gate class guard' bash -c '${command.split("'").join(`'\\''`)}'`
  const known = INPUT_CASES.filter(([c, r]) => r && !c.includes(INPUT_REASON_VAR)).map(([c]) => c)
  // Input over ssh is on another machine: the gate here cannot decide it, so it stays refused.
  const overSsh = known.filter((c) => soundRisk(c)!.startsWith(INPUT_PREFIX + INPUT_OVER_SSH))
  const refused = known.filter((c) => !overSsh.includes(c))
  const IN_USE = /^Walnut refused this command: it would act on this machine's screen \((.+?)\) while its person is using it: the last keyboard or mouse input there was 3 s ago/

  it.each(overSsh.map((c) => [c]))('over ssh a reason changes nothing: %j', async (command) => {
    expect(judgeLine(wrapped(command))).toEqual({ hit: soundRisk(command), gated: null })
    if (SHELLS.length) expect((await run(SHELLS[0], wrapped(command))).reason).toContain('to the screen of another machine over ssh')
  })

  it('covers every refused case of the table', () => {
    expect(refused.length).toBeGreaterThan(100)
    expect(overSsh.length).toBeGreaterThanOrEqual(2)
  })
  it.each(refused.map((c) => [c]))('on the server: %j', (command) => {
    const bare = soundRisk(command)
    expect(bare).not.toBeNull()
    const { hit, gated } = judgeLine(wrapped(command))
    expect({ hit, gated }).toEqual({ hit: null, gated: bare!.slice(INPUT_PREFIX.length) })
  })
  describe.each(SHELLS.slice(0, 1))('the hook under %s', (shell) => {
    beforeAll(async () => {
      await Promise.all(refused.flatMap((c) => [run(shell, wrapped(c), GATED_HOOK), run(shell, wrapped(c))]))
    }, PREFETCH_MS)
    it.each(refused.map((c) => [c]))('%j: refused while its person uses the machine, let through once they are away', async (command) => {
      const inUse = await run(shell, wrapped(command), GATED_HOOK)
      expect(inUse.reason.match(IN_USE)?.[1]).toBe(judgeLine(wrapped(command)).gated)
      expect(inUse.reason).toContain('walnut approve --screen-pass')
      expect((await run(shell, wrapped(command))).stdout).toBe('')
    })
  })
  // An app brought to the front sends no input, so it needs no reason: the gate alone decides.
  describe('an app brought to the front goes to the gate as it is', () => {
    const what = (kind: 'open' | 'osa' | null) => (kind === 'open' ? OPEN_FRONT : kind === 'osa' ? OSA_FRONT : null)
    it.each(FRONT_CASES)('on the server: %j -> %s', (command, kind) => {
      expect(judgeLine(command)).toEqual({ hit: null, gated: what(kind) })
    })
    describe.each(SHELLS.slice(0, 1))('the hook under %s', (shell) => {
      beforeAll(async () => {
        await Promise.all(FRONT_CASES.flatMap(([c]) => [run(shell, c, GATED_HOOK), run(shell, c)]))
      }, PREFETCH_MS)
      it.each(FRONT_CASES)('%j -> %s', async (command, kind) => {
        const inUse = await run(shell, command, GATED_HOOK)
        if (kind === null) expect(inUse.stdout).toBe('')
        else expect(inUse.reason.match(IN_USE)?.[1]).toBe(what(kind))
        // Nobody at the machine: it runs.
        expect((await run(shell, command)).stdout).toBe('')
      })
    })
    it('the refusal names the way that needs no gate', () => {
      expect(OPEN_FRONT).toContain('open -g -a keeps it behind')
    })
  })
  it('a line with no input is neither hit nor gated, with or without a reason', () => {
    expect(judgeLine('ls -la')).toEqual({ hit: null, gated: null })
    expect(judgeLine(`${INPUT_REASON_VAR}='nothing here drives a screen' ls -la`)).toEqual({ hit: null, gated: null })
  })
  it('sound is refused whatever the reason', () => {
    expect(judgeLine(`${INPUT_REASON_VAR}='a reason covers input only' afplay x.wav`)).toEqual({ hit: 'afplay', gated: null })
  })
})

describe('soundGuardHooks', () => {
  it('is a PreToolUse Bash hook with the screen gate, and one after a command, failed or not, that stamps its end', () => {
    const end = [{ matcher: 'Bash', hooks: [{ type: 'command', command: screenGateEndCommand({ away: 300 }), timeout: 10 }] }]
    expect(soundGuardHooks({})).toEqual({
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: SOUND_GUARD_COMMAND, timeout: 10 }] }],
      // A command that exits non-zero gets PostToolUseFailure only (Claude Code 2.1.322, measured 2026-12-03).
      PostToolUse: end,
      PostToolUseFailure: end,
    })
    expect(SOUND_GUARD_COMMAND).toContain('walnut_screen_gate begin')
    // The gate off: a reason is the whole rule again, and nothing is stamped.
    expect(soundGuardHooks({ WALNUT_SCREEN_GATE: '0' })).toEqual({
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: soundGuardCommand(null), timeout: 10 }] }],
    })
    expect(soundGuardCommand(null)).not.toContain('walnut_screen_gate')
    // A server's own away time reaches the hook.
    expect(JSON.stringify(soundGuardHooks({ WALNUT_SCREEN_AWAY_SECONDS: '900' }))).toContain('only after 900 s with none')
    expect(soundGuardHooks({ WALNUT_SOUND_GUARD: '0' })).toBeNull()
    expect(soundGuardOn({})).toBe(true)
    expect(soundGuardOn({ WALNUT_SOUND_GUARD: '0' })).toBe(false)
  })
})
