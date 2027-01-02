/**
 * Spawn-off-thread ratchet: the server starts its short-lived children off its event loop.
 *
 * Starting a process holds the thread that starts it until the child has exec'd: on a loaded Mac
 * 100 to 400 ms a start (2026-12-10, 00:00 to 07:00Z: 23.7 s of the server's loop thread inside
 * posix_spawn over 125 stall records: git status, vm_stat, sysctl, ssh, lsof, the protected
 * reader), about 30 ms on Linux with a high open-file limit. src/lib/spawn-off-thread.ts has
 * node's execFile, exec and spawn by those names, started on the spawn pool's thread.
 *
 * This counts, per file of src/, every use of node:child_process's starting functions (execFile,
 * exec, spawn, fork, imported by name, as a namespace or by a dynamic import) and of Bun.spawn. A
 * file may hold only the uses its entry below allows, each with why it stays: a long-lived child
 * with streamed stdio (the off-thread spawn has no back-pressure), a child whose pid the caller
 * needs on return, a process manager module (scripts/build-daemon.sh SOURCES: the helper is not
 * part of that build; the in-process runtime's execFile already goes through its own pool), or a
 * program that is not the server. The numbers may only fall: a new short child imports from
 * src/lib/spawn-off-thread.ts instead.
 *
 * The second block (RUNTIME_SPAWN_BASELINE, at the end) holds the process manager modules' calls of
 * the spawn the runtime hands them: one that does not pass `offLoop: true` starts on the loop.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(__dirname, '../..')

/** Files that are the mechanism itself, or never run in the server's process. */
const EXEMPT: Record<string, string> = {
  'src/lib/spawn-off-thread.ts': 'the helper: node\'s own, for a test\'s vi.mock and for stdio that cannot cross a thread',
  'src/providers/spawn-pool.ts': 'the pool: its starts run on its own thread',
  'src/providers/spawn-pool-worker.ts': 'the pool\'s thread, as text it runs there',
  'src/workers/': 'separate child processes',
  'src/hooks/': 'run inside the agent CLI\'s process',
  'src/data/pi/transcript-guard-extension.ts': 'the text of a pi extension, run inside pi\'s own process',
  'src/commands/': 'CLI commands: a process of their own that starts or drives a server',
  'src/pods/': 'the pod controller, a program of its own in the user\'s cluster (docs/reference/kubernetes-pods.md)',
  'src/binary/selftest.ts': 'the compiled binary\'s self-test, its own process',
  'src/core/companion-build/shim.ts': 'the companion\'s launcher shim, its own process',
}

const LONG = 'a long-lived child with streamed stdio, or one whose pid the caller needs on return'
const PM = 'a process manager module (scripts/build-daemon.sh SOURCES): the helper is not in that build'

/** Uses that stay on this thread, per file, with why. DO NOT raise a number. */
const BASELINE: Record<string, [number, string]> = {
  // Long-lived children the server owns.
  'src/core/backup/restore-drill-boot.ts': [1, `${LONG}: a trial server`],
  'src/core/browser-control/screen-share.ts': [1, `${LONG}: the screen-share script runs while sharing`],
  'src/core/companion-build/box-smoke.ts': [1, `${LONG}: the candidate server under smoke test`],
  'src/core/companion-build/box.ts': [1, `${LONG}: a background install, its pid kept on return`],
  'src/core/expose/supervisor.ts': [1, `${LONG}: the expose tunnel`],
  'src/core/leader/switch/peer.ts': [1, `${LONG}: a switch job, its pid answered on return`],
  'src/core/leader/switch/side.ts': [1, `${LONG}: a server of the switch`],
  'src/core/leader/switch/standby-switch.ts': [1, `${LONG}: a standby command, its pid kept on return`],
  'src/core/leader/switch/switch-command.ts': [1, `${LONG}: a switch job`],
  'src/core/self-update/background-install.ts': [1, `${LONG}: the background install, detached`],
  'src/core/self-update/startup-relaunch.ts': [1, `${LONG}: the relaunched server, stdio inherited`],
  'src/core/self-update/startup-update.ts': [1, `${LONG}: an inherited-stdio update step`],
  'src/core/stt/cleanup-mlx.ts': [1, `${LONG}: the cleanup model daemon`],
  'src/core/stt/engine-llama.ts': [1, `${LONG}: the llama server`],
  'src/core/stt/engine-whisper-server.ts': [1, `${LONG}: the whisper server`],
  'src/core/stt/mic-record.ts': [1, `${LONG}: ffmpeg recording the microphone`],
  'src/core/stt/python-daemon.ts': [1, `${LONG}: the speech model daemon`],
  'src/core/stt/stream-decode.ts': [1, `${LONG}: ffmpeg decoding a stream`],
  'src/core/time-tracking/outside-collector.ts': [1, `${LONG}: the activity helper streams`],
  'src/lib/hybrid-search/embedder.ts': [1, `${LONG}: the embedder worker (fork, IPC)`],
  'src/providers/daemon-connection.ts': [4, `${LONG}: ssh tunnels and forwards of a host link, and its upload streams`],
  'src/core/file-pool-watch.ts': [1, 'diagnoses a jammed file pool: its capture must start while every file thread of the process is held, which the spawn pool\'s thread does not promise'],
  'src/providers/fold-prewarm.ts': [1, `${LONG}: the fold prewarm outlives the server (detached), its pid locked on return and its stderr descriptor closed by the caller right after`],
  'src/providers/local-daemon.ts': [2, `${LONG}: the local process manager program`],
  'src/providers/oneshot-client.ts': [1, `${LONG}: a one-shot agent CLI`],
  'src/providers/stream-lane.ts': [1, `${LONG}: an ssh lane`],
  'src/web/routes/git-http.ts': [1, `${LONG}: git http-backend streams a push or fetch body, its pid tracked on return`],
  'src/web/server.ts': [1, `${LONG}: the compaction worker (fork, IPC)`],
}

/** The process manager's own modules (both version hash lists hold the same set). */
function processManagerSources(): Set<string> {
  const text = fs.readFileSync(path.join(repoRoot, 'scripts/build-daemon.sh'), 'utf8')
  const block = /^SOURCES=\(\n([\s\S]*?)^\)/m.exec(text)
  expect(block, 'scripts/build-daemon.sh: SOURCES=( ... ) not found').not.toBeNull()
  return new Set(block![1]!.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('src/')))
}

/** Comments blanked (line numbers kept). */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\\w])\/\/[^\n]*/g, '$1')
}

/** The uses in one file: `line:what` for each. */
export function childStartUses(text: string): string[] {
  const code = stripComments(text)
  const lineOf = (i: number) => code.slice(0, i).split('\n').length
  const names = new Set<string>()
  const namespaces = new Set<string>()
  const uses: string[] = []
  const importRe = /import\s+(?!type\s)([^;'"]*?)\s+from\s+['"](?:node:)?child_process['"]/g
  for (const m of code.matchAll(importRe)) {
    const spec = m[1]!.trim()
    const star = /\*\s+as\s+(\w+)/.exec(spec)
    if (star) namespaces.add(star[1]!)
    const def = /^(\w+)\s*(,|$)/.exec(spec)
    if (def) namespaces.add(def[1]!)
    const braces = /\{([^}]*)\}/.exec(spec)
    for (const part of braces ? braces[1]!.split(',') : []) {
      const p = part.trim()
      if (!p || p.startsWith('type ')) continue
      const [orig, alias] = p.split(/\s+as\s+/)
      if (['spawn', 'exec', 'execFile', 'fork'].includes(orig!.trim())) names.add((alias ?? orig!).trim())
    }
  }
  const body = code.replace(/import\s+[^;]*?from\s+['"][^'"]+['"]/g, (m) => m.replace(/[^\n]/g, ' '))
  // A reference in code: called, passed on, or named as a type of it; never a word in prose.
  // Followed by a call, a separator, a cast (`as`), an operator (`??`, `||`, `&&`, `? :`) or the line's end.
  const after = `(?=\\s*(?:[(,);}\\]<?:|&]|as\\b|$))`
  for (const name of names) {
    for (const m of body.matchAll(new RegExp(`(?<![\\w.$'"\`-])${name}${after}`, 'gm'))) {
      if (/function\s+$/.test(body.slice(Math.max(0, m.index! - 12), m.index))) continue
      // A method of an interface or a type (`spawn(command: string): Child`), not this function.
      const line = body.slice(body.lastIndexOf('\n', m.index!) + 1, body.indexOf('\n', m.index!) >>> 0 || undefined)
      if (new RegExp(`^\\s*${name}\\??\\s*\\([^)]*\\)\\s*:\\s*[\\w<{(]`).test(line)) continue
      // An object key or a field of a type (`{ spawn: impl }`, `spawn?: Fn`) names a field, never this function.
      if (/^\s*\??\s*:(?!:)/.test(body.slice(m.index! + name.length))) continue
      uses.push(`${lineOf(m.index!)}:${name}`)
    }
  }
  for (const ns of namespaces) {
    for (const m of body.matchAll(new RegExp(`(?<![\\w.$])${ns}(?:\\.(spawn|exec|execFile|fork)\\b(?!Sync)|\\[\\s*['"](spawn|exec|execFile|fork)['"]\\s*\\])`, 'g'))) uses.push(`${lineOf(m.index!)}:${m[0]}`)
    // const { spawn } = cp
    for (const m of body.matchAll(new RegExp(`\\{([^}]*)\\}\\s*=\\s*${ns}\\b`, 'g'))) {
      if (/\b(spawn|exec|execFile|fork)\b(?!Sync)/.test(m[1]!)) uses.push(`${lineOf(m.index!)}:destructured`)
    }
  }
  // A re-export hands them on to modules this test would not see as importers.
  for (const m of code.matchAll(/export\s+(?!type\s)[^;'"]*?\b(spawn|exec|execFile|fork)\b[^;'"]*?\s+from\s+['"](?:node:)?child_process['"]/g)) uses.push(`${lineOf(m.index!)}:re-export`)
  for (const m of body.matchAll(/\bgetBuiltinModule\(\s*['"](?:node:)?child_process['"]\s*\)/g)) uses.push(`${lineOf(m.index!)}:getBuiltinModule`)
  // import('node:child_process') as a value (`import('node:child_process').ChildProcess` is a type).
  for (const m of body.matchAll(/\b(?:import|require)\(\s*['"](?:node:)?child_process['"]\s*\)(?!\.[A-Z])/g)) uses.push(`${lineOf(m.index!)}:import()`)
  for (const m of body.matchAll(/\bBun\.spawn\s*\(/g)) uses.push(`${lineOf(m.index!)}:Bun.spawn`)
  return uses
}

function countUses(): Map<string, string[]> {
  // New files count before their first commit too.
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'src/'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && !f.endsWith('.d.ts'))
  const out = new Map<string, string[]>()
  for (const f of files) {
    if (Object.keys(EXEMPT).some((p) => f === p || (p.endsWith('/') && f.startsWith(p)))) continue
    const uses = childStartUses(fs.readFileSync(path.join(repoRoot, f), 'utf8'))
    if (uses.length) out.set(f, uses)
  }
  return out
}

describe('spawn-off-thread ratchet', () => {
  it('no new child start on the server\'s event loop (import execFile/exec/spawn from src/lib/spawn-off-thread.ts)', () => {
    const pm = processManagerSources()
    const problems: string[] = []
    for (const [file, uses] of countUses()) {
      const allowed = BASELINE[file]?.[0] ?? (pm.has(file) ? PM_BASELINE[file] ?? 0 : 0)
      if (uses.length > allowed) {
        problems.push(`${file}: ${uses.length} use(s) of node's child starts (${uses.join(', ')}), allowed ${allowed}. `
          + 'A start holds the thread that makes it (100 to 400 ms on a loaded Mac): import execFile, exec or spawn '
          + 'from src/lib/spawn-off-thread.ts. Only a long-lived child with streamed stdio stays, listed with its reason.')
      }
    }
    expect(problems, problems.join('\n\n')).toEqual([])
  })

  it('every allowance is still used in full (the numbers only fall)', () => {
    const counts = countUses()
    const stale: string[] = []
    const allowances: Record<string, [number, string]> = { ...BASELINE, ...Object.fromEntries(Object.entries(PM_BASELINE).map(([f, n]): [string, [number, string]] => [f, [n, PM]])) }
    for (const [file, [allowed]] of Object.entries(allowances)) {
      const n = counts.get(file)?.length ?? 0
      if (n < allowed) stale.push(`${file}: allowed ${allowed} but ${n} remain: lower it to ${n}${n === 0 ? ' (remove the entry)' : ''}.`)
    }
    expect(stale, stale.join('\n')).toEqual([])
  })

  it('a process manager allowance names a module of the process manager build', () => {
    const pm = processManagerSources()
    expect(Object.keys(PM_BASELINE).filter((f) => !pm.has(f))).toEqual([])
    expect(Object.keys(BASELINE).filter((f) => pm.has(f))).toEqual([])
  })

  it('the counter sees each shape of a use, and none in prose or types', () => {
    expect(childStartUses([
      "import { execFile, spawn as raw, type ChildProcess } from 'node:child_process'",
      "import cp from 'node:child_process'",
      'const a = promisify(execFile)',
      "raw('ls', [])",
      "cp.exec('ls')",
      "const { fork } = await import('node:child_process')",
      "let c: import('node:child_process').ChildProcess",
      '// spawn(here) in a comment',
      'const s = `the spawn journal`',
      "Bun.spawn(['ls'])",
      "cp.execFileSync('ls')",
      'const run = execFile as never',
      'const pick = opts.spawn ?? raw',
      'interface Deps {\n  raw(command: string): Child\n}',
      'const d = { execFile: (f) => f }',
      'type T = { raw?: (f: string) => void }',
      'const { fork: f2 } = cp',
      "cp['spawn']('x')",
    ].join('\n')).map((u) => u.split(':')[1])).toEqual(['execFile', 'execFile', 'raw', 'raw', 'cp.exec', 'cp[\'spawn\']', 'destructured', 'import()', 'Bun.spawn'])
    expect(childStartUses("export { spawn } from 'node:child_process'").map((u) => u.split(':')[1])).toEqual(['re-export'])
  })
})

/** Process manager modules (SOURCES): their uses, which may only fall. */
const PM_BASELINE: Record<string, number> = {
  'src/core/vault/pass-cli.ts': 1,
  'src/lib/account.ts': 1,
  // A `walnut` command's own start (one ps per parent, on a Mac): no server calls it.
  'src/lib/practice-run.ts': 1,
  'src/providers/acp-daemon.ts': 5,
  'src/providers/acp-host-artifacts.ts': 1,
  'src/providers/acp-survive.ts': 1,
  'src/providers/acp-worker/worker.ts': 1,
  // One ps (a Mac has no /proc) in the ACP worker's own process, as it ends: no server's loop to hold.
  'src/providers/acp-worker/own-group.ts': 1,
  // `walnut share-checkout`: its own process (git's hook starts it), no server's loop to hold.
  'src/providers/checkout-share-run.ts': 2,
  'src/providers/codex-app-server/launch.ts': 1,
  'src/providers/codex-app-server/rpc.ts': 1,
  'src/providers/codex-model-probe.ts': 1,
  'src/providers/daemon-boot-proof.ts': 1,
  'src/providers/daemon-cron-host.ts': 1,
  'src/providers/daemon-service-cli.ts': 3,
  'src/providers/daemon-service-cron-host.ts': 1,
  'src/providers/daemon-spawn-barrier.ts': 1,
  'src/providers/daemon-standalone.ts': 3,
  'src/providers/detached-registry.ts': 1,
  'src/providers/host-exec-matcher.ts': 1,
  'src/providers/host-exec-watch.ts': 2,
  'src/providers/kill-guard-core.ts': 1,
  'src/providers/path-resolve-core.ts': 1,
  'src/providers/port-scan-core.ts': 1,
  'src/providers/pw-noactivate-core.ts': 1,
  'src/providers/screen-gate.ts': 1,
  'src/providers/search-grep-core.ts': 1,
  'src/providers/service-launcher-control.ts': 1,
  'src/providers/session-changes-core.ts': 1,
  'src/providers/session-cost-core.ts': 1,
  // git and lsof of the task-dir sweeps, moved from task-dir-core.ts (2026-12-12).
  'src/providers/task-dir-inspect.ts': 1,
  'src/providers/task-dir-builds.ts': 1,
  // ditto, cmp and lsof of the same sweeps: the process manager passes its own off-loop starts.
  'src/providers/task-dir-pack.ts': 1,
  'src/providers/trigger-check-core.ts': 1,
  'src/providers/vscode-server-core.ts': 2,
}

/**
 * The process manager's modules take their spawn from the runtime (daemon-child-spawn.ts): inside
 * a server's process a call with `offLoop: true` starts on the spawn pool's thread, any other on the
 * server's loop. 2026-12-15, one Linux host: 59,068 starts on its loop in 19 h held it 4,339 s, the
 * trigger checks (trigger-check-core.ts) and the host_exec runs (host-exec-core.ts) nearly all of
 * it; the checks and the detached run's wrapper now pass `offLoop`. Counted here per module: each
 * start (runtimeSpawnCalls says which shapes, and what it cannot see) that does not ask for
 * `offLoop: true`, and every synchronous one. The numbers may only fall: a new start passes
 * `offLoop: true` (its pid then comes at 'spawn'; see daemon-child-spawn.ts), or is listed here
 * with why it stays.
 */
const RUNTIME_SPAWN_MECHANISM = new Set(['src/providers/daemon-child-spawn.ts', 'src/providers/spawn-pool.ts', 'src/providers/spawn-pool-worker.ts'])
const PASSES = "passes its caller's spawn on: the caller's options decide"
const LONG_RT = 'a long-lived child (an agent CLI, an engine, a server, a terminal, a watcher, the next process manager)'
const SHORT = 'a short child left on the loop: under 1% of its start time on 2026-12-15 (may move with offLoop)'
const SYNC = 'a synchronous start (holds the loop until the child ended), listed when the counter learned them (2026-12-15)'
const RUNTIME_SPAWN_BASELINE: Record<string, [number, string]> = {
  'src/providers/checkout-share-run.ts': [1, '`walnut share-checkout` is its own process (git\'s hook starts it): no server\'s loop to hold, and it ends right after'],
  'src/providers/daemon-standalone.ts': [6, `${PASSES}, and the terminal's Bun.spawn`],
  'src/providers/daemon-host-transfer.ts': [1, PASSES],
  'src/providers/daemon-host-services.ts': [1, PASSES],
  'src/providers/host-exec-core.ts': [3, `${PASSES} (detached-registry.ts settleAdoption); a run with pipes: it may run 2 hours and outlives a stop of the runtime, which a pool's streamed child would not; and a detached run's start withdrawn from a stalled pool thread (OFF_LOOP_START_MS)`],
  'src/providers/follower-entry-core.ts': [1, 'not a child start: a session start named spawn'],
  'src/providers/clock-host-start-core.ts': [1, 'not a child start: a session start named spawn'],
  'src/data/pi/transcript-guard-extension.ts': [1, "runs inside pi's own process"],
  'src/providers/kill-guard-core.ts': [1, "text of a preload that runs inside an agent's own Node program; a Walnut server drops it at start (dropKillGuard)"],
  'src/providers/daemon-session-start.ts': [1, `${LONG_RT}: a session's CLI without a pool (the process manager program)`],
  'src/providers/acp-daemon.ts': [1, LONG_RT],
  'src/providers/acp-engine-sign-in.ts': [1, LONG_RT],
  'src/providers/acp-engine-install.ts': [1, LONG_RT],
  'src/providers/codex-model-probe.ts': [1, LONG_RT],
  'src/providers/acp-worker/worker.ts': [1, `${LONG_RT}: in the ACP worker's own process`],
  'src/providers/codex-app-server/rpc.ts': [1, LONG_RT],
  'src/providers/host-exec-matcher.ts': [1, `${LONG_RT}: one matcher for every wait_for`],
  'src/providers/host-mcp-core.ts': [1, LONG_RT],
  'src/providers/net-core.ts': [2, LONG_RT],
  'src/providers/daemon-spawn-barrier.ts': [1, LONG_RT],
  'src/providers/daemon-boot-proof.ts': [1, LONG_RT],
  'src/providers/daemon-service-cron-host.ts': [1, LONG_RT],
  'src/providers/host-server-core.ts': [1, LONG_RT],
  'src/providers/daemon-standby-watch.ts': [1, LONG_RT],
  'src/providers/plugin-jobs-core.ts': [1, LONG_RT],
  'src/providers/pty-stream-core.ts': [1, LONG_RT],
  'src/providers/oneshot-core.ts': [1, LONG_RT],
  'src/providers/desktop-update-core.ts': [1, LONG_RT],
  'src/providers/workspace-core.ts': [2, `${SHORT}; and a workspace's long-lived shell`],
  'src/providers/host-exec-clt.ts': [1, SHORT],
  'src/providers/host-exec-group.ts': [1, `${SHORT}; host-exec-core.ts hands it an offLoop spawn`],
  'src/providers/host-script-core.ts': [1, SHORT],
  'src/providers/host-script-detached.ts': [1, `${SHORT}; its fourth descriptor cannot cross to the pool`],
  'src/providers/detached-registry.ts': [1, SHORT],
  'src/providers/net-control.ts': [1, SHORT],
  'src/providers/git-commit-core.ts': [1, SHORT],
  'src/providers/transfer-core.ts': [1, SHORT],
  'src/providers/transfer-pack-core.ts': [1, SHORT],
  'src/core/vault/pass-cli.ts': [1, SHORT],
  'src/providers/vscode-server-core.ts': [6, `${LONG_RT} (code-server); its download and unpack (curl, wget, tar, cp: ${SHORT}); and ${SYNC} (ps)`],
  'src/providers/daemon-process-groups.ts': [1, `${SYNC} (ps)`],
  'src/providers/daemon-core.ts': [1, `${SYNC} (ps)`],
  'src/providers/host-runtime-core.ts': [2, `${SYNC} (the login shell's PATH, once)`],
  'src/lib/account.ts': [1, SYNC],
  'src/providers/pw-noactivate-core.ts': [1, 'not a call here: the text of a script another process runs'],
}

/** The text from `open` (the index of a `(` or `{`) to its match. */
function balanced(code: string, open: number): string {
  const close = code[open] === '(' ? ')' : '}'
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === code[open]) depth++
    else if (code[i] === close && --depth === 0) return code.slice(open, i + 1)
  }
  return code.slice(open)
}

/** The starts that can go off the loop (`offLoop: true`), and the ones that hold it for the child's whole life. */
const RUNTIME_STARTS = ['spawn', 'bunSpawn']
const RUNTIME_SYNC = ['spawnSync', 'execFileSync', 'execSync']
const OFF_LOOP_ASKED = /\boffLoop\s*:\s*true\b/

/**
 * Each call of a start in one file: its line, what it calls, and whether it asks to start off the
 * loop. Seen: `spawn(`, `x.spawn(`, `x?.spawn?.(`, `x['spawn'](`, `x.spawn.call(` / `.apply(`,
 * `(x.spawn ?? spawn)(`, a name it was given (`const { spawn: sp } = x`, `const sp = x.spawn`), the
 * same for bunSpawn, and spawnSync, execFileSync and execSync (never off the loop: each holds it
 * until the child ended). Off the loop only with a literal `offLoop: true` in the call, or in the
 * options object it names, the nearest declaration of that name before the call.
 * Not seen, by design or as a known gap: execFile (the runtime's goes to the pool, except with
 * `shell`, which stays on the loop uncounted); a spawn this text cannot tell is node's own (an
 * `offLoop: true` passed to it does nothing: the first block counts direct child_process imports);
 * a start reached through a name built at run time; scopes (a nearer declaration in another
 * function wins); and a `spawn(` inside a string literal counts as a call.
 */
export function runtimeSpawnCalls(text: string): Array<{ line: number; offLoop: boolean; what: string }> {
  const code = stripComments(text)
  const names = [...RUNTIME_STARTS, ...RUNTIME_SYNC]
  const alternation = names.join('|')
  // Names a start was given: `const { spawn: sp, execSync } = x` (a plain one is matched as itself), `const sp = x.spawn`.
  const aliases = new Map<string, string>()
  for (const m of code.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const part of m[1]!.split(',')) {
      const a = new RegExp(`^\\s*(${alternation})\\s*:\\s*([A-Za-z_$][\\w$]*)\\s*$`).exec(part)
      if (a) aliases.set(a[2]!, a[1]!)
    }
  }
  for (const m of code.matchAll(new RegExp(`(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*[\\w$.?]+\\.(${alternation})\\b(?!\\s*(?:\\?\\.)?\\()`, 'g'))) aliases.set(m[1]!, m[2]!)
  const aliasAlternation = [...aliases.keys()].map((a) => a.replace(/\$/g, '\\$')).join('|')
  const shapes = [
    `(?<![\\w$])(${alternation})\\s*(?:\\?\\.)?\\(`,
    `\\[\\s*['"](${alternation})['"]\\s*\\]\\s*(?:\\?\\.)?\\(`,
    `(?<![\\w$])(${alternation})\\s*\\.\\s*(?:call|apply)\\s*\\(`,
    `\\.(spawn|bunSpawn)\\s*\\?\\?\\s*[\\w$]+\\s*\\)\\s*\\(`,
    ...(aliasAlternation ? [`(?<![\\w$.])(${aliasAlternation})\\s*(?:\\?\\.)?\\(`] : []),
  ]
  const out: Array<{ line: number; offLoop: boolean; what: string }> = []
  for (const m of code.matchAll(new RegExp(shapes.join('|'), 'g'))) {
    const called = m.slice(1).find((g) => g !== undefined)!
    const what = aliases.get(called) ?? called
    const lineStart = code.lastIndexOf('\n', m.index!) + 1
    const lineEnd = code.indexOf('\n', m.index!)
    const lineText = code.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)
    if (/function\s*\*?\s*$/.test(code.slice(Math.max(0, m.index! - 12), m.index))) continue
    // A method of an interface or a type (`spawn(command: string): Child`), not a call.
    if (new RegExp(`^\\s*(?:readonly\\s+)?(?:${alternation})\\??\\s*\\([^)]*\\)\\s*:\\s*[\\w<{(]`).test(lineText)) continue
    const args = balanced(code, m.index! + m[0].length - 1)
    let offLoop = false
    if (RUNTIME_STARTS.includes(what)) {
      offLoop = OFF_LOOP_ASKED.test(args)
      // A name the call passes, not a property read (`w.options` names w, never an `options` object).
      for (const id of offLoop ? [] : new Set(args.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [])) {
        const decls = [...code.slice(0, m.index).matchAll(new RegExp(`(?:const|let|var)\\s+${id.replace(/\$/g, '\\$')}\\s*(?::[^=\\n]+)?=\\s*\\{`, 'g'))]
        const decl = decls.at(-1)
        if (decl && OFF_LOOP_ASKED.test(balanced(code, decl.index! + decl[0].length - 1))) { offLoop = true; break }
      }
    }
    out.push({ line: code.slice(0, m.index).split('\n').length, offLoop, what })
  }
  return out
}

describe('process manager modules: the runtime\'s child starts', () => {
  const onLoop = () => {
    const out = new Map<string, number[]>()
    for (const f of processManagerSources()) {
      if (RUNTIME_SPAWN_MECHANISM.has(f) || !fs.existsSync(path.join(repoRoot, f))) continue
      const lines = runtimeSpawnCalls(fs.readFileSync(path.join(repoRoot, f), 'utf8')).filter((c) => !c.offLoop).map((c) => c.line)
      if (lines.length) out.set(f, lines)
    }
    return out
  }

  it('no new start on the server\'s loop (pass offLoop: true to the runtime\'s spawn)', () => {
    const problems: string[] = []
    for (const [file, lines] of onLoop()) {
      const allowed = RUNTIME_SPAWN_BASELINE[file]?.[0] ?? 0
      if (lines.length > allowed) {
        problems.push(`${file}: ${lines.length} spawn call(s) on the server's loop (lines ${lines.join(', ')}), allowed ${allowed}. `
          + 'A start holds the thread that makes it (100 to 400 ms a start on a loaded Linux host): pass `offLoop: true` '
          + "(its pid then comes at 'spawn', see daemon-child-spawn.ts), or list it here with why it stays.")
      }
    }
    expect(problems, problems.join('\n\n')).toEqual([])
  })

  it('every allowance is still used in full (the numbers only fall)', () => {
    const counts = onLoop()
    const stale = Object.entries(RUNTIME_SPAWN_BASELINE)
      .filter(([file, [allowed]]) => (counts.get(file)?.length ?? 0) < allowed)
      .map(([file, [allowed]]) => `${file}: allowed ${allowed} but ${counts.get(file)?.length ?? 0} remain: lower it.`)
    expect(stale, stale.join('\n')).toEqual([])
  })

  it('the trigger checks and the host_exec detached runs start off the loop', () => {
    for (const file of ['src/providers/trigger-check-core.ts', 'src/providers/host-exec-core.ts']) {
      expect(runtimeSpawnCalls(fs.readFileSync(path.join(repoRoot, file), 'utf8')).filter((c) => c.offLoop).length, file).toBeGreaterThan(0)
    }
  })

  it('the counter sees each shape of a call, and an options object that asks', () => {
    const calls = runtimeSpawnCalls([
      "deps.spawn('sh', [], { stdio: 'pipe' })",
      'const options = {\n  detached: true,\n  ...(x ? { offLoop: true as const } : {}),\n}',
      "(opts.childProcess?.spawn ?? spawn)('/bin/sh', ['-c', run], options)",
      "spawn('git', ['status'], { offLoop: true })",
      'interface D {\n  spawn(cmd: string, args: string[]): Child\n}',
      'function spawn(cmd) { return null }',
      "// spawn('commented', [])",
      "x.bunSpawn(['sh'])",
    ].join('\n'))
    expect(calls.map((c) => c.offLoop)).toEqual([false, true, true, false])
  })

  it('the counter is not fooled: offLoop false, a later options object, sync starts, other names for spawn', () => {
    const shapes: Array<[string, Array<{ what: string; offLoop: boolean }>]> = [
      ["deps.spawn('sh', [], { offLoop: false })", [{ what: 'spawn', offLoop: false }]],
      // The nearest declaration before the call decides, not the first one in the file.
      ["const options = { offLoop: true }\ndeps.spawn('a', [], options)\nconst options = { stdio: 'pipe' }\ndeps.spawn('b', [], options)", [{ what: 'spawn', offLoop: true }, { what: 'spawn', offLoop: false }]],
      ["deps.execFileSync('ps', [])\nexecSync('ps')\nchildUse.spawnSync('ps', [], { offLoop: true })", [{ what: 'execFileSync', offLoop: false }, { what: 'execSync', offLoop: false }, { what: 'spawnSync', offLoop: false }]],
      ["const { spawn: sp } = deps\nsp('sh', [])", [{ what: 'spawn', offLoop: false }]],
      ["const run = use.spawn ?? spawn\nrun('sh', [], { offLoop: true })", [{ what: 'spawn', offLoop: true }]],
      ["deps['spawn']('sh', [])\ndeps.spawn.call(deps, 'sh', [])\ndeps?.spawn?.('sh', [])", [{ what: 'spawn', offLoop: false }, { what: 'spawn', offLoop: false }, { what: 'spawn', offLoop: false }]],
      ["child.on('spawn', () => {})\nconst spawned = child.spawnargs", []],
      ["const options = { offLoop: true }\ndeps.spawn(w.cmd, w.args, w.options)", [{ what: 'spawn', offLoop: false }]],
    ]
    for (const [text, expected] of shapes) expect(runtimeSpawnCalls(text).map(({ what, offLoop }) => ({ what, offLoop })), text).toEqual(expected)
  })
})
