/**
 * The Mac run's checks made before anything starts (scripts/leader-switch/socket-room.ts, s0-record.ts): every unix socket
 * path of both sides fits under the work dir and B's root, the driver's own short work dir, and S0's record that the real
 * run needs. Run 312589 (2026-12-06) was given /tmp/rbm-312589 and failed its socket check only after the Mac had dialed in.
 *
 * The driver itself, as a process (no Mac, no dial, no world: each case ends at a refusal): a given work dir too deep is refused
 * before anything, and the real run refuses without S0's PASS. tests/e2e/leader-switch-mac-fake-ports.test.ts runs the whole
 * fake Mac and checks every socket it made against socket-room.ts's list.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { PICKED_MARGIN_BYTES, SOCKET_MAX_BYTES, longest, macRunSockets, pickWorkRoot, runStamp, socketRoomProblem } from '../../scripts/leader-switch/socket-room.js'
import { judgePlanSockets, type DialPlan } from '../../scripts/leader-switch/mac-dial.js'
import { gateFactsOf } from '../../scripts/leader-switch/mac-gate-facts.js'
import { gateText } from '../helpers/mac-fixtures.js'
import { GATE_MAX_AGE_MS, GATE_SKEW_MS, gateAgeRefusal, gateBeforeS0Refusal, productionIsThisComputer, s0Key, s0Refusal, writeS0, type S0Record } from '../../scripts/leader-switch/s0-record.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const STAMP = runStamp(new Date('2026-12-06T03:18:28.217Z'))
const dirs: string[] = []
const tmp = () => { const d = fs.mkdtempSync('/tmp/'); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

describe('the socket paths of both sides (socket-room.ts)', () => {
  it('names run 312589\'s work dir as one byte too long, with the very path its boot check printed', () => {
    expect(STAMP).toBe('2026-12-06T03-18-28-217Z')
    expect(socketRoomProblem(path.join('/tmp/rbm-312589', STAMP), ['/private/tmp/wrb-312589'])).toBe(
      '104 bytes (at most 103): /tmp/rbm-312589/2026-12-06T03-18-28-217Z/remote/mac/machines/a/daemon/leader-relay/d6a7cd2a7371b1a1.sock (this computer, under the work dir)')
    expect(socketRoomProblem(path.join('/tmp/rbm-31258', STAMP), ['/private/tmp/wrb-312589'])).toBeNull()
  })
  it('judges B\'s root too: its daemon\'s sockets under <root>/machine/daemon', () => {
    const deep = `/private/tmp/${'x'.repeat(50)}`
    expect(socketRoomProblem(path.join('/tmp/ab', STAMP), [deep])).toMatch(new RegExp(`^\\d+ bytes \\(at most 103\\): ${deep}/machine/daemon/leader-relay/[0-9a-f]{16}\\.sock \\(B's root`))
    expect(macRunSockets('/w', '/private/tmp/wrb-312589').there).toContain('/private/tmp/wrb-312589/machine/daemon/agent-gateway.sock')
  })
  it('the stage refuses a plan whose root is too deep for B\'s daemon (mac-dial.ts judgePlanSockets)', () => {
    const plan: DialPlan = { run: 'ab12cd', root: `/private/tmp/${'x'.repeat(50)}`, sd: '/tmp/s', cd: 'cd', control: 24680, range: [30000, 65535], never: [3456] }
    expect(judgePlanSockets(plan, true)).toMatch(/machine\/daemon\/leader-relay\/[0-9a-f]{16}\.sock is \d+ bytes/)
    expect(judgePlanSockets({ ...plan, root: '/private/tmp/wrb-ab12cd' }, true)).toBeNull()
  })
  it('picks a 0700 work dir under /tmp that leaves the longest socket of this side the margin under the limit', () => {
    const root = pickWorkRoot(STAMP)
    dirs.push(root)
    expect(root).toMatch(/^\/tmp\/[a-z0-9]{4}$/)
    expect(fs.statSync(root).mode & 0o777).toBe(0o700)
    expect(longest(macRunSockets(path.join(root, STAMP), '/').here).bytes).toBeLessThanOrEqual(SOCKET_MAX_BYTES - PICKED_MARGIN_BYTES)
    // A name already there is skipped, never reused.
    const taken = '/tmp/zzzz'
    const pre = !fs.existsSync(taken)
    if (pre) { fs.mkdirSync(taken); dirs.push(taken) }
    // 25.5 / 36 draws 'z' (letters a-z, then 0-9): the first try is /tmp/zzzz, then random names.
    let n = 0
    const next = pickWorkRoot(STAMP, () => (n++ < 4 ? 25.5 / 36 : Math.random()))
    dirs.push(next)
    expect(next).not.toBe(taken)
  })
})

describe('S0\'s record (s0-record.ts)', () => {
  const args = ['--remote', '--real-dial', 'mac', '--real-plan', '/s/plan.json', '--only', 'mac-shaped']
  const rec = (over: Partial<S0Record>): S0Record => ({ verdict: 'PASS', exit: 0, key: s0Key(args, 'c1', 'plan'), commit: 'c1', clean: true, args, at: 'now', evidence: '/e/s0', ...over })
  it('keys the arguments without --s0, the commit and the plan text', () => {
    expect(s0Key([...args, '--s0'], 'c1', 'plan')).toBe(s0Key(args, 'c1', 'plan'))
    expect(s0Key([...args, '--real-wait-minutes', '5'], 'c1', 'plan')).not.toBe(s0Key(args, 'c1', 'plan'))
    expect(s0Key(args, 'c2', 'plan')).not.toBe(s0Key(args, 'c1', 'plan'))
    expect(s0Key(args, 'c1', 'plan2')).not.toBe(s0Key(args, 'c1', 'plan'))
  })
  it('lets the real run start only on a PASS of the same key, the same commit, from a clean tree', () => {
    const e = tmp()
    const key = s0Key(args, 'c1', 'plan')
    expect(s0Refusal(e, key, 'c1')).toMatch(/no S0 verdict at .*s0\.json: run S0 first/)
    writeS0(e, rec({ verdict: 'FAIL', exit: 1 }))
    expect(s0Refusal(e, key, 'c1')).toMatch(/says FAIL \(exit 1\)/)
    writeS0(e, rec({ commit: 'c0' }))
    expect(s0Refusal(e, key, 'c1')).toMatch(/ran commit c0, this is c1/)
    writeS0(e, rec({ clean: false }))
    expect(s0Refusal(e, key, 'c1')).toMatch(/a tree with changes/)
    writeS0(e, rec({ key: s0Key([...args, '--real-wait-minutes', '5'], 'c1', 'plan') }))
    expect(s0Refusal(e, key, 'c1')).toMatch(/other arguments or another plan/)
    writeS0(e, rec({}))
    expect(s0Refusal(e, key, 'c1')).toBeNull()
  })
})

describe('the real run\'s gate is read after S0 ended (s0-record.ts gateBeforeS0Refusal; Mac run c7a0ba)', () => {
  const args = ['--remote', '--real-dial', 'mac']
  const rec = (at: string): S0Record => ({ verdict: 'PASS', exit: 0, key: s0Key(args, 'c1', 'plan'), commit: 'c1', clean: true, args, at, evidence: '/e/s0' })
  it('red: a gate read before S0 ended is refused, with both times; one read after it is not', () => {
    const e = tmp()
    writeS0(e, rec('2026-12-08T16:09:41.941Z'))
    // Run c7a0ba's: S1r at 16:05:37Z, S0 ended at 16:09:41Z.
    expect(gateBeforeS0Refusal(e, Date.parse('2026-12-08T16:05:37.173Z'))).toBe('the gate was read at 2026-12-08T16:05:37.173Z, before S0 ended at 2026-12-08T16:09:41.941Z: read S1 again (S1r, after F1) right before the driver starts, and save it over the gate file')
    expect(gateBeforeS0Refusal(e, Date.parse('2026-12-08T16:10:42.000Z'))).toBeNull()
  })
  it('red: the two clocks may differ by GATE_SKEW_MS (the gate\'s is the Mac\'s, S0\'s this computer\'s): a gate read less than that after S0 ended may have been read before it, and is refused (review r2)', () => {
    const e = tmp()
    writeS0(e, rec('2026-12-08T16:09:41.941Z'))
    const end = Date.parse('2026-12-08T16:09:41.941Z')
    for (const after of [0, 18_000, GATE_SKEW_MS - 1]) expect(gateBeforeS0Refusal(e, end + after), String(after)).toMatch(new RegExp(`^the gate was read at .*, less than ${GATE_SKEW_MS / 1000} s after S0 ended at 2026-12-08T16:09:41\\.941Z \\(the Mac's clock against this computer's\\): read S1 again`))
    expect(gateBeforeS0Refusal(e, end + GATE_SKEW_MS)).toBeNull()
  })
  it('red: a gate with no clock, an S0 record with no time, or none at all, is refused', () => {
    const e = tmp()
    expect(gateBeforeS0Refusal(e, Date.now())).toMatch(/says no time it ended/)
    writeS0(e, rec('now'))
    expect(gateBeforeS0Refusal(e, Date.now())).toMatch(/says no time it ended/)
    writeS0(e, rec('2026-12-08T16:09:41.941Z'))
    expect(gateBeforeS0Refusal(e, NaN)).toMatch(/the gate printed no clock/)
  })
  it('red: a gate older than 3 minutes (with a minute for the two clocks) when the driver starts, or one from that far ahead, is refused (review r1 B4)', () => {
    const at = Date.parse('2026-12-08T16:10:00.000Z')
    expect(GATE_MAX_AGE_MS).toBe(180_000)
    expect(GATE_SKEW_MS).toBe(60_000)
    expect(gateAgeRefusal(at, at + GATE_MAX_AGE_MS + GATE_SKEW_MS)).toBeNull()
    expect(gateAgeRefusal(at, at + GATE_MAX_AGE_MS + GATE_SKEW_MS + 1)).toBe('the gate was read 240.0 s ago by the Mac\'s clock against this computer\'s (at most 180 s, and 60 s for the two clocks): read S1 again (S1r) and start the driver right after it')
    expect(gateAgeRefusal(at + GATE_SKEW_MS + 1, at)).toMatch(/^the gate's clock is 60\.0 s ahead of this computer's \(at most 60 s\): /)
    expect(gateAgeRefusal(at + GATE_SKEW_MS, at)).toBeNull()
    expect(gateAgeRefusal(NaN, at)).toMatch(/the gate printed no clock/)
  })
  it('the driver asks it for the real run only, after the gate\'s clock check', () => {
    const t = fs.readFileSync(path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), 'utf8')
    expect(t).toMatch(/const clock = factsClockRefusal\(g\)[\s\S]{0,900}const stale = s0 \? null : gateBeforeS0Refusal\(evidenceRoot, g\.nowMs\)[^\n]*\n\s*if \(stale\) \{ console\.error\(`\$\{what\}: refused: --real-gate/)
    expect(t).toMatch(/const stale = s0 \? null : gateBeforeS0Refusal\(evidenceRoot, g\.nowMs\) \?\? gateAgeRefusal\(g\.nowMs, Date\.now\(\)\)/)
  })
})

describe('the production watch: relaxed for the fake Mac only, never for a real run (review mxbe2q6k-cc78 finding 6)', () => {
  it('the real Mac, an ssh host and --real-fake keep it (an ABORT during the run, a FAIL before and after); the fake Mac and S0 log it', () => {
    expect(productionIsThisComputer({ realDial: 'mac', s0: false })).toBe(false)
    expect(productionIsThisComputer({ realDial: 'mac', s0: false, dialFake: '/tmp/f' })).toBe(false)
    expect(productionIsThisComputer({ s0: false, host: 'h' })).toBe(false)
    expect(productionIsThisComputer({ s0: false, host: 'h', dialFake: '/tmp/f' })).toBe(false)
    expect(productionIsThisComputer({ s0: false })).toBe(false)
    expect(productionIsThisComputer({ dialFake: '/tmp/f', s0: false })).toBe(true)
    expect(productionIsThisComputer({ realDial: 'mac', s0: true })).toBe(true)
  })
  it('the driver takes both decisions from that one answer, and a real ABORT and FAIL stay its other branch', () => {
    const src = fs.readFileSync(path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), 'utf8')
    expect(src).toContain("const sharedHere = productionIsThisComputer({ realDial: flag('--real-dial'), dialFake: flag('--real-dial-fake'), s0, host })")
    const watch = src.split('\n').find((l) => l.includes('onProductionChange: (why, kind) =>'))!
    expect(watch).toMatch(/^\s*onProductionChange: \(why, kind\) => \{ if \(sharedHere\) \{.*; return \} void abort\(why, 3, kind === 'update'\) \} \}\)$/)
    const after = src.split('\n').findIndex((l) => l.includes('if (!u && sharedHere) console.log('))
    expect(after).toBeGreaterThan(0)
    expect(src.split('\n')[after + 1]).toMatch(/^\s*else if \(!u\) print\(\{ name: `real: \$\{transport\.label\}'s production processes are the same before and after the run/)
    // No other flag decides it: a fake-only flag that reached these lines would relax a real run.
    expect(src.match(/sharedHere/g)).toHaveLength(3)
    expect(src).toContain("if (macDial && flag('--real-dial-fake')) { console.error('--real-dial mac and --real-dial-fake are two runs: give one'); process.exit(2) }")
  })
})

describe('the driver refuses before anything (a process; no Mac, no dial)', () => {
  const drive = (a: string[]) => spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch-rehearsal.ts'), ...a], { cwd: REPO, encoding: 'utf8', timeout: 120_000 })
  /** A synthetic stage: the plan as make-mac-stage.ts writes it, a token, the gate's facts (of a synthetic gate with no zone: never read from any Mac). */
  const stage = () => {
    const d = tmp()
    const plan: DialPlan = { run: 'ab12cd', root: '/private/tmp/wrb-ab12cd', sd: path.join(d, 's'), cd: 'cd', control: 24680, range: [30000, 65535], never: [3456, 3457, 3491], fixed: [30000, 32767], decoy: 31000 }
    fs.writeFileSync(path.join(d, 'plan.json'), JSON.stringify(plan))
    fs.writeFileSync(path.join(d, 'token'), 'f'.repeat(64))
    fs.writeFileSync(path.join(d, 'gate.txt'), JSON.stringify(gateFactsOf(gateText({ tz: null }))))
    return { d, real: ['--remote', '--real-dial', 'mac', '--real-plan', path.join(d, 'plan.json'), '--real-token-file', path.join(d, 'token'), '--real-gate', path.join(d, 'gate.txt'), '--real-evidence', path.join(d, 'e'), '--only', 'mac-shaped'] }
  }
  it('a given work dir as long as run 312589\'s: refused at once with the byte count and the path, the fake and the real run alike', () => {
    const d = tmp()
    const long = `/tmp/${'r'.repeat(10)}` // 15 bytes, as /tmp/rbm-312589
    const fake = drive([long, '--remote', '--real-dial-fake', path.join(d, 'f'), '--real-evidence', path.join(d, 'e'), '--only', 'mac-shaped'])
    expect(fake.status).toBe(2)
    expect(fake.stderr).toMatch(new RegExp(`^REFUSED  the work dir ${long} is too deep for the run's unix sockets: 104 bytes \\(at most 103\\): ${long}/\\S+/remote/mac/machines/a/daemon/leader-relay/[0-9a-f]{16}\\.sock`, 'm'))
    expect(fake.stdout).not.toMatch(/^(DIAL|REAL|REHEARSAL) /m)
    expect(fs.existsSync(long)).toBe(false)
    const s = stage()
    const real = drive([long, ...s.real])
    expect(real.status).toBe(2)
    expect(real.stderr).toMatch(/^REFUSED  the work dir .* 104 bytes/m)
    expect(real.stdout).not.toMatch(/^DIAL /m)
    expect(fs.existsSync(path.join(s.d, 's'))).toBe(false)
  })
  it('S0 with its evidence in this repository: refused, and no s0.json is written there (review finding 8)', () => {
    const s = stage()
    const inRepo = path.join(REPO, `.s0-evidence-test-${process.pid}`)
    try {
      const r = drive([...s.real.map((a) => (a === path.join(s.d, 'e') ? inRepo : a)), '--s0'])
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/--real-evidence .* is inside this repository/)
      expect(fs.existsSync(inRepo)).toBe(false)
    } finally { fs.rmSync(inRepo, { recursive: true, force: true }) }
  })
  it('red: S0 with a gate that names no time zone of the Mac (an older gate.sh): refused before the fake starts, as the real run is', () => {
    const s = stage()
    const r = drive([...s.real, '--s0'])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/--real-dial mac --s0: refused: --real-gate .*gate\.txt: the gate printed no time zone of the Mac \(gate\.sh too old: regenerate the stage and run the gate again\)/)
    // Nothing of the fake Mac was made: no dial, no B (the REHEARSAL line, the commit, is printed first).
    expect(r.stdout).not.toMatch(/^(DIAL|REAL) /m)
  })
  it('red: a raw gate output given as --real-gate (the Mac\'s process list): refused by name, before anything, for S0 and the real run', () => {
    const s = stage()
    fs.writeFileSync(path.join(s.d, 'gate.txt'), gateText())
    const r = drive([...s.real, '--s0'])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/--real-dial mac --s0: refused: --real-gate .*gate\.txt: this is gate\.sh's raw output \(the Mac's whole process list\), which never leaves the Mac/)
    expect(r.stdout).not.toMatch(/^(DIAL|REAL) /m)
    fs.writeFileSync(path.join(s.d, 'gate.txt'), JSON.stringify({ ...gateFactsOf(gateText()), ps: 'x' }))
    expect(drive([...s.real, '--s0']).stderr).toMatch(/keys outside the gate facts' whitelist: ps/)
  })
  it('both --real-dial mac and --real-dial-fake: refused (one run, one transport)', () => {
    const s = stage()
    const r = drive([...s.real, '--real-dial-fake', path.join(s.d, 'f')])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('--real-dial mac and --real-dial-fake are two runs: give one')
  })
  it('the real run with no S0 verdict for its arguments: refused before it listens for the Mac', () => {
    const s = stage()
    const r = drive(s.real)
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/--real-dial mac: refused: no S0 verdict at .*\/e\/s0\.json: run S0 first/)
    expect(r.stdout).toMatch(/^WORK  \/tmp\/[a-z0-9]{4} \(picked by the driver/m)
    expect(r.stdout).not.toMatch(/^DIAL /m)
    expect(fs.existsSync(path.join(s.d, 's'))).toBe(false)
  })
})
