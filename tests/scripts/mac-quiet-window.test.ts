/**
 * The Mac quiet window and the rehearsal's gate (scripts/leader-switch/mac-judge.ts ownQuietWindow): the quiet-window tool writes
 * ~/.config/walnut/hold, and the gate takes that hold as a NOTE only when it is exactly this rehearsal's own, still-open window.
 * Every other hold still refuses. The task id comes from the plan (never written in the code); synthetic gate text only.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { judgeMacGate, parseGate, parseQuietWindow } from '../../scripts/leader-switch/mac-judge.js'
import { judgeMacEvidence } from '../../scripts/leader-switch/mac-evidence.js'
import { gateText } from '../helpers/mac-fixtures.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const TASK = '0a1b2c3d-1111-2222-3333-444455556666'
const WINDOW = 'walnut-cloud quiet window until 2026-12-07 20:00Z, opened by 0a1b2c3d: leader rehearsal 0a1b2c3d'
const IN = Date.UTC(2026, 11, 7, 19, 1, 42)
const AT_END = Date.UTC(2026, 11, 7, 20, 0, 0)
const judge = (hold: string | null, o: { quietBy?: string; nowMs?: number } = {}) => {
  const { quietBy, nowMs } = { nowMs: IN, ...o }
  return judgeMacGate(parseGate(gateText({ hold, nowMs })), quietBy ? { quietBy } : {})
}

describe('parseQuietWindow', () => {
  it('reads the tool\'s exact line', () => {
    expect(parseQuietWindow(WINDOW)).toEqual({ untilMs: AT_END, until: '2026-12-07 20:00Z', by: '0a1b2c3d', why: 'leader rehearsal 0a1b2c3d' })
  })
  it.each([
    ['a bad date (month 13)', WINDOW.replace('2026-12-07', '2026-13-07')],
    ['a day that is not on the calendar', WINDOW.replace('2026-12-07', '2026-02-30')],
    ['an hour of 25', WINDOW.replace('20:00Z', '25:00Z')],
    ['no "opened by"', 'walnut-cloud quiet window until 2026-12-07 20:00Z: leader rehearsal'],
    ['no Z on the time', WINDOW.replace('20:00Z', '20:00')],
    ['text before it', `x ${WINDOW}`],
    ['trailing junk on a second line', `${WINDOW}\nnote`],
    ['an id under 8 characters', WINDOW.replace(/0a1b2c3d:/, '0a1b2c:')],
    ['an id that is not hex', WINDOW.replace(/opened by 0a1b2c3d/, 'opened by evan-xyz')],
    ['an empty why', WINDOW.replace(/: leader rehearsal 0a1b2c3d$/, ': ')],
  ])('refuses %s', (_n, line) => { expect(parseQuietWindow(line)).toBeNull() })
})

describe('judgeMacGate: a hold file that is a quiet window', () => {
  it('red control: no hold at all is a go, and any plain hold refuses with no task given (as before)', () => {
    expect(judge(null, { quietBy: TASK }).verdict).toBe('go')
    expect(judge('asleep').refuse.join(' ')).toMatch(/hold exists: asleep$/)
  })
  it('this run\'s own open window is a note, not a refusal; the verdict is go when nothing else is wrong', () => {
    const v = judge(WINDOW, { quietBy: TASK })
    expect(v.refuse).toEqual([])
    expect(v.verdict).toBe('go')
    expect(v.notes.join('\n')).toMatch(/hold is this run's own quiet window \(until 2026-12-07 20:00Z, opened by 0a1b2c3d: leader rehearsal 0a1b2c3d\)/)
  })
  it('the window is judged by the gate\'s own clock: the last minute is in, the end instant is out', () => {
    expect(judge(WINDOW, { quietBy: TASK, nowMs: AT_END - 1 }).verdict).toBe('go')
    expect(judge(WINDOW, { quietBy: TASK, nowMs: AT_END }).verdict).toBe('refuse')
  })
  it('an own window does not hide a wait or another refusal of the same gate', () => {
    expect(judgeMacGate(parseGate(gateText({ hold: WINDOW, nowMs: IN, idle: 5 })), { quietBy: TASK })).toMatchObject({ verdict: 'wait', refuse: [] })
    expect(judgeMacGate(parseGate(gateText({ hold: WINDOW, nowMs: IN, rootExists: true })), { quietBy: TASK }).verdict).toBe('refuse')
  })
  it('a task id of exactly the line\'s 8 characters is the same task', () => {
    expect(judge(WINDOW, { quietBy: '0a1b2c3d' }).verdict).toBe('go')
  })

  const refuses: Array<[string, string | null, { quietBy?: string; nowMs?: number }, RegExp]> = [
    ['another task\'s window', WINDOW.replace(/0a1b2c3d/g, 'ffffffff'), { quietBy: TASK }, /opened by another task \(ffffffff; this run's is 0a1b2c3d\)/],
    ['an expired window', WINDOW, { quietBy: TASK, nowMs: AT_END + 60_000 }, /ended at 2026-12-07 20:00Z/],
    ['a hold the person wrote by hand', 'Evan: hold the Mac', { quietBy: TASK }, /hold exists: Evan: hold the Mac$/],
    ['a window edited: a bad date', WINDOW.replace('2026-12-07', '2026-13-07'), { quietBy: TASK }, /starts like a quiet window but cannot be read/],
    ['a window edited: no "opened by"', 'walnut-cloud quiet window until 2026-12-07 20:00Z: leader rehearsal', { quietBy: TASK }, /cannot be read/],
    ['a window with a line added after it (gate.sh prints the first line only; holdlines counts them)', `${WINDOW}\nEvan: and also keep off`, { quietBy: TASK }, /the hold file has 2 lines/],
    ['a window edited: an id under 8 characters', WINDOW.replace(/0a1b2c3d:/, '0a1b2c:'), { quietBy: TASK }, /cannot be read/],
    ['a valid window when the plan names no task (an old plan)', WINDOW, {}, /names no task of its own/],
    ['a valid window when the task id is not an id', WINDOW, { quietBy: 'rehearsal' }, /names no task of its own/],
    ['a window whose opener is only a part of the id the plan has the other way round', WINDOW.replace(/0a1b2c3d/g, '0a1b2c3d-1111'), { quietBy: '0a1b2c3d' }, /another task/],
  ]
  it.each(refuses)('refuses %s', (_n, hold, o, re) => {
    const v = judge(hold, o)
    expect(v.verdict).toBe('refuse')
    expect(v.refuse.join(' ')).toMatch(re)
    expect(v.notes.join(' ')).not.toMatch(/own quiet window/)
  })
  it('an unreadable clock is never inside a window', () => {
    expect(judge(WINDOW, { quietBy: TASK, nowMs: NaN }).refuse.join(' ')).toMatch(/gate's clock: unreadable/)
  })
  // Review 2026-12-07: Number('') is 0, so an empty or missing now_ms read as a clock at 1970 and an expired window as open.
  it.each([
    ['empty', (t: string) => t.replace(/@@ now_ms\n\d+/, '@@ now_ms\n')],
    ['missing', (t: string) => t.replace(/@@ now_ms\n\d+\n?/, '')],
    ['not a number', (t: string) => t.replace(/@@ now_ms\n\d+/, '@@ now_ms\nCan\'t locate Time/HiRes.pm')],
  ])('a now_ms that is %s refuses the gate and never makes a window open', (_n, edit) => {
    const v = judgeMacGate(parseGate(edit(gateText({ hold: WINDOW, nowMs: AT_END + 2 * 86_400_000 }))), { quietBy: TASK })
    expect(v.verdict).toBe('refuse')
    expect(v.refuse.join(' ')).toMatch(/clock \(now_ms\) could not be read/)
    expect(v.notes.join(' ')).not.toMatch(/own quiet window/)
  })
  it('a hold whose line count the gate did not print (an older gate.sh) is not taken as a window', () => {
    const v = judgeMacGate(parseGate(gateText({ hold: WINDOW, holdLines: null, nowMs: IN })), { quietBy: TASK })
    expect(v.refuse.join(' ')).toMatch(/did not count the hold file's lines/)
  })
  it('gate.sh prints the hold file\'s line count beside its first line', () => {
    const gate = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/gate.sh'), 'utf8')
    expect(gate).toMatch(/^sec holdlines; if \[ -e "\$HOME\/\.config\/walnut\/hold" \]; then awk 'END \{ print NR \}' "\$HOME\/\.config\/walnut\/hold"; fi$/m)
  })
})

describe('the task id reaches the judges', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  const cleanup = 'cleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
  const evidence = (task?: string) => judgeMacEvidence({ 'preflight.txt': gateText({ hold: WINDOW, nowMs: IN }), 'post.txt': gateText(), 'cleanup.txt': cleanup, 'written-since.txt': '', 'tunnels.txt': '' }, task ? { task } : {})
  const gateCheck = (c: ReturnType<typeof evidence>) => c.find((x) => /gate of this run said go/.test(x.name))!

  it('judgeMacEvidence: the "before" gate with this task\'s window says go; without the task it does not', () => {
    expect(gateCheck(evidence(TASK))).toMatchObject({ ok: true, detail: 'go' })
    expect(gateCheck(evidence()).ok).toBe(false)
    expect(gateCheck(evidence('ffffffff-0000')).ok).toBe(false)
  })
  it('judge-evidence.ts --task passes it through (and the flag\'s value is not taken for the folder)', () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mq-'))); dirs.push(dir)
    fs.writeFileSync(path.join(dir, 'preflight.txt'), gateText({ hold: WINDOW, nowMs: IN }))
    for (const [n, v] of [['post.txt', gateText()], ['cleanup.txt', cleanup], ['written-since.txt', '']] as const) fs.writeFileSync(path.join(dir, n), v)
    // It prints the status and stable id of each check (what leaves the Mac); the whole report is judge.txt beside the files.
    const run = (...a: string[]) => { const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/judge-evidence.ts'), ...a, '--run-ports', 'none'], { encoding: 'utf8' }); return { ...r, report: fs.readFileSync(path.join(dir, 'judge.txt'), 'utf8') } }
    const a = run(dir, '--task', TASK)
    expect(a.stdout).toMatch(/^PASS {2}gate-said-go$/m)
    expect(a.report).toMatch(/^PASS {2}mac: the gate of this run said go/m)
    expect(run('--task', TASK, dir).stdout).toMatch(/^PASS {2}gate-said-go$/m)
    const b = run(dir)
    expect(b.stdout).toMatch(/^FAIL {2}gate-said-go$/m)
    expect(b.report).toMatch(/^FAIL {2}mac: the gate of this run said go/m)
  })
  it('the driver reads the plan\'s task into the real world\'s gate (source ratchet: the live path needs a Mac)', () => {
    const rehearsal = fs.readFileSync(path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), 'utf8')
    const world = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real-world.ts'), 'utf8')
    expect(rehearsal).toMatch(/ports: \[plan\.control\], \.\.\.\(plan\.task \? \{ task: plan\.task \} : \{\}\)/)
    // The gate is judged on the Mac with the task (the sheet's gate-facts.ts --task); the agent's watch gets it as its run task.
    expect(world).toMatch(/\.\.\.\(opts\.dial!\.task \? \{ task: opts\.dial!\.task \} : \{\}\)/)
    const sheet = fs.readFileSync(path.join(REPO, 'scripts/leader-switch/real/mac/stage.ts'), 'utf8')
    expect(sheet).toMatch(/S1r: report\('gate-facts\.ts', `\$\{ev\}\/preflight\.txt --task \$\{i\.task\} --run \$\{i\.run\}`/)
  })
  it('no task id is written in the code (the id comes from the plan)', () => {
    for (const f of ['scripts/leader-switch/mac-judge.ts', 'scripts/leader-switch/real/mac/stage.ts', 'scripts/leader-switch/real/mac/make-mac-stage.ts', 'scripts/leader-switch/real-world.ts', 'scripts/leader-switch/mac-gate-facts.ts', 'scripts/leader-switch/mac-watch.ts']) {
      expect(fs.readFileSync(path.join(REPO, f), 'utf8')).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)
    }
  })
})
