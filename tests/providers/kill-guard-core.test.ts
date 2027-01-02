/**
 * The kill guard (src/providers/kill-guard-core.ts): what an agent's kill may reach.
 *
 * Nothing here can signal anything. The process table is made up, its pids lie above any the
 * system gives out (PID0), what sends a signal is an `echo SENT`, and the shells run with their own
 * kill builtin switched off and a PATH whose `kill` is that echo too, so even a guard that failed
 * to load would only print.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import {
  KILL_FOREIGN_MAX, KILL_GUARD_SCRIPT, KILL_MAX, KILL_REFUSED, KILL_REFUSED_EXIT, KILL_SHIM_COMMANDS, STARTED_BY_TASK_ENV, STOP_TREE,
  dropGuardVars, dropKillGuard, killGuardEnv, killGuardNodeEnv, removeKillGuard, withoutGuardVars, WITHOUT_KILL_GUARD_SH, killGuardFiles, killGuardKeeper, killGuardNodePreload, killGuardPython, killGuardScript, killGuardShellFile, writeKillGuard,
} from '../../src/providers/kill-guard-core.js'
import { killBypassRefusal } from '../../src/core/hosts/host-exec-kill.js'
import { PATTERN_KILL_GUARD_COMMAND } from '../../src/providers/pattern-kill-guard-hook.js'
import { withoutSessionIdentity } from '../../src/providers/session-env.js'
import { guardedPath } from '../setup/exec-guard.js'

/** Above Linux's highest pid_max (4194304) and macOS's (99999): no process has one. */
const PID0 = 90_000_000
const P = (n: number) => PID0 + n
const has = (cmd: string) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0

/**
 * The made-up machine: init 1; a Walnut server 10 with two sessions' CLIs, mine (20) and another
 * task's (30); my shell 21 runs the command, my test 22 has a child 23 and a grandchild 24; my
 * earlier server 40 was handed to init and only its env names this task; a proxy 50 is nobody's.
 */
const ROWS: Array<[pid: number, ppid: number, pgid: number, args: string, env?: 'mine' | 'other' | 'made-up' | 'gone']> = [
  [P(10), 1, P(10), '/opt/open-walnut/daemon --service'],
  [P(20), P(10), P(20), 'claude -p --output-format stream-json', 'mine'],
  [P(21), P(20), P(21), '/bin/bash -c x', 'mine'],
  [P(22), P(21), P(22), 'node test.js', 'mine'],
  [P(23), P(22), P(22), 'node worker.js'],
  [P(24), P(23), P(22), 'sleep 100'],
  [P(30), P(10), P(30), 'claude -p --output-format stream-json', 'other'],
  [P(31), P(30), P(31), '/bin/bash -c y', 'other'],
  [P(32), P(31), P(31), 'node other-test.js', 'other'],
  [P(40), 1, P(40), 'node server.js', 'mine'],
  [P(41), P(40), P(41), 'renderer'],
  [P(42), 1, P(40), 'left-in-its-group'],
  [P(61), 1, P(61), 'walnut web'],
  [P(62), P(61), P(62), 'node its-child.js'],
  [P(50), 1, P(50), 'python3 proxy.py'],
  // Orphans whose environment nobody can read, as macOS's own bash is: a script of my folder with its
  // sleep; the same script started by the other task (its child says so), and under its shell; and
  // inline code that only names my folder.
  [P(70), 1, P(70), '/bin/bash /h/open-walnut/tasks/task-mine/queue.sh'],
  [P(71), P(70), P(70), 'sleep 120'],
  [P(72), 1, P(72), '/bin/bash /h/open-walnut/tasks/task-mine/tool.sh'],
  [P(73), P(72), P(72), 'node work.js', 'other'],
  [P(74), P(31), P(74), '/bin/bash /h/open-walnut/tasks/task-mine/tool.sh'],
  [P(75), 1, P(75), 'python3 -c x="/h/open-walnut/tasks/task-mine/log";run()'],
  [P(76), 1, P(76), '/bin/bash /h/open-walnut/tasks/task-mine-2/queue.sh'],
  // Left behind by a script that ended, still in the group it was started in: my command's, and another task's.
  [P(96), 1, P(21), 'sleep 60'],
  [P(97), 1, P(31), 'sleep 60'],
  // One-shot runs of an engine a tool of mine started, and left behind; another task's; and a session of
  // this same task, which Walnut runs.
  [P(90), 1, P(90), '/bin/bash /tmp/check/claude -p --output-format json --settings {"hooks":{}}', 'mine'],
  [P(91), 1, P(91), 'codex exec --json look', 'mine'],
  [P(92), 1, P(92), 'claude -p --output-format json', 'other'],
  [P(93), P(10), P(93), 'claude -p --output-format stream-json --verbose --input-format stream-json', 'mine'],
  [P(94), 1, P(94), 'codex app-server', 'mine'],
  [P(95), 1, P(95), 'claude --resume 5', 'mine'],
  [P(200), 1, P(200), 'codex app-server -c developer_instructions=run exec now', 'mine'],
  [P(201), 1, P(201), 'codex --yolo please exec the plan', 'mine'],
  [P(202), 1, P(202), 'gemini --experimental-acp -p x', 'mine'],
  [P(203), 1, P(203), 'claude --resume abc --append-system-prompt use the -p flag', 'mine'],
  [P(204), 1, P(204), 'codex -c model=x --json exec look', 'mine'],
  [P(205), 1, P(205), 'claude --model opus --verbose --print look', 'mine'],
  // In the table, ended before anything else about it was read: a loop's short sleep.
  [P(98), 1, P(98), 'sleep 0.2', 'gone'],
  [P(100), 1, P(100), 'claude -p --output-format json', 'mine'],
  // A loop of mine whose first process ended, so its group has no leader left, with its sleep.
  [P(103), 1, P(105), 'claude -p --output-format json', 'mine'],
  [P(104), P(103), P(105), 'sleep 0.2', 'gone'],
  [P(101), P(100), P(102), 'sleep 0.2', 'gone'],
  // The same script where it is no orphan: in the person's terminal, in tmux, below another task's script.
  [P(80), 1, P(80), '/Applications/Terminal.app/Contents/MacOS/Terminal'],
  [P(81), P(80), P(81), 'login -pf me'],
  [P(82), P(81), P(82), '-bash'],
  [P(83), P(82), P(83), 'bash /h/open-walnut/tasks/task-mine/x.sh'],
  [P(84), 1, P(84), 'tmux'],
  [P(85), P(84), P(85), '/bin/bash /h/open-walnut/tasks/task-mine/x.sh'],
  [P(86), 1, P(86), '/bin/bash /h/open-walnut/tasks/task-other/run.sh'],
  [P(87), P(86), P(86), '/bin/bash /h/open-walnut/tasks/task-mine/tool.sh'],
  // Walnut servers started with an environment that names nobody (PLACES says on what data): trial ones
  // of my folder's code, one of them a program of its own name, with what runs below them; and the rest.
  [P(210), 1, P(210), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(211), P(210), P(211), 'sleep 5'],
  [P(212), 1, P(212), '/h/open-walnut/tasks/task-mine/wt/dist/daemon --service'],
  [P(213), P(212), P(213), 'node its-worker.js'],
  [P(214), 1, P(214), 'bun /h/open-walnut/tasks/task-mine/wt/dist/cli.js web --port 4000'],
  [P(215), P(214), P(215), 'node its-worker.js', 'other'],
  [P(216), P(214), P(216), '/h/.local/share/open-walnut/daemon/versions/a/daemon --service'],
  [P(217), P(214), P(217), 'claude -p --input-format stream-json'],
  [P(220), 1, P(220), '/h/.local/share/open-walnut/daemon/versions/a/daemon --service'],
  [P(221), 1, P(221), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(222), 1, P(222), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(223), 1, P(223), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(224), 1, P(224), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start', 'other'],
  [P(225), 1, P(225), 'bun /h/open-walnut/tasks/task-other/wt/src/providers/daemon-standalone.ts --start'],
  [P(226), 1, P(226), '/h/.local/share/open-walnut/daemon/versions/a/daemon --service'],
  [P(227), 1, P(227), 'bun /h/open-walnut/tasks/task-mine/wt/dist/cli.js web --port 4000'],
  // Another task runs my folder's code with a clean environment: below its shell, in its group, on data
  // in its folder; and what stands below a trial server of mine with another's or a real one between.
  [P(230), P(31), P(230), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(231), 1, P(215), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(232), 1, P(232), 'bun /h/open-walnut/tasks/task-mine/wt/src/providers/daemon-standalone.ts --start'],
  [P(233), P(215), P(233), '/bin/bash -c z'],
  [P(234), P(210), P(234), 'node on-real-data.js'],
  [P(235), P(234), P(235), '/bin/bash -c z'],
  [P(236), P(210), P(236), '/h/.local/share/open-walnut/daemon/versions/a/daemon --service'],
  // The host's own server by its bare name, below an orphaned script of mine.
  [P(237), P(70), P(237), 'walnut web --port 3456'],
  // What trial Walnut servers of mine left behind when they ended (PLACES): a worker with the engine it runs
  // and the engine's own shell, twice as the two kinds of test leave them; an engine started by hand on trial data.
  [P(240), 1, P(240), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/open-walnut-eph-1/a', 'made-up'],
  [P(241), P(240), P(241), 'opencode acp', 'made-up'],
  [P(242), P(241), P(241), '/bin/bash -c w', 'made-up'],
  [P(243), 1, P(243), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/acp-srv-e2e-daemon-1/a', 'made-up'],
  [P(244), P(243), P(244), 'bun /h/open-walnut/tasks/task-mine/open-walnut/tests/providers/mock-acp-agent.mjs', 'made-up'],
  [P(245), 1, P(245), '/h/open-walnut/tasks/task-mine/engines/node_modules/.bin/opencode acp --print-logs'],
  [P(246), 1, P(246), 'bun /h/.open-walnut-worktrees/open-walnut/fix-task-mine/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'made-up'],
  // An installed engine such a server ran: its server says which task started it, mine or another.
  [P(247), 1, P(247), 'codex app-server', 'made-up'],
  [P(248), 1, P(248), 'codex app-server', 'made-up'],
  [P(249), 1, P(249), 'codex app-server', 'made-up'],
  // The same where it may not count: on the host's own server's folder, on data nobody can read, below another
  // task's real session, another task's own code, and a folder whose name only begins like mine.
  [P(250), 1, P(250), 'codex app-server', 'other'],
  [P(251), 1, P(251), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /h/s/a'],
  [P(252), P(30), P(252), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'made-up'],
  [P(253), 1, P(253), 'bun /h/open-walnut/tasks/task-other/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'made-up'],
  [P(254), 1, P(254), 'bun /h/.open-walnut-worktrees/open-walnut/fix-task-mine-2/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'made-up'],
  [P(255), 1, P(255), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'other'],
  // Engines my environment names: one a trial server runs, and sessions of this task on the host's own server.
  [P(256), 1, P(256), 'claude -p --input-format stream-json', 'mine'],
  [P(257), P(10), P(257), 'claude -p --input-format stream-json', 'mine'],
  [P(258), P(10), P(258), 'bun /h/.local/share/open-walnut/daemon/versions/a/acp-worker.js --journal /h/s/b', 'mine'],
  [P(259), P(258), P(259), 'opencode acp', 'mine'],
  // Started by a trial server of mine, yet not mine to stop: a server on the person's data, and a session for another
  // task's real folder. My folder's code: in another task's tests (a reviewer's, in my workspace), and naming one by its id.
  [P(260), 1, P(260), 'walnut web'],
  [P(261), 1, P(261), 'claude -p --input-format stream-json', 'other'],
  [P(262), 1, P(262), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'made-up'],
  [P(263), 1, P(263), 'bun /h/open-walnut/tasks/task-mine/open-walnut/dist/daemon-binaries/acp-worker.js --journal /tmp/x/a', 'other'],
  [P(264), 1, P(264), 'node /h/.open-walnut-worktrees/open-walnut/fix-task-mine/dist/walnut web --port 3456'],
  [P(265), 1, P(265), 'node /h/.open-walnut-worktrees/open-walnut/fix-task-mine/dist/walnut web --port 3456'],
  [P(266), 1, P(266), 'bun /h/open-walnut/tasks/task-mine/wt/dist/cli.js web --port 4000'],
  // The host's own server by the way its service starts it.
  [P(267), 1, P(267), '/opt/bun /h/.open-walnut-host/app/1/dist/cli.js web --port 3456'],
  ...Array.from({ length: 200 }, (_, i): [number, number, number, string] => [P(1000 + i), 1, P(1000 + i), `svc-${i}`]),
]
const ALL = ROWS.map((r) => r[0])
const TRIAL = '/tmp/rcl-a/home'
const MINE_HOME = '/h/open-walnut/tasks/task-mine/tmp/lv-1/home'
/** What the two kinds of test leave: a server with a home in my folder, and one with both data folders in /tmp. */
const EPH = [MINE_HOME, undefined, '/tmp/open-walnut-eph-1', '/tmp/open-walnut-eph-1/task-dirs/task-made-up'] as const
const E2E = ['/tmp/open-walnut-test-home-1', '/tmp/open-walnut-test-runtime-1', '/tmp/acp-srv-e2e-daemon-1', '/tmp/open-walnut-test-runtime-1/task-dirs/task-made-up'] as const
const PLACE_KEYS = ['HOME', 'OPEN_WALNUT_HOME', 'WALNUT_DAEMON_DIR', 'WALNUT_TASK_DIR', STARTED_BY_TASK_ENV]
/** PLACE_KEYS of those whose environment can be read. */
const PLACES: Record<number, readonly [home: string, data?: string, run?: string, taskDir?: string, startedBy?: string]> = {
  210: [TRIAL, undefined, '/tmp/rcl-a/run'], 211: [TRIAL], 212: [TRIAL], 213: [TRIAL],
  214: ['/h', '/tmp/rcl-b/data', '/tmp/rcl-b/run'], 215: ['/h', '/tmp/rcl-b/data', '/tmp/rcl-b/run'], 217: ['/h', '/tmp/rcl-b/data', '/tmp/rcl-b/run'],
  216: ['/h', undefined, '/tmp/open-walnut'], 220: ['/h', undefined, '/tmp/open-walnut'], // the host's own server
  221: ['/h'], 222: [TRIAL, undefined, '/tmp/open-walnut'], // 223: cannot be read
  224: [TRIAL], 225: [TRIAL], 226: [TRIAL], 227: ['/h', undefined, '/tmp/rcl-b/run'],
  230: [TRIAL], 231: [TRIAL], 232: ['/h/open-walnut/tasks/task-other/box/home'], 234: ['/h'], 237: ['/h'], // 236: cannot be read
  240: EPH, 241: EPH, 242: EPH, 243: E2E, 244: E2E, 245: ['/tmp/oc-1'], 246: E2E,
  // A real home: only the process manager's folder is thrown away.
  247: ['/h', undefined, '/tmp/acp-srv-1', '/tmp/acp-srv-1/task-dirs/task-made-up', 'task-mine'],
  248: ['/h', undefined, '/tmp/acp-srv-1', '/tmp/acp-srv-1/task-dirs/task-made-up', 'task-other'],
  249: ['/h', undefined, '/tmp/acp-srv-1', '/tmp/acp-srv-1/task-dirs/task-made-up'],
  250: ['/h', undefined, '/tmp/open-walnut', '/h/open-walnut/tasks/task-other', 'task-mine'], // 251: cannot be read
  252: E2E, 253: E2E, 254: E2E, 255: ['/tmp/x', undefined, '/tmp/x-run', '/h/open-walnut/tasks/task-other'],
  256: ['/h', undefined, '/tmp/x-run'], 257: ['/h', undefined, '/tmp/open-walnut'], 258: ['/h', undefined, '/h/.cache/open-walnut'], // 259: cannot be read
  260: ['/h', undefined, '/tmp/x-run', undefined, 'task-mine'], 261: ['/h', undefined, '/tmp/x-run', '/h/open-walnut/tasks/task-other', 'task-mine'],
  264: ['/h', undefined, '/tmp/open-walnut'], 266: ['/h', undefined, '/tmp/x-run', undefined, 'task-mine'], // 265: cannot be read
  262: [...E2E, 'task-other'], 263: ['/tmp/x', undefined, undefined, '/tmp/x/task-dirs/task-9'],
}

/** The repo's scripts an agent runs that stop a process they did not start, each after its own check. */
const KILL_TOOLS = ['scripts/deploy-committed.sh', 'scripts/dev-prod.sh', 'scripts/pw-cleanup.sh', 'scripts/walnut-sandbox.sh', 'scripts/onboarding-cleanroom.sh', 'scripts/leader-switch/real/cleanup.sh', 'scripts/leader-switch/real/mac/cleanup-recorded.sh']

let root: string
let guard: string
let shellFile: string
let bin: string

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kill-guard-'))
  bin = path.join(root, 'bin')
  fs.mkdirSync(bin)
  const table = path.join(root, 'table'), env = path.join(root, 'env'), args = path.join(root, 'args'), owner = path.join(root, 'owner'), places = path.join(root, 'places')
  fs.writeFileSync(places, Object.entries(PLACES).flatMap(([n, v]) => PLACE_KEYS.flatMap((k, i) => v[i] ? [`${P(Number(n))} ${k}=${v[i]}`] : [])).join('\n') + '\n')
  fs.writeFileSync(owner, ROWS.filter((r) => r[4] && r[4] !== 'gone').map((r) => `${r[0]} task-${r[4]}`).join('\n') + '\n')
  fs.writeFileSync(table, `    1     0     1 init\n${ROWS.map(([p, pp, pg, a]) => `${p} ${pp} ${pg} ${a.split(' ')[0]}`).join('\n')}\n`)
  fs.writeFileSync(env, ROWS.filter((r) => r[4] === 'mine').map((r) => r[0]).join('\n') + '\n')
  fs.writeFileSync(args, ROWS.filter((r) => r[4] !== 'gone').map(([p, , , a]) => `${p} ${a}`).join('\n') + '\n')
  const pick = (file: string) => `wk_pick '${file}'`
  guard = path.join(root, KILL_GUARD_SCRIPT)
  fs.writeFileSync(guard, killGuardScript({ table: `cat '${table}'`, envOf: pick(env), argsOf: pick(args), ownerOf: pick(owner), placesOf: pick(places), liveOf: 'wk_tlive', ceilOf: 'true', send: 'echo SENT', quick: false, graceSeconds: 0 })
    .replace('export wk_key wk_id\n', `export wk_key wk_id\nwk_pick() { wk_from=$1; shift; for wk_x; do grep "^$wk_x\\( \\|$\\)" "$wk_from"; done; }\nwk_tlive() { [ -n "$WK_NO_PS" ] && return; wk_pick '${args}' "$@" | cut -d' ' -f1; echo "$$$$"; }\n`))
  shellFile = path.join(root, 'shell.sh')
  fs.writeFileSync(shellFile, killGuardShellFile(root, { send: 'echo SENT' }))
  // The incident's own ps (two columns in one -o) reads the made-up table too; any other program named kill prints.
  fs.writeFileSync(path.join(bin, 'ps'), `#!/bin/sh\nawk '{ print $1, $2 }' '${table}'\n`, { mode: 0o755 })
  for (const c of KILL_SHIM_COMMANDS) fs.writeFileSync(path.join(bin, c), `#!/bin/sh\nexec /bin/sh '${guard}' ${c} "$@"\n`, { mode: 0o755 })
})
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }) })

const taskEnv = (extra: Record<string, string> = {}) => ({ PATH: `${bin}:/usr/bin:/bin`, HOME: root, WALNUT_TASK_DIR: '/t/mine', CLAUDE_PID: String(P(20)), ...extra })

/** The guard asked for a kill by my shell (21). */
function ask(args: string[], env: Record<string, string> = {}, from = P(21)) {
  const r = spawnSync('/bin/sh', [guard, 'check', String(from), ...args], { env: taskEnv(env), encoding: 'utf8' })
  return { code: r.status, text: r.stderr + r.stdout }
}

/** A line in a real bash or zsh whose own kill is off and whose guard only prints what it would send. */
function line(shell: 'bash' | 'zsh', text: string, env: Record<string, string> = {}) {
  const off = shell === 'bash' ? 'enable -n kill' : 'disable kill'
  // $$ is this test's own shell, which the made-up table does not hold: it stands in as my shell 21.
  const file = path.join(root, `shell-${shell}.sh`)
  fs.writeFileSync(file, fs.readFileSync(shellFile, 'utf8').replaceAll('check "$$"', `check ${P(21)}`))
  const r = spawnSync(shell, ['-c', `${off}; . '${file}'; ${text}`], { env: taskEnv(env), encoding: 'utf8' })
  return { code: r.status, out: r.stdout, err: r.stderr, text: r.stdout + r.stderr }
}

describe('the incident of 2026-12-22, word for word', () => {
  // 22:37:32Z: `s[p[i]]` creates the key it tests, so the END loop prints every process.
  // Its ps asked for two columns in one -o, which this repo's own lines never do: put together here.
  const COLUMNS = ['pid=', 'ppid='].join(',')
  const INCIDENT = String.raw`P=$(cut -d' ' -f1 $R/pid)
pkids=$(ps -eo ${COLUMNS} | awk -v r=$P 'BEGIN{s[r]=1}{p[$1]=$2}END{do{c=0;for(i in p)if(!s[i]&&s[p[i]]){s[i]=1;c=1}}while(c);for(i in s)print i}')
echo "$pkids" | tr '\n' ' '; kill -TERM $pkids`

  it('names every process, and signals none', () => {
    fs.writeFileSync(path.join(root, 'pid'), `${P(22)} x\n`)
    const r = line('bash', INCIDENT, { R: root })
    for (const p of ALL) expect(r.out, 'the list holds the whole machine').toContain(String(p))
    expect(r.text).toContain(KILL_REFUSED)
    expect(r.text).toContain(`${ALL.length + 2} processes at once`)
    expect(r.text).toContain(STOP_TREE)
    expect(r.text).not.toContain('SENT')
  })
})

describe('the second one, 23:31Z: pids found by name, then written out', () => {
  // Eight builds and lands matched `ps | grep`; one was the task's own. No list, no pattern on the line.
  const found = [P(22), P(32), ...Array.from({ length: 6 }, (_, i) => P(1000 + i))]
  it.each((['bash', 'zsh'] as const).filter(has))('%s: refuses all eight and says whose', (shell) => {
    const r = line(shell, `kill ${found.join(' ')}`)
    expect(r.text).toContain('7 of its 8 processes were not started by this task')
    expect(r.text).toContain('task-other')
    expect(r.text).not.toContain('SENT')
  })
})

describe('what a kill may reach', () => {
  const allowed: Array<[string, string[], number?]> = [
    ['its own child', ['-TERM', String(P(22))]],
    ['a child whose environment does not name the task', [String(P(23))]],
    ['its own process group', ['-9', '--', `-${P(22)}`]],
    ['a server it started earlier, now under init', ['-INT', String(P(40))]],
    ['what a server of its own started, whose environment cannot be read', [String(P(41))]],
    ['what it started itself, though its own name is a server\'s', [String(P(62))], P(61)],
    ['its whole test', [P(22), P(23), P(24)].map(String)],
    ['a pid that is gone', [String(P(77))]],
    ['the group of that server, one of it left with a cleared environment', ['--', `-${P(40)}`]],
    ['several in one word', [`${P(22)} ${P(23)}`]],
    ['a job of its shell', ['%1']],
    ['a look at one of another task', ['-0', String(P(32))]],
    ['the same, spelled -s 0', ['-s', '0', String(P(32))]],
    ['the list of signals', ['-l']],
  ]
  it.each(allowed)('lets through %s', (_what, args, from) => {
    const r = ask(args, {}, from)
    expect(r.code, r.text).toBe(0)
    expect(r.text).toBe('')
  })

  const refused: Array<[string, string[], RegExp]> = [
    ['every process: -1', ['-9', '-1'], /every process of this user/],
    ['-1 with no signal', ['--', '-1'], /every process of this user/],
    ['-1 alone', ['-1'], /every process of this user/],
    ['-1 among others', [String(P(22)), '-1'], /every process of this user/],
    ['another task\'s test', [String(P(32))], /not started by this task/],
    ['one of another task among its own', [P(22), P(23), P(32)].map(String), /1 of its 3 processes/],
    ['another task\'s group', ['-TERM', '--', `-${P(31)}`], /2 of its 2 processes|not started by this task/],
    ['a process no task started', [String(P(50))], /python3 proxy\.py/],
    ['its own engine', [String(P(20))], /this session's own engine/],
    ['the server above it', [String(P(10))], /this session's own engine or a process above it/],
    ['another session\'s engine', [String(P(30))], /a Walnut server or an engine's session/],
    ['init', ['1'], /own engine or a process above it/],
    ['a pid written another way: 0-padded', [`0${P(32)}`], /not a pid it can check/],
    ['with a plus', [`+${P(32)}`], /not a pid it can check/],
    ['every process, 0-padded', ['-9', '--', '-01'], /not a pid it can check/],
    ['a group with no number', ['--', '-'], /not a pid it can check/],
    ['a name', ['node'], /not a pid it can check/],
    ['a signal after a harmless flag', ['-0', '-s', 'KILL', String(P(32))], /names two signals/],
    ['the machine as a list', ALL.map(String), /processes at once/],
    ['a list passed as one word', [ALL.slice(0, 100).join('\n')], /processes at once/],
  ]
  it.each(refused)('refuses %s', (_what, args, why) => {
    const r = ask(args)
    expect(r.code, r.text).toBe(KILL_REFUSED_EXIT)
    expect(r.text).toMatch(why)
    expect(r.text).toContain(STOP_TREE)
  })

  it('knows its own by the task\'s id, however its folder is spelled', async () => {
    // Real processes, read and never signalled: each ends when its stdin closes.
    const text = killGuardScript()
    const lib = text.slice(text.indexOf('if [ -n "${WALNUT_TASK_DIR-}" ]'), text.indexOf('wk_log() {'))
    const dir = path.join(root, 'open-walnut', 'tasks', 'T-1')
    fs.mkdirSync(dir, { recursive: true })
    const script = path.join(dir, 'queue.sh')
    fs.writeFileSync(script, 'read line\n')
    const node = [process.execPath, '-e', 'process.stdin.resume().on("end", () => process.exit())']
    const cases: Array<[name: string, own: boolean, argv: string[], env: Record<string, string>]> = [
      ['the same spelling', true, node, { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-1' }],
      ['another spelling', true, node, { WALNUT_TASK_DIR: '/mnt/disk/home/me/.local/state/open-walnut/tasks/T-1' }],
      ['its id', true, node, { WALNUT_TASK_ID: 'T-1' }],
      ['its id, in a folder that names no task', true, node, { WALNUT_TASK_ID: 'T-1', WALNUT_TASK_DIR: '/tmp/shots' }],
      ['another task', false, node, { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2' }],
      ['a longer id', false, node, { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-12', WALNUT_TASK_ID: 'T-12' }],
      ['a folder below another task', false, node, { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-1/x' }],
      ['another task that inherited its id', false, node, { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2', WALNUT_TASK_ID: 'T-1' }],
      ['another task that runs its script', false, ['/bin/sh', script], { WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2' }],
      ['a script in its folder, where the environment can be read and names nobody', false, ['/bin/sh', script], {}],
    ]
    const kids = cases.map(([, , [cmd, ...args], env]) => spawn(cmd, args, { env: { PATH: guardedPath([]), ...env }, stdio: ['pipe', 'ignore', 'ignore'] }))
    try {
      await Promise.all(kids.map((k) => new Promise((ok, bad) => { k.once('spawn', ok); k.once('error', bad) })))
      const r = spawnSync('/bin/sh', ['-c', `${lib}\nwk_env_of ${kids.map((k) => k.pid).join(' ')}`], { env: { PATH: guardedPath([]), WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-1' }, encoding: 'utf8' })
      const own = new Set(r.stdout.trim().split('\n').map(Number))
      const owner = spawnSync('/bin/sh', ['-c', `${lib}\nwk_owner_of ${kids.map((k) => k.pid).join(' ')}`], { env: { PATH: guardedPath([]) }, encoding: 'utf8' }).stdout
      const inherited = cases.findIndex((c) => c[0] === 'another task that inherited its id')
      expect(owner).toContain(`${kids[inherited].pid} T-2\n`)
      expect(cases.filter((_, i) => own.has(kids[i].pid!)).map((c) => c[0]), r.stderr).toEqual(cases.filter((c) => c[1]).map((c) => c[0]))
    } finally { for (const k of kids) k.stdin!.end() }
  })
  it('macOS: an orphaned script of its own folder is its own, unless anything says otherwise', () => {
    const mac = path.join(root, 'mac.sh')
    const text = fs.readFileSync(guard, 'utf8')
    fs.writeFileSync(mac, text.replace('then wk_near=; else', 'then wk_near=1; else'))
    const linux = path.join(root, 'linux.sh')
    fs.writeFileSync(linux, text.replace('else wk_near=1; fi', 'else wk_near=; fi'))
    const ask = (file: string, ...pids: number[]) => spawnSync('/bin/sh', [file, 'check', String(P(21)), '-TERM', '--', ...pids.map(String)], { env: taskEnv({ WALNUT_TASK_DIR: '/h/open-walnut/tasks/task-mine' }), encoding: 'utf8' }).status
    expect(fs.readFileSync(mac, 'utf8')).not.toBe(text.replace('else wk_near=1; fi', 'else wk_near=; fi'))
    for (const n of [70, 71]) expect(ask(mac, P(n)), `P(${n})`).toBe(0)
    for (const n of [72, 73, 74, 75, 76, 80, 83, 85, 86, 87, 50, 32]) expect(ask(mac, P(n)), `P(${n})`).toBe(KILL_REFUSED_EXIT)
    expect(ask(mac, P(70), P(50))).toBe(KILL_REFUSED_EXIT)
    // Where every environment can be read, one that names nobody is nobody's.
    for (const n of [70, 71, 72]) expect(ask(linux, P(n)), `linux P(${n})`).toBe(KILL_REFUSED_EXIT)
  })
  it.each(['linux', 'macOS'])('%s: a trial server of its own folder may be stopped with what is below it, the host\'s own and another task\'s never', (os) => {
    const file = path.join(root, `servers-${os}.sh`)
    const text = fs.readFileSync(guard, 'utf8')
    fs.writeFileSync(file, os === 'linux' ? text.replace('else wk_near=1; fi', 'else wk_near=; fi') : text.replace('then wk_near=; else', 'then wk_near=1; else'))
    const run = (mode: string[], n: number, env: Record<string, string> = {}) => spawnSync('/bin/sh', [file, ...mode, String(P(n))], { env: taskEnv({ WALNUT_TASK_DIR: '/h/open-walnut/tasks/task-mine', ...env }), encoding: 'utf8' })
    const check = (n: number, env?: Record<string, string>) => run(['check', String(P(21)), '-TERM', '--'], n, env)
    for (const n of [210, 211, 212, 213, 214, 217]) expect(check(n).status, `P(${n}) ${check(n).stderr}`).toBe(0)
    const tree = run([STOP_TREE], 212)
    expect(tree.stdout.match(/SENT -TERM -- (.*)/)?.[1].trim().split(' ').sort(), tree.stderr).toEqual([String(P(212)), String(P(213))])
    // The host's own server, wherever it stands, and whatever its caller says.
    const reason = { WALNUT_KILL_REASON: 'I started this one myself' }
    for (const n of [216, 220, 226, 236, 267]) for (const env of [{}, reason]) expect(check(n, env), `P(${n})`).toMatchObject({ status: KILL_REFUSED_EXIT, stderr: expect.stringContaining('is a Walnut server') })
    // Another task's: started by it, its code, its folder's data, and what it runs below mine.
    for (const n of [215, 224, 225, 230, 231, 232, 233]) expect(check(n).status, `P(${n})`).toBe(KILL_REFUSED_EXIT)
    expect(check(237).status, 'the host\'s own by its bare name').toBe(KILL_REFUSED_EXIT)
    // My folder's code as an orphan on the person's data or on data nobody can read, started by a trial server of
    // mine or not, and in my workspace.
    for (const n of [221, 222, 223, 227, 264, 265, 266]) expect(check(n).status, `P(${n})`).toBe(KILL_REFUSED_EXIT)
    // Below mine but on real data, or behind a process that is. On macOS an orphan that runs a script of my
    // folder is mine with what it started (the test above), so there I may stop those.
    for (const n of [234, 235]) expect(check(n).status, `P(${n})`).toBe(os === 'linux' ? KILL_REFUSED_EXIT : 0)
    expect(run([STOP_TREE], 214)).toMatchObject({ status: KILL_REFUSED_EXIT, stdout: expect.not.stringContaining('SENT') })
  })
  it.each(['linux', 'macOS'])('%s: an engine or a worker a trial server of this task left behind may be stopped, a real session never', (os) => {
    const file = path.join(root, `engines-${os}.sh`)
    const text = fs.readFileSync(guard, 'utf8')
    fs.writeFileSync(file, os === 'linux' ? text.replace('else wk_near=1; fi', 'else wk_near=; fi') : text.replace('then wk_near=; else', 'then wk_near=1; else'))
    const run = (mode: string[], n: number, env: Record<string, string> = {}) => spawnSync('/bin/sh', [file, ...mode, String(P(n))], { env: taskEnv({ WALNUT_TASK_DIR: '/h/open-walnut/tasks/task-mine', ...env }), encoding: 'utf8' })
    const check = (n: number, env?: Record<string, string>) => run(['check', String(P(21)), '-TERM', '--'], n, env)
    for (const n of [240, 241, 243, 244, 245, 246, 247, 256]) expect(check(n).status, `P(${n}) ${check(n).stderr}`).toBe(0)
    // With all below it: the shell under the engine too.
    for (const [top, all] of [[240, [240, 241, 242]], [243, [243, 244]], [245, [245]]] as const) {
      const r = run([STOP_TREE], top)
      expect(r.stdout.match(/SENT -TERM -- (.*)/)?.[1].trim().split(' ').sort(), r.stderr).toEqual(all.map((n) => String(P(n))))
    }
    // The person's sessions, this task's own included; what another task started; what nobody can read. No reason opens them.
    for (const n of [20, 30, 93, 94, 248, 249, 250, 251, 252, 253, 254, 255, 257, 258, 259, 260, 261, 262, 263]) {
      for (const env of [{}, { WALNUT_KILL_REASON: 'task-other task-made-up: I started this one myself' }]) expect(check(n, env).status, `P(${n})`).toBe(KILL_REFUSED_EXIT)
      expect(run([STOP_TREE], n), `tree of P(${n})`).toMatchObject({ status: KILL_REFUSED_EXIT, stdout: expect.not.stringContaining('SENT') })
    }
  })
  it('reads on what data a process runs from its environment', async () => {
    // Real processes, read and never signalled: each ends when its stdin closes.
    const text = killGuardScript()
    const lib = text.slice(text.indexOf('if [ -n "${WALNUT_TASK_DIR-}" ]'), text.indexOf('wk_log() {'))
    const cases: Array<[says: string, env: Record<string, string>]> = [
      ['trial', { HOME: '/tmp/rcl-a/home' }],
      ['trial', { HOME: '/private/tmp/rcl-a/home', WALNUT_DAEMON_DIR: '/tmp/rcl-a/run' }],
      ['trial', { HOME: '/var/folders/ab/cdef/T/lab-1/home' }],
      ['trial', { HOME: '/home/me/.local/state/open-walnut/tasks/T-1/box/home' }],
      ['trial', { HOME: '/home/me', OPEN_WALNUT_HOME: '/tmp/e-1/data', WALNUT_DAEMON_DIR: '/tmp/e-1/run' }],
      ['trial', { HOME: '/tmp/rcl-a/home', WALNUT_TASK_ID: 'T-1' }],
      ['real', { HOME: '/home/me' }],
      ['real', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/open-walnut' }],
      ['real', { HOME: '/home/me', OPEN_WALNUT_HOME: '/home/me/.open-walnut-host/walnuts/a/data', WALNUT_DAEMON_DIR: '/home/me/.open-walnut-host/walnuts/a/run' }],
      ['real', { HOME: '/home/me', OPEN_WALNUT_HOME: '/tmp/e-1/data' }],
      ['real', { HOME: '/tmp/rcl-a/home', WALNUT_DAEMON_DIR: '/tmp/open-walnut' }],
      ['real', { HOME: '/tmp/rcl-a/home', WALNUT_DAEMON_DIR: '/tmp//open-walnut/' }],
      ['real', { HOME: '/tmp/rcl-a/home', WALNUT_DAEMON_DIR: '/var/folders/ab/cdef/T/open-walnut' }],
      ['real', { HOME: '/tmp/rcl-a/home', OPEN_WALNUT_HOME: '/home/me/.open-walnut' }],
      ['real', { HOME: '/tmp/../home/me' }],
      ['real', { HOME: '/tmp' }],
      // A trial server's own made-up task says nothing; the folder of a real one does, wherever the home is.
      ['trial', { HOME: '/tmp/h-1', WALNUT_TASK_DIR: '/tmp/r-1/task-dirs/T-2' }],
      ['trial', { HOME: '/home/me/.local/state/open-walnut/tasks/T-1/lv/home', WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-1/lv/home/.local/state/open-walnut/tasks/T-2' }],
      ['other', { HOME: '/tmp/h-1', WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2' }],
      // Only the process manager's folder thrown away: a session of a trial server with the person's home.
      ['managed', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/acp-1' }],
      // Which task started the trial server, on all it starts; on real data it says nothing.
      ['ours', { HOME: '/tmp/h-1', WALNUT_TASK_DIR: '/tmp/h-1/task-dirs/T-9', [STARTED_BY_TASK_ENV]: 'T-1' }],
      ['kept', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/acp-1', [STARTED_BY_TASK_ENV]: 'T-1' }],
      ['other', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/acp-1', WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2', [STARTED_BY_TASK_ENV]: 'T-1' }],
      ['other', { HOME: '/tmp/h-1', WALNUT_TASK_ID: 'T-2', WALNUT_TASK_DIR: '/tmp/h-1/task-dirs/T-9' }],
      // Lines of text inside another variable are no variables.
      ['real', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/open-walnut', NOTES: 'x\nWALNUT_DAEMON_DIR=/tmp/x\nHOME=/tmp/h' }],
      ['other', { HOME: '/tmp/h-1', WALNUT_TASK_ID: 'T-2', NOTES: 'x\nWALNUT_TASK_ID=T-1\nWALNUT_STARTED_BY_TASK=T-1' }],
      ['other', { HOME: '/tmp/h-1', [STARTED_BY_TASK_ENV]: 'T-2' }],
      ['real', { HOME: '/home/me', WALNUT_DAEMON_DIR: '/tmp/open-walnut', [STARTED_BY_TASK_ENV]: 'T-1' }],
      ['other', { HOME: '/home/me', WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-2', [STARTED_BY_TASK_ENV]: 'T-1' }],
      ['other', { HOME: '/tmp/rcl-a/home', WALNUT_TASK_ID: 'T-2' }],
      ['other', { HOME: '/home/me/.local/state/open-walnut/tasks/T-2/box/home' }],
      ['other', { HOME: '/tmp/rcl-a/home', WALNUT_DAEMON_DIR: '/home/me/.local/state/open-walnut/tasks/T-12/run' }],
    ]
    const kids = cases.map(([, env]) => spawn(process.execPath, ['-e', 'process.stdin.resume().on("end", () => process.exit())'], { env: { PATH: guardedPath([]), ...env }, stdio: ['pipe', 'ignore', 'ignore'] }))
    try {
      await Promise.all(kids.map((k) => new Promise((ok, bad) => { k.once('spawn', ok); k.once('error', bad) })))
      const r = spawnSync('/bin/sh', ['-c', `${lib}\nwk_data_of ${kids.map((k) => k.pid).join(' ')}`], { env: { PATH: guardedPath([]), WALNUT_TASK_DIR: '/home/me/.local/state/open-walnut/tasks/T-1' }, encoding: 'utf8' })
      const said = new Map(r.stdout.trim().split('\n').map((l) => l.split(' ') as [string, string]))
      expect(cases.map(([, env], i) => [said.get(String(kids[i].pid)), env]), r.stderr).toEqual(cases)
    } finally { for (const k of kids) k.stdin!.end() }
  })
  it('a place named twice, as text beside a macOS environment can, is no trial', () => {
    const text = killGuardScript()
    const lib = text.slice(text.indexOf('if [ -n "${WALNUT_TASK_DIR-}" ]'), text.indexOf('wk_log() {'))
    const says = (...lines: string[]) => spawnSync('/bin/sh', ['-c', `${lib}\nwk_owner_of() { :; }\nwk_places_of() { cat; }\nwk_data_of 5`], { input: lines.map((l) => `5 ${l}\n`).join(''), env: { PATH: guardedPath([]), WALNUT_TASK_DIR: '/h/open-walnut/tasks/T-1' }, encoding: 'utf8' }).stdout.trim()
    expect(says('HOME=/home/me', 'WALNUT_DAEMON_DIR=/tmp/open-walnut', 'WALNUT_DAEMON_DIR=/tmp/x')).toBe('5 real')
    expect(says('HOME=/tmp/h', `${STARTED_BY_TASK_ENV}=T-2`, `${STARTED_BY_TASK_ENV}=T-1`)).toBe('5 real')
    expect(says('HOME=/tmp/h', 'HOME=/tmp/h')).toBe('5 trial')
  })
  it('says what to do about a process nobody is named for, and about another task\'s', () => {
    const ask = (n: number, reason?: string) => spawnSync('/bin/sh', [guard, 'check', String(P(21)), '-TERM', '--', String(P(n))], { env: taskEnv(reason ? { WALNUT_KILL_REASON: reason } : {}), encoding: 'utf8' })
    expect(ask(50).stderr).toMatch(/nothing that says this task started them \(.*proxy\.py\)\. Only when you know it did .*WALNUT_KILL_REASON='<how you know/)
    expect(ask(50, 'my command printed this pid').status).toBe(0)
    expect(ask(32).stderr).toMatch(/not started by this task .*started by task task-other.*with the id of the task/)
    expect(ask(32, 'my command printed this pid').status).toBe(KILL_REFUSED_EXIT)
  })
  it('what a script left behind in the group of my command is mine, in another task\'s it is not', () => {
    const ask = (n: number) => spawnSync('/bin/sh', [guard, 'check', String(P(21)), '-TERM', '--', String(P(n))], { env: taskEnv(), encoding: 'utf8' }).status
    expect(ask(96)).toBe(0)
    expect(ask(97)).toBe(KILL_REFUSED_EXIT)
  })
  it('one that ended while the check ran is not refused, but only when the table can still be read', () => {
    const ask = (env: Record<string, string>, ...a: number[]) => spawnSync('/bin/sh', [guard, 'check', String(P(21)), '-TERM', '--', ...a.map(String)], { env: taskEnv(env), encoding: 'utf8' }).status
    expect(ask({}, P(98))).toBe(0)
    expect(ask({}, P(98), P(22))).toBe(0)
    for (const other of [P(50), P(32), P(30)]) expect(ask({}, P(98), other)).toBe(KILL_REFUSED_EXIT)
    expect(ask({ WK_NO_PS: '1' }, P(98))).toBe(KILL_REFUSED_EXIT)
    // A group: what ended may have left a live one there that the table does not show.
    expect(ask({}, -P(98))).toBe(KILL_REFUSED_EXIT)
    expect(ask({}, -P(98), P(22))).toBe(KILL_REFUSED_EXIT)
    expect(ask({}, -P(98), -P(105))).toBe(KILL_REFUSED_EXIT)
    expect(ask({}, -P(105))).toBe(0)
    const mac = path.join(root, 'mac-gone.sh')
    fs.writeFileSync(mac, fs.readFileSync(guard, 'utf8').replace('then wk_near=; else', 'then wk_near=1; else'))
    const askMac = (t: number) => spawnSync('/bin/sh', [mac, 'check', String(P(21)), '-TERM', '--', String(t)], { env: taskEnv({ WALNUT_TASK_DIR: '/h/open-walnut/tasks/task-mine' }), encoding: 'utf8' }).status
    expect([askMac(-P(98)), askMac(-P(105)), askMac(P(98))]).toEqual([KILL_REFUSED_EXIT, 0, 0])
    const tree = spawnSync('/bin/sh', [guard, STOP_TREE, String(P(100))], { env: taskEnv(), encoding: 'utf8' })
    expect(tree.stdout.split('\n').filter((l) => l.startsWith('SENT -TERM')), tree.stderr).toEqual([`SENT -TERM -- ${P(100)}`])
  })
  it('an engine: this task\'s own headless run may be stopped, a session never', () => {
    const ask = (...a: string[]) => spawnSync('/bin/sh', [guard, 'check', String(P(21)), '-KILL', '--', ...a], { env: taskEnv(), encoding: 'utf8' })
    for (const n of [90, 91, 204, 205]) expect(ask(String(P(n))).status, `P(${n})`).toBe(0)
    expect(ask(`-${P(90)}`).status).toBe(0)
    for (const n of [30, 92, 93, 94, 95, 200, 201, 202, 203]) expect(ask(String(P(n))), `P(${n})`).toMatchObject({ status: KILL_REFUSED_EXIT, stderr: expect.stringContaining('an engine\'s session') })
  })
  it('takes a reason for a few processes of others, never for a server, an engine or many', () => {
    const reason = { WALNUT_KILL_REASON: 'the user asked to stop it' }
    expect(ask([String(P(50))], reason).code).toBe(0)
    expect(ask([String(P(50))], { WALNUT_KILL_REASON: 'yes' }).code).toBe(KILL_REFUSED_EXIT)
    expect(ask(Array.from({ length: KILL_FOREIGN_MAX + 1 }, (_, i) => String(P(1000 + i))), reason).code).toBe(KILL_REFUSED_EXIT)
    // Another task's process: only when the reason names that task.
    expect(ask([String(P(32))], reason).code).toBe(KILL_REFUSED_EXIT)
    expect(ask([String(P(32))], { WALNUT_KILL_REASON: 'the user asked to stop task-other' }).code).toBe(0)
    for (const p of [P(10), P(20), P(30)]) expect(ask([String(p)], reason).code).toBe(KILL_REFUSED_EXIT)
    expect(ask(['--', '-1'], reason).code).toBe(KILL_REFUSED_EXIT)
  })

  it('leaves whose a process is to a tool that checks it itself, never -1 or a machine\'s worth', () => {
    const own = { WALNUT_KILL_OWN_CHECK: 'pid and start time checked here' }
    expect(ask([String(P(10))], own).code).toBe(0)
    expect(ask(['-9', '-1'], own).code).toBe(KILL_REFUSED_EXIT)
    expect(ask(Array.from({ length: 501 }, (_, i) => String(P(5000 + i))), own).code).toBe(KILL_REFUSED_EXIT)
    const root2 = path.resolve(__dirname, '../..')
    for (const f of KILL_TOOLS) expect(fs.readFileSync(path.join(root2, f), 'utf8'), f).toMatch(/^export WALNUT_KILL_OWN_CHECK='.{10,}'$/m)
  })

  it('with no process table lets one plain pid through and refuses a list or a group', () => {
    const blind = path.join(root, 'blind.sh')
    fs.writeFileSync(blind, killGuardScript({ table: 'true', envOf: 'true', argsOf: 'true', ownerOf: 'true', ceilOf: 'true', send: 'echo SENT', quick: false }))
    const run = (...a: string[]) => spawnSync('/bin/sh', [blind, 'check', String(P(21)), ...a], { env: taskEnv(), encoding: 'utf8' }).status
    expect(run(String(P(50)))).toBe(0)
    expect(run(String(P(22)), String(P(23)))).toBe(KILL_REFUSED_EXIT)
    expect(run('--', `-${P(22)}`)).toBe(KILL_REFUSED_EXIT)
  })

  it('checks nothing outside an agent\'s work: the person\'s own shell keeps its kill', () => {
    const r = spawnSync('/bin/sh', [guard, 'check', String(P(21)), String(P(50))], { env: { PATH: '/usr/bin:/bin' }, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
  })
})

describe('however it is written', () => {
  const all = ALL.join(' ')
  const ways: Array<[string, string]> = [
    ['a variable', `L='${all}'; for x in 1; do kill -TERM $(echo $L); done`],
    ['a command substitution', `kill $(echo ${all})`],
    ['xargs', `echo ${all} | xargs kill -9`],
    ['xargs one at a time', `echo ${P(32)} ${P(50)} | xargs -n1 kill`],
    ['a loop', `for p in ${P(32)} ${P(50)} ${P(1001)}; do kill -9 $p; done`],
    ['a pipe into a loop', `printf '%s\\n' ${P(32)} ${P(50)} | while read p; do kill $p; done`],
    ['env', `env kill ${P(32)}`],
    ['errors hidden', `kill ${P(32)} 2>/dev/null`],
    ['-1', 'kill -9 -1'],
    ['a negative group', `kill -9 -- -${P(31)}`],
  ]
  const shells = (['bash', 'zsh'] as const).filter(has)
  it.each(shells.flatMap((s) => ways.map(([what, text]) => [s, what, text] as const)))('%s: %s', (shell, _what, text) => {
    const r = line(shell, text)
    expect(r.text).toContain(KILL_REFUSED)
    expect(r.text).not.toContain('SENT')
  })

  it.each(shells)('%s: a kill of its own goes out as written', (shell) => {
    expect(line(shell, `kill -TERM ${P(22)}`).out.trim()).toBe(`SENT -TERM ${P(22)}`)
    expect(line(shell, `echo ${P(22)} ${P(23)} | xargs kill -9`).out.trim()).toBe(`SENT -9 -- ${P(22)} ${P(23)}`)
    expect(line(shell, `kill -0 ${P(50)}`).out.trim()).toBe(`SENT -0 ${P(50)}`)
    expect(line(shell, `WALNUT_KILL_REASON='the user asked' kill ${P(50)}`).out.trim()).toBe(`SENT ${P(50)}`)
  })

  it('a bash script file, one on stdin, and sh where sh is bash', () => {
    const file = path.join(root, 'shell-bash.sh')
    line('bash', ':')
    const script = path.join(root, 'stop.sh')
    // `type` first: a script that did not get the function never reaches the kill.
    const body = `[ "$(type -t kill)" = function ] || { echo NO-GUARD; exit 1; }\nkill $(echo ${P(32)} ${P(50)})\n`
    fs.writeFileSync(script, body)
    for (const [cmd, args, input] of [['bash', [script], undefined], ['bash', [], body], ['bash', ['-c', body], undefined]] as const) {
      const r = spawnSync(cmd, [...args], { env: taskEnv({ BASH_ENV: file }), input, encoding: 'utf8' })
      expect(r.stdout + r.stderr).toContain(KILL_REFUSED)
      expect(r.stdout).not.toContain('SENT')
    }
    if (spawnSync('sh', ['-c', 'echo "${BASH_VERSION:-no}"'], { encoding: 'utf8' }).stdout.trim() === 'no') return
    for (const shell of shells) {
      const r = line(shell, `sh '${script}'`)
      expect(r.text, shell).toContain(KILL_REFUSED)
    }
  })

  it('pkill and killall signal only what this task started', () => {
    const pg = path.join(root, 'pgbin')
    fs.mkdirSync(pg, { recursive: true })
    // The guard's own PATH starts at /usr/bin: the made-up pgrep is a function in its place.
    const g = path.join(root, 'pg-guard.sh')
    fs.writeFileSync(g, fs.readFileSync(guard, 'utf8').replace('export wk_key wk_id\n', 'export wk_key\npgrep() { echo "$WK_FOUND"; }\n').replaceAll('[ -d /proc/self ] && [ ! -d "/proc/$wk_p" ]', 'false'))
    const run = (cmd: string, found: string, ...a: string[]) => spawnSync('/bin/sh', [g, cmd, ...a], { env: taskEnv({ WK_FOUND: found }), encoding: 'utf8' })
    for (const cmd of ['pkill', 'killall']) {
      expect(run(cmd, `${P(22)}\n${P(32)}`, '-9', 'node').status, cmd).toBe(KILL_REFUSED_EXIT)
      expect(run(cmd, ALL.join('\n'), 'node').status, cmd).toBe(KILL_REFUSED_EXIT)
      expect(run(cmd, `${P(22)}`, '-9', 'node').stdout.trim(), cmd).toBe(`SENT -9 -- ${P(22)}`)
    }
    // pgrep -l prints names beside the pids: a name is every process called so.
    const named = run('pkill', `${P(22)} node`, '-l', 'test.js')
    expect(named.status, named.stdout).toBe(KILL_REFUSED_EXIT)
    expect(run('killall', '', '-s').status).toBe(2)
  })
})

describe(STOP_TREE, () => {
  const tree = (...a: string[]) => {
    const r = spawnSync('/bin/sh', [guard, STOP_TREE, ...a], { env: taskEnv(), encoding: 'utf8' })
    return { code: r.status, text: r.stdout + r.stderr }
  }
  it('stops a process and everything below it, and nothing else', () => {
    const r = tree(String(P(22)))
    const sent = r.text.split('\n').find((l) => l.startsWith('SENT -TERM'))!
    expect(sent.split(' ').slice(3).map(Number).sort()).toEqual([P(22), P(23), P(24)])
  })
  it('-n only lists', () => {
    const r = tree('-n', String(P(22)))
    expect(r.code).toBe(0)
    expect(r.text).toContain('node worker.js')
    expect(r.text).not.toContain('SENT')
  })
  it('takes a server that was handed to init, with what it started', () => {
    expect(tree(String(P(40))).text).toMatch(new RegExp(`SENT -TERM -- .*${P(41)}`))
  })
  it('stops at a signal it was not given, never at KILL', () => {
    for (const a of [['-s'], ['-s', '0', String(P(22))]]) { const r = tree(...a); expect(r.code).toBe(2); expect(r.text).not.toContain('SENT') }
  })
  it('refuses another task\'s tree, an engine, and what is no pid', () => {
    for (const p of [P(31), P(50), P(30), P(10)]) { const r = tree(String(p)); expect(r.code, r.text).toBe(KILL_REFUSED_EXIT); expect(r.text).not.toContain('SENT') }
    for (const a of ['-1', '0', '1', 'node', `-${P(22)}`]) { const r = tree(a); expect(r.code, a).not.toBe(0); expect(r.text).not.toContain('SENT') }
  })
})

describe('process.kill and os.kill', () => {
  // The real call is replaced before the guard wraps it, so nothing reaches the system.
  const cases = `[[${P(32)}, 15], [-1, 9], [${-P(31)}, 9]]`
  it('Node: refuses as EPERM, passes signal 0 and what the check allows', () => {
    const file = path.join(root, 'node.cjs')
    fs.writeFileSync(file, `process.kill = (p, s) => { console.log('SENT', p, s); return true }\n${killGuardNodePreload(root).replaceAll('String(process.pid)', `'${P(21)}'`)}`)
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(file)}); for (const [p, s] of ${cases}) { try { process.kill(p, s) } catch (e) { console.log(e.code, p) } } process.kill(${P(32)}, 0); process.kill(${P(22)}, 'SIGTERM')`], { env: taskEnv(), encoding: 'utf8' })
    expect(r.stdout.trim().split('\n'), r.stderr).toEqual([`EPERM ${P(32)}`, 'EPERM -1', `EPERM ${-P(31)}`, `SENT ${P(32)} 0`, `SENT ${P(22)} SIGTERM`])
  })
  it.skipIf(!has('python3'))('Python: the same, and the interpreter\'s own sitecustomize still runs', () => {
    const dir = path.join(root, 'py'), own = path.join(root, 'py-own')
    fs.mkdirSync(dir, { recursive: true }); fs.mkdirSync(own, { recursive: true })
    const fake = `import os\ndef _f(p, s):\n    print('SENT', p, s)\nos.kill = _f\nos.killpg = _f\n`
    fs.writeFileSync(path.join(dir, 'sitecustomize.py'), fake + killGuardPython(root).replaceAll('str(os.getpid())', `'${P(21)}'`))
    fs.writeFileSync(path.join(own, 'sitecustomize.py'), "print('own ran')\n")
    const code = `import os\nfor f, p in ((os.kill, ${P(32)}), (os.kill, -1), (os.killpg, ${P(31)})):\n    try:\n        f(p, 9)\n    except OSError as e:\n        print('EPERM' if e.errno == 1 else e, p)\nos.kill(${P(32)}, 0)\nos.kill(${P(22)}, 15)`
    const r = spawnSync('python3', ['-c', code], { env: { ...taskEnv(), PYTHONPATH: `${dir}:${own}` }, encoding: 'utf8' })
    expect(r.stdout.trim().split('\n'), r.stderr).toEqual(['own ran', `EPERM ${P(32)}`, 'EPERM -1', `EPERM ${P(31)}`, `SENT ${P(32)} 0`, `SENT ${P(22)} 15`])
  })
  it.skipIf(!has('python3'))('Python: what the interpreter\'s own sitecustomize adds to the path stays, as a packaged tool needs', () => {
    const dir = path.join(root, 'py-guard'), own = path.join(root, 'py-packaged'), lib = path.join(root, 'py-lib')
    for (const d of [dir, own, lib]) fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(dir, 'sitecustomize.py'), killGuardPython(root))
    fs.writeFileSync(path.join(own, 'sitecustomize.py'), `import site, sys\nsite.addsitedir(${JSON.stringify(lib)})\nsys.path.insert(0, '/packaged/first')\n`)
    fs.writeFileSync(path.join(lib, 'packaged_tool.py'), 'version = 7\n')
    const code = 'import sys, packaged_tool, sitecustomize\nprint(packaged_tool.version, sys.path.index("/packaged/first") < 2, sitecustomize.__file__)'
    const run = (pythonPath: string) => spawnSync('python3', ['-c', code], { env: { ...taskEnv(), PYTHONPATH: pythonPath }, encoding: 'utf8' })
    const plain = run(own), guarded = run(`${dir}:${own}`)
    expect(plain.stdout, plain.stderr).toContain('7 True')
    expect(guarded.stdout, guarded.stderr).toBe(plain.stdout)
  })
})

describe('the ways around it that a line shows', () => {
  const hook = (command: string) => spawnSync('sh', ['-c', PATTERN_KILL_GUARD_COMMAND], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' }).stdout
  it.each([
    '/bin/kill -9 $p', 'x; /usr/bin/kill 5', 'exec /bin/kill 5', 'builtin kill $x', 'command kill -TERM $x', 'FOO=1 command kill 4', 'sudo kill $x', 'sudo -u bob kill 5', 'sudo -n /bin/kill 5',
    'echo 1 | xargs /bin/kill', 'timeout 5 /bin/kill 4', `bash -c '/bin/kill 5'`, 'unset -f kill; kill $x', 'if true; then builtin kill 3; fi', '/usr/bin/pkill -f node', 'sudo pkill node',
    `WALNUT_KILL_OWN_CHECK='mine, honest' kill 5`, `WALNUT_KILL_OWN_CHECK='mine, honest' bash x.sh`, `export WALNUT_KILL_OWN_CHECK='mine, honest'; kill 5`,
    `ssh box 'kill $(cat pids)'`, `ssh -o A=b box "ps | xargs kill"`, `ssh box 'kill -9 -1'`,
  ])('host_exec and the Bash hook refuse %s', async (text) => {
    expect(await killBypassRefusal(text)).toMatch(/^Walnut refused this command: /)
    expect(hook(text)).toContain('"deny"')
  })
  it.each([
    'kill $p', 'kill -0 $p', '/bin/kill -0 $p', 'command -v kill', 'type kill', 'grep -n "/bin/kill" src', 'rg "foo|/bin/kill" src', `git commit -m 'uses\n/bin/kill now'`, `cat > x <<'EOF'\n/bin/kill 5\nEOF`,
    'cat docs/kill/notes.md', `ssh box 'kill 1234'`, `ssh box 'kill -0 $p'`, 'ssh box "kill -0 $(cat p)"', 'ssh box "docker kill $(docker ps -q)"', 'ssh -N box & p=$!; sleep 1; kill $p',
    'node bin/killer.js', './kill-old.sh', 'walnut-stop-tree 5',
  ])('both leave %s', async (text) => {
    expect(await killBypassRefusal(text)).toBeNull()
    expect(hook(text)).toBe('')
  })
})

describe('its files and variables', () => {
  it('writes every file whole, only when it changed, and each parses', () => {
    const shim = path.join(root, 'w', 'launch-bin'), dir = path.join(root, 'w', 'kill-guard')
    const noted: string[] = []
    expect(writeKillGuard(fs, shim, dir, (f, n) => { noted.push(`${f} ${n}`) })).toBe(true)
    expect(noted).toEqual(killGuardFiles(shim, dir).map((f) => `${f.path} ${Buffer.byteLength(f.text)}`))
    const files = killGuardFiles(shim, dir)
    for (const f of files) {
      expect(fs.readFileSync(f.path, 'utf8')).toBe(f.text)
      if (/\.sh$|launch-bin/.test(f.path)) expect(spawnSync('bash', ['-n', f.path], { encoding: 'utf8' }).stderr, f.path).toBe('')
      fs.utimesSync(f.path, 1, 1)
    }
    expect(writeKillGuard(fs, shim, dir)).toBe(true)
    for (const f of files) expect(fs.statSync(f.path).mtimeMs).toBe(1000)
    for (const c of KILL_SHIM_COMMANDS) expect(fs.statSync(path.join(shim, c)).mode & 0o111).toBeTruthy()
    for (const f of files.filter((x) => x.readOnly)) expect(fs.statSync(f.path).mode & 0o777, f.path).toBe(0o444)
    // Read only never keeps this from writing it again.
    const rc = path.join(dir, 'zsh', '.zshrc')
    fs.chmodSync(rc, 0o644); fs.appendFileSync(rc, 'x'); fs.chmodSync(rc, 0o444)
    expect(writeKillGuard(fs, shim, dir)).toBe(true)
    expect(fs.readFileSync(rc, 'utf8')).not.toMatch(/x$/)
  })
  it('has no case inside $( ), which macOS\'s bash 3.2 cannot read', () => {
    // A guard that does not parse answers no kill at all (found on a Mac, 2026-12-22).
    for (const f of killGuardFiles('/s', '/g')) if (/\.sh$/.test(f.path)) for (const l of f.text.split('\n')) expect(l, f.path).not.toMatch(/\$\((?:(?!\)).)*\bcase\b/)
  })
  it.each((['bash', 'zsh'] as const).filter(has))('%s: loads under aliases of the names it defines', (shell) => {
    const on = shell === 'bash' ? 'enable -n kill; shopt -s expand_aliases' : 'disable kill'
    const file = path.join(root, `shell-${shell}.sh`)
    line(shell, ':')
    const r = spawnSync(shell, ['-c', `${on}; alias kill='kill -9' sh=bash zsh=zsh5\n. '${file}'\nkill ${P(32)}`], { env: taskEnv(), encoding: 'utf8' })
    expect(r.stderr + r.stdout).toContain('not started by this task')
  })
  it('a server or session started from a tool that checks for itself never inherits its word', () => {
    // dev-prod.sh exports it and starts the server: every session after would have been unchecked.
    expect(withoutSessionIdentity({ WALNUT_KILL_OWN_CHECK: 'x', WALNUT_KILL_REASON: 'y', PATH: '/bin' })).toEqual({ PATH: '/bin' })
    const starts = ['scripts/dev-prod.sh', 'scripts/lib/devprod-launcher.sh'].map((f) => fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8')).join('\n')
    expect(starts.match(/-u WALNUT_KILL_OWN_CHECK/g)).toHaveLength(3)
  })
  it('a Walnut server that starts inside a session gives the person\'s own values back to all it starts', () => {
    const env: Record<string, string | undefined> = { HOME: '/me', BASH_ENV: '/g/kill-guard/shell.sh', ZDOTDIR: '/g/kill-guard/zsh', WALNUT_USER_ZDOTDIR: '/me/dots', PYTHONPATH: '/g/kill-guard/python:/me/py', NODE_OPTIONS: '--require /g/kill-guard/node.cjs --inspect' }
    dropGuardVars(env)
    expect(env).toEqual({ HOME: '/me', ZDOTDIR: '/me/dots', PYTHONPATH: '/me/py', NODE_OPTIONS: '--inspect' })
    const plain = { HOME: '/me', ZDOTDIR: '/me/dots', NODE_OPTIONS: '--inspect' }
    dropGuardVars(plain)
    expect(plain).toEqual({ HOME: '/me', ZDOTDIR: '/me/dots', NODE_OPTIONS: '--inspect' })
    for (const f of ['src/commands/web.ts', 'src/providers/daemon-standalone.ts']) expect(fs.readFileSync(path.resolve(__dirname, '../..', f), 'utf8'), f).toMatch(/^ *dropGuardVars\(/m)
  })
  it('a shell an engine starts with a socket for stdin still loads it', () => {
    // bash takes a socket on stdin at its first level for a remote login: .bashrc is read, BASH_ENV is not.
    const acp = { claude: false, zdotdir: true }
    expect(killGuardEnv({}, '/g/kill-guard', true, acp).SHLVL).toBe('1')
    expect(killGuardEnv({ SHLVL: '0' }, '/g/kill-guard', true, acp).SHLVL).toBe('1')
    expect(killGuardEnv({ SHLVL: '3' }, '/g/kill-guard', true, acp).SHLVL).toBeUndefined()
  })
  it('keeps ZDOTDIR on the guard through every zsh start file', () => {
    // A Linux container may have no zsh, so the text is read too: each file ends pointing the next zsh here.
    const files = killGuardFiles('/s', '/g').filter((f) => f.path.startsWith('/g/zsh/'))
    expect(files.map((f) => path.basename(f.path))).toEqual(['.zshenv', '.zprofile', '.zshrc', '.zlogin', '.zlogout'])
    for (const f of files) {
      const lines = f.text.trimEnd().split('\n')
      expect(lines.slice(-2), f.path).toEqual(["[ -r '/g/shell.sh' ] && . '/g/shell.sh'", "export ZDOTDIR='/g/zsh'"])
      // An installer that appends to $ZDOTDIR/.zshrc fails, rather than lose its line at the next write here.
      expect(f.readOnly, f.path).toBe(true)
      expect(f.text).toContain(`. "\${ZDOTDIR:-$HOME}/${path.basename(f.path)}"`)
      expect(spawnSync('sh', ['-n'], { input: f.text, encoding: 'utf8' }).stderr, f.path).toBe('')
    }
  })
  it.runIf(has('zsh'))('a zsh that a zsh starts by its path has the check, and the person\'s own files are read as ever', () => {
    // 2026-12-23, live: Codex runs `zsh -c '<snapshot>; exec /bin/zsh -c <command>'`, and the inner one had the builtin.
    const dir = path.join(root, 'nest', 'kill-guard'), home = path.join(root, 'nest', 'home'), dots = path.join(root, 'nest', 'dots')
    writeKillGuard(fs, path.join(root, 'nest', 'launch-bin'), dir)
    for (const d of [home, dots]) {
      fs.mkdirSync(d, { recursive: true })
      for (const f of ['.zshenv', '.zprofile', '.zshrc', '.zlogin']) fs.writeFileSync(path.join(d, f), `echo "${path.basename(d)}${f} \${ZDOTDIR:-none}"\n`)
    }
    const zsh = spawnSync('sh', ['-c', 'command -v zsh'], { encoding: 'utf8' }).stdout.trim()
    const run = (env: Record<string, string>, ...a: string[]) => spawnSync(zsh, a, { env: { ...taskEnv(), HOME: home, ZDOTDIR: `${dir}/zsh`, ...env }, encoding: 'utf8' }).stdout.trim().split('\n')
    const nested = `exec ${zsh} -c 'whence -w kill'`
    expect(run({}, '-c', nested)).toEqual(['home.zshenv none', 'home.zshenv none', 'kill: function'])
    expect(run({ WALNUT_USER_ZDOTDIR: dots }, '-lc', nested)).toEqual([`dots.zshenv ${dots}`, `dots.zprofile ${dots}`, `dots.zlogin ${dots}`, `dots.zshenv ${dots}`, 'kill: function'])
    expect(run({}, '-c', `zsh -c 'zsh -c "whence -w kill"'`).slice(-1)).toEqual(['kill: function'])
    // Another Walnut's guard, or this one spelled another way, is never taken for the person's own dir.
    expect(run({ WALNUT_USER_ZDOTDIR: '/other/kill-guard/zsh' }, '-c', nested)).toEqual(['home.zshenv none', 'home.zshenv none', 'kill: function'])
    expect(run({ ZDOTDIR: `${dir}/./zsh`, WALNUT_USER_ZDOTDIR: dots }, '-c', `zsh -c 'whence -w kill; echo $WALNUT_USER_ZDOTDIR'`).slice(-2)).toEqual(['kill: function', dots])
  })
  it.each(['bash', 'zsh'].filter(has))('%s: a profile that put /usr/bin first gets the shims back just ahead of it, and nothing else moves', (shell) => {
    const file = path.join(root, 'path.sh')
    fs.writeFileSync(file, killGuardShellFile(root, { send: 'echo SENT', shimDir: '/s b/launch-bin' }))
    const after = (p: string) => spawnSync(shell, ['-c', `PATH=$1; . '${file}'; echo "$PATH"`, 'x', p], { env: taskEnv(), encoding: 'utf8' }).stdout.trim()
    const S = '/s b/launch-bin'
    expect(after(`/me/bin:/usr/bin:/bin:${S}:/x`)).toBe(`/me/bin:${S}:/usr/bin:/bin:${S}:/x`)
    expect(after(`/bin:/me:/usr/bin:${S}`)).toBe(`${S}:/bin:/me:/usr/bin:${S}`)
    for (const same of [`${S}:/usr/bin:/bin`, `/fake:${S}:/usr/bin`, '/usr/bin:/bin', `/me/bin:${S}`, `/fake:/usr/bin2:${S}:/bin`]) expect(after(same)).toBe(same)
    expect(after(after(`/usr/bin:${S}`))).toBe(`${S}:/usr/bin:${S}`)
  })
  it('what another server wrote over it is written back, and an untouched guard is not written again', () => {
    const shims = path.join(root, 'kept-bin'), dir = path.join(root, 'kept', 'kill-guard')
    const wrote: string[] = []
    const repairs: string[][] = []
    const keep = killGuardKeeper(fs, shims, dir, (f) => wrote.push(path.basename(f)), (f) => repairs.push(f.map((x) => path.basename(x)).sort()))
    expect(keep()).toBe(true)
    const files = killGuardFiles(shims, dir)
    expect(wrote).toHaveLength(files.length)
    expect([keep(), keep(), wrote.length]).toEqual([true, true, files.length])
    // An older build with shims of its own, as every release up to this one does at its start.
    writeKillGuard(fs, path.join(root, 'gone', 'launch-bin'), dir)
    fs.writeFileSync(path.join(dir, KILL_GUARD_SCRIPT), '#!/bin/sh\n# older\n')
    fs.rmSync(path.join(dir, 'node.cjs'))
    wrote.length = 0
    expect(keep()).toBe(true)
    expect(wrote.sort()).toEqual([KILL_GUARD_SCRIPT, 'node.cjs', 'shell.sh'].sort())
    expect(repairs).toEqual([[KILL_GUARD_SCRIPT, 'node.cjs', 'shell.sh'].sort()])
    for (const f of files) expect(fs.readFileSync(f.path, 'utf8'), f.path).toBe(f.text)
  })
  it('a guard another server writes in the middle of a look is met by the next one, and a full disk leaves the guard on', () => {
    const shims = path.join(root, 'gap-bin'), dir = path.join(root, 'gap', 'kill-guard'), script = path.join(dir, KILL_GUARD_SCRIPT)
    const full = () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }) }
    let between: (() => void) | null = null, disk = true
    const io = { ...fs, writeFileSync: ((...a: Parameters<typeof fs.writeFileSync>) => (disk ? fs.writeFileSync(...a) : full())) as typeof fs.writeFileSync,
      // Right after the last file was compared or put in place.
      statSync: ((...a: Parameters<typeof fs.statSync>) => { const b = between; between = null; b?.(); return fs.statSync(...a) }) as typeof fs.statSync }
    const keep = killGuardKeeper(io, shims, dir)
    expect(killGuardKeeper({ ...io, writeFileSync: full as never }, shims, dir)(), 'nothing there and nothing can be written').toBe(false)
    keep()
    between = () => fs.writeFileSync(script, 'older')
    for (let i = 0; i < 3; i++) keep()
    expect(fs.readFileSync(script, 'utf8')).not.toBe('older')
    fs.writeFileSync(script, 'older')
    disk = false
    expect(keep(), 'an older guard is still a guard').toBe(true)
    disk = true
    expect([keep(), fs.readFileSync(script, 'utf8') === 'older']).toEqual([true, false])
  })
  it('off takes its files away, so what already names them loads nothing', () => {
    const shim = path.join(root, 'off', 'launch-bin'), dir = path.join(root, 'off', 'kill-guard')
    writeKillGuard(fs, shim, dir)
    removeKillGuard(fs, shim, dir)
    expect(fs.readdirSync(shim)).toEqual([])
    expect(fs.existsSync(path.join(dir, KILL_GUARD_SCRIPT))).toBe(false)
    const r = spawnSync('bash', ['-c', `. '${dir}/claude-env.sh'; type -t kill`], { env: { ...taskEnv(), BASH_ENV: `${dir}/shell.sh` }, encoding: 'utf8' })
    expect(r.stdout.trim()).toBe('builtin')
    // A host_exec run from before still names them: Node and zsh start as ever.
    const env = { ...taskEnv(), ...killGuardNodeEnv({}, dir, true), ZDOTDIR: `${dir}/zsh` }
    expect(spawnSync(process.execPath, ['-e', 'console.log(1)'], { env, encoding: 'utf8' }).stdout.trim()).toBe('1')
    if (has('zsh')) {
      fs.writeFileSync(path.join(root, '.zshenv'), 'echo own')
      expect(spawnSync('zsh', ['-c', 'whence -w kill'], { env, encoding: 'utf8' }).stdout.trim().split('\n')).toEqual(['own', 'kill: builtin'])
      fs.unlinkSync(path.join(root, '.zshenv'))
    }
  })
  it('an app opened from a session or a host_exec run gets the person\'s own values back', () => {
    // SHLVL is the level a shell has anyway: an app keeps it.
    const mine = { SHLVL: '1', BASH_ENV: '/me/rc', PYTHONPATH: '/me/py', NODE_OPTIONS: '--max-old-space-size=9', PATH: '/usr/bin:/bin' }
    for (const own of [mine, { SHLVL: '1', PATH: '/usr/bin:/bin' }] as Array<Record<string, string>>) {
      const run = { ...own, ...killGuardEnv(own, '/g/kill-guard', true, { claude: true, zdotdir: true }), ...killGuardNodeEnv(own, '/g/kill-guard', true) }
      expect(withoutGuardVars(run)).toEqual(own)
      const names = ['BASH_ENV', 'CLAUDE_ENV_FILE', 'ZDOTDIR', 'PYTHONPATH', 'NODE_OPTIONS', 'BUN_OPTIONS']
      const r = spawnSync('/bin/sh', ['-c', `${WITHOUT_KILL_GUARD_SH.join('\n')}\n${names.map((n) => `echo "${n}=\${${n}-none}"`).join('\n')}`], { env: { ...run, BASH_ENV: run.BASH_ENV }, encoding: 'utf8' })
      expect(r.stdout.trim().split('\n'), r.stderr).toEqual(names.map((n) => `${n}=${own[n] ?? 'none'}`))
    }
  })
  it('a Walnut server started inside a session stops what it owns with the plain process.kill', () => {
    const real = () => true
    const proc = { kill: Object.assign(() => { throw new Error('checked') }, { walnutGuard: real }) as unknown }
    dropKillGuard(proc)
    expect(proc.kill).toBe(real)
    dropKillGuard(proc)
    expect(proc.kill).toBe(real)
  })
  it('without a guard that runs, one pid still goes and a list does not', () => {
    const broken = path.join(root, 'broken')
    fs.mkdirSync(broken, { recursive: true })
    fs.writeFileSync(path.join(broken, KILL_GUARD_SCRIPT), 'if ;; then\n')
    for (const dir of [broken, path.join(root, 'gone')]) {
      const file = path.join(root, 'broken-shell.sh')
      fs.writeFileSync(file, killGuardShellFile(dir, { send: 'echo SENT' }))
      const run = (t: string) => { const r = spawnSync('bash', ['-c', `enable -n kill; . '${file}'; ${t}`], { env: taskEnv(), encoding: 'utf8' }); return r.stdout + r.stderr }
      expect(run(`kill -TERM ${P(22)}`)).toContain(`SENT -TERM ${P(22)}`)
      expect(run(`set -e; kill ${P(22)}`)).toContain(`SENT ${P(22)}`)
      for (const t of [`kill ${P(22)} ${P(23)}`, `kill ${P(22)} ${P(23)} ${P(24)}`, `kill -9 -${P(22)}`, 'kill -9 -1']) expect(run(t), t).not.toContain('SENT')
    }
  })
  it('keeps the person\'s own start files, and never takes its own for theirs', () => {
    const env = killGuardEnv({ BASH_ENV: '/me/rc', CLAUDE_ENV_FILE: '/me/claude', PYTHONPATH: '/me/py' }, '/g/kill-guard', true, { claude: true })
    expect(env).toEqual({
      BASH_ENV: '/g/kill-guard/shell.sh', WALNUT_USER_BASH_ENV: '/me/rc',
      CLAUDE_ENV_FILE: '/g/kill-guard/claude-env.sh', WALNUT_USER_CLAUDE_ENV_FILE: '/me/claude', PYTHONPATH: '/g/kill-guard/python:/me/py',
    })
    expect(killGuardEnv(env, '/g/kill-guard', true, { claude: true })).toEqual({ BASH_ENV: env.BASH_ENV, CLAUDE_ENV_FILE: env.CLAUDE_ENV_FILE, PYTHONPATH: env.PYTHONPATH })
    expect(killGuardEnv({}, '/g/kill-guard', false, { claude: true })).toEqual({})
  })
  it('holds a cap no real kill came near', () => { expect(KILL_MAX).toBeLessThanOrEqual(64) })
})
