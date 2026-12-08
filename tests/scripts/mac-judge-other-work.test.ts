/**
 * What the Mac judge took for a production change or a write of unknown source in run c509f8, and was not: the processes of other
 * work on the Mac (another task's host_exec job, the trunk follower, a terminal's ssh control master, a session's Walnut CLI call)
 * coming and going, ps's local start times printed as UTC, and files other work wrote while the run ran. Synthetic data only
 * (an account `sam`, made-up pids, paths and ids): the shapes are the ones the run's gate printed.
 */
import { describe, expect, it } from 'vitest'
import { judgeMacEvidence } from '../../scripts/leader-switch/mac-evidence.js'
import { describeChanged, parseGate } from '../../scripts/leader-switch/mac-judge.js'
import { gateText } from '../helpers/mac-fixtures.js'

const H = '/Users/sam'
const TASK = '0a1b2c3d-1111-2222-3333-444455556666'
const SESSION = '11111111-2222-4333-8444-555555555555'
const row = (pid: number, ppid: number, start: string, cmd: string, tty = '??') => `${String(pid).padStart(6)} ${String(ppid).padStart(5)} ${start}   501 ${tty.padEnd(8)} ${cmd}`
/** The production: its launcher, the server holding 3456 (and its own children), its daemon; and a person's editor. */
const PROD = [
  row(100, 1, 'Thu Dec  3 07:59:00 2026', `/bin/sh ${H}/.local/state/open-walnut/service/walnut-launcher.sh`),
  row(101, 1, 'Thu Dec  3 08:00:00 2026', `${H}/.local/share/open-walnut/daemon/versions/aaa111/daemon --service`),
  row(105, 100, 'Thu Dec  3 08:00:30 2026', `/bin/sh ${H}/.local/state/open-walnut/service/versions/stage-1/run`),
  row(110, 105, 'Thu Dec  3 08:01:00 2026', '/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64 --port 3456'),
  row(111, 110, 'Thu Dec  3 08:01:05 2026', `${H}/.local/state/open-walnut/net/bin/walnut-net-0.3.0 run`),
  row(112, 110, 'Thu Dec  3 08:01:06 2026', `${H}/.open-walnut/cache/walnut-activity-v5 stream`),
  row(300, 1, 'Thu Dec  4 10:00:00 2026', '/usr/bin/vim notes.txt', 'ttys001'),
]
/** Walnut-shaped processes of other work, none the production's: they come and go all day. */
const OTHER = [
  row(401, 1, 'Mon Dec  7 19:05:59 2026', `/bin/sh -c x=$1; shift walnut-detached ${H}/.local/state/open-walnut/tasks/${TASK}/host-exec/hx-1.status`),
  row(402, 401, 'Mon Dec  7 19:05:59 2026', `/bin/bash ${H}/.local/state/open-walnut/tasks/${TASK}/fleet/run.sh`),
  row(403, 1, 'Mon Dec  7 19:39:18 2026', 'ssh: /private/var/folders/xx/T/walnut-term-ssh-devbox [mux]'),
  row(404, 1, 'Mon Dec  7 19:41:00 2026', `/bin/bash ${H}/.local/share/walnut-clouddev/walnut-cloud trunk-follow`),
  row(405, 404, 'Mon Dec  7 19:41:00 2026', `/bin/bash ${H}/.local/share/walnut-clouddev/walnut-cloud trunk-follow`),
]
const SESSION_CLI = [
  row(500, 1, 'Mon Dec  7 17:46:54 2026', `claude -p --output-format stream-json --resume ${SESSION}`),
  row(501, 500, 'Mon Dec  7 19:41:49 2026', `/bin/zsh -c source ${H}/.claude/shell-snapshots/snapshot-zsh-1.sh`),
  row(502, 501, 'Mon Dec  7 19:46:29 2026', 'bun /opt/homebrew/bin/walnut tools call host_exec_read {"host":"mac","job_id":"hx-2"}'),
  row(503, 501, 'Mon Dec  7 19:46:29 2026', 'tee /tmp/sam-job/w.txt'),
]
const LISTEN = 'p110\nn*:3456\np101\nn127.0.0.1:50123'
const TZ_LA = '-0800\n/var/db/timezone/zoneinfo/America/Los_Angeles'
const cleanup = 'TERM pid 700 started 1 cwd /private/tmp/wrb-x exe /private/tmp/wrb-x/bin/bun cmd bun\ncleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
const DENIALS = 'run denials: 0\nrun processes: 2\nrun processes recorded: 2\nrun processes by cwd: 0\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\n'
const gate = (ps: string[], o: { tz?: string; listeners?: string; paths?: string } = {}) => gateText({ ps: ps.join('\n'), listeners: o.listeners ?? LISTEN, ...(o.paths !== undefined ? { paths: o.paths } : {}), ...(o.tz !== undefined ? { tz: o.tz } : {}) })
const judge = (before: string, after: string, over: Record<string, string> = {}) => judgeMacEvidence({ 'preflight.txt': before, 'post.txt': after, 'cleanup.txt': cleanup, 'written-since.txt': '', 'sandbox-denials.txt': DENIALS, ...over }, { during: [] })
const prodCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: the production processes are the same/.test(x.name))!
const otherNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /process\(es\) of other work came or went/.test(x.name))

describe('the production verdict judges the production server and its daemons, not other work (run c509f8)', () => {
  it('red: other work coming and going (a host_exec job, the trunk follower, an ssh control master, a session\'s Walnut CLI call) is a NOTE naming each, not a production change', () => {
    const c = judge(gate([...PROD, ...OTHER, ...SESSION_CLI.slice(0, 2)], { tz: TZ_LA }), gate([...PROD, ...SESSION_CLI], { tz: TZ_LA }))
    expect(prodCheck(c).ok).toBe(true)
    const n = otherNote(c)!
    expect(n).toBeDefined()
    expect(n.name).toMatch(/^mac: 6 Walnut-shaped process\(es\) of other work came or went/)
    expect(n.files).toEqual(expect.arrayContaining([
      expect.stringMatching(new RegExp(`^went: pid 401 started 2026-12-08T03:05:59Z: another task's host_exec job \\(task ${TASK.slice(0, 8)}\\)`)),
      expect.stringMatching(new RegExp(`^went: pid 402 .*: another task's host_exec job \\(task ${TASK.slice(0, 8)}\\)`)),
      expect.stringMatching(/^went: pid 403 .*: an ssh control master \(\[mux\]\)/),
      expect.stringMatching(/^went: pid 404 .*: walnut-cloud trunk-follow \(the Mac's own pipeline\)/),
      expect.stringMatching(/^came: pid 502 .*: a Walnut CLI call \(walnut tools call host_exec_read\)/),
    ]))
    expect(n.filesFile).toBe('other-work-processes.txt')
  })
  it('never loosens the production: the server holding 3456 gone, one of its own children gone, or its daemon gone is still a FAIL', () => {
    const without = (pid: number) => PROD.filter((l) => !l.startsWith(String(pid).padStart(6)))
    for (const pid of [110, 111, 112, 101, 105, 100]) {
      const c = judge(gate([...PROD, ...OTHER], { tz: TZ_LA }), gate([...without(pid), ...OTHER], { tz: TZ_LA }))
      expect(prodCheck(c).ok, `pid ${pid}`).toBe(false)
      expect(prodCheck(c).detail).toContain(`went: pid ${pid} `)
    }
  })
  it('a new process under the production server (its own child) is a production change, whatever its name', () => {
    const c = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(120, 110, 'Mon Dec  7 19:50:00 2026', `/bin/bash ${H}/.local/share/walnut-clouddev/walnut-cloud trunk-follow`)], { tz: TZ_LA }))
    expect(prodCheck(c).ok).toBe(false)
    expect(otherNote(c)).toBeUndefined()
  })
  it('with no process holding a production port in either gate (the production is not known), nothing is taken as other work', () => {
    const c = judge(gate([...PROD, ...OTHER], { tz: TZ_LA, listeners: 'p101\nn127.0.0.1:50123' }), gate(PROD, { tz: TZ_LA, listeners: 'p101\nn127.0.0.1:50123' }))
    expect(prodCheck(c).ok).toBe(false)
    expect(otherNote(c)).toBeUndefined()
  })
})

describe('the start times the judge prints are UTC, or say they are the Mac\'s local time (run c509f8)', () => {
  it('red: with the gate\'s zone, ps\'s local lstart becomes its true UTC second (19:05:59 PST is 03:05:59Z the next day), by the zone\'s own rules', () => {
    const g = parseGate(gate([...PROD, row(600, 1, 'Mon Dec  7 19:05:59 2026', 'walnut x'), row(601, 1, 'Sat Jul  4 12:00:00 2026', 'walnut y')], { tz: TZ_LA }))
    expect(g.rows.find((r) => r.pid === 600)!.start).toBe(Date.UTC(2026, 11, 8, 3, 5, 59) / 1000)
    // Summer time (UTC-7), though the gate ran in winter (-0800): the zone's rules, not the gate's offset.
    expect(g.rows.find((r) => r.pid === 601)!.start).toBe(Date.UTC(2026, 6, 4, 19, 0, 0) / 1000)
    expect(g.startsUtc).toBe(true)
    // An offset alone (no zone): that offset.
    const o = parseGate(gate([row(600, 1, 'Mon Dec  7 19:05:59 2026', 'walnut x')], { tz: '-0800' }))
    expect(o.rows[0]!.start).toBe(Date.UTC(2026, 11, 8, 3, 5, 59) / 1000)
  })
  it('red: the FAIL detail prints true UTC with the zone, and says "the Mac\'s local time" without it (never a local time with a Z)', () => {
    const gone = PROD.filter((l) => !l.startsWith('   110'))
    const withTz = prodCheck(judge(gate(PROD, { tz: TZ_LA }), gate(gone, { tz: TZ_LA }))).detail
    expect(withTz).toContain('went: pid 110 started 2026-12-03T16:01:00Z ')
    const noTz = prodCheck(judge(gate(PROD), gate(gone))).detail
    expect(noTz).toContain('went: pid 110 started 2026-12-03 08:01:00 (the Mac\'s local time) ')
    expect(noTz).not.toMatch(/started 2026-12-03T08:01:00Z/)
    expect(describeChanged([{ sign: '-', pid: 1, tick: '1796670359', program: 'x', cls: 'service' }], 6, { local: true })).toBe('went: pid 1 started 2026-12-07 19:05:59 (the Mac\'s local time) x [service]')
  })
})

describe('a write of unknown source is other work\'s only with a proof (run c509f8)', () => {
  const W = (files: string[]) => files.map((f) => `f 1796701589 ${f}`).join('\n') + '\n'
  const PATHS = `p500\nfcwd\nn${H}/work/proj-a\np502\nfcwd\nn${H}/work/proj-a\n`
  const base = () => gate([...PROD, ...SESSION_CLI.slice(0, 2)], { tz: TZ_LA, paths: PATHS })
  const post = () => gate([...PROD, ...SESSION_CLI], { tz: TZ_LA, paths: PATHS })
  const files = [
    '/private/tmp/sam-job/w.txt',
    `/private/tmp/claude-501/-Users-sam-elsewhere/${SESSION}/tasks/b1.output`,
    `/private/tmp/claude-501/-Users-sam-work-proj-a/99999999-2222-4333-8444-555555555555/images/2.jpg`,
    `${H}/.cache/walnut-cloud/push/20261208T034526Z-follow-abc1234.log`,
    `${H}/.cache/some-tool/state.json`,
    '/private/tmp/claude-501/fswatch-probe-AbCdEf/probe',
  ]
  const unknownCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: this account wrote nothing outside the run's root/.test(x.name))!
  const proofNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /written by other work/.test(x.name))
  it('red: a file a listed process names, a session folder of a listed session, and a file in a folder the run\'s sandbox denies are a NOTE with their proof; the rest stays unknown', () => {
    const c = judge(base(), post(), { 'written-since.txt': W(files) })
    const n = proofNote(c)!
    expect(n).toBeDefined()
    expect(n.files).toEqual([
      expect.stringMatching(/^\/private\/tmp\/sam-job\/w\.txt \(mtime .*\): the command of pid 503 \(tee \/tmp\/sam-job\/w\.txt\), listed by the post gate, names it/),
      expect.stringMatching(new RegExp(`^/private/tmp/claude-501/-Users-sam-elsewhere/${SESSION}/.*: a Claude Code session's folder of session ${SESSION}, which pid 500 \\(listed by the gate\\) runs`)),
      expect.stringMatching(/^\/private\/tmp\/claude-501\/-Users-sam-work-proj-a\/.*: a Claude Code session's folder for .*\/work\/proj-a, the working folder of pid 500 \(listed by the gate\)/),
      expect.stringMatching(/\/\.cache\/walnut-cloud\/push\/.*: in .*\/\.cache\/walnut-cloud, a folder the run's sandbox denies to every run process \(0 run denials\)/),
    ])
    expect(n.filesFile).toBe('other-work-written.txt')
    const u = unknownCheck(c)
    expect(u.ok).toBe(false)
    expect(u.detail).toMatch(/^2 of unknown source: .*\/\.cache\/some-tool\/state\.json .*fswatch-probe-AbCdEf\/probe/)
  })
  it('no proof without the run\'s own guarantees: run denials not 0, no sandbox count, or a cleanup that left a process: every file stays unknown', () => {
    const bad = [
      { 'sandbox-denials.txt': DENIALS.replace('run denials: 0', 'run denials: 1') },
      { 'sandbox-denials.txt': '' },
      { 'cleanup.txt': 'LEFT pid 700 bun\n[exit 1]\n' },
    ]
    for (const over of bad) {
      const c = judge(base(), post(), { 'written-since.txt': W(files), ...over })
      expect(proofNote(c), JSON.stringify(over).slice(0, 60)).toBeUndefined()
      expect(unknownCheck(c).detail).toMatch(/^6 of unknown source/)
    }
  })
  it('a process that names a file only as part of a longer word is no proof', () => {
    const ps = [...PROD, row(510, 1, 'Mon Dec  7 19:46:29 2026', 'tee /tmp/sam-job/w.txt.bak')]
    const c = judge(gate(ps, { tz: TZ_LA }), gate(ps, { tz: TZ_LA }), { 'written-since.txt': W(['/private/tmp/sam-job/w.txt']) })
    expect(proofNote(c)).toBeUndefined()
    expect(unknownCheck(c).ok).toBe(false)
  })
})

describe('the driver\'s mid-run watch judges with the same production as the end judge', () => {
  it('red: real-world.ts passes the gate\'s production pids (productionPids) to productionVerdict, so other work coming or going mid-run is no abort', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real-world.ts'), 'utf8')
    const calls = [...src.matchAll(/productionVerdict\(([^\n]*)\)/g)].map((m) => m[1]!)
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) expect(c).toMatch(/productionPids\(gate!\)\)?$/)
  })
})
