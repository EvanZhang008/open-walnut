/**
 * What the Mac rehearsal calls a change of the production's processes (production-watch.ts classifyProcs, mac-judge.ts gateJobPids,
 * mac-evidence.ts): the first real run (082512) failed "the production processes are the same" on 42 rows that were not the
 * production: the Mac's own land and deploy tool (`walnut-cloud`) and what it runs, git, an agent session's MCP server, and each gate's
 * own host_exec job. Their names hold "walnut", so the snapshot listed them as services. All rows below are made up (the shapes
 * are the ones the run's post.txt showed); the red controls are the production's own processes changing, which must stay a FAIL,
 * also when a deploy's pipeline started them.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { macWatch } from '../../scripts/leader-switch/mac-watch.js'
import { gateJobPids, heldByRunFreeze, judgeMacGate, parseDeployShape, parseGate, productionVerdict, snapshotFromRows, waitingDeployKeys } from '../../scripts/leader-switch/mac-judge.js'
import { parsePs } from '../../scripts/leader-switch/mac-proc.js'
import { classifyProcs, compareSnapshots, parseSnapshot } from '../../scripts/leader-switch/production-watch.js'
import { judgeMacEvidence } from '../../scripts/leader-switch/mac-evidence.js'
import { gateText, PS_PROD } from '../helpers/mac-fixtures.js'

const row = (pid: number, ppid: number, cmd: string, start = 'Thu Dec  4 10:00:00 2026') => `  ${pid}  ${ppid} ${start}   501 ??       ${cmd}`
/** The production as the real Mac shows it: the server binary, Walnut.app, the launcher, plus PS_PROD's daemon and walnut-net. */
const PROD = [
  PS_PROD,
  row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'),
  row(91, 1, '/Applications/Walnut.app/Contents/MacOS/Walnut --session-host -- /var/folders/xx/x', 'Thu Dec  3 08:02:10 2026'),
  row(38, 1, '/bin/sh /Users/sam/.local/state/open-walnut/service/walnut-launcher.sh', 'Thu Dec  3 08:00:30 2026'),
  row(60, 1, '/bin/bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud serve', 'Thu Dec  3 09:00:00 2026'),
].join('\n')
/** The gate's own host_exec job under the server (before): wrapper 800, the gate's shell 801 (its `$$`), its ps 802. */
const GATE_JOB = (a: number) => [
  row(a, 90, '/bin/sh -c x=$1; shift\\012exec 9>&2 2>/dev/null\\012trap : TERM\\012/bin/sh -c \'exec 2>&9 9>&-; exec "$@"\' walnut-detached "$@"', 'Thu Dec  4 11:00:00 2026'),
  row(a + 1, a, '/bin/bash -c if [ -n "${WALNUT_HOST_EXEC_PATH_FIRST:-}" ]; then PATH=x; fi; export ROOT=/private/tmp/wrb-x CD=dev', 'Thu Dec  4 11:00:00 2026'),
  row(a + 2, a + 1, 'ps -ax -o pid= -o ppid=', 'Thu Dec  4 11:00:01 2026'),
].join('\n')
/** What the Mac's own pipeline and agent sessions run during a run (the classes of the 42 rows). */
const TRANSIENT = [
  row(700, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud push-landed abc123 trunk', 'Thu Dec  4 11:01:00 2026'),
  row(701, 700, 'tee /Users/sam/.cache/walnut-cloud/land/push.out'),
  row(702, 700, 'git -C /Users/sam/.cache/walnut-cloud/land/push-run push origin abc:refs/heads/main'),
  row(703, 702, '/opt/homebrew/opt/git/libexec/git-core/git remote-https origin https://github.com/example/open-walnut.git'),
  row(704, 702, 'sh .husky/_/pre-push origin https://github.com/example/open-walnut.git'),
  row(705, 704, 'bash scripts/leak-scan/check-on-github.sh origin https://github.com/example/open-walnut.git'),
  row(710, 90, '/bin/bash /Users/sam/.local/bin/walnut-cloud link-relay --for 200'),
  row(711, 710, 'bun /opt/homebrew/bin/walnut tools call --json host_exec_read -'),
  row(720, 90, '/tmp/open-walnut/bin/walnut-core walnut mcp-server'),
  // The production's data sync: git, run by the server that holds 3456 (pid 110 in gateText's listeners).
  row(730, 110, '/opt/homebrew/opt/git/libexec/git-core/git remote-https origin https://walnut:NOT-A-REAL-KEY@data.example.test/git/data'),
  row(731, 730, '/opt/homebrew/opt/git/libexec/git-core/git send-pack --stateless-rpc --helper-status --thin https://walnut:NOT-A-REAL-KEY@data.example.test/git/data/ --stdin'),
  row(740, 1, '/Users/sam/.local/bin/claude -p --output-format stream-json'),
].join('\n')

const gateOf = (ps: string, self?: number) => gateText({ ps, ...(self === undefined ? {} : { self }) })
const cleanup = 'cleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
const files = (before: string, after: string) => ({ 'preflight.txt': before, 'post.txt': after, 'cleanup.txt': cleanup, 'written-since.txt': '' })
const production = (before: string, after: string) => judgeMacEvidence(files(before, after)).find((c) => /production processes are the same/.test(c.name))!
const snapOf = (ps: string) => snapshotFromRows(parsePs(ps), { uid: 501, selfPid: -1 })

describe('the production check of the evidence judge', () => {
  const before = gateOf(`${PROD}\n${GATE_JOB(800)}`, 801)
  it('passes when only the Mac\'s own pipeline, git helpers, an agent session\'s MCP server and the gate\'s own jobs came and went (the 42 rows of run 082512)', () => {
    const after = gateOf(`${PROD}\n${TRANSIENT}\n${GATE_JOB(900)}`, 901)
    expect(production(before, after)).toMatchObject({ ok: true })
  })
  it('every transient row is named in the diff as logged only, and none is an ABORT line', () => {
    const d = compareSnapshots(snapOf(`${PROD}\n${GATE_JOB(800)}`), snapOf(`${PROD}\n${TRANSIENT}\n${GATE_JOB(900)}`), { mac: true })
    expect(d.abort.filter((l) => /^\+ (700|701|702|703|704|705|710|711|720|730|731) /.test(l))).toEqual([])
    expect(d.lines.filter((l) => /^\+ (700|702|711|720|731) /.test(l))).toHaveLength(5)
    expect(d.lines.filter((l) => /^\+ (700|702|711|720|731) /.test(l)).every((l) => /logged only/.test(l))).toBe(true)
  })
  it.each([
    ['the 3456 server replaced (a new pid and start)', (ps: string) => ps.replace(row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'), row(95, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  5 21:00:00 2026'))],
    ['the server gone', (ps: string) => ps.replace(row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'), '')],
    ['the daemon replaced', (ps: string) => ps.replace(/aaa111/g, 'bbb222').replace('Thu Dec  3 08:00:00', 'Thu Dec  5 21:00:00')],
    ['walnut-net gone', (ps: string) => ps.replace(/\n.*walnut-net serve/, '')],
    ['Walnut.app restarted', (ps: string) => ps.replace(row(91, 1, '/Applications/Walnut.app/Contents/MacOS/Walnut --session-host -- /var/folders/xx/x', 'Thu Dec  3 08:02:10 2026'), row(92, 1, '/Applications/Walnut.app/Contents/MacOS/Walnut --session-host -- /var/folders/xx/x', 'Thu Dec  5 21:00:00 2026'))],
    ['the launcher gone', (ps: string) => ps.replace(row(38, 1, '/bin/sh /Users/sam/.local/state/open-walnut/service/walnut-launcher.sh', 'Thu Dec  3 08:00:30 2026'), '')],
  ])('red: %s stays a FAIL, with every transient row there too', (_n, mutate) => {
    const after = gateOf(`${mutate(PROD)}\n${TRANSIENT}\n${GATE_JOB(900)}`, 901)
    expect(production(before, after).ok).toBe(false)
  })
  it('red: a new server started by the pipeline (its parent is walnut-cloud) is still a change of the production', () => {
    const started = row(750, 700, '/var/folders/xx/T/stage2/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  5 21:00:00 2026')
    const after = gateOf(`${PROD}\n${TRANSIENT}\n${started}\n${GATE_JOB(900)}`, 901)
    expect(production(before, after).ok).toBe(false)
  })
  it('red: an unknown Walnut-named process that appeared is still a change (only the named shapes are logged), with the production known or not; below the 3456 server it is the server\'s child, logged only (review r3 #1)', () => {
    const sync = (ppid: number) => row(760, ppid, '/Users/sam/bin/walnut-sync --watch', 'Thu Dec  5 21:00:00 2026')
    // Read more than ten minutes after it started: an unknown process counts as one that lasted (LASTING_S).
    const long = (g: string) => g.replace(/(@@ now_ms\n)\d+/, `$1${Date.parse('2026-12-05T23:00:00Z')}`)
    const after = gateOf(`${PROD}\n${sync(1)}\n${GATE_JOB(900)}`, 901)
    expect(production(long(before), after).ok).toBe(false)
    expect(judgeMacEvidence(files(long(before), after)).find((c) => c.note && /of other work came or went/.test(c.name))).toBeUndefined()
    // Below the 3456 server (pid 110 holds it): no resident and not of the production's shape, so logged only.
    expect(production(before, gateOf(`${PROD}\n${sync(110)}\n${GATE_JOB(900)}`, 901)).ok).toBe(true)
    // No port holder in either gate: the production is not known.
    const noHolder = (ps: string, self: number) => gateText({ ps, self, listeners: 'p101\nn127.0.0.1:50123' })
    expect(production(noHolder(`${PROD}\n${GATE_JOB(800)}`, 801), noHolder(`${PROD}\n${sync(1)}\n${GATE_JOB(900)}`, 901)).ok).toBe(false)
  })
  it('red: the data sync\'s git below the real holder of 3456 (pid 110), and an unknown program below the production daemon, are logged only (review r3 #1, #8)', () => {
    const sync = [row(770, 110, 'git -C /Users/sam/.open-walnut/data fetch origin', 'Thu Dec  5 21:00:00 2026'), row(771, 770, '/opt/homebrew/opt/git/libexec/git-core/git-remote-https origin https://data.example.test/walnut/data', 'Thu Dec  5 21:00:00 2026'), row(772, 101, '/Users/sam/bin/walnut-sync --once', 'Thu Dec  5 21:00:00 2026')]
    const after = gateOf(`${PROD}\n${sync.join('\n')}\n${GATE_JOB(900)}`, 901)
    expect(production(before, after)).toMatchObject({ ok: true })
    const d = compareSnapshots(snapOf(`${PROD}\n${GATE_JOB(800)}`), snapOf(`${PROD}\n${sync.join('\n')}`), { mac: true, production: new Set([110]) })
    for (const pid of [770, 771, 772]) expect(d.lines.find((l) => l.startsWith(`+ ${pid} `)), String(pid)).toMatch(/\[production-child, logged only\]/)
    const named = judgeMacEvidence(files(before, after)).find((c) => c.note && /child process\(es\) of the production server came or went/.test(c.name))!.files
    expect(named).toEqual(expect.arrayContaining([expect.stringMatching(/^came: pid 770 .*: a child of the production server \(pid 110\)/), expect.stringMatching(/^came: pid 772 .*: a child of the production daemon \(pid 101\)/)]))
    // A resident component or the production's own shape below either stays a change: walnut-net again below the daemon, a second server below the holder.
    for (const r of [row(773, 101, '/Users/sam/.local/share/open-walnut/net/bin/walnut-net serve', 'Thu Dec  5 21:00:00 2026'), row(774, 110, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 4000', 'Thu Dec  5 21:00:00 2026'), row(775, 101, '/Users/sam/.local/share/open-walnut/daemon/versions/bbb222/daemon --service', 'Thu Dec  5 21:00:00 2026')]) {
      expect(production(before, gateOf(`${PROD}\n${r}\n${GATE_JOB(900)}`, 901)).ok, r).toBe(false)
    }
  })
  it('red: a git or helper-shaped program whose parent is the daemon is not what hides the daemon itself changing', () => {
    const after = gateOf(`${PROD.replace(/aaa111/g, 'bbb222').replace('Thu Dec  3 08:00:00', 'Thu Dec  5 21:00:00')}\n${TRANSIENT}\n${GATE_JOB(900)}`, 901)
    expect(production(before, after).ok).toBe(false)
  })
  it('without the gate\'s own job (its self pid not printed) and no holder of a production port known, its rows are changes, as before: red-before for the gate-job part', () => {
    const noHolder = (ps: string, self?: number) => gateText({ ps, ...(self === undefined ? {} : { self }), listeners: 'p101\nn127.0.0.1:50123' })
    expect(production(noHolder(`${PROD}\n${GATE_JOB(800)}`), noHolder(`${PROD}\n${GATE_JOB(900)}`)).ok).toBe(false)
    expect(production(noHolder(`${PROD}\n${GATE_JOB(800)}`, 801), noHolder(`${PROD}\n${GATE_JOB(900)}`, 901)).ok).toBe(true)
    // With the holder known, the rows of a gate job whose self pid is not printed are no recognised kind (no task folder): a change.
    expect(production(gateOf(`${PROD}\n${GATE_JOB(800)}`), gateOf(`${PROD}\n${GATE_JOB(900)}`)).ok).toBe(false)
  })
})

describe('gateJobPids: the gate\'s own job, never the production that carried it', () => {
  it('lists the gate\'s shell, its wrapper above it and its ps, and stops at the server (gateOwnPids climbs to launchd and would hide the production)', () => {
    const g = parseGate(gateOf(`${PROD}\n${GATE_JOB(800)}`, 801))
    expect(gateJobPids(g).sort((a, b) => a - b)).toEqual([800, 801, 802])
  })
  it('never lists a process of the production\'s own shape, whatever its place above the gate', () => {
    const g = parseGate(gateOf(`${PROD}\n${GATE_JOB(800)}`, 801))
    for (const pid of [90, 91, 38, 101, 102]) expect(gateJobPids(g)).not.toContain(pid)
  })
  it('is empty for a gate from before the self pid was printed', () => { expect(gateJobPids(parseGate(gateOf(PROD)))).toEqual([]) })
})

describe('classifyProcs: each log-only class by its shape', () => {
  const classes = (ps: string) => classifyProcs(parseSnapshot(snapOf(ps)), { mac: true })
  it('walnut-cloud, what it runs, git helpers and the MCP server are logged only', () => {
    const c = classes(`${PROD}\n${TRANSIENT}`)
    for (const pid of [700, 701, 702, 703, 704, 705, 710, 711]) expect(c.get(pid)).toBe('pipeline')
    for (const pid of [720, 730, 731]) expect(c.get(pid)).toBe('helper')
  })
  it('the production\'s own processes stay services', () => {
    const c = classes(`${PROD}\n${TRANSIENT}`)
    for (const pid of [90, 91, 38, 101, 102]) expect(c.get(pid)).toBe('service')
  })
  it('a walnut-cloud path anywhere else, and a program that only mentions git, are not the pipeline or a helper', () => {
    const c = classes([PROD, row(770, 1, '/tmp/x/walnut-cloud serve'), row(771, 1, '/Users/sam/bin/walnut-gitlike --git'), row(772, 1, '/tmp/open-walnut/bin/walnut-core walnut web --port 3456')].join('\n'))
    for (const pid of [770, 771, 772]) expect(c.get(pid)).toBe('service')
  })
})

describe('a deploy of the Mac\'s production seen during the run is never logged only (review r1 finding 3)', () => {
  const before = gateOf(`${PROD}\n${GATE_JOB(800)}`, 801)
  const DEPLOY = [
    row(780, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy-landed 916452676a', 'Thu Dec  5 21:00:00 2026'),
    row(781, 780, 'bun /Users/sam/.cache/walnut-cloud/deploy/x/scripts/build-binary.ts --target darwin-arm64', 'Thu Dec  5 21:00:01 2026'),
    row(782, 780, 'git -C /Users/sam/.cache/walnut-cloud/deploy/x fetch', 'Thu Dec  5 21:00:02 2026'),
  ].join('\n')
  const shape = parseDeployShape('replaces {home}/.local/share/open-walnut/daemon/versions/*/daemon\nreplaces /var/folders/*/T/*/dist-bin/walnut-darwin-arm64\n')
  const ctx = { home: '/Users/sam', uid: '501' }
  const snap = (ps: string) => snapshotFromRows(parsePs(ps), { uid: 501, selfPid: -1 })
  it('the tool\'s deploy verbs and everything below them are the `deploy` class, its other verbs the pipeline, an unknown verb not logged at all', () => {
    const c = classifyProcs(parseSnapshot(snap([PROD, DEPLOY, row(790, 1, 'bash /Users/sam/.local/bin/walnut-cloud deploy'), row(791, 1, 'bash /Users/sam/.local/bin/walnut-cloud nuke-all'), row(792, 1, 'bash /Users/sam/.local/bin/walnut-cloud')].join('\n'))), { mac: true })
    for (const pid of [780, 781, 782, 790]) expect(c.get(pid)).toBe('deploy')
    for (const pid of [791, 792]) expect(c.get(pid)).not.toBe('pipeline')
    expect(c.get(60)).toBe('pipeline')
  })
  it('red: a deploy still building at the end (the production not replaced yet) is a VOID with the deploy shape, never the same (it once was logged only and passed)', () => {
    const v = productionVerdict(snap(PROD), [snap(`${PROD}\n${DEPLOY}`)], shape, ctx, true)
    expect(v.kind).toBe('void')
    const after = gateOf(`${PROD}\n${DEPLOY}\n${GATE_JOB(900)}`, 901)
    const c = judgeMacEvidence(files(before, after), { deploy: shape }).find((x) => /production processes|deploy of the Mac/.test(x.name))!
    expect(c).toMatchObject({ ok: false, void: true })
  })
  it('red: the same without a deploy shape is an ABORT that names the deploy', () => {
    const v = productionVerdict(snap(PROD), [snap(`${PROD}\n${DEPLOY}`)], null, ctx, true)
    expect(v.kind).toBe('abort')
    expect(v.why.join(' ')).toMatch(/deploy tool ran a deploy/)
    expect(production(before, gateOf(`${PROD}\n${DEPLOY}\n${GATE_JOB(900)}`, 901)).ok).toBe(false)
  })
  it('red: a deploy already under way at the gate and still there at the end is not the same either (the freeze did not hold)', () => {
    const v = productionVerdict(snap(`${PROD}\n${DEPLOY}`), [snap(`${PROD}\n${DEPLOY}`)], null, ctx, true)
    expect(v.kind).toBe('abort')
    expect(v.lines.some((l) => /^deploy under way: 780 /.test(l))).toBe(true)
  })
  it('a deploy that replaced the daemon and the server is still a VOID (its shape), with its tool\'s processes part of it', () => {
    const replaced = PROD.replace(row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'), row(95, 1, '/var/folders/xx/T/stage2/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  5 21:01:00 2026'))
    expect(productionVerdict(snap(PROD), [snap(`${replaced}\n${DEPLOY}`), snap(replaced)], shape, ctx, true).kind).toBe('void')
  })
})

describe('the gate waits while a deploy of the Mac\'s production is under way (review r2 finding 2)', () => {
  const DEPLOY_ROWS = [
    row(780, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy-landed 916452676a', 'Thu Dec  5 21:00:00 2026'),
    row(781, 780, 'bun /Users/sam/.cache/walnut-cloud/deploy/x/scripts/build-binary.ts --target darwin-arm64', 'Thu Dec  5 21:00:01 2026'),
  ].join('\n')
  const LAND_ROWS = [
    row(770, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud land abc123', 'Thu Dec  5 21:00:00 2026'),
    row(771, 770, 'git -C /Users/sam/.cache/walnut-cloud/land/x fetch', 'Thu Dec  5 21:00:01 2026'),
    row(772, 1, 'bash /Users/sam/.local/bin/walnut-cloud push-landed abc trunk', 'Thu Dec  5 21:00:02 2026'),
  ].join('\n')
  const gate = (ps: string) => judgeMacGate(parseGate(gateOf(`${PROD}\n${ps}\n${GATE_JOB(800)}`, 801)))
  it('red: a walnut-cloud deploy-landed row at the gate is a wait that names the deploy and says to read S1 again', () => {
    const v = gate(DEPLOY_ROWS)
    expect(v.verdict).toBe('wait')
    expect(v.wait).toHaveLength(2)
    expect(v.wait[0]).toMatch(/^a deploy of the Mac's production is under way: pid 780 bash \/Users\/sam\/\.local\/share\/walnut-clouddev\/walnut-cloud deploy-landed 916452676a; read S1 again when it ends$/)
    expect(v.wait[1]).toMatch(/pid 781 bun .*build-binary\.ts.*read S1 again/)
  })
  it('a land and a push-landed row only (the pipeline, never the production) is go', () => {
    expect(gate(LAND_ROWS)).toMatchObject({ verdict: 'go', wait: [] })
  })
  it('a quiet Mac is go; the gate\'s own job is never the deploy', () => { expect(gate('')).toMatchObject({ verdict: 'go', wait: [] }) })
  it('the evidence of a run whose gate saw a deploy that ended is not a VOID by itself once S1 is read again: the second gate is go and the production the same', () => {
    const quiet = gateOf(`${PROD}\n${GATE_JOB(800)}`, 801)
    const after = gateOf(`${PROD}\n${GATE_JOB(900)}`, 901)
    const c = judgeMacEvidence(files(quiet, after))
    expect(c.find((x) => /production processes are the same/.test(x.name))).toMatchObject({ ok: true })
    expect(c.find((x) => /gate of this run said go/.test(x.name))).toMatchObject({ ok: true })
    // The control: the first (deploy) gate used as the "before" is a wait.
    const first = gateOf(`${PROD}\n${DEPLOY_ROWS}\n${GATE_JOB(800)}`, 801)
    expect(judgeMacEvidence(files(first, after)).find((x) => /gate of this run said go/.test(x.name))).toMatchObject({ ok: false })
  })
})

describe('a deploy that waits in the Mac\'s deploy queue under this run\'s own freeze is no wait and no change (12-06 gate never said go)', () => {
  // Other tasks land on the Mac every ~20 minutes; each land leaves a `walnut-cloud deploy-landed` alive while it waits in the queue.
  // Under the run's freeze (F1: deploy-freeze.sh start 45 "leader-switch drill <run>") the runner's last line says it waits: production untouched.
  const DEPLOY_ROWS = row(780, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy-landed 916452676a trunk', 'Thu Dec  5 21:00:00 2026')
  const OURS = '2026-12-06T01:40:00Z deploys are frozen (leader-switch drill abc123): the deploy waits until 02:00Z'
  const BUILT = '2026-12-06T01:41:00Z the deploy\'s build is ready; it waits for a freeze (leader-switch drill abc123) to end at 2026-12-06T02:00:00Z'
  const ROOT = '/private/tmp/wrb-abc123'
  const gateFor = (ps: string, self: number, runner?: string, root: string | null = ROOT) => gateText({ ps, self, ...(root === null ? {} : { root }), ...(runner === undefined ? {} : { runner }) })
  const judge = (runner?: string, root?: string | null) => judgeMacGate(parseGate(gateFor(`${PROD}\n${DEPLOY_ROWS}\n${GATE_JOB(800)}`, 801, runner, root)))
  it('the gate reads the run root and the runner line (null in a gate from before them)', () => {
    const f = parseGate(gateFor(PROD, 801, OURS))
    expect(f.runner).toBe(OURS)
    expect(f.root).toBe(ROOT)
    expect(parseGate(gateText()).runner).toBeNull()
    expect(parseGate(gateText()).root).toBeNull()
  })
  it('a deploy-landed row with this run\'s freeze line (either of the two) is go, and the deploy is a note', () => {
    for (const line of [OURS, BUILT, OURS.replace(/^\S+ /, '')]) {
      const v = judge(line)
      expect(v).toMatchObject({ verdict: 'go', wait: [] })
      expect(v.notes.join('\n')).toMatch(/waits in the Mac's deploy queue under this run's freeze .*pid 780/)
    }
    // The run id may also come from the caller.
    expect(judgeMacGate(parseGate(gateFor(`${PROD}\n${DEPLOY_ROWS}\n${GATE_JOB(800)}`, 801, OURS, '/private/tmp/wrb-none')), { run: 'abc123' }).verdict).toBe('go')
  })
  it('red: another run\'s freeze, a deploy under way, an ended freeze, no runner part, or no run root is still a wait', () => {
    for (const line of [OURS.replace('abc123', 'ffff00'), BUILT.replace('abc123', 'abc1234'), '2026-12-06T01:42:00Z deploying 916452676a', '2026-12-06T01:43:00Z deployed 916452676a (production serves 916452676a)', '2026-12-06T01:44:00Z the freeze ended: production stops now', '', undefined]) {
      expect(judge(line).verdict, String(line)).toBe('wait')
      expect(judge(line).wait.join('\n')).toMatch(/a deploy of the Mac's production is under way: pid 780/)
    }
    expect(judge(OURS, '/private/tmp/wrb-none').verdict).toBe('wait')
    expect(judge(OURS, null).verdict).toBe('wait')
  })
  it('a production-shaped change is untouched: the freeze line never hides a busy machine or another run', () => {
    expect(judgeMacGate(parseGate(gateText({ ps: `${PROD}\n${DEPLOY_ROWS}\n${row(320, 1, 'bun run test:quick')}\n${GATE_JOB(800)}`, self: 801, root: ROOT, runner: OURS }))).verdict).toBe('wait')
  })
  const before = (runner?: string) => gateFor(`${PROD}\n${DEPLOY_ROWS}\n${GATE_JOB(800)}`, 801, runner)
  const after = (runner?: string, extra = '') => gateFor(`${PROD}\n${DEPLOY_ROWS}${extra}\n${GATE_JOB(900)}`, 901, runner)
  const NEW_LAND = `\n${row(785, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy-landed 0123456789 trunk', 'Thu Dec  5 21:20:00 2026')}`
  it('evidence: a deploy-landed row in the re-read S1 and in post, both with this run\'s freeze line, passes the production check (logged only)', () => {
    const c = judgeMacEvidence(files(before(OURS), after(BUILT)))
    expect(c.find((x) => /production processes are the same/.test(x.name))).toMatchObject({ ok: true })
    expect(c.find((x) => /gate of this run said go/.test(x.name))).toMatchObject({ ok: true })
    // A land that came during the run and waits in the queue at post (post's line is our freeze's) is the same.
    expect(production(before(OURS), after(OURS, NEW_LAND)).ok).toBe(true)
  })
  it('red: a "deploying" or "deployed" runner line in either snapshot, another run\'s freeze, or no runner line keeps it a change', () => {
    expect(production(before(OURS), after('2026-12-06T01:50:00Z deploying 916452676a')).ok).toBe(false)
    expect(production(before('2026-12-06T01:30:00Z deploying 916452676a'), after(OURS)).ok).toBe(false)
    expect(production(before(OURS), after('2026-12-06T01:50:00Z deployed 916452676a (production serves 916452676a)')).ok).toBe(false)
    expect(production(before(OURS.replace('abc123', 'ffff00')), after(OURS.replace('abc123', 'ffff00'))).ok).toBe(false)
    expect(production(before(), after()).ok).toBe(false)
    // A new land in post when only the before held: post's own line did not say it waits.
    expect(production(before(OURS), after('2026-12-06T01:50:00Z runner 4242 done: nothing waits', NEW_LAND)).ok).toBe(false)
  })
  it('red: the production replaced while the deploy waited is still a change, freeze line or not', () => {
    const replaced = PROD.replace(row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'), row(95, 1, '/var/folders/xx/T/stage2/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  5 21:01:00 2026'))
    expect(production(before(OURS), gateFor(`${replaced}\n${DEPLOY_ROWS}\n${GATE_JOB(900)}`, 901, OURS)).ok).toBe(false)
  })
  it('the driver\'s watcher: with the gate held, a queued deploy row in a later snapshot is logged only; a replaced server still is not', () => {
    const ctx = { home: '/Users/sam', uid: '501' }
    const b = snapOf(`${PROD}\n${DEPLOY_ROWS}`)
    expect(productionVerdict(b, [snapOf(`${PROD}\n${DEPLOY_ROWS}${NEW_LAND}`)], null, ctx, false, { before: true, later: [true] }).kind).toBe('same')
    expect(productionVerdict(b, [snapOf(`${PROD}\n${DEPLOY_ROWS}${NEW_LAND}`)], null, ctx, false).kind).toBe('abort')
    const noServer = PROD.replace(row(90, 1, '/var/folders/xx/T/stage/dist-bin/walnut-darwin-arm64 web --port 3456', 'Thu Dec  3 08:02:00 2026'), '')
    expect(productionVerdict(b, [snapOf(`${noServer}\n${DEPLOY_ROWS}`)], null, ctx, false, { before: true, later: [true] }).kind).toBe('abort')
  })
})

describe('only a deploy whose whole tree waits, judged with each snapshot\'s own runner line (review mxb7dpcu-6847: P1, P2, P3)', () => {
  // The real Mac at 00:24Z with a queued land: the tool's call (ppid 1), its deploy-committed.sh and tee, and a `sleep 3` (a new pid every 3 s).
  const ctx = { home: '/Users/sam', uid: '501' }
  const OURS = '2026-12-06T01:40:00Z deploys are frozen (leader-switch drill abc123): the deploy waits until 02:00Z'
  const ROOT = '/private/tmp/wrb-abc123'
  const QUEUED = [
    row(780, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy-landed 916452676a trunk', 'Thu Dec  5 21:00:00 2026'),
    row(781, 780, 'bash scripts/deploy-committed.sh 916452676a', 'Thu Dec  5 21:00:01 2026'),
    row(782, 780, 'tee /Users/sam/.cache/walnut-cloud/tmp/wc.deploy.Ab12', 'Thu Dec  5 21:00:01 2026'),
  ].join('\n')
  /** The queue's runner (setsid, ppid 1) in its frozen loop. */
  const RUNNER = row(770, 1, 'bash /Users/sam/src/q/scripts/deploy-committed.sh', 'Thu Dec  5 20:59:00 2026')
  const sleep = (pid: number, ppid: number, sec: string) => row(pid, ppid, `sleep ${ppid === 770 ? 5 : 3}`, `Thu Dec  5 21:3${sec} 2026`)
  const ps = (extra = '', s = '0:00') => `${PROD}\n${QUEUED}\n${RUNNER}\n${sleep(790, 781, s)}\n${sleep(791, 770, s)}${extra}`
  const g = (body: string, self: number, runner: string) => gateText({ ps: `${body}\n${GATE_JOB(self - 1)}`, self, root: ROOT, runner })
  it('the gate lists the whole tree of a deploy (its sleep, whatever its name) and says go for a waiting one under this run\'s freeze', () => {
    expect(parseSnapshot(snapOf(ps())).map((p) => p.pid)).toEqual(expect.arrayContaining([770, 780, 781, 782, 790, 791]))
    const v = judgeMacGate(parseGate(g(ps(), 801, OURS)))
    expect(v).toMatchObject({ verdict: 'go', wait: [] })
    expect(v.notes.filter((n) => /waits in the Mac's deploy queue/.test(n))).toHaveLength(6)
  })
  it('red P3: another deploy of the tool (not deploy-landed) beside a waiting one is a wait, freeze line or not', () => {
    const v = judgeMacGate(parseGate(g(ps(`\n${row(785, 1, 'bash /Users/sam/.local/share/walnut-clouddev/walnut-cloud deploy 916452676a', 'Thu Dec  5 21:10:00 2026')}`), 801, OURS)))
    expect(v.verdict).toBe('wait')
    expect(v.wait.join('\n')).toMatch(/pid 785 /)
    expect(v.wait.join('\n')).not.toMatch(/pid 780 /)
  })
  it('red: a deploy tree with any process outside the waiting shape is a wait at the gate (a build, a git that writes, a web swap under the runner)', () => {
    for (const child of ['node /Users/sam/src/q/node_modules/.bin/vite build', 'git -C /Users/sam/src/q checkout -q abc1234', 'bun /Users/sam/src/q/scripts/build-binary.ts --target darwin-arm64', 'git -C /Users/sam/src/q fetch', 'bash scripts/deploy-web.sh 916452676a']) {
      const v = judgeMacGate(parseGate(g(ps(`\n${row(795, 770, child, 'Thu Dec  5 21:31:00 2026')}`), 801, OURS)))
      expect(v.verdict, child).toBe('wait')
      expect(v.wait.join('\n')).toMatch(/pid 770 /)
    }
  })
  // 2026-12-24, run 8cbf00, as read on the Mac: the build was ready and dev-prod.sh itself held for the freeze.
  const HELD_IN_DEVPROD = [row(700, 1, 'bash /Users/sam/src/q/scripts/deploy-committed.sh', 'Thu Dec  5 20:50:00 2026'), row(701, 700, 'bash /Users/sam/src/q/scripts/deploy-committed.sh 916452676ab0', 'Thu Dec  5 21:10:00 2026'),
    row(702, 701, 'bash /private/var/folders/x/T/build/scripts/dev-prod.sh', 'Thu Dec  5 21:12:00 2026'), row(703, 702, 'sleep 5', 'Thu Dec  5 21:30:00 2026')].join('\n')
  const only = (body: string, runner: string, self = 801) => gateText({ ps: `${PROD}\n${body}\n${GATE_JOB(self - 1)}`, self, root: ROOT, runner })
  const HOLDS = '2026-12-05T21:32:42Z the deploy\'s build is ready; it waits for a freeze (leader-switch drill abc123) to end at 22:17Z'
  it('go for a deploy whose build is ready and whose dev-prod.sh holds for this run\'s freeze; a wait once it builds, or with no queue above it', () => {
    expect(judgeMacGate(parseGate(only(HELD_IN_DEVPROD, HOLDS)))).toMatchObject({ verdict: 'go', wait: [] })
    expect(judgeMacGate(parseGate(only(`${HELD_IN_DEVPROD}\n${row(704, 702, 'bun /private/var/folders/x/T/build/scripts/build-binary.ts', 'Thu Dec  5 21:31:00 2026')}`, HOLDS))).verdict).toBe('wait')
    expect(judgeMacGate(parseGate(only(HELD_IN_DEVPROD, '2026-12-05T21:32:42Z the deploy goes on'))).verdict).toBe('wait')
  })
  it('red: a deploy forced by hand (WALNUT_DEVPROD_FORCE) passes the freeze and writes no line, so it is a wait while the queue holds another; its forks too', () => {
    const at = 'Thu Dec  5 21:31:00 2026'
    const call = 'bash /Users/sam/src/q/scripts/deploy-committed.sh'
    for (const top of [call, `${call} 916452676ab0`]) for (const child of [null, 'rm -rf /private/var/folders/x/T/open-walnut-stage.123', 'lsof -nP -tiTCP:3456 -sTCP:LISTEN', 'sleep 1']) {
      const forced = [row(710, 1, top, at), row(711, 710, top, at), row(712, 711, 'bash /private/var/folders/x/T/b/scripts/dev-prod.sh', at), ...(child ? [row(713, 712, child, at)] : [])].join('\n')
      expect(judgeMacGate(parseGate(only(`${HELD_IN_DEVPROD}\n${forced}`, HOLDS))).verdict, `${top} ${child}`).toBe('wait')
    }
  })
  it('red: the queue said during the run that it replaced production (a web app swapped between two samples): not the same, though no process is left', () => {
    for (const said of ['deploying 916452676a', 'deployed 916452676a (production serves 916452676a)', 'runner 777 done: nothing waits']) {
      expect(evidence(only('', IDLE), only('', `2026-12-05T21:35:00Z ${said}`, 901)), said).toMatchObject({ ok: false })
      expect(evidence(only('', `2026-12-05T20:35:00Z ${said}`), only('', `2026-12-05T20:35:00Z ${said}`, 901)), `${said}, from before the run`).toMatchObject({ ok: true })
    }
  })
  it('the queue\'s own looks while it waits are waiting, below its own code only', () => {
    for (const look of ['git -C /Users/sam/src/q merge-base --is-ancestor a b', 'git -C /Users/sam/src/q cherry a b', 'curl -H x-walnut-caller: script:deploy -s -m 3 http://localhost:3456/api/config', 'lsof -tiTCP:3456 -sTCP:LISTEN', 'cksum /Users/sam/a', '/Users/sam/.bun/bin/bun run - {"build":{"commit":"916452676ab0"}}', '(bash)', '(git)', 'bash -n /Users/sam/src/q/scripts/lib/deploy-queue.sh', 'rmdir /Users/sam/q/runner.lock', 'bash -c set -euo pipefail; . "$1" _ /Users/sam/src/q/scripts/lib/deploy-queue.sh',
      'env -u TASK_ID WALNUT_DEPLOY_RUNNER_LOOP=1 nohup perl -e use POSIX qw(setsid); my $p = fork; bash /Users/sam/src/q/scripts/deploy-committed.sh', 'perl -e use POSIX qw(setsid); my $p = fork; bash x']) {
      expect(judgeMacGate(parseGate(only(`${HELD_IN_DEVPROD}\n${row(704, 700, look, 'Thu Dec  5 21:31:00 2026')}`, HOLDS))).verdict, look).toBe('go')
    }
  })
  const IDLE = '2026-12-05T20:40:00Z runner 700 done: nothing waits'
  const evidence = (a: string, b: string) => judgeMacEvidence(files(a, b)).find((x) => /production processes are the same/.test(x.name))
  it('a land during a run that began with an empty queue only waits for the freeze: the same (the watch and the final judge); one that builds is not', () => {
    expect(evidence(only('', IDLE), only(QUEUED, OURS, 901))).toMatchObject({ ok: true })
    const builds = `${QUEUED}\n${row(704, 781, 'bun /Users/sam/src/q/scripts/build-binary.ts', 'Thu Dec  5 21:31:00 2026')}`
    expect(evidence(only('', IDLE), only(builds, OURS, 901))).toMatchObject({ ok: false })
    expect(evidence(only('', IDLE), only(QUEUED, '2026-12-05T21:35:00Z runner 777 done: nothing waits', 901)), 'a deploy went through').toMatchObject({ ok: false })
    expect(evidence(only('', IDLE), only(QUEUED, '2026-12-05T21:31:00Z deploying 916452676a', 901))).toMatchObject({ ok: false })
    const watch = (now: string, runner = IDLE) => {
      const raw = only('', runner); const later = parsePs(`${PROD}\n${now}`)
      const w = macWatch({ root: ROOT, uid: 501, snapshot: () => snapshotFromRows(later, { uid: 501, selfPid: -1 }), rows: () => later, listening: () => null, gate: () => raw, keep: () => {} })
      w.watchStart({ gateSha256: createHash('sha256').update(raw).digest('hex') })
      return w.watchSample().kind
    }
    expect(watch('')).toBe('same')
    expect(watch(QUEUED)).toBe('same')
    expect(watch(builds)).not.toBe('same')
    expect(watch(QUEUED, '2026-12-05T21:31:00Z deployed 916452676a (production serves 916452676a)'), 'a queue that had not stood still').not.toBe('same')
  })
  it('sleep churn: new sleep pids under the waiting deploy and runner between snapshots stay the same (watcher and final judge)', () => {
    const b = snapOf(ps('', '0:00'))
    const l = [snapOf(ps('', '1:00').replace(/^\s*790 /m, '  796 ').replace(/^\s*791 /m, '  797 '))]
    expect(productionVerdict(b, l, null, ctx, false, { before: true, later: [true] }).kind).toBe('same')
    const c = judgeMacEvidence(files(g(ps('', '0:00'), 801, OURS), g(ps('', '1:00').replace(/^\s*790 /m, '  796 '), 901, OURS)))
    expect(c.find((x) => /production processes are the same/.test(x.name))).toMatchObject({ ok: true })
  })
  it('the queue\'s short utilities and subshells under a waiting parent are waiting; a git that writes, a bun script or another shell is not', () => {
    const b = snapOf(ps())
    const v = (extra: string) => productionVerdict(b, [snapOf(ps(extra))], null, ctx, false, { before: true, later: [true] }).kind
    const at = 'Thu Dec  5 21:30:00 2026'
    for (const [ppid, cmd] of [[781, 'date +%s'], [781, 'mv -f /Users/sam/src/q/x.1 /Users/sam/src/q/x'], [770, 'stat -f %m /Users/sam/.local/state/q/freeze'], [770, 'kill -0 4242'], [780, 'cat /Users/sam/.cache/walnut-cloud/tmp/x'], [770, 'bash /Users/sam/src/q/scripts/deploy-committed.sh']] as const) {
      expect(v(`\n${row(799, ppid, cmd, at)}`), cmd).toBe('same')
    }
    // A subshell's own child utility is waiting too (the subshell has its parent's command line).
    expect(v(`\n${row(798, 770, 'bash /Users/sam/src/q/scripts/deploy-committed.sh', at)}\n${row(799, 798, 'date +%s', at)}`)).toBe('same')
    for (const [ppid, cmd] of [[781, 'git -C /Users/sam/src/q checkout -q main'], [781, 'bun /Users/sam/src/q/scripts/x.ts'], [781, '/Users/sam/.bun/bin/bun run - /Users/sam/src/q'], [770, 'kill -TERM 4242'], [770, 'bash -c other']] as const) {
      expect(v(`\n${row(799, ppid, cmd, at)}`), cmd).toBe('abort')
    }
    // A utility under deploy-web.sh: the tree holds deploy-web.sh, so it is no wait.
    expect(v(`\n${row(798, 781, 'bash scripts/deploy-web.sh 916452676a', at)}\n${row(799, 798, 'date +%s', at)}`)).toBe('abort')
    // A utility at a tree's root is never a deploy (no deploy verb, no queue script): not listed as one.
    expect(waitingDeployKeys(snapOf(`${PROD}\n${row(799, 1, 'date +%s', at)}`)).size).toBe(0)
  })
  it('red P2: a deploy-web.sh (or any non-waiting process) appearing under the held deploy stops the watcher', () => {
    const b = snapOf(ps())
    for (const child of ['bash /Users/sam/workplace/open-walnut/scripts/deploy-web.sh 916452676a', 'bash scripts/deploy-web.sh 916452676a', 'tar -xzf x.tgz']) {
      const l = [snapOf(ps(`\n${row(799, 781, child, 'Thu Dec  5 21:30:00 2026')}`))]
      expect(productionVerdict(b, l, null, ctx, false, { before: true, later: [true] }).kind, child).toBe('abort')
    }
  })
  it('red P1: a freeze that ended mid-run, then a web-only deploy (the server pid unchanged), is not the same at the final judge', () => {
    const post = (runner: string) => g(`${PROD}`, 901, runner)
    for (const line of ['2026-12-06T02:05:00Z runner 4242 done: nothing waits', '2026-12-06T02:01:00Z the freeze ended: the deploy goes on', '2026-12-06T02:02:00Z deploy of 916452676a failed', '2026-12-06T02:02:00Z the web app of 916452676a could not be swapped']) {
      const c = judgeMacEvidence(files(g(ps(), 801, OURS), post(line))).find((x) => /production processes/.test(x.name))!
      expect(c.ok, line).toBe(false)
    }
    // And the same queued deploy still waiting at post, but post's line not ours: not the same either.
    expect(judgeMacEvidence(files(g(ps(), 801, OURS), g(ps(), 901, '2026-12-06T02:05:00Z the freeze ended: the deploy goes on'))).find((x) => /production processes/.test(x.name))!.ok).toBe(false)
  })
  it('guard: the two freeze lines heldByRunFreeze reads are what scripts/lib/deploy-queue.sh\'s own code prints', () => {
    const src = fs.readFileSync(path.join(import.meta.dirname, '../../scripts/lib/deploy-queue.sh'), 'utf8')
    const fn = (name: string) => { const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$|^${name}\\(\\) \\{.*\\}$`, 'm').exec(src); expect(m, name).not.toBeNull(); return m![0] }
    const frozenCall = /dq_log "deploys are frozen \(\$\{frozen#\* \}\): the deploy waits until [^\n]*?"(?=; \})/.exec(src)?.[0]
    const builtCall = /dq_hold_set "for a freeze \(\$\{frozen#\* \}\) to end at [^\n]*"/.exec(src)?.[0]
    expect(frozenCall).toBeTruthy()
    expect(builtCall).toBeTruthy()
    const q = fs.mkdtempSync(path.join(os.tmpdir(), 'dq-guard-'))
    try {
      const script = [fn('dq_log'), fn('dq_clock'), fn('dq_utc'), `dq_dir() { printf '%s' ${JSON.stringify(q)}; }`, fn('dq_hold_set'), 'frozen="1796500800 leader-switch drill abc123"', frozenCall, builtCall, `tail -1 ${JSON.stringify(q)}/runner.log`].join('\n')
      const out = spawnSync('bash', ['-c', script], { encoding: 'utf8' }).stdout.trim().split('\n')
      expect(out).toHaveLength(2)
      for (const l of out) {
        expect(heldByRunFreeze(l, 'abc123'), l).toBe(true)
        expect(heldByRunFreeze(l, 'abc124'), l).toBe(false)
      }
    } finally { fs.rmSync(q, { recursive: true, force: true }) }
  })
})

describe('the Mac\'s classes are the Mac judge\'s only: every other mode judges as before (review r1 finding 4)', () => {
  // real/snapshot.sh's lines on a Linux machine: `<pid> <tick> <parents> <program> <kind> <command>`, the production daemon 200 under its boot 100.
  const V = '/home/u/.open-walnut/daemon/versions/aaa'
  const base = ['100 5000 1 /bin/bash service bash /home/u/.open-walnut/daemon/daemon-boot.sh', `200 5001 100,1 ${V}/daemon service ${V}/daemon --service`, '300 5002 1 /home/u/.local/bin/walnut-net service walnut-net serve'].join('\n')
  const plus = (line: string) => `${base}\n${line}`
  it.each([
    ['a git program', '600 7001 1 /usr/bin/git service git push origin main'],
    ['a git remote helper', '601 7002 1 /usr/lib/git-core/git-remote-https service git-remote-https origin https://example.test/x'],
    ['an agent session\'s MCP server', '602 7003 1 /tmp/open-walnut/bin/walnut-core service walnut-core walnut mcp-server'],
    ['the Mac\'s land tool', '603 7004 1 /bin/bash service bash /home/u/.local/bin/walnut-cloud push-landed abc trunk'],
  ])('red: %s appearing is still an ABORT there', (_n, line) => {
    const d = compareSnapshots(base, plus(line))
    expect(d.abort).toHaveLength(1)
    expect(d.abort[0]).toMatch(/\[(service|other), ABORT\]/)
    expect(classifyProcs(parseSnapshot(plus(line))).get(Number(line.split(' ')[0]))).not.toMatch(/pipeline|helper|deploy/)
  })
  it('the same lines on a Mac (the Mac judge\'s option) are logged only', () => {
    for (const line of ['600 7001 1 /usr/bin/git service git push origin main', '602 7003 1 /tmp/open-walnut/bin/walnut-core service walnut-core walnut mcp-server', '603 7004 1 /bin/bash service bash /home/u/.local/bin/walnut-cloud push-landed abc trunk']) {
      expect(compareSnapshots(base, plus(line), { mac: true }).abort).toEqual([])
    }
  })
})
