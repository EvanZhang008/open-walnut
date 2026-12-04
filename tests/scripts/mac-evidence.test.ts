/**
 * Where the evidence of a Mac run may be (never in a repository: nat.txt holds the Mac's addresses), a guard over this repo's
 * own tracked files that goes red when such a file appears, and what the operator's saved after-state says
 * (scripts/leader-switch/mac-evidence.ts, real/mac/judge-evidence.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { evidenceInRepo, judgeMacEvidence, trackedEvidenceProblems } from '../../scripts/leader-switch/mac-evidence.js'
import { parseDeployShape } from '../../scripts/leader-switch/mac-judge.js'
import { SELFTEST_CHECKS } from '../../scripts/leader-switch/mac-sandbox.js'
import { gateText, PS_PROD } from '../helpers/mac-fixtures.js'

const REPO = path.resolve(import.meta.dirname, '../..')
const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'me-'))); dirs.push(d); return d }

describe('evidenceInRepo', () => {
  it('a folder of its own outside any repository is fine', () => { expect(evidenceInRepo(path.join(tmp(), 'evidence', 'run'))).toBeNull() })
  it('a folder inside this repository is refused', () => { expect(evidenceInRepo(path.join(REPO, 'docs', 'evidence'))).toMatch(/inside this repository/) })
  it('a folder inside some other git work tree is refused too', () => {
    const d = tmp()
    execFileSync('git', ['init', '-q', d])
    expect(evidenceInRepo(path.join(d, 'a', 'b'))).toMatch(/git work tree/)
  })
})

describe('trackedEvidenceProblems (the guard\'s own red controls)', () => {
  const none = () => null
  it('a nat.txt anywhere is a problem', () => { expect(trackedEvidenceProblems(['evidence/x/nat.txt', 'a/nat.txt'], none)).toHaveLength(2) })
  it('a file named like an address is a problem; a 127.0.0.1 name is not', () => {
    expect(trackedEvidenceProblems(['notes/192.168.1.20.txt'], none)).toHaveLength(1)
    expect(trackedEvidenceProblems(['notes/127.0.0.1.txt'], none)).toEqual([])
  })
  it('a text file under an evidence folder with an address in it is a problem; with loopback only it is not', () => {
    const read = (p: string) => (p.endsWith('a.txt') ? 'dial 10.20.30.40:5555 refused' : 'dial 127.0.0.1:5555 refused')
    expect(trackedEvidenceProblems(['evidence/run/a.txt', 'evidence/run/b.txt', 'src/c.txt'], read)).toEqual(['evidence/run/a.txt: an evidence file with an address in it'])
  })
  it('an IPv6 or hardware address in an evidence file is a problem; ::1, a time of day and a timestamp are not', () => {
    const read = (p: string) => (p.endsWith('a.txt') ? 'inet6 fe80::1c2d:3e4f:5a6b:7c8d' : p.endsWith('b.txt') ? 'link aa:bb:cc:dd:ee:ff' : 'dial [::1]:5555 at 12:34:56 on 2026-12-04T15:37:52Z')
    expect(trackedEvidenceProblems(['evidence/r/a.txt', 'evidence/r/b.txt', 'evidence/r/c.txt'], read)).toEqual(['evidence/r/a.txt: an evidence file with an address in it', 'evidence/r/b.txt: an evidence file with an address in it'])
  })
  it('fixtures under tests/ are not evidence', () => { expect(trackedEvidenceProblems(['tests/helpers/evidence/x.txt'], () => '10.0.0.1')).toEqual([]) })
})

describe('the repository holds no Mac evidence (this is the guard)', () => {
  it('no tracked nat.txt, address-named file, or evidence file with an address in it', () => {
    const files = execFileSync('git', ['-C', REPO, 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter(Boolean)
    const read = (p: string) => { try { return fs.readFileSync(path.join(REPO, p), 'utf8') } catch { return null } }
    expect(trackedEvidenceProblems(files, read)).toEqual([])
  })
  it('.gitignore keeps nat.txt and a Mac rehearsal evidence folder out', () => {
    const ig = fs.readFileSync(path.join(REPO, '.gitignore'), 'utf8').split('\n')
    expect(ig).toContain('nat.txt')
    expect(ig).toContain('mac-rehearsal/')
  })
})

describe('judgeMacEvidence', () => {
  const before = gateText()
  const cleanup = 'TERM pid 700 started 1 cwd /private/tmp/wrb-x exe /private/tmp/wrb-x/bin/bun cmd bun\ncleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
  const files = (over: Record<string, string | undefined> = {}) => ({ 'preflight.txt': before, 'post.txt': before, 'cleanup.txt': cleanup, 'written-since.txt': '', 'tunnels.txt': '2026-12-04T10:00:00Z reverse 41001: x\n2026-12-04T10:00:01Z forward 41002: y\n', ...over })
  const get = (checks: ReturnType<typeof judgeMacEvidence>, re: RegExp) => checks.find((c) => re.test(c.name))!

  it('passes a clean run: cleanup, production the same, launchd the same, ports as before, nothing written', () => {
    const c = judgeMacEvidence(files(), { during: [] })
    expect(c.filter((x) => !x.ok)).toEqual([])
    expect(c.length).toBeGreaterThanOrEqual(8)
  })
  it('passes with the self test, the sandbox denial count and a nat.txt, and fails each when it is wrong', () => {
    const st = SELFTEST_CHECKS.map((x) => `selftest: PASS ${x}`).join('\n')
    expect(judgeMacEvidence(files({ 'selftest.txt': st, 'sandbox-denials.txt': 'denials: 0', 'nat.txt': 'x: 3 connect(s); open: none' })).every((x) => x.ok)).toBe(true)
    expect(get(judgeMacEvidence(files({ 'selftest.txt': st.replace('PASS', 'FAIL') })), /self test/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'sandbox-denials.txt': 'denials: 2' })), /sandbox denied/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'nat.txt': 'x: open: 10.0.0.9:4000' })), /nat\.txt/).ok).toBe(false)
  })
  it('red: a missing file fails at once, naming it (nothing is judged on half the evidence)', () => {
    const c = judgeMacEvidence(files({ 'cleanup.txt': undefined }))
    expect(c).toHaveLength(1)
    expect(c[0]).toMatchObject({ ok: false })
    expect(c[0]!.detail).toMatch(/cleanup\.txt/)
  })
  it('red: a process left, no exit 0, or a root still there each fail the cleanup', () => {
    expect(get(judgeMacEvidence(files({ 'cleanup.txt': 'LEFT pid 9 started 1 cwd /x\n[exit 3]\n' })), /cleanup ended/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'cleanup.txt': 'cleanup: x\n' })), /cleanup ended/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'post.txt': gateText({ rootExists: true }) })), /root is gone/).ok).toBe(false)
  })
  it('red: a production process that changed with no deploy shape is a FAIL, not a void', () => {
    const after = gateText({ ps: PS_PROD.replace(/\n.*walnut-net serve/, '') })
    const c = get(judgeMacEvidence(files({ 'post.txt': after })), /production processes are the same/)
    expect(c.ok).toBe(false)
    expect(c.void).toBeUndefined()
  })
  it('a deploy of the production is VOID (never a pass, never a plain fail) when the shape file says so', () => {
    const shape = parseDeployShape('replaces {home}/.local/share/open-walnut/daemon/versions/*/daemon\nreplaces {home}/.local/share/open-walnut/net/bin/walnut-net\nreplaces /Applications/Walnut.app/Contents/MacOS/walnut-server')
    const swapped = PS_PROD.replace(/aaa111/g, 'bbb222').replace(/Thu Dec  3 08:00:00/, 'Thu Dec  4 11:00:00').replace(/Thu Dec  3 08:00:05/, 'Thu Dec  4 11:00:05').replace(/Thu Dec  3 08:01:00/, 'Thu Dec  4 11:00:10')
    const c = get(judgeMacEvidence(files({ 'post.txt': gateText({ ps: swapped }) }), { deploy: shape }), /deploy of the Mac's production/)
    expect(c).toMatchObject({ ok: false, void: true })
  })
  it('red: launchd gained a job, or LaunchAgents changed', () => {
    expect(get(judgeMacEvidence(files({ 'post.txt': gateText({ launchctl: '501\t0\tcom.rehearsal.x' }) })), /launchd/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'post.txt': gateText({ launchagents: 'total 16\nnew.plist' }) })), /launchd/).ok).toBe(false)
  })
  it('red: the production\'s port changed, or a port of the run is still listening', () => {
    expect(get(judgeMacEvidence(files({ 'post.txt': gateText({ listeners: 'p101\nn127.0.0.1:50123' }) })), /ports 3456/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'post.txt': gateText({ listeners: 'p110\nn127.0.0.1:3456\nn*:3457\np101\nn127.0.0.1:50123\np9\nn127.0.0.1:41001' }) })), /ports 3456/).ok).toBe(false)
  })
  it('red: a dialog or sound program that was not there at the gate', () => {
    const after = gateText({ ps: `${PS_PROD}\n  900   1 Thu Dec  4 11:30:00 2026   501 ??       /usr/bin/afplay x.aiff` })
    expect(get(judgeMacEvidence(files({ 'post.txt': after })), /dialog or sound/).ok).toBe(false)
  })
  it('red: a file of unknown source written, and a walk that timed out', () => {
    expect(get(judgeMacEvidence(files({ 'written-since.txt': 'f /Users/sam/.config/x/leak.txt\n' })), /wrote nothing/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'written-since.txt': 'written-since: /private/tmp timed out after 60 s: the list of /private/tmp is partial\n' })), /wrote nothing/).ok).toBe(false)
  })
  it('red: a gate that was not go at the start fails the run\'s record', () => {
    expect(get(judgeMacEvidence(files({ 'preflight.txt': gateText({ hold: 'x' }), 'post.txt': gateText({ hold: 'x' }) })), /gate of this run/).ok).toBe(false)
  })
})
