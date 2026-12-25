/**
 * Where the evidence of a Mac run may be (never in a repository: nat.txt holds the Mac's addresses), a guard over this repo's
 * own tracked files that goes red when such a file appears, and what the operator's saved after-state says
 * (scripts/leader-switch/mac-evidence.ts, real/mac/judge-evidence.ts).
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { evidenceInRepo, judgeMacEvidence, judgeSandboxDenials, trackedEvidenceProblems, unattributedLines } from '../../scripts/leader-switch/mac-evidence.js'
import { parseDeployShape } from '../../scripts/leader-switch/mac-judge.js'
import { SELFTEST_CHECKS } from '../../scripts/leader-switch/mac-sandbox.js'
import { OPERATOR_STEP_WINDOW_S } from '../../scripts/leader-switch/mac-written.js'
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
    expect(judgeMacEvidence(files({ 'selftest.txt': st, 'sandbox-denials.txt': 'run denials: 0\nrun processes: 6\nrun processes recorded: 4\nrun processes by cwd: 2\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\nwindow: from 2026-12-05 12:00:00\nother sandboxed processes: 19085 denial(s) (not counted)\n', 'nat.txt': 'x: 3 connect(s); open: none' })).every((x) => x.ok)).toBe(true)
    expect(get(judgeMacEvidence(files({ 'selftest.txt': st.replace('PASS', 'FAIL') })), /self test/).ok).toBe(false)
    expect(get(judgeMacEvidence(files({ 'sandbox-denials.txt': 'run denials: 2\nrun processes: 6\nrun processes recorded: 4\nrun processes by cwd: 2\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\n' })), /sandbox denied/).ok).toBe(false)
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
  it('red: the FAIL names each production process that came or went (pid, start, program), compactly (run 31b55c printed none)', () => {
    const after = gateText({ ps: `${PS_PROD.replace(/\n.*walnut-net serve/, '')}\n  130     1 Thu Dec  4 11:00:00 2026   501 ??       /Applications/Walnut.app/Contents/MacOS/walnut-server --port 3457` })
    const c = get(judgeMacEvidence(files({ 'post.txt': after })), /production processes are the same/)
    expect(c.ok).toBe(false)
    expect(c.detail).toMatch(/no production-deploy shape was given/)
    expect(c.detail).toMatch(/went: pid 102 started (?:\S+Z|\S+ \S+ \(the Mac's local time\)) \/Users\/sam\/\.local\/share\/open-walnut\/net\/bin\/walnut-net/)
    expect(c.detail).toMatch(/came: pid 130 started (?:\S+Z|\S+ \S+ \(the Mac's local time\)) \/Applications\/Walnut\.app\/Contents\/MacOS\/walnut-server/)
    expect(c.detail.length).toBeLessThan(900)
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

describe('judgeMacEvidence: what the first real run (082512) judged wrongly, and what must stay red', () => {
  const before = gateText({ self: 4242 })
  const cleanup = 'cleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
  const files = (over: Record<string, string | undefined> = {}) => ({ 'preflight.txt': before, 'post.txt': before, 'cleanup.txt': cleanup, 'written-since.txt': '', ...over })
  const get = (checks: ReturnType<typeof judgeMacEvidence>, re: RegExp) => checks.find((c) => re.test(c.name))!
  const H = '/Users/sam'

  describe('written-since: the Mac\'s own land and deploy pipeline is a known source', () => {
    const wrote = (text: string) => get(judgeMacEvidence(files({ 'written-since.txt': text })), /wrote nothing/)
    it('its cache folders and the type-check records of this repo\'s tsc-done.sh are known', () => {
      const sha = 'a'.repeat(40)
      const c = wrote([`f ${H}/.cache/open-walnut/tsc-done/${sha}`, `f ${H}/.cache/open-walnut/tsc-done/pending/${sha}`, `f ${H}/.cache/walnut-cloud/land/pick.log`, `f ${H}/.cache/walnut-cloud/land/landed.tsv`, `f ${H}/.cache/walnut-cloud/deploy/20261205T205529Z-916452676a.log`, `f ${H}/.cache/walnut-cloud/follow/follow.log`, `f ${H}/.cache/walnut-cloud/gate/x`].join('\n'))
      expect(c.ok).toBe(true)
      expect(c.detail).toBe('7 known file(s)')
    })
    it('the pipeline folders run 312589 wrote beside a land (deep test, queue, scratch, host link and its relay) are known', () => {
      // The 12 pipeline paths of that run's written-since.txt, as they were (only the account name changed).
      const c = wrote([`f ${H}/.cache/walnut-cloud/deep/run.log`, `f ${H}/.cache/walnut-cloud/follow/round`, `f ${H}/.cache/walnut-cloud/gate/main-red.stamp`,
        `f ${H}/.cache/walnut-cloud/gate/slots/17/pid`, `f ${H}/.cache/walnut-cloud/link-relay/alive`, `f ${H}/.cache/walnut-cloud/link-relay/calls.log`,
        `f ${H}/.cache/walnut-cloud/link-relay/lock/pid`, `f ${H}/.cache/walnut-cloud/link/clouddev.relay`, `f ${H}/.cache/walnut-cloud/queue/take.Nj9Mh7`,
        `f ${H}/.cache/walnut-cloud/tmp/wc.2wHKJ0`, `o ${H}/.cache/walnut-cloud/link-relay/out/r-1796527282-6342-21934815.json`, `f ${H}/.cache/walnut-cloud/land/pick.log`].join('\n'))
      expect(c).toMatchObject({ ok: true, detail: '12 known file(s)' })
    })
    it('a link relay call file gone before its type was read (o) is the pipeline\'s; any other o, and one outside the relay\'s call folders, is not', () => {
      expect(wrote(`o ${H}/.cache/walnut-cloud/link-relay/out/r-1796527282-6342-21934815.json\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(true)
      expect(wrote(`o ${H}/.cache/walnut-cloud/link-relay/sock\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(false)
      expect(wrote(`o ${H}/.cache/walnut-cloud/gate/r-1-2-3.json\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(false)
      expect(wrote(`o /Users/other/.cache/walnut-cloud/link-relay/out/r-1-2-3.json\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(false)
    })
    it('a file in a per-user temp folder is neither known nor a failure: each is named in a NOTE for a person (in-temp.txt)', () => {
      const t = ['f /var/folders/ph/qft0000gq/T/tmp.x3M4088jsE', 'f /var/folders/ph/qft0000gq/T/open-walnut-stage.1/runtime/0.6.42-6b/.walnut-runtime', `f ${H}/.cache/walnut-cloud/land/pick.log`].join('\n')
      const checks = judgeMacEvidence(files({ 'written-since.txt': t }))
      expect(get(checks, /wrote nothing/)).toMatchObject({ ok: true, detail: '1 known file(s)' })
      const note = checks.find((c) => c.note && /per-user temp folder/.test(c.name))!
      expect(note.files).toHaveLength(2)
      expect(note.filesFile).toBe('in-temp.txt')
      expect(note.name).toContain("1 named like the Mac's own deploy (open-walnut-build, -stage, -dev-prod)")
      // A link there is the same case (run 6aeaf8: 437 links of the deploy's build clone read as of unknown source).
      const T = '/var/folders/ph/qft0000gq/T'
      const links = judgeMacEvidence(files({ 'written-since.txt': [`l ${T}/open-walnut-build.reuse/node_modules/a`, `l ${T}/open-walnut-build.reuse/node_modules/b`, `f ${H}/.cache/walnut-cloud/land/pick.log`].join('\n') }))
      expect(get(links, /wrote nothing/)).toMatchObject({ ok: true })
      expect(links.find((c) => c.note && /per-user temp folder/.test(c.name))!.name).toMatch(/in-temp\.txt: 2 named like the Mac's own deploy/)
      // Red: whatever carries a run's name there may be the run's own leftover, a file or a link: a FAIL that names it.
      for (const kind of ['f', 'l']) expect(wrote(`${kind} ${T}/wrb-ab12cd-x\nf ${H}/.cache/walnut-cloud/land/pick.log`), kind).toMatchObject({ ok: false, detail: expect.stringContaining('wrb-ab12cd-x') })
      // Not a temp folder: /var/folders/<a>/<b>/C (the cache) and a file of another shape stay of unknown source.
      expect(wrote(`f /var/folders/ph/qft0000gq/C/x\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(false)
    })
    it('every file only the operator\'s known-written list took as known is named in a NOTE (never the pipeline\'s own)', () => {
      const checks = judgeMacEvidence(files({ 'written-since.txt': `f /private/tmp/other-tool.log\nf ${H}/.cache/walnut-cloud/land/pick.log` }), { known: [/^\/private\/tmp\/other-tool\.log$/] })
      expect(get(checks, /wrote nothing/).ok).toBe(true)
      const note = checks.find((c) => c.note && /known-written list/.test(c.name))!
      expect(note.files).toEqual(['/private/tmp/other-tool.log'])
      expect(note.name).toMatch(/^mac: 1 file\(s\) written outside the root were taken as another program's/)
      expect(judgeMacEvidence(files({ 'written-since.txt': `f ${H}/.cache/walnut-cloud/land/pick.log` })).some((c) => c.note && /known-written list/.test(c.name))).toBe(false)
    })
    it('the script\'s count of the land\'s checkout is known beside the land\'s own log, and says how many were counted', () => {
      const c = wrote([`k ${H}/.cache/walnut-cloud/land/push-repo 311`, `f ${H}/.cache/walnut-cloud/land/pick.log`].join('\n'))
      expect(c).toMatchObject({ ok: true, detail: '1 known file(s), the land\'s checkout counted (311 file(s))' })
    })
    it('red: a count of the land\'s checkout with no land log written in the window is of unknown source (any count once passed)', () => {
      const c = wrote([`k ${H}/.cache/walnut-cloud/land/push-repo 3`, `f ${H}/.cache/walnut-cloud/gate/x`].join('\n'))
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/no land or push log in the window/)
    })
    it('the follower\'s count of push tries backs the count too (run 6960f5: the Mac\'s main pushed with no land)', () => {
      const c = wrote([`k ${H}/.cache/walnut-cloud/land/push-repo 4`, `f ${H}/.cache/walnut-cloud/follow/push-tries`].join('\n'))
      expect(c.ok).toBe(true)
    })
    it('red: another file of the follower (its log, its round, the mark it touches also when it then skips the push) backs no count', () => {
      for (const f of ['follow/follow.log', 'follow/round', 'follow/push-tried', 'follow/push-tries.old']) expect(wrote([`k ${H}/.cache/walnut-cloud/land/push-repo 4`, `f ${H}/.cache/walnut-cloud/${f}`].join('\n')).ok, f).toBe(false)
    })
    it('red: the script\'s note that the count was cut short by its bound fails', () => {
      expect(wrote([`k ${H}/.cache/walnut-cloud/land/push-repo 3`, `f ${H}/.cache/walnut-cloud/land/pick.log`, `written-since: ${H}/.cache/walnut-cloud/land/push-repo timed out after 60 s: the count of ${H}/.cache/walnut-cloud/land/push-repo is partial`].join('\n')).ok).toBe(false)
    })
    it.each([
      ['another folder of ~/.cache/walnut-cloud', `f ${H}/.cache/walnut-cloud/other/x`],
      ['a file right in ~/.cache/walnut-cloud', `f ${H}/.cache/walnut-cloud/x`],
      ['a folder whose name only starts like the link relay\'s', `f ${H}/.cache/walnut-cloud/link-relayx/x`],
      ['another cache folder', `f ${H}/.cache/other/x`],
      ['a file of tsc-done that is not a commit\'s record', `f ${H}/.cache/open-walnut/tsc-done/notes.txt`],
      ['a path that climbs out of the pipeline folder', `f ${H}/.cache/walnut-cloud/land/../../../.ssh/id`],
      ['a pipeline folder of another account', `f /Users/other/.cache/walnut-cloud/land/x`],
      ['a file of the land\'s checkout listed (the script counts it: a listed one is not the script\'s)', `f ${H}/.cache/walnut-cloud/land/push-repo/a.ts`],
      ['a count line of another folder', `k ${H}/.cache/walnut-cloud/tmp 3`],
      ['a count line of a folder the script no longer counts', `k ${H}/.cache/walnut-cloud/land 3`],
      ['a count line with extra words', `k ${H}/.cache/walnut-cloud/land/push-repo 3 and ${H}/.ssh`],
      ['a symlink written in a pipeline folder (the script lists links as l; patterns match files only)', `l ${H}/.cache/walnut-cloud/land/link`],
      ['the account\'s ~/.ssh', `f ${H}/.ssh/known_hosts`],
      ['a file under ~/.open-walnut', `f ${H}/.open-walnut/config.yaml`],
    ])('red: %s is still a file of unknown source', (_n, line) => { expect(wrote(`${line}\nf ${H}/.cache/walnut-cloud/land/pick.log`).ok).toBe(false) })
    it('red: a list the host cut fails even when its mark sits on a line the patterns know (a cut once only changed the message)', () => {
      const c = wrote(`f ${H}/.cache/walnut-cloud/land/pick.log \u2026 [Walnut cut: 16623 more characters]`)
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/host cut the list/)
    })
    it('red: a list the host cut (its start is lost) fails and says so, even when every line that is left is known', () => {
      const c = wrote([`\u2026 [Walnut cut: 16623 more characters]`, `f ${H}/.cache/walnut-cloud/land/pick.log`].join('\n'))
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/host cut the list/)
    })
  })

  describe('the sandbox verdict is of the run\'s own processes and the self test\'s; the unattributed denials are a note', () => {
    const sb = (text: string) => get(judgeMacEvidence(files({ 'sandbox-denials.txt': text })), /sandbox denied/)
    const text = (o: { run?: number; procs?: number; recorded?: number | null; cwd?: number; loose?: number; self?: number }) => [`run denials: ${o.run ?? 0}`, `run processes: ${o.procs ?? 9}`, ...(o.recorded === null ? [] : [`run processes recorded: ${o.recorded ?? 7}`]), `run processes by cwd: ${o.cwd ?? 2}`, `unattributed run-shaped denials of production paths or ports: ${o.loose ?? 0}`, `self test denials seen: ${o.self ?? 3}`, 'other sandboxed processes: 19085 denial(s) (not counted)'].join('\n')
    it('passes with no denial of a listed process and the self test\'s seen, whatever the other apps\' sandboxes denied', () => { expect(sb(text({})).ok).toBe(true) })
    it('red: one denial of a process of the run, with its lines', () => { expect(sb(`${text({ run: 1 })}\nSandbox: bun(12) deny(1) file-read-data /Users/sam/.ssh/id\n`).ok).toBe(false) })
    it('a run-shaped process no pid list holds (the person\'s own sandboxed session, another app\'s sandbox-exec) denied a production path is a NOTE, never a failure', () => {
      const checks = judgeMacEvidence(files({ 'sandbox-denials.txt': text({ loose: 3 }) }), { runPorts: [] })
      expect(get(checks, /sandbox denied/)).toMatchObject({ ok: true })
      expect(checks.filter((c) => !c.ok)).toEqual([])
      const note = checks.find((c) => c.note)!
      expect(note).toMatchObject({ ok: true, name: 'mac: 3 sandbox denial(s) of processes outside the run\'s pid list on production paths (a person reads them: unattributed.txt)' })
      expect(judgeSandboxDenials(text({ loose: 3 }))).toMatchObject({ ok: true, unattributed: 3 })
      // No unattributed denial, no note of them (the other programs' count has its own note).
      expect(judgeMacEvidence(files({ 'sandbox-denials.txt': text({}) })).some((c) => c.note && /production paths/.test(c.name))).toBe(false)
    })
    it('red: a denial of the run\'s own pid stays a failure, with or without unattributed ones beside it', () => {
      expect(sb(text({ run: 1 })).ok).toBe(false)
      const c = get(judgeMacEvidence(files({ 'sandbox-denials.txt': text({ run: 2, loose: 5 }) })), /sandbox denied/)
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/2 denial\(s\) of 9 run process/)
    })
    it('lists the unattributed lines (raw, at most 50, each cut at 300 letters) for unattributed.txt, and none when there are none', () => {
      const lines = Array.from({ length: 60 }, (_, i) => `Sandbox: sh(${i}) deny(1) file-read-data /Users/sam/.claude/x${i}${'y'.repeat(i === 0 ? 400 : 0)}`)
      const t = `${text({ loose: 60 })}\n--- the run's denials\nSandbox: bun(4101) deny(1) file-read-data /x\n--- unattributed run-shaped denials\n${lines.join('\n')}\n`
      const out = unattributedLines(t)
      expect(out).toHaveLength(50)
      expect(out[0]).toHaveLength(300)
      expect(out[1]).toBe('Sandbox: sh(1) deny(1) file-read-data /Users/sam/.claude/x1')
      expect(out.join('\n')).not.toContain('bun(4101)')
      expect(unattributedLines(text({}))).toEqual([])
      expect(unattributedLines(`${text({})}\n--- the run's denials\nSandbox: bun(1) deny(1) x\n`)).toEqual([])
    })
    it('judge-evidence.ts prints the NOTE (exit 0) and writes unattributed.txt (mode 600) with the lines; none written when there are none', () => {
      const dir = tmp()
      const t = `${text({ loose: 2 })}\n--- unattributed run-shaped denials\nSandbox: sh(1) deny(1) file-read-data /Users/sam/.claude/a\nSandbox: git(2) deny(1) file-read-data /Users/sam/.ssh/b\n`
      for (const [n, v] of Object.entries(files({ 'sandbox-denials.txt': t }))) if (v !== undefined) fs.writeFileSync(path.join(dir, n), v)
      const r = spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/judge-evidence.ts'), dir, '--run-ports', 'none'], { encoding: 'utf8' })
      // What leaves the Mac is the status and the stable id; the whole line stays in judge.txt there.
      expect(r.stdout).toContain('NOTE  unattributed-denials\n')
      expect(r.stdout).not.toMatch(/^FAIL/m)
      expect(r.stdout).not.toContain('/Users/sam')
      expect(fs.readFileSync(path.join(dir, 'judge.txt'), 'utf8')).toContain('NOTE  mac: 2 sandbox denial(s) of processes outside the run\'s pid list on production paths (a person reads them: unattributed.txt)\n')
      expect(fs.readFileSync(path.join(dir, 'unattributed.txt'), 'utf8')).toBe('Sandbox: sh(1) deny(1) file-read-data /Users/sam/.claude/a\nSandbox: git(2) deny(1) file-read-data /Users/sam/.ssh/b\n')
      expect(fs.statSync(path.join(dir, 'unattributed.txt')).mode & 0o777).toBe(0o600)
      const dir2 = tmp()
      for (const [n, v] of Object.entries(files({ 'sandbox-denials.txt': text({}) }))) if (v !== undefined) fs.writeFileSync(path.join(dir2, n), v)
      spawnSync(process.execPath, [path.join(REPO, 'scripts/leader-switch/real/mac/judge-evidence.ts'), dir2, '--run-ports', 'none'], { encoding: 'utf8' })
      expect(fs.existsSync(path.join(dir2, 'unattributed.txt'))).toBe(false)
    })
    it('red: none of the self test\'s own denials seen: the log reading is blind, so a 0 means nothing', () => {
      const c = sb(text({ self: 0 }))
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/cannot be trusted/)
    })
    it('red: the old whole-Mac count has no run denials in it (it cannot say what the run did)', () => { expect(sb('denials: 0').ok).toBe(false) })
    it('red: an older sandbox-denials.sh without the unattributed and self test counts', () => { expect(sb('run denials: 0\nrun processes: 9\nother sandboxed processes: 1 denial(s) (not counted)\n').ok).toBe(false) })
    it('red: no recorded pid is the empty case, whatever the count by cwd (the ssh master and the broker live in the root, unsandboxed)', () => {
      const r = sb(text({ procs: 2, recorded: 0, cwd: 2 }))
      expect(r.ok).toBe(false)
      expect(r.detail).toMatch(/the run recorded no pid of its own \(2 by their cwd only\)/)
      expect(sb(text({ recorded: null })).ok).toBe(false)
      expect(sb(text({ recorded: null })).detail).toMatch(/no count of the recorded run processes/)
    })
    it('red: a count of 0 over an empty pid list means nothing', () => {
      expect(sb(text({ procs: 0 })).ok).toBe(false)
      expect(sb('run denials: 0\n').ok).toBe(false)
    })
  })

  describe('written-since: the quiet window\'s files are a note only within the window; every file of unknown source shows its mtime', () => {
    // Every time here is the fixture's own: a window from T to OFF, files written at times computed from them and the margin.
    const T = 1796677800
    const OFF = T + 1200
    const W = OPERATOR_STEP_WINDOW_S
    const STEPS = `operator-step quiet-on ${T}\noperator-step quiet-off ${OFF}\n`
    const wrote = (text: string, steps: string | null = STEPS, post?: string) => judgeMacEvidence(files({ 'written-since.txt': text, ...(steps === null ? {} : { 'operator-steps.txt': steps }), ...(post ? { 'post.txt': post } : {}) }))
    const OP = [`${H}/.cache/walnut-cloud/quiet/window.deploy`, `${H}/.cache/walnut-cloud/quiet/window`, `${H}/.config/walnut/hold`]
    const noteOf = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /operator's own quiet window/.test(x.name))
    it('the window\'s files written within it (window.deploy holding a deploy mid-window, run 31b55c 21:12), at its edges and margins, are a NOTE', () => {
      const c = wrote([`f ${Math.floor((T + OFF) / 2)} ${OP[0]}`, `f ${OFF + W} ${OP[1]}`, `f ${T - W} ${OP[2]}`].join('\n'))
      expect(get(c, /wrote nothing/).ok).toBe(true)
      expect(noteOf(c)).toMatchObject({ ok: true, filesFile: 'operator-written.txt' })
      expect(noteOf(c)!.files).toHaveLength(3)
    })
    it('with no quiet-off line the window runs to the post gate\'s now_ms', () => {
      const late = T + 3000
      const post = gateText({ self: 4242, nowMs: (late + 10) * 1000 })
      expect(get(wrote(`f ${late} ${OP[0]}`, `quiet-on ${T}\n`, post), /wrote nothing/).ok).toBe(true)
      expect(get(wrote(`f ${late + 10 + W + 1} ${OP[0]}`, `quiet-on ${T}\n`, post), /wrote nothing/).ok).toBe(false)
    })
    it.each<[string, string, string | null]>([
      ['with no operator-steps.txt', `f ${T + 2} ${OP[0]}`, null],
      ['after the window closed (quiet-off plus the margin)', `f ${OFF + W + 1} ${OP[1]}`, STEPS],
      ['before the window opened (quiet-on minus the margin)', `f ${T - W - 1} ${OP[2]}`, STEPS],
      ['with a quiet-off but no quiet-on', `f ${T + 2} ${OP[0]}`, `quiet-off ${OFF}\n`],
    ])('red: a quiet window\'s file %s stays of unknown source, and says the window rule', (_n, line, steps) => {
      const c = get(wrote(line, steps), /wrote nothing/)
      expect(c.ok).toBe(false)
      expect(c.detail).toContain(`a file of the quiet window, but not written within a quiet window of operator-steps.txt (quiet-on to quiet-off, ${W} s either side)`)
    })
    it('red: a quiet window\'s file with no mtime (an older list) stays of unknown source, and says its time cannot be matched', () => {
      const c = get(wrote(`f ${OP[0]}`), /wrote nothing/)
      expect(c.ok).toBe(false)
      expect(c.detail).toContain('a file of the quiet window with no mtime in the list: its time cannot be matched with the window')
    })
    it('the deploy freeze\'s file is not taken by any rule (written-since.sh prunes its folder): a listed one stays of unknown source', () => {
      expect(get(wrote(`f ${T} ${H}/.local/state/open-walnut/deploy-queue/freeze`, `${STEPS}freeze-start ${T}\n`), /wrote nothing/).ok).toBe(false)
    })
    it.each([
      ['another file of the quiet folder', `f ${T} ${H}/.cache/walnut-cloud/quiet/other`],
      ['a file below the quiet window', `f ${T} ${H}/.cache/walnut-cloud/quiet/window/x`],
      ['another file of ~/.config/walnut', `f ${T} ${H}/.config/walnut/hold.bak`],
      ['a hold file of another home', `f ${T} /Users/other/.config/walnut/hold`],
      ['the push lock (another program, not the operator\'s step)', `f ${T} ${H}/.cache/walnut-cloud/push.lock/pid`],
    ])('red: %s stays of unknown source, with no window text', (_n, line) => {
      const c = get(wrote(line), /wrote nothing/)
      expect(c.ok).toBe(false)
      expect(c.detail).not.toContain('quiet window')
    })
    it('a file of unknown source is printed with the mtime on its own line (`f|l <mtime> <path>`); an `o` line and an older line say mtime unknown', () => {
      const t = [`f 1796677962 ${H}/.cache/gh/run-log-1.zip`, `f ${H}/.cache/walnut-cloud/push.lock/pid`, `o ${H}/.cache/gone.tmp`].join('\n')
      const c = get(wrote(t), /wrote nothing/)
      expect(c.ok).toBe(false)
      expect(c.detail).toMatch(/^3 of unknown source: /)
      expect(c.detail).toContain(`${H}/.cache/gh/run-log-1.zip (mtime 2026-12-07T21:12:42Z)`)
      expect(c.detail).toContain(`${H}/.cache/walnut-cloud/push.lock/pid (mtime unknown)`)
      expect(c.detail).toContain(`${H}/.cache/gone.tmp (type o) (mtime unknown)`)
      expect(get(wrote(`f 1796677962 ${H}/.cache/walnut-cloud/deploy/d.log`), /wrote nothing/).ok).toBe(true)
    })
  })

  describe('the sandbox denials of other programs are a note, never the run\'s', () => {
    it('counts the other sandboxed processes\' denials in a NOTE', () => {
      const t = 'run denials: 0\nrun processes: 4\nrun processes recorded: 4\nrun processes by cwd: 0\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\nwindow: from 2026-12-07 13:10:41\nother sandboxed processes: 109 denial(s) (not counted)\n'
      const c = judgeMacEvidence(files({ 'sandbox-denials.txt': t }))
      expect(get(c, /sandbox denied nothing/).ok).toBe(true)
      expect(c.find((x) => x.note && /109 sandbox denial\(s\) of other programs/.test(x.name))).toBeDefined()
    })
  })

  describe('the denials of the rehearsal\'s own checks (lsof reading the production\'s processes) are a note, never the run\'s (Mac run c7a0ba)', () => {
    it('red: names their count in a NOTE; the run\'s denials still pass or fail alone', () => {
      const t = 'run denials: 0\nrun processes: 4\nrun processes recorded: 4\nrun processes by cwd: 0\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\nwindow: from 2026-12-08 08:10:26\nother sandboxed processes: 0 denial(s) (not counted)\nthe run\'s own checks (lsof) reading other processes\' file metadata: 83 denial(s) of 3 lsof run(s) (not counted)\n'
      const c = judgeMacEvidence(files({ 'sandbox-denials.txt': t }))
      expect(get(c, /sandbox denied nothing/).ok).toBe(true)
      expect(c.find((x) => x.note && /83 denial\(s\) of the rehearsal's own checks \(3 lsof run\(s\)/.test(x.name))).toBeDefined()
      const bad = judgeMacEvidence(files({ 'sandbox-denials.txt': t.replace('run denials: 0', 'run denials: 1') }))
      expect(get(bad, /sandbox denied nothing/).ok).toBe(false)
    })
  })

  describe('the denials of a listed pid by another process (a pid the Mac reused, review r2 M1) are a note, never the run\'s', () => {
    it('red: names their count in a NOTE that points at their lines; the run\'s denials still pass or fail alone', () => {
      const t = 'run denials: 0\nrun processes: 9\nrun processes recorded: 9\nrun processes by cwd: 0\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\nwindow: from 2026-12-08 08:10:26\nother sandboxed processes: 0 denial(s) (not counted)\ndenials of a listed pid by another process (another name, or before that pid\'s start: not counted): 4\n'
      const c = judgeMacEvidence(files({ 'sandbox-denials.txt': t }))
      expect(get(c, /sandbox denied nothing/).ok).toBe(true)
      expect(c.find((x) => x.note && /^mac: 4 denial\(s\) of a pid the run listed, by another process .*sandbox-denials\.txt/.test(x.name))).toBeDefined()
      expect(judgeMacEvidence(files({ 'sandbox-denials.txt': t.replace(/: 4\n$/, ': 0\n') })).find((x) => /pid the run listed, by another/.test(x.name))).toBeUndefined()
      expect(get(judgeMacEvidence(files({ 'sandbox-denials.txt': t.replace('run denials: 0', 'run denials: 1') })), /sandbox denied nothing/).ok).toBe(false)
    })
  })

  describe('launchd: only the Spotlight workers that come and go are ignored', () => {
    const lc = (text: string, after: string) => get(judgeMacEvidence(files({ 'preflight.txt': gateText({ launchctl: text }), 'post.txt': gateText({ launchctl: after }) })), /launchd/)
    const base = '501\t0\tcom.openwalnut.daemon\n-\t0\tcom.apple.mdworker.shared\n-\t0\tcom.apple.example'
    it('a mdworker.shared worker that appeared, one that went, and one whose pid changed are not a change', () => {
      const w1 = '70301\t0\tcom.apple.mdworker.shared.06000000-0200-0000-0000-000000000000'
      const w2 = '81576\t0\tcom.apple.mdworker.shared.0B000000-0200-0000-0000-000000000000'
      expect(lc(`${base}\n${w1}`, `${base}\n${w2}`).ok).toBe(true)
      expect(lc(base, `${base}\n${w1.replace('70301', '1')}\n${w2}`).ok).toBe(true)
    })
    it.each([
      ['a new job of any other name', '501\t0\tcom.rehearsal.x'],
      ['a new Spotlight job that is not a shared worker', '9\t0\tcom.apple.mdworker.mail.06000000-0200-0000-0000-000000000000'],
      ['a shared worker label with something after the uuid', '9\t0\tcom.apple.mdworker.shared.06000000-0200-0000-0000-000000000000.x'],
      ['a lookalike that is not com.apple', '9\t0\tcom.evil.mdworker.shared.06000000-0200-0000-0000-000000000000'],
    ])('red: %s is a change', (_n, line) => { expect(lc(base, `${base}\n${line}`).ok).toBe(false) })
    it('the single.<arch> workers with a UUID tail (run 31b55c: two came) are not a change either', () => {
      const s1 = '-\t0\tcom.apple.mdworker.single.arm64.0B000000-0700-0000-0000-000000000000'
      const s2 = '-\t0\tcom.apple.mdworker.single.arm64.0D000000-0000-0000-0000-000000000000'
      expect(lc(base, `${base}\n${s1}\n${s2}`).ok).toBe(true)
      expect(lc(`${base}\n${s1}`, base).ok).toBe(true)
      expect(lc(base, `${base}\n-\t0\tcom.apple.mdworker.single.x86_64.0B000000-0700-0000-0000-000000000000`).ok).toBe(true)
    })
    it.each([
      ['a single worker with no arch', '-\t0\tcom.apple.mdworker.single.0B000000-0700-0000-0000-000000000000'],
      ['a single worker of an arch that is not one', '-\t0\tcom.apple.mdworker.single.evil.0B000000-0700-0000-0000-000000000000'],
      ['a single worker with no UUID tail', '-\t0\tcom.apple.mdworker.single.arm64'],
      ['a single worker with something after the UUID', '-\t0\tcom.apple.mdworker.single.arm64.0B000000-0700-0000-0000-000000000000.x'],
      ['another mdworker family', '-\t0\tcom.apple.mdworker.sizing.arm64.0B000000-0700-0000-0000-000000000000'],
    ])('red: %s is a change', (_n, line) => { expect(lc(base, `${base}\n${line}`).ok).toBe(false) })
    it('red: the plain com.apple.mdworker.shared job gone is a change', () => { expect(lc(base, base.replace('-\t0\tcom.apple.mdworker.shared\n', '')).ok).toBe(false) })
    it('a job that kept its label but whose pid or status changed is the system\'s own (run 312589: com.apple.iCloudHelper ended), listed only', () => {
      const c = lc(`${base}\n87175\t0\tcom.apple.iCloudHelper`, `${base}\n-\t0\tcom.apple.iCloudHelper`)
      expect(c.ok).toBe(true)
      expect(c.detail).toMatch(/com\.apple\.iCloudHelper \(87175 0 -> - 0\)/)
    })
    it('red: a kept job that ended with an error it did not have, and any change of a job named Walnut, are a change', () => {
      const failed = lc(`${base}\n-\t0\tcom.example.agent`, `${base}\n-\t78\tcom.example.agent`)
      expect(failed.ok).toBe(false)
      expect(failed.detail).toMatch(/failed or a Walnut job: com\.example\.agent \(- 0 -> - 78\)/)
      expect(lc(`${base}\n-\t-\tcom.example.agent`, `${base}\n-\t1\tcom.example.agent`).ok).toBe(false)
      expect(lc(`${base}\n501\t0\tcom.example.walnut.helper`, `${base}\n502\t0\tcom.example.walnut.helper`).ok).toBe(false)
      expect(lc(base, base.replace('501\t0\tcom.openwalnut.daemon', '777\t0\tcom.openwalnut.daemon')).ok).toBe(false)
      // An error it had before and has again, with a new pid, is the system's own.
      expect(lc(`${base}\n5\t78\tcom.example.agent`, `${base}\n6\t78\tcom.example.agent`).ok).toBe(true)
    })
    describe('an application the person opened or quit (launchd application.* GUI labels, run c7a0ba)', () => {
      // The shape of run c7a0ba's lines, every app name made up (com.example.*).
      const APPS = [
        '14348\t0\tapplication.com.example.Snap.1952260104.1952260109',
        '17862\t0\tapplication.com.example.Launcher.2492289514.2492289568',
        '2294\t0\tapplication.com.local.walnut-desktop.2512119038.2512119919',
        '42360\t0\tapplication.com.example.Chat.943781605.943781610',
        '63115\t0\tapplication.com.example.Music.2484336885.2484339009',
        '38739\t0\tcom.open-walnut.dev-prod',
        '6342\t0\tcom.walnut-cloud.queue',
      ].join('\n')
      const before = `${base}\n${APPS}`
      const apps = (t: string, after: string) => judgeMacEvidence(files({ 'preflight.txt': gateText({ launchctl: t }), 'post.txt': gateText({ launchctl: after }) }))
      const appNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /application\(s\) opened or quit/.test(x.name))
      it('red: an application that quit (its label gone) or reopened (its pid changed) is a NOTE naming each, not a launchd change', () => {
        const after = before.replace(/\n42360\t0\tapplication\.com\.example\.Chat[^\n]*/, '').replace('63115\t0\tapplication.com.example.Music', '70001\t0\tapplication.com.example.Music')
        const c = apps(before, after)
        expect(get(c, /launchd/).ok).toBe(true)
        const n = appNote(c)!
        expect(n).toBeDefined()
        expect(n.name).toContain('application.com.example.Chat.943781605.943781610 (gone)')
        expect(n.name).toContain('application.com.example.Music.2484336885.2484339009 (63115 0 -> 70001 0)')
        // An app the person opened (a new application.* label that is not Walnut's): a NOTE as well (review r1 B1; a dialog is newDialogs' check).
        const opened = apps(before, `${before}\n71000\t0\tapplication.com.example.NewApp.1.2`)
        expect(get(opened, /launchd/).ok).toBe(true)
        expect(appNote(opened)!.name).toContain('application.com.example.NewApp.1.2 (new)')
        // And one that ended with an error status: the person's app, a NOTE as well.
        expect(get(apps(before, before.replace('17862\t0\tapplication.com.example.Launcher', '-\t9\tapplication.com.example.Launcher')), /launchd/).ok).toBe(true)
      })
      it('red: the Walnut desktop program with another pid (run c7a0ba: 2294 -> 93212) or a new label of it, a new job that is no app, a non-application job gone, and a LaunchAgents change stay a FAIL', () => {
        const walnut = apps(before, before.replace('2294\t0\tapplication.com.local.walnut-desktop', '93212\t0\tapplication.com.local.walnut-desktop'))
        expect(get(walnut, /launchd/).ok).toBe(false)
        expect(get(walnut, /launchd/).detail).toMatch(/failed or a Walnut job: application\.com\.local\.walnut-desktop\.2512119038\.2512119919 \(2294 0 -> 93212 0\)/)
        expect(get(apps(before, before.replace(/\n2294\t0\tapplication\.com\.local\.walnut-desktop[^\n]*/, '')), /launchd/).ok).toBe(false)
        // A new label of Walnut's own (its desktop program started again under a new label) and any other new job stay a FAIL.
        const walnutNew = apps(before, `${before}\n71001\t0\tapplication.com.local.walnut-desktop.1.2`)
        expect(get(walnutNew, /launchd/).ok).toBe(false)
        expect(get(walnutNew, /launchd/).detail).toMatch(/new: application\.com\.local\.walnut-desktop\.1\.2/)
        expect(get(apps(before, `${before}\n-\t0\tcom.example.agent`), /launchd/).ok).toBe(false)
        expect(get(apps(before, before.replace(/\n6342\t0\tcom\.walnut-cloud\.queue/, '')), /launchd/).ok).toBe(false)
        const agents = judgeMacEvidence(files({ 'preflight.txt': gateText({ launchctl: before }), 'post.txt': gateText({ launchctl: before.replace('63115\t0\tapplication.com.example.Music', '70001\t0\tapplication.com.example.Music'), launchagents: 'com.example.new.plist' }) }))
        expect(get(agents, /launchd/).ok).toBe(false)
      })
    })
    it('red: a job that is gone, and one that is new, are named', () => {
      const gone = lc(`${base}\n87175\t0\tcom.apple.iCloudHelper`, base)
      expect(gone.ok).toBe(false)
      expect(gone.detail).toMatch(/gone: com\.apple\.iCloudHelper/)
      expect(lc(base, `${base}\n-\t0\tcom.rehearsal.y`).detail).toMatch(/new: com\.rehearsal\.y/)
    })
  })
})

