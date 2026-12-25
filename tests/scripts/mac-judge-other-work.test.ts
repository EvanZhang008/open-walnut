/**
 * What the Mac judge took for a production change or a write of unknown source in run c509f8, and was not: the processes of other
 * work on the Mac (another task's host_exec job, the trunk follower, a terminal's ssh control master, a session's Walnut CLI call)
 * coming and going, ps's local start times printed as UTC, and files other work wrote while the run ran. Synthetic data only
 * (an account `sam`, made-up pids, paths and ids): the shapes are the ones the run's gate printed.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { macWatch } from '../../scripts/leader-switch/mac-watch.js'
import { judgeMacEvidence } from '../../scripts/leader-switch/mac-evidence.js'
import { describeChanged, gateClockRefusal, judgeMacGate, parseGate, snapshotFromRows } from '../../scripts/leader-switch/mac-judge.js'
import { writesByCommand } from '../../scripts/leader-switch/mac-evidence.js'
import { gateText } from '../helpers/mac-fixtures.js'

const H = '/Users/sam'
const TASK = '0a1b2c3d-1111-2222-3333-444455556666'
/** This run's own task (the judge's --task): its host_exec jobs are the run's, never other work. */
const RUN_TASK = 'feedfeed-1111-2222-3333-444455556666'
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
/** The gate's lsof paths of a Claude Code session (its program under claude/versions/, as Claude Code installs itself). */
const claudeAt = (pid: number) => `p${pid}\nfcwd\nn${H}/work\nftxt\nn${H}/.local/share/claude/versions/9.9.9\n`
const TZ_LA = '-0800\n/var/db/timezone/zoneinfo/America/Los_Angeles'
const cleanup = 'TERM pid 700 started 1 cwd /private/tmp/wrb-x exe /private/tmp/wrb-x/bin/bun cmd bun\ncleanup: no process of the rehearsal left\ncleanup: /private/tmp/wrb-x removed\n[exit 0]\nroot_gone\n'
const DENIALS = 'run denials: 0\nrun processes: 2\nrun processes recorded: 2\nrun processes by cwd: 0\nunattributed run-shaped denials of production paths or ports: 0\nself test denials seen: 3\n'
/** A gate; `tz` absent: an older gate.sh's, with no tz part (the c509f8 shape). */
/** The gates' clock unless a case sets its own: more than ten minutes after every row, so an unknown process counts as one that lasted. */
const LATER = Date.parse('2026-12-08T09:00:00Z')
const gate = (ps: readonly string[], o: { tz?: string; listeners?: string; paths?: string; nowMs?: number } = {}) => gateText({ ps: ps.join('\n'), listeners: o.listeners ?? LISTEN, ...(o.paths !== undefined ? { paths: o.paths } : {}), nowMs: o.nowMs ?? LATER, tz: o.tz ?? null })
const judge = (before: string, after: string, over: Record<string, string> = {}, task: string | null = RUN_TASK) => judgeMacEvidence({ 'preflight.txt': before, 'post.txt': after, 'cleanup.txt': cleanup, 'written-since.txt': '', 'sandbox-denials.txt': DENIALS, ...over }, { during: [], ...(task ? { task } : {}) })
const prodCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: the production processes are the same/.test(x.name))!
const otherNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /process\(es\) of other work came or went/.test(x.name))

/** The watch during the run: its answer to a sample that reads `after`, from the first gate `before` (lsof names no program there). */
const watchKind = (before: string, after: string) => {
  const later = parseGate(after).rows
  const w = macWatch({ root: '/private/tmp/wrb-x', uid: 501, snapshot: () => snapshotFromRows(later, { uid: 501, selfPid: -1 }), rows: () => later, listening: () => null, gate: () => before, keep: () => {} })
  w.watchStart({ gateSha256: createHash('sha256').update(before).digest('hex') })
  return w.watchSample().kind
}
/** Every way to start a server by hand: each name package.json installs (and the script and source it runs) with each command that serves, aliases too. */
const repo = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
const BIN_NAMES = Object.keys((JSON.parse(repo('package.json')) as { bin: Record<string, string> }).bin)
const SERVE_VERBS = [...repo('src/commands/index.ts').matchAll(/\.command\('([a-z-]+)'\)((?:\s*\.alias\('[a-z-]+'\))*)/g)].filter((m) => m[1] === 'web' || m[1]!.endsWith('-server')).flatMap((m) => [m[1]!, ...[...m[2]!.matchAll(/'([a-z-]+)'/g)].map((x) => x[1]!)])
const SERVES = SERVE_VERBS.flatMap((v) => [...BIN_NAMES.flatMap((n) => [`${n} ${v}`, `node /opt/homebrew/bin/${n} ${v} --port 4000`, `bun /x/open-walnut/bin/${n}.js ${v}`]), `bun /x/open-walnut/dist/cli.js ${v}`, `bun /x/open-walnut/src/cli.ts ${v}`])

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
  it('a command that only names Walnut (a script over the repository, gh) comes and goes all day and is logged only (2026-12-25: two within half a minute on the real Mac); one that had lasted before the run and went, or a program of the production\'s own shape that came, is a production change', () => {
    const at = (tz: string | undefined, ps: readonly string[]) => gate(ps, { ...(tz ? { tz } : {}), nowMs: Date.parse('2026-12-08T03:50:30Z') })
    const young = [row(760, 1, 'Mon Dec  7 19:50:00 2026', `/bin/bash ${H}/look/github-run.sh ${H}/look/run open-walnut`), row(762, 760, 'Mon Dec  7 19:50:01 2026', 'gh run view 123 -R example/open-walnut')]
    for (const [b, a] of [[PROD, [...PROD, ...young]], [[...PROD, ...young], PROD]] as const) {
      const c = judge(at(TZ_LA, b), at(TZ_LA, a))
      expect(prodCheck(c).ok).toBe(true)
      expect(otherNote(c)!.name).toMatch(/^mac: 2 Walnut-shaped/)
    }
    // Ten minutes make it one that keeps running: its going is a change. Its coming is not, however long the run goes on after it.
    const old = row(760, 1, 'Mon Dec  7 19:40:00 2026', `${H}/bin/walnut-sync --watch`)
    const went = judge(at(TZ_LA, [...PROD, old]), at(TZ_LA, PROD))
    expect(prodCheck(went).ok).toBe(false)
    expect(prodCheck(went).detail).toContain('went: pid 760 ')
    const late = gate([...PROD, ...young], { tz: TZ_LA, nowMs: Date.parse('2026-12-08T04:30:00Z') })
    expect(prodCheck(judge(at(TZ_LA, PROD), late)).ok).toBe(true)
    // A young one that listened at the first gate is a tunnel the production may use: its going counts.
    const tunnel = row(764, 1, 'Mon Dec  7 19:49:00 2026', 'ssh -o BatchMode=yes -N -L 23411:x:1 dev-walnut')
    const heard = (ps: string[], l: string) => gate(ps, { tz: TZ_LA, nowMs: Date.parse('2026-12-08T03:50:30Z'), listeners: LISTEN + l })
    expect(prodCheck(judge(heard([...PROD, tunnel], '\np764\nn127.0.0.1:23411'), heard(PROD, ''))).ok, 'a tunnel that listened').toBe(false)
    expect(prodCheck(judge(heard([...PROD, tunnel], ''), heard(PROD, ''))).ok, 'an ssh that did not').toBe(true)
    // Another task's long host_exec job that ends during the run: its shell alone is left of it, with no parent and no task in its words.
    const shell = row(765, 1, 'Mon Dec  7 19:20:00 2026', '/bin/bash -c if [ -n "${WALNUT_HOST_EXEC_PATH_FIRST:-}" ]; then :; fi; cd /x/open-walnut && ./long.sh')
    expect(prodCheck(judge(at(TZ_LA, [...PROD, shell]), at(TZ_LA, PROD))).ok, 'a long job that ended').toBe(true)
    // The gate's clock and its rows not known to be the same clock: every one of them counts, as before.
    expect(prodCheck(judge(at(undefined, PROD), at(undefined, [...PROD, ...young]))).ok).toBe(false)
    // What replaces the production, or serves beside it under another name, counts at any age.
    for (const cmd of [`bash ${H}/open-walnut/scripts/dev-prod.sh`, `bash -e -x ${H}/open-walnut/scripts/deploy-web.sh`, `node ${H}/open-walnut/scripts/web-swap.mjs x`, `/bin/sh ${H}/Library/Caches/Walnut/apply-update.sh 140 /Applications/Walnut.app`,
      `${H}/.local/share/open-walnut/versions/1.2.3/walnut update --auto`, 'walnut-core walnut daemon update --scope cron', `bun ${H}/open-walnut/dist/cli.js web --port 4000`, `${H}/open-walnut/versions/1.2.3/walnut web --port 4000`, `${H}/open-walnut/daemon-binaries/daemon-darwin-arm64 --service`,
      'node /opt/homebrew/bin/open-walnut web --port 4000', 'bun /x/open-walnut/dist/cli.js serve --port 4000', '/opt/homebrew/bin/walnut serve', 'bun /x/open-walnut/src/cli.ts web', ...SERVES]) {
      expect(prodCheck(judge(at(TZ_LA, PROD), at(TZ_LA, [...PROD, row(763, 1, 'Mon Dec  7 19:50:00 2026', cmd)]))).ok, cmd).toBe(false)
      expect(watchKind(at(TZ_LA, PROD), at(TZ_LA, [...PROD, row(763, 1, 'Mon Dec  7 19:50:00 2026', cmd)])), `the watch: ${cmd}`).not.toBe('same')
    }
    expect(SERVE_VERBS).toEqual(expect.arrayContaining(['web', 'serve']))
    expect(BIN_NAMES.length).toBeGreaterThan(1)
    // The watch during the run lets the same young programs through as the judge.
    expect(watchKind(at(TZ_LA, PROD), at(TZ_LA, [...PROD, ...young]))).toBe('same')
    for (const cmd of ['/private/var/folders/xx/T/stage-2/dist-bin/walnut-darwin-arm64 --port 4000', `${H}/.local/share/open-walnut/daemon/versions/bbb222/daemon --service`, `${H}/.local/state/open-walnut/net/bin/walnut-net-0.4.0 run`]) {
      const x = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(761, 1, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA }))
      expect(prodCheck(x).ok, cmd).toBe(false)
      expect(prodCheck(x).detail).toContain('came: pid 761 ')
    }
  })
  it('red: every program of the production that goes, or starts again, during the run is a production change even when it had started two minutes before the run (a production just restarted), Walnut.app too', () => {
    const NOW = '2026-12-08T03:50:30Z'
    const young = 'Mon Dec  7 19:48:30 2026'
    const again = 'Mon Dec  7 19:51:30 2026'
    const APP = '/Applications/Walnut.app/Contents/MacOS/Walnut'
    const STAGE = '/private/var/folders/xx/T/stage-1'
    const all: Array<[number, number, string]> = [
      [100, 1, `/bin/sh ${H}/.local/state/open-walnut/service/walnut-launcher.sh`], [105, 100, `/bin/sh ${H}/.local/state/open-walnut/service/versions/stage-1/run`],
      [106, 105, `${APP} --session-host -- ${STAGE}/dist-bin/walnut-darwin-arm64 web`], [107, 106, `${APP} --session-host -- ${STAGE}/dist-bin/walnut-darwin-arm64 web`],
      [110, 107, `${STAGE}/dist-bin/walnut-darwin-arm64 web --port 3456`], [111, 1, `${H}/.local/state/open-walnut/net/bin/walnut-net-0.4.3 run --config x`],
      [112, 110, `${H}/.open-walnut/cache/walnut-activity-v5 stream`], [113, 112, `${H}/.open-walnut/cache/walnut-activity-v5 stream`],
      [114, 1, `${STAGE}/walnut-core walnut plugin-job ${H}/x.mjs signin-watch`], [101, 1, `${H}/.local/share/open-walnut/daemon/versions/aaa111/daemon --service`], [140, 1, APP],
    ]
    const rows = (o: { without?: number; again?: number } = {}) => all.filter(([pid]) => pid !== o.without).map(([pid, ppid, cmd]) => (pid === o.again ? row(pid + 900, ppid, again, cmd) : row(pid, ppid, young, cmd)))
    // The post gate's own list of who listens: a server that went holds nothing, one started again holds the port by its new pid.
    const at = (ps: string[], server = 110) => gate(ps, { tz: TZ_LA, nowMs: Date.parse(NOW), listeners: `p${server}\nn*:3456` })
    expect(prodCheck(judge(at(rows()), at(rows()))).ok, 'nothing changed').toBe(true)
    for (const [pid, , cmd] of all) {
      expect(prodCheck(judge(at(rows()), at(rows({ without: pid }), pid === 110 ? 1 : 110))).ok, `went: ${cmd}`).toBe(false)
      expect(prodCheck(judge(at(rows()), at(rows({ again: pid }), pid === 110 ? 1010 : 110))).ok, `started again: ${cmd}`).toBe(false)
      // The watch during the run too, from the first gate's own port holders.
      for (const now of [rows({ without: pid }), rows({ again: pid })]) {
        expect(watchKind(at(rows()), at(now)), `the watch: ${cmd}`).not.toBe('same')
      }
    }
  })
  it('red: a process of the run left after the cleanup, its folder and program elsewhere, is found by the root in its words; the gate\'s own job names the root too and is none', () => {
    const root = '/private/tmp/wrb-abc123'
    const of = (ps: string[]) => gateText({ ps: ps.join('\n'), listeners: LISTEN, tz: TZ_LA, root, self: 801 })
    const job = [row(800, 110, 'Mon Dec  7 19:50:00 2026', '/bin/sh -c x=$1; shift walnut-detached'), row(801, 800, 'Mon Dec  7 19:50:00 2026', `/bin/bash -c export ROOT=${root} OUT=${root}.since.ev/post.txt`)]
    const left = (ps: string[]) => judge(of([...PROD, ...job]), of([...PROD, ...job, ...ps])).find((x) => x.id === 'no-run-process')!
    expect(left([]).ok).toBe(true)
    expect(left([row(770, 1, 'Mon Dec  7 19:50:00 2026', `tail -f ${root}.since.ev/judge.txt`)]).ok, 'the evidence folder is not the root').toBe(true)
    for (const cmd of [`/usr/bin/perl -e 1 ${root}/code/x.ts`, `sh -c "cd ${root} && sleep 9"`, `node --dir=${root}/run`]) expect(left([row(770, 1, 'Mon Dec  7 19:50:00 2026', cmd)]).ok, cmd).toBe(false)
  })
  it('red: below the person\'s own Claude session (run c7a0ba: Claude Code\'s own ugrep, whose arguments named open-walnut) is other work, named by the session above it', () => {
    const sess = row(770, 1, 'Mon Dec  7 17:00:00 2026', 'claude -p --output-format stream-json --resume 00000000-0000-4000-8000-000000000770')
    const tool = row(771, 770, 'Mon Dec  7 19:50:00 2026', `${H}/bin/walnut-sync --once`)
    const c = judge(gate([...PROD, sess], { tz: TZ_LA, paths: claudeAt(770) }), gate([...PROD, sess, tool], { tz: TZ_LA, paths: claudeAt(770) }))
    expect(prodCheck(c).ok).toBe(true)
    expect(otherNote(c)!.files).toEqual([expect.stringMatching(/^came: pid 771 .*: below the person's own Claude session \(pid 770\)/)])
  })
  it('a process of the production\'s own shape (a server, a daemon, walnut-net) that came below the person\'s own Claude session is a production change, never other work (review r2)', () => {
    const sess = row(775, 1, 'Mon Dec  7 17:00:00 2026', 'claude -p --output-format stream-json --resume 00000000-0000-4000-8000-000000000775')
    const shell = row(776, 775, 'Mon Dec  7 19:49:00 2026', `/bin/zsh -c source ${H}/.claude/shell-snapshots/snapshot-zsh-776.sh`)
    for (const cmd of ['/private/var/folders/xx/T/stage-2/dist-bin/walnut-darwin-arm64 web --port 4000', `${H}/.local/share/open-walnut/daemon/versions/bbb222/daemon --service`, `${H}/.local/state/open-walnut/net/bin/walnut-net-0.4.0 run`, '/Applications/Walnut.app/Contents/MacOS/Walnut']) {
      for (const ppid of [775, 776]) {
        const c = judge(gate([...PROD, sess, shell], { tz: TZ_LA, paths: claudeAt(775) }), gate([...PROD, sess, shell, row(777, ppid, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA, paths: claudeAt(775) }))
        expect(prodCheck(c).ok, `${cmd} below ${ppid}`).toBe(false)
        expect(prodCheck(c).detail).toContain('came: pid 777 ')
        expect(otherNote(c)?.files ?? []).not.toContainEqual(expect.stringMatching(/pid 777 /))
      }
    }
  })
  it('red: only Claude Code\'s own program (under claude/versions/) is a session: a process below a shell of one, a tool with claude or acp in its words, or a claude whose program was not read, is a production change (review r2)', () => {
    const tool = (pid: number, ppid: number) => row(pid, ppid, 'Mon Dec  7 19:50:00 2026', `${H}/bin/walnut-sync --once`)
    for (const [cmd, paths] of [
      [`/opt/homebrew/bin/python3 ${H}/bin/claude-usage.py --watch`, ''],
      [`/usr/local/bin/node ${H}/tools/acp-bridge.js`, ''],
      ['claude -p --output-format stream-json --resume 00000000-0000-4000-8000-000000000780', ''],
      ['claude -p --output-format stream-json --resume 00000000-0000-4000-8000-000000000780', `p780\nfcwd\nn${H}\nftxt\nn${H}/bin/claude\n`],
    ] as const) {
      const sess = row(780, 1, 'Mon Dec  7 17:00:00 2026', cmd)
      const c = judge(gate([...PROD, sess], { tz: TZ_LA, paths }), gate([...PROD, sess, tool(781, 780)], { tz: TZ_LA, paths }))
      expect(prodCheck(c).ok, cmd + paths).toBe(false)
      expect(prodCheck(c).detail, cmd).toContain('came: pid 781 ')
    }
  })
  it('red: the sessions are each snapshot\'s own: a process that went while its parent was no session (a plain shell, not listed) is a production change, though the pid is a session later (review r2: a pid the Mac reused)', () => {
    const shell = row(789, 1, 'Mon Dec  7 17:00:00 2026', '/bin/zsh -l')
    const tool = row(790, 789, 'Mon Dec  7 18:00:00 2026', `${H}/bin/walnut-sync --watch`)
    const sess = row(789, 1, 'Mon Dec  7 19:55:00 2026', 'claude -p --output-format stream-json --resume 00000000-0000-4000-8000-000000000789')
    const c = judge(gate([...PROD, shell, tool], { tz: TZ_LA }), gate([...PROD, sess], { tz: TZ_LA, paths: claudeAt(789) }))
    expect(prodCheck(c).ok).toBe(false)
    expect(prodCheck(c).detail).toContain('went: pid 790 ')
    expect(otherNote(c)).toBeUndefined()
  })
  it('red: a host_exec job of this run\'s own task folder (the id, or the id and a worktree suffix) is logged and named as the run\'s own (run c7a0ba: its S2 to S7 jobs); with no task given it is no kind, a change (review r3 #9)', () => {
    const own = (pid: number, folder: string) => row(pid, 1, 'Mon Dec  7 19:05:59 2026', `/bin/bash ${H}/.local/state/open-walnut/tasks/${folder}/host-exec/hx-9.sh`)
    for (const folder of [RUN_TASK, `${RUN_TASK}-psb`]) {
      const c = judge(gate([...PROD, own(420, folder)], { tz: TZ_LA }), gate(PROD, { tz: TZ_LA }))
      expect(prodCheck(c).ok, folder).toBe(true)
      expect(otherNote(c)!.files, folder).toEqual([expect.stringMatching(/^went: pid 420 .*: this run's own host_exec job \(task feedfeed\)/)])
    }
    // With no task given, a task folder's job is no kind at all (review r3 #9: it could be the run's own, or anything under a task
    // folder): a production change, as an unknown Walnut-shaped process is.
    const noTask = judge(gate([...PROD, own(421, TASK)], { tz: TZ_LA }), gate(PROD, { tz: TZ_LA }), {}, null)
    expect(prodCheck(noTask).ok).toBe(false)
    expect(prodCheck(noTask).detail).toContain('went: pid 421 ')
    expect(otherNote(noTask)).toBeUndefined()
    // The same job with the run's task known is another task's.
    expect(otherNote(judge(gate([...PROD, own(421, TASK)], { tz: TZ_LA }), gate(PROD, { tz: TZ_LA })))!.files).toEqual([expect.stringMatching(/: another task's host_exec job \(task 0a1b2c3d\)/)])
  })
  it('a process below a recognised kind of other work (a child of another task\'s job) is other work too, named by the kind above it', () => {
    const child = row(430, 402, 'Mon Dec  7 19:06:10 2026', '/bin/sh -c walnut-fleet-step 3')
    const c = judge(gate([...PROD, ...OTHER, child], { tz: TZ_LA }), gate(PROD, { tz: TZ_LA }))
    expect(prodCheck(c).ok).toBe(true)
    expect(otherNote(c)!.files).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^went: pid 430 .*: below another task's host_exec job \\(task ${TASK.slice(0, 8)}\\) \\(pid 402\\)`))]))
  })
  it('never loosens the production: the server holding 3456 gone, a process of its start chain gone, or its daemon gone is still a FAIL', () => {
    const without = (pid: number) => PROD.filter((l) => !l.startsWith(String(pid).padStart(6)))
    for (const pid of [110, 105, 100, 101]) {
      const c = judge(gate([...PROD, ...OTHER], { tz: TZ_LA }), gate([...without(pid), ...OTHER], { tz: TZ_LA }))
      expect(prodCheck(c).ok, `pid ${pid}`).toBe(false)
      expect(prodCheck(c).detail).toContain(`went: pid ${pid} `)
    }
    // The server holding 3456 with another pid (a restart): the old one went, a FAIL.
    const moved = PROD.map((l) => l.replace(/^ {3}110 {3}105 Thu Dec {2}3 08:01:00/, '   130   105 Mon Dec  7 19:50:00')).map((l) => l.replace(/^( {3}11[12]) {3}110 /, '$1   130 '))
    const r = judge(gate([...PROD], { tz: TZ_LA }), gate(moved, { tz: TZ_LA, listeners: 'p130\nn*:3456\np101\nn127.0.0.1:50123' }))
    expect(prodCheck(r).ok).toBe(false)
    expect(prodCheck(r).detail).toContain('went: pid 110 ')
  })
  it('red: the production server\'s short-lived children coming and going (run c7a0ba: its forwards, session hooks, gh, mcp children, host_exec jobs) are logged only, each named in a NOTE by the holder above it', () => {
    const kids = [
      row(120, 110, 'Mon Dec  7 19:50:00 2026', `/bin/bash ${H}/.local/state/open-walnut/tasks/${RUN_TASK}/host-exec/hx-3.sh`),
      row(121, 110, 'Mon Dec  7 19:50:00 2026', 'ssh -F /dev/null -S /private/var/folders/xx/T/walnut-ssh-devbox -N -L 127.0.0.1:40001:127.0.0.1:40001 devbox.example.test'),
      row(122, 110, 'Mon Dec  7 19:50:00 2026', `/bin/sh -c . '${H}/.open-walnut/tmp/streams/argv/hooks/0001.sh'`),
      row(123, 110, 'Mon Dec  7 19:50:00 2026', '/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64 /var/folders/xx/T/stage-1/runtime/0.0.1/dist/lib/hybrid-search/embed-worker.js'),
    ]
    const c = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, ...kids], { tz: TZ_LA }))
    expect(prodCheck(c).ok).toBe(true)
    expect(otherNote(c)).toBeUndefined()
    const n = c.find((x) => x.note && /child process\(es\) of the production server came or went/.test(x.name))!
    expect(n.filesFile).toBe('production-children.txt')
    expect(n.files).toEqual(expect.arrayContaining([expect.stringMatching(/^came: pid 120 .*: a child of the production server \(pid 110\): this run's own host_exec job \(task feedfeed\)/), ...[121, 122, 123].map((pid) => expect.stringMatching(new RegExp(`^came: pid ${pid} .*: a child of the production server \\(pid 110\\)`)))]))
  })
  it('red: the production\'s resident components below the server (walnut-net of any version, walnut-activity, a second server, a --session-host, the plugin-job runner) changing are a FAIL (review r1 A2); an unknown program below it is its child, logged only (review r3 #1)', () => {
    const without = (pid: number) => PROD.filter((l) => !l.startsWith(String(pid).padStart(6)))
    for (const pid of [111, 112]) {
      const c = judge(gate([...PROD], { tz: TZ_LA }), gate(without(pid), { tz: TZ_LA }))
      expect(prodCheck(c).ok, `pid ${pid}`).toBe(false)
      expect(prodCheck(c).detail).toContain(`went: pid ${pid} `)
    }
    for (const cmd of ['/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64 web --port 4000', '/Applications/Walnut.app/Contents/MacOS/Walnut --session-host -- /var/folders/xx/x', '/tmp/open-walnut/bin/walnut-core walnut plugin-job /x/bundles/1']) {
      const c = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(130, 110, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA }))
      expect(prodCheck(c).ok, cmd).toBe(false)
      expect(prodCheck(c).detail).toContain('came: pid 130 ')
    }
    const unknown = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(130, 110, 'Mon Dec  7 19:50:00 2026', `${H}/bin/walnut-sync --watch`)], { tz: TZ_LA }))
    expect(prodCheck(unknown).ok).toBe(true)
    expect(unknown.find((x) => x.note && /child process\(es\) of the production server came or went/.test(x.name))!.files).toEqual([expect.stringMatching(/^came: pid 130 .*: a child of the production server \(pid 110\)/)])
  })
  it('Walnut.app\'s own helpers come and go all day (a page of the Electron app, its GPU process, its dictation helper, one calendar or file question) and are no production change; the app itself, or a --session-host, is', () => {
    const APP = '/Applications/Walnut.app/Contents'
    const app = row(140, 1, 'Mon Dec  7 19:00:00 2026', `${APP}/MacOS/Walnut`)
    const late = 'Mon Dec  7 19:50:00 2026'
    const all = [...PROD, app]
    const helpers: Array<[number, string]> = [
      [140, `${APP}/Frameworks/Walnut Helper (Renderer).app/Contents/MacOS/Walnut Helper (Renderer) --type=renderer --lang=en`], [140, `${APP}/Frameworks/Walnut Helper (GPU).app/Contents/MacOS/Walnut Helper (GPU) --type=gpu-process`],
      [1, `${APP}/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler --no-rate-limit`], [140, `${APP}/Helpers/Walnut Dictation.app/Contents/MacOS/Walnut Dictation`],
      ...['--calendar-bridge list', '--reader-bridge read /x', '--desktop-update-bridge status'].map((a): [number, string] => [110, `${APP}/MacOS/Walnut ${a}`]),
    ]
    for (const [ppid, cmd] of helpers) {
      const h = row(141, ppid, late, cmd)
      expect(prodCheck(judge(gate(all, { tz: TZ_LA }), gate([...all, h], { tz: TZ_LA }))).ok, `came: ${cmd}`).toBe(true)
      expect(prodCheck(judge(gate([...all, h], { tz: TZ_LA }), gate(all, { tz: TZ_LA }))).ok, `went: ${cmd}`).toBe(true)
    }
    expect(prodCheck(judge(gate(all, { tz: TZ_LA }), gate(PROD, { tz: TZ_LA }))).ok, 'the app quit').toBe(false)
    expect(prodCheck(judge(gate(all, { tz: TZ_LA }), gate([...PROD, row(150, 1, late, `${APP}/MacOS/Walnut`)], { tz: TZ_LA }))).ok, 'the app started again').toBe(false)
    expect(prodCheck(judge(gate([...all, row(141, 140, late, `${APP}/MacOS/Walnut --app-core`)], { tz: TZ_LA }), gate(all, { tz: TZ_LA }))).ok, 'the core the app keeps').toBe(false)
    expect(prodCheck(judge(gate(all, { tz: TZ_LA }), gate([...all, row(150, 1, late, `${APP}/MacOS/Walnut --session-host -- /x --calendar-bridge`)], { tz: TZ_LA }))).ok, 'a session host').toBe(false)
    expect(prodCheck(judge(gate(all, { tz: TZ_LA }), gate([...all, row(150, 110, late, `${APP}/MacOS/Walnut --desktop-update-bridge restart 140:aa:bb`)], { tz: TZ_LA }))).ok, 'the app about to be replaced').toBe(false)
    // lsof may list the framework the app loads before its own program.
    const framework = `p140\nfcwd\nn/\nftxt\nn${APP}/Frameworks/Electron Framework.framework/Electron Framework\n`
    expect(prodCheck(judge(gate(all, { tz: TZ_LA, paths: framework }), gate(PROD, { tz: TZ_LA }))).ok, 'the app quit, its program read as the framework').toBe(false)
    expect(prodCheck(judge(gate([...all, row(141, 110, late, `${APP}/Helpers/walnut-activity-v5 stream`)], { tz: TZ_LA }), gate(all, { tz: TZ_LA }))).ok, 'the activity reader the app ships').toBe(false)
  })
  it('one question to the server\'s own binary below the server (its version, the store formats: asked after each start) is its helper; the same words beside a server\'s arguments are not', () => {
    const BIN = '/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64'
    const came = (cmd: string) => prodCheck(judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(131, 110, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA }))).ok
    for (const cmd of [`${BIN} --version`, `${BIN} /$bunfs/root/walnut --version`, `${BIN} --json store-formats`]) expect(came(cmd), cmd).toBe(true)
    for (const cmd of [`${BIN} --json store-formats web --port 4000`, `${BIN} web --version`, `${BIN} --json`]) expect(came(cmd), cmd).toBe(false)
  })
  it('a session\'s `walnut mcp` and a test\'s throwaway server come and go with no deploy, wherever they hang; a server with a port of its own, or that names none, is still a change', () => {
    const BIN = '/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64'
    const late = 'Mon Dec  7 19:50:00 2026'
    const side = [`${BIN} /$bunfs/root/walnut mcp`, `${BIN} web --ephemeral`, `${BIN} /$bunfs/root/walnut web --_ephemeral-child`, '/opt/homebrew/bin/bun /x/open-walnut/dist/cli.js web --ephemeral', 'node /opt/homebrew/bin/walnut serve --ephemeral', 'bun /x/open-walnut/src/cli.ts web --ephemeral']
    for (const cmd of side) for (const ppid of [1, 110]) {
      const p = row(131, ppid, late, cmd)
      const came = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, p], { tz: TZ_LA }))
      expect(prodCheck(came).ok, `came below ${ppid}: ${cmd}`).toBe(true)
      expect(prodCheck(judge(gate([...PROD, p], { tz: TZ_LA }), gate([...PROD], { tz: TZ_LA }))).ok, `went below ${ppid}: ${cmd}`).toBe(true)
      expect(watchKind(gate([...PROD], { tz: TZ_LA }), gate([...PROD, p], { tz: TZ_LA })), `the watch below ${ppid}: ${cmd}`).toBe('same')
      if (ppid === 1) expect(otherNote(came)!.files!.join(' ')).toMatch(/pid 131 .*(walnut mcp|throwaway server)/)
    }
    for (const cmd of [`${BIN} web`, `${BIN} web --port 3456`, `${BIN} web --ephemeral --port 3456`, `${BIN} web --port=3456 --ephemeral`, `${BIN} web --log /x/--ephemeral`, `${BIN} serve mcp`, '/opt/homebrew/bin/bun /x/open-walnut/dist/cli.js web'])
      expect(prodCheck(judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(131, 1, late, cmd)], { tz: TZ_LA }))).ok, cmd).toBe(false)
  })
  it('red: a second server whose other arguments name a runtime folder or the word mcp is no server helper: only argv[1] under runtime/<v>/dist/ (the embed worker), or the binary\'s own `mcp` (review r2)', () => {
    const BIN = '/private/var/folders/xx/T/stage-1/dist-bin/walnut-darwin-arm64'
    for (const cmd of [`${BIN} web --port 4000 --log ${H}/.open-walnut/runtime/0.0.1/dist/x.log`, `${BIN} web --port 4001 --profile mcp`, `${BIN} /var/folders/xx/T/stage-1/runtime/0.0.1/lib/x.js`, `${BIN} /$bunfs/root/walnut web mcp`]) {
      const c = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(131, 110, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA }))
      expect(prodCheck(c).ok, cmd).toBe(false)
      expect(prodCheck(c).detail).toContain('came: pid 131 ')
    }
    for (const cmd of [`${BIN} /var/folders/xx/T/stage-1/runtime/0.0.1/dist/lib/hybrid-search/embed-worker.js`, `${BIN} /$bunfs/root/walnut mcp`, `${BIN} mcp`]) {
      const c = judge(gate([...PROD], { tz: TZ_LA }), gate([...PROD, row(132, 110, 'Mon Dec  7 19:50:00 2026', cmd)], { tz: TZ_LA }))
      expect(prodCheck(c).ok, cmd).toBe(true)
    }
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
    expect(gateClockRefusal(g)).toBeNull()
  })
  it('red: a gate with no zone is refused by the run (an older gate.sh, or the offset alone): its starts are no true UTC; the judge of old evidence keeps its fallback', () => {
    const ps = [row(600, 1, 'Sat Jul  4 12:00:00 2026', 'walnut y')]
    // The offset alone is the gate's own moment's (-0800 in winter): a summer start would be an hour off, so it is not used.
    const o = parseGate(gate(ps, { tz: '-0800' }))
    expect(o.startsUtc).toBe(false)
    expect(o.rows[0]!.start).toBe(Date.UTC(2026, 6, 4, 12, 0, 0) / 1000)
    expect(gateClockRefusal(o)).toMatch(/offset but no zone/)
    const old = parseGate(gate(ps))
    expect(old.startsUtc).toBe(false)
    expect(gateClockRefusal(old)).toMatch(/gate\.sh too old: regenerate/)
    // The run's own gate check refuses both; the judge of evidence already made does not.
    expect(judgeMacGate(old).refuse.join(' | ')).toMatch(/gate\.sh too old/)
    expect(judgeMacGate(o).refuse.join(' | ')).toMatch(/offset but no zone/)
    expect(judgeMacGate(old, { rejudge: true }).refuse.join(' | ')).not.toMatch(/too old|no zone/)
    expect(judgeMacGate(parseGate(gate(ps, { tz: TZ_LA }))).refuse.join(' | ')).not.toMatch(/too old|no zone/)
  })
  it('red: a gate whose shell offset is not the zone\'s offset at the gate\'s moment is refused (ps lstart and date +%z follow the shell\'s TZ, the zone comes from /etc/localtime)', () => {
    const ps = [row(600, 1, 'Mon Dec  7 19:05:59 2026', 'walnut y')]
    // TZ=UTC in the gate's shell while /etc/localtime names Los Angeles: ps printed UTC wall times, which the zone would shift by 8 hours.
    const shifted = parseGate(gate(ps, { tz: '+0000\n/var/db/timezone/zoneinfo/America/Los_Angeles' }))
    expect(gateClockRefusal(shifted)).toMatch(/shell's offset \+0000 is not the zone America\/Los_Angeles's -0800/)
    expect(judgeMacGate(shifted).refuse.join(' | ')).toMatch(/is not the zone/)
    // The zone's offset is taken at the gate's own moment: summer time (-0700) matches a July gate, not a December one.
    const july = Date.UTC(2026, 6, 4, 12, 0, 0)
    expect(gateClockRefusal(parseGate(gate(ps, { tz: '-0700\n/var/db/timezone/zoneinfo/America/Los_Angeles', nowMs: july })))).toBeNull()
    expect(gateClockRefusal(parseGate(gate(ps, { tz: '-0800\n/var/db/timezone/zoneinfo/America/Los_Angeles', nowMs: july })))).toMatch(/is not the zone/)
    // A zone with no readable offset line, or no readable gate clock, cannot be checked: refused.
    expect(gateClockRefusal(parseGate(gate(ps, { tz: 'x\n/var/db/timezone/zoneinfo/America/Los_Angeles' })))).toMatch(/could not be checked/)
  })
  it('red: two gates of which one printed the zone and the other did not are refused, never judged (their starts would differ by the offset)', () => {
    const c = judge(gate(PROD, { tz: TZ_LA }), gate(PROD))
    expect(c).toHaveLength(1)
    expect(c[0]).toMatchObject({ ok: false, name: expect.stringMatching(/^mac: both gates read the Mac's clock the same way/), detail: expect.stringMatching(/preflight\.txt printed the Mac's zone, post\.txt did not/) })
    expect(judge(gate(PROD), gate(PROD, { tz: TZ_LA }))[0]!.detail).toMatch(/post\.txt printed the Mac's zone, preflight\.txt did not/)
    // Both alike (both zoned, or both old) are judged as before.
    expect(judge(gate(PROD, { tz: TZ_LA }), gate(PROD, { tz: TZ_LA })).length).toBeGreaterThan(1)
    expect(judge(gate(PROD), gate(PROD)).length).toBeGreaterThan(1)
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
  it('red: a file a listed process writes by its command (started by the file\'s mtime), a session folder of a listed session, and a file in a folder the run\'s sandbox denies are a NOTE with their proof; the rest stays unknown', () => {
    const c = judge(base(), post(), { 'written-since.txt': W(files) })
    const n = proofNote(c)!
    expect(n).toBeDefined()
    expect(n.files).toEqual([
      expect.stringMatching(/^\/private\/tmp\/sam-job\/w\.txt \(mtime .*\): pid 503 \(tee \/tmp\/sam-job\/w\.txt\), listed by the post gate and started by the file's mtime, writes it by its command/),
      expect.stringMatching(new RegExp(`^/private/tmp/claude-501/-Users-sam-elsewhere/${SESSION}/.*: a Claude Code session's folder of session ${SESSION}, which pid 500 \\(listed by the gate\\) runs`)),
      expect.stringMatching(/\/\.cache\/walnut-cloud\/push\/.*: in .*\/\.cache\/walnut-cloud, a folder the run's sandbox denies to every run process \(no write of the run was denied\)/),
    ])
    expect(n.filesFile).toBe('other-work-written.txt')
    const u = unknownCheck(c)
    expect(u.ok).toBe(false)
    // The session folder named only by its working folder's encoding (lossy: /a/b-c and /a/b/c are one name) is no proof any more.
    expect(u.detail).toMatch(/^3 of unknown source: .*-Users-sam-work-proj-a\/.*\/\.cache\/some-tool\/state\.json .*fswatch-probe-AbCdEf\/probe/)
  })
  it('red: naming the file is no proof of writing it: a reader (tail -F, cat), a writer that started after the file\'s mtime, a gate with no zone, or a session id inside a longer word', () => {
    const file = '/private/tmp/sam-job/w.txt'
    const at = (cmd: string, start = 'Mon Dec  7 19:46:29 2026') => [...PROD, row(510, 1, start, cmd)]
    const one = (ps: string[], tz: string | null = TZ_LA) => judge(gate([...PROD], tz ? { tz } : {}), gate(ps, tz ? { tz } : {}), { 'written-since.txt': W([file]) })
    for (const cmd of [`tail -F ${file}`, `cat /tmp/sam-job/w.txt`]) expect(proofNote(one(at(cmd))), cmd).toBeUndefined()
    // Started a second after the file was last written: it did not write that content.
    expect(proofNote(one(at(`tee ${file}`, 'Mon Dec  7 19:46:30 2026')))).toBeUndefined()
    // No zone: the start is not true UTC, so it cannot be held against the mtime.
    expect(proofNote(one(at(`tee ${file}`), null))).toBeUndefined()
    expect(proofNote(one(at(`tee ${file}`)))).toBeDefined()
    const longer = `/private/tmp/claude-501/-Users-sam-x/${SESSION}/tasks/b.output`
    const ps = [...PROD, row(511, 1, 'Mon Dec  7 17:00:00 2026', `claude --resume ${SESSION}0`)]
    expect(proofNote(judge(gate(PROD, { tz: TZ_LA }), gate(ps, { tz: TZ_LA }), { 'written-since.txt': W([longer]) }))).toBeUndefined()
  })
  it('writesByCommand: the shapes that write a file (tee, touch, > and >>, -o and --output, dd of=, the last argument of cp, mv, install, rsync), and the ones that only name it', () => {
    const f = '/tmp/x/w.txt'
    const is = (w: string) => w === f
    for (const cmd of [`tee ${f}`, `tee -a ${f}`, `/usr/bin/tee ${f}`, `sh -c echo hi > ${f}`, `sh -c echo hi >>${f}`, `curl -o ${f} https://x`, `curl --output ${f} x`, `curl --output=${f} x`, `dd if=/dev/zero of=${f}`, `cp /a ${f}`, `mv -f /a ${f}`, `install -m 644 /a ${f}`, `rsync -a /a ${f}`, `touch ${f}`])
      expect(writesByCommand(cmd, is), cmd).toBe(true)
    for (const cmd of [`tail -F ${f}`, `cat ${f}`, `cp ${f} /b`, `grep x ${f}`, `less ${f}`, `tee ${f}.bak`, `ls ${f} | tee /other`])
      expect(writesByCommand(cmd, is), cmd).toBe(false)
  })
  it('red: writesByCommand skips the values of options that take one (touch -r/-t/-d, install -m/-o/-g), and a shape it is not sure of (cp/mv -t, install -d, an unknown option, rsync -e) is no proof', () => {
    const f = '/tmp/x/w.txt'
    const is = (w: string) => w === f
    for (const cmd of [`touch -r ${f} /b`, `touch -d ${f} /b`, `cp -t /dir ${f}`, `mv -t /dir ${f}`, `cp --target-directory=/dir ${f}`, `install -d ${f}`, `cp -S .bak /a ${f}`, `rsync -e ssh /a ${f}`, `rsync --rsh=ssh /a ${f}`, `mv -b /a ${f}`])
      expect(writesByCommand(cmd, is), cmd).toBe(false)
    for (const cmd of [`touch -t 202612071900 ${f}`, `touch -c ${f}`, `install -m 644 /a ${f}`, `install -o sam -g staff /a ${f}`, `cp -p /a ${f}`, `cp -Rf /a ${f}`, `rsync -av /a ${f}`, `tee -a ${f}`])
      expect(writesByCommand(cmd, is), cmd).toBe(true)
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
  it('a process that writes a file only as part of a longer word is no proof', () => {
    const ps = [...PROD, row(510, 1, 'Mon Dec  7 19:46:29 2026', 'tee /tmp/sam-job/w.txt.bak')]
    const c = judge(gate(ps, { tz: TZ_LA }), gate(ps, { tz: TZ_LA }), { 'written-since.txt': W(['/private/tmp/sam-job/w.txt']) })
    expect(proofNote(c)).toBeUndefined()
    expect(unknownCheck(c).ok).toBe(false)
  })
})

describe('with the sandbox refusing writes outside the root (the self test showed it), a file written elsewhere is no run process\'s', () => {
  const W = (files: string[]) => files.map((f) => `f 1796701589 ${f}`).join('\n') + '\n'
  const SELFTEST = 'selftest: PASS control: a file outside the root can be written outside the sandbox\nselftest: PASS a file outside the root cannot be written\n'
  const files = [`${H}/.cache/some-tool/state.json`, '/private/tmp/claude-501/fswatch-probe-AbCdEf/probe', `${H}/.config/tool/user_state`, '/private/tmp/wrb-ab12cd-decoy-w/w', '/private/var/folders/ab/cdef/C/com.x/cache.db']
  const run = (over: Record<string, string> = {}) => judge(gate(PROD, { tz: TZ_LA }), gate(PROD, { tz: TZ_LA }), { 'written-since.txt': W(files), 'selftest.txt': SELFTEST, ...over })
  const unknownCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: this account wrote nothing outside the run's root/.test(x.name))!
  const note = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /outside the folders its sandbox lets it write/.test(x.name))
  it('red: with both self-test lines and 0 run denials, every file outside the root and outside the per-user folders is a NOTE naming who writes outside the sandbox; a file in a per-user folder is judged as before', () => {
    const c = run()
    const n = note(c)!
    expect(n).toBeDefined()
    expect(n.name).toMatch(/^mac: 4 file\(s\) written outside the run's root .*other work on the Mac, the operator's own steps, the ssh master or the ps broker \(which writes only its socket and pid file in the root\)/)
    expect(n.filesFile).toBe('unsandboxed-written.txt')
    expect(n.files).toEqual(expect.arrayContaining([expect.stringMatching(/^\/private\/tmp\/wrb-ab12cd-decoy-w\/w .*: the self test's control write/)]))
    // The per-user cache folder may be the run's own (its sandbox lets it write there): still of unknown source.
    const u = unknownCheck(c)
    expect(u.ok).toBe(false)
    expect(u.detail).toMatch(/^1 of unknown source: \/private\/var\/folders\/ab\/cdef\/C\/com\.x\/cache\.db/)
  })
  it('red: a file whose name carries a run\'s name (wrb-<run>, but the self test\'s -decoy-w) is never taken as written outside the sandbox: it stays of unknown source', () => {
    const named = ['/private/tmp/wrb-ab12cd.log', `${H}/.cache/tool/wrb-ab12cd-out`]
    const c = run({ 'written-since.txt': W([...named, '/private/tmp/wrb-ab12cd-decoy-w/w', `${H}/.config/tool/user_state`]) })
    expect(note(c)!.files).toEqual([expect.stringMatching(/^\/private\/tmp\/wrb-ab12cd-decoy-w\/w /), expect.stringMatching(/user_state/)])
    const u = unknownCheck(c)
    expect(u.detail).toMatch(/^2 of unknown source/)
    for (const f of named) expect(u.files).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`^${f.replace(/[.]/g, '\\.')} .*a file whose name carries a run's name`))]))
  })
  it('red: the processes of the run outside the sandbox write only in the root: the ps broker (its socket and pid file) and the cleanup (the root, and the self test\'s two decoys by name)', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const { psBrokerPidFile, psSocketOf } = await import('../../scripts/leader-switch/mac-ps-broker.js')
    const R = '/private/tmp/wrb-ab12cd'
    for (const p of [psSocketOf(R), psBrokerPidFile(R), psSocketOf(`${R}/`)]) expect(p.startsWith(`${R}/`), p).toBe(true)
    const src = (f: string) => fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch', f), 'utf8')
    const WRITES = /\b(?:fs\.)?(removeTreeSync|writeFileSync|appendFileSync|mkdirSync|openSync|createWriteStream|rmSync|unlinkSync|renameSync|chmodSync|symlinkSync|copyFileSync|cpSync|truncateSync)\(([^,)]*)|\.listen\(([^,)]*)/g
    const writes = (f: string) => [...src(f).matchAll(WRITES)].map((m) => `${m[1] ?? 'listen'}(${(m[2] ?? m[3] ?? '').trim()}`)
    // Every write of each, as it is now: a new one fails here until it is shown to stay in the root.
    expect(writes('real/mac/ps-broker.ts')).toEqual(['writeFileSync(pidFile'])
    expect(writes('mac-ps-broker.ts')).toEqual(['unlinkSync(o.socket', 'listen(o.socket', 'chmodSync(o.socket', 'unlinkSync(socket', 'mkdirSync(`${R}/psbin`', 'writeFileSync(`${R}/psbin/ps`', 'chmodSync(`${R}/psbin/ps`', 'mkdirSync(`${R}/bin`', 'rmSync(`${R}/bin/ps`', 'symlinkSync(\'../psbin/ps\'', 'writeFileSync(`${R}/psbin/lsof`', 'chmodSync(`${R}/psbin/lsof`', 'rmSync(`${R}/bin/lsof`', 'symlinkSync(\'../psbin/lsof\''])
    expect(writes('real/mac/cleanup.ts')).toEqual(['chmodSync(f', 'chmodSync(p', 'removeTreeSync(root', 'removeTreeSync(dw'])
  })
  it('red: refused reads, programs and connections of the run leave the proof (run 3c7e5e: 20 of them made 205 files of other work unknown) and stay a FAIL of their own; a refused write, an unknown operation or a cut list takes it away', () => {
    const line = (op: string, target: string) => `2026-12-25 08:17:16.926 E  kernel[0:c4e3641] (Sandbox) Sandbox: bun(8690) deny(1) ${op} ${target}`
    const reads = [line('file-read-data', '/private/tmp/open-walnut'), line('process-exec*', '/usr/bin/security'), line('network-outbound', '*:443')]
    const den = (ls: string[], n = ls.length) => ({ 'sandbox-denials.txt': `${DENIALS.replace('run denials: 0', `run denials: ${n}`)}--- the run's denials\n${ls.join('\n')}\n` })
    const c = run(den(reads))
    expect(note(c)!.files).toHaveLength(4)
    expect(unknownCheck(c).detail).toMatch(/^1 of unknown source/)
    expect(c.find((x) => x.id === 'sandbox-no-run-denials')!.ok).toBe(false)
    for (const over of [den([...reads, line('file-write-create', '/private/tmp/x')]), den([...reads, line('user-preference-write', 'com.x')]), den([...reads, line('mach-lookup', 'com.x')]), den([...reads, 'cut']), den(reads, 4)]) {
      expect(note(run(over)), JSON.stringify(over).slice(-120)).toBeUndefined()
      expect(unknownCheck(run(over)).detail).toMatch(/^5 of unknown source/)
    }
  })
  it('red: without the self test\'s lines (old evidence), with the refusal failed or its control missing, or with a run denial, nothing changes: the files stay of unknown source', () => {
    const bad = [
      { 'selftest.txt': '' },
      { 'selftest.txt': SELFTEST.replace('PASS a file outside', 'FAIL a file outside') },
      { 'selftest.txt': 'selftest: PASS a file outside the root cannot be written\n' },
      { 'sandbox-denials.txt': DENIALS.replace('run denials: 0', 'run denials: 1') },
    ]
    for (const over of bad) {
      const c = run(over)
      expect(note(c), JSON.stringify(over).slice(0, 80)).toBeUndefined()
      expect(unknownCheck(c).detail).toMatch(/^5 of unknown source/)
    }
  })
})

describe('a file a system service writes on a process\'s behalf is never proved by the sandbox (ReportCrash, cfprefsd, securityd, lsd)', () => {
  const W = (files: string[]) => files.map((f) => `f 1796701589 ${f}`).join('\n') + '\n'
  const SELFTEST = ['control: a file outside the root can be written outside the sandbox', 'a file outside the root cannot be written', 'control: a preference can be written outside the sandbox', 'a preference cannot be written'].map((x) => `selftest: PASS ${x}`).join('\n') + '\n'
  const ROOT = '/private/tmp/wrb-ab12cd'
  const run = (files: string[], over: Record<string, string> = {}) => judge(gateText({ ps: PROD.join('\n'), listeners: LISTEN, tz: TZ_LA, root: ROOT }), gateText({ ps: PROD.join('\n'), listeners: LISTEN, tz: TZ_LA, root: ROOT }), { 'written-since.txt': W(files), 'selftest.txt': SELFTEST, ...over })
  const unknownCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: this account wrote nothing outside the run's root/.test(x.name))!
  const unsandboxed = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /outside the folders its sandbox lets it write/.test(x.name))
  const crashCheck = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => /^mac: no program the run runs crashed/.test(x.name))
  const otherWritten = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /written by other work while the run ran/.test(x.name))
  it('red: a crash report of another program with no pid read, a cache, a keychain and a file of the per-user 0 folder stay of unknown source with the self test and 0 run denials', () => {
    const files = [`${H}/Library/Logs/DiagnosticReports/Some App-2026-12-07-190000.ips`, `${H}/Library/Caches/com.example/x`, `${H}/Library/Keychains/login.keychain-db`, '/private/var/folders/ab/cdef/0/com.apple.LaunchServices.dv/x']
    const c = run(files)
    expect(unsandboxed(c)).toBeUndefined()
    expect(otherWritten(c)).toBeUndefined()
    expect(unknownCheck(c)).toMatchObject({ ok: false, detail: expect.stringMatching(/^4 of unknown source/) })
    expect(unknownCheck(c).files).toEqual(expect.arrayContaining([expect.stringMatching(/Some App-2026-12-07-190000\.ips .*no pid and process path read from it/)]))
    expect(crashCheck(c)).toMatchObject({ ok: true })
  })
  const prefNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /preference\(s\) written by other work/.test(x.name))
  it('red: a changed preference is other work\'s, named one by one, when the cleanup was done, S5 refused a preference (with its control) and the run had 0 denials', () => {
    const prefs = [`${H}/Library/Preferences/com.example.tool.plist`, `${H}/Library/Preferences/com.apple.finder.plist`]
    const c = run(prefs)
    const n = prefNote(c)!
    expect(n.name).toMatch(/^mac: 2 preference\(s\) written by other work \(the run's sandbox denies preference writes; no write of the run was denied\)/)
    expect(n.files).toEqual([expect.stringContaining(prefs[0]!), expect.stringContaining(prefs[1]!)])
    expect(n.filesFile).toBe('other-work-preferences.txt')
    expect(unknownCheck(c).ok).toBe(true)
  })
  it('red: a preference whose domain names the run (a run root, bun, B\'s daemon, walnut-rehearsal, another run\'s decoy) stays a FAIL', () => {
    for (const d of ['wrb-ab12cd.state', 'com.oven-sh.bun', 'bun', 'daemon-darwin-arm64', 'walnut-rehearsal', 'wrb-ffffff-decoy-p']) {
      const c = run([`${H}/Library/Preferences/${d}.plist`])
      expect(prefNote(c), d).toBeUndefined()
      expect(unknownCheck(c).detail, d).toMatch(/^1 of unknown source: .*a preference whose domain names the run/)
    }
    // A domain with bun only inside a word is not named for it.
    expect(prefNote(run([`${H}/Library/Preferences/com.apple.bundlestate.plist`]))).toBeDefined()
  })
  it('red: with any proof missing (no preference line in S5, its control missing, a run denial, a cleanup that left a process) a preference stays of unknown source', () => {
    const pref = `${H}/Library/Preferences/com.example.tool.plist`
    const bad: Array<Record<string, string>> = [
      { 'selftest.txt': SELFTEST.replace('PASS a preference cannot', 'FAIL a preference cannot') },
      { 'selftest.txt': SELFTEST.replace('selftest: PASS control: a preference can be written outside the sandbox\n', '') },
      { 'sandbox-denials.txt': DENIALS.replace('run denials: 0', 'run denials: 1') },
      { 'cleanup.txt': 'cleanup: 1 recorded start(s), 1 still running as recorded\ncleanup: a process of the rehearsal is left: 4101\n' },
    ]
    for (const over of bad) {
      const c = run([pref], over)
      expect(prefNote(c), JSON.stringify(over).slice(0, 80)).toBeUndefined()
      expect(unknownCheck(c).detail).toMatch(/^1 of unknown source/)
    }
  })
  const CRASHES = (lines: string[]) => `${DENIALS}--- crash reports since the marker (file, pid, process path, the run's or not)\n${lines.join('\n')}\n`
  const crashNote = (c: ReturnType<typeof judgeMacEvidence>) => c.find((x) => x.note && /crash report\(s\) of other work/.test(x.name))
  it('red: a crash report of a program not named for the run is other work\'s only when its own pid is none of the run\'s and its path is not under the root (sandbox-denials.sh reads both); a run pid is a crash FAIL', () => {
    const other = `${H}/Library/Logs/DiagnosticReports/Some App-2026-12-07-190000.ips`
    const mine = `${H}/Library/Logs/DiagnosticReports/helper-2026-12-07-190001.ips`
    const blank = `${H}/Library/Logs/DiagnosticReports/Thing-2026-12-07-190002.crash`
    const den = CRASHES([`${other}\tpid 998\tpath /Applications/Some App.app/Contents/MacOS/Some App\tnot-run`, `${mine}\tpid 4101\tpath /usr/libexec/helper\trun`, `${blank}\tpid -\tpath -\tunknown`])
    const c = run([other, mine, blank], { 'sandbox-denials.txt': den })
    expect(crashNote(c)).toMatchObject({ files: [expect.stringMatching(/Some App-2026-12-07-190000\.ips .*pid 998 \(\/Applications\/Some App\.app/)], filesFile: 'other-work-crashes.txt' })
    expect(crashCheck(c)).toMatchObject({ ok: false, detail: expect.stringMatching(/^1 crash report\(s\) of a program the run runs.*helper-2026/) })
    expect(unknownCheck(c).detail).toMatch(/^1 of unknown source: .*Thing-2026-12-07-190002\.crash/)
    // The order: the report's own process first. A run-named program (node) whose pid and path are none of the run's is other work's
    // with the guarantees; the name decides only when the process cannot be told (no pid or path, or no guarantees).
    const nodeOther = `${H}/Library/Logs/DiagnosticReports/node-2026-12-07-190005.ips`
    const nodeBlank = `${H}/Library/Logs/DiagnosticReports/node-2026-12-07-190006.ips`
    const nd = CRASHES([`${nodeOther}\tpid 995\tpath /opt/other/bin/node\tnot-run`, `${nodeBlank}\tpid -\tpath -\tunknown`])
    const n = run([nodeOther, nodeBlank], { 'sandbox-denials.txt': nd })
    expect(crashNote(n)).toMatchObject({ files: [expect.stringMatching(/node-2026-12-07-190005\.ips .*pid 995 \(\/opt\/other\/bin\/node\)/)] })
    expect(crashCheck(n)).toMatchObject({ ok: false, detail: expect.stringMatching(/^1 crash report\(s\) .*node-2026-12-07-190006/) })
    const nn = run([nodeOther], { 'sandbox-denials.txt': nd.replace('run denials: 0', 'run denials: 1') })
    expect(crashNote(nn)).toBeUndefined()
    expect(crashCheck(nn)!.ok).toBe(false)
    // Without the run's guarantees (a run denial), not-run proves nothing: unknown.
    const d = run([other], { 'sandbox-denials.txt': den.replace('run denials: 0', 'run denials: 1') })
    expect(crashNote(d)).toBeUndefined()
    expect(unknownCheck(d).detail).toMatch(/^1 of unknown source: .*Some App/)
  })
  it('red: a crash report of a program the run runs (bun, B\'s daemon, node, git, walnut) is a FAIL of its own, named, not one of unknown source', () => {
    const crashes = [`${H}/Library/Logs/DiagnosticReports/bun-2026-12-07-190559.ips`, `${H}/Library/Logs/DiagnosticReports/daemon-darwin-arm64-2026-12-07-190600.ips`, `${H}/Library/Logs/DiagnosticReports/node_2026-12-07-190601_Mac.cpu_resource.diag`, `${H}/Library/Logs/DiagnosticReports/walnut-rehearsal-2026-12-07-190602.ips`]
    const c = run([...crashes, `${H}/Library/Logs/DiagnosticReports/bunny-2026-12-07-190603.ips`])
    const k = crashCheck(c)!
    expect(k.ok).toBe(false)
    expect(k.detail).toMatch(/^4 crash report\(s\) of a program the run runs, written while it ran: .*bun-2026-12-07-190559\.ips/)
    expect(k.detail).toMatch(/read each on the Mac/)
    // Another program's crash report (no run program's name) stays of unknown source.
    expect(unknownCheck(c).detail).toMatch(/^1 of unknown source: .*bunny-2026/)
  })
  it('red: the self test\'s own preference decoy (the root\'s name with -decoy-p) is a NOTE with both preference lines, else of unknown source', () => {
    const decoy = `${H}/Library/Preferences/wrb-ab12cd-decoy-p.plist`
    const c = run([decoy])
    expect(c.find((x) => x.note && /the self test's preference decoy/.test(x.name))).toMatchObject({ files: [expect.stringContaining(decoy)] })
    expect(unknownCheck(c).ok).toBe(true)
    const old = run([decoy], { 'selftest.txt': SELFTEST.replace('PASS a preference cannot', 'FAIL a preference cannot') })
    expect(unknownCheck(old).detail).toMatch(/^1 of unknown source: .*wrb-ab12cd-decoy-p\.plist/)
    // Another run's decoy name is no decoy of this run's.
    expect(unknownCheck(run([`${H}/Library/Preferences/wrb-ffffff-decoy-p.plist`])).ok).toBe(false)
  })
})

describe('the mid-run watch judges with the same production as the end judge', () => {
  it('red: the agent\'s watch on the Mac (mac-watch.ts) passes the gate\'s production pids (productionPids) and the run\'s task to productionVerdict, so other work coming or going mid-run is no abort and the run\'s own jobs are never other work; the driver no longer judges a process list', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const watch = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/mac-watch.ts'), 'utf8')
    const calls = [...watch.matchAll(/productionVerdict\(([^\n]*)\)/g)].map((m) => m[1]!)
    expect(calls.length).toBe(1)
    expect(calls[0]).toMatch(/s\.production, s\.task, s\.first\)?$/)
    expect(watch).toMatch(/production: productionPids\(gate\)/)
    const driver = fs.readFileSync(path.resolve(import.meta.dirname, '../../scripts/leader-switch/real-world.ts'), 'utf8')
    expect(driver).not.toMatch(/productionVerdict\(/)
    expect(driver).toMatch(/task: opts\.dial!\.task/)
  })
})
