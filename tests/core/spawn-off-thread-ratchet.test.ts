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
    for (const [file, [allowed]] of Object.entries({ ...BASELINE, ...Object.fromEntries(Object.entries(PM_BASELINE).map(([f, n]) => [f, [n, PM]])) })) {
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
  'src/providers/acp-daemon.ts': 5,
  'src/providers/acp-host-artifacts.ts': 1,
  'src/providers/acp-survive.ts': 1,
  'src/providers/acp-worker/worker.ts': 1,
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
  'src/providers/trigger-check-core.ts': 1,
  'src/providers/vscode-server-core.ts': 2,
}
