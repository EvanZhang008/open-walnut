/**
 * Run by tests/providers/daemon-start-loop-free.test.ts with bun: one daemon runtime created and
 * started in this process over a daemon dir that holds a hooks file, a trigger set and the state
 * files of triggers long gone, as a Walnut server's own machine does. Prints one JSON line of what
 * the start did to this process's event loop:
 *
 *   - `loginShell`: what the login shell (a stand-in, below) saw of this process while it ran:
 *     'turned' when this loop ran meanwhile (it saw the shell begin and told it so), 'blocked'
 *     when it was asked synchronously (nothing of this loop ran before it gave up);
 *     `shellUmask`: the umask it ran under; `runtimePath`: the PATH the runtime runs with after it;
 *   - `shellRanWhileLoading`: the login shell had begun before the runtime's module was loaded
 *     (the module's load waits for it here, up to a bound);
 *   - `syncChildren`: the children this thread started synchronously during the start;
 *   - `stateAgesReadHere`: how many trigger state files had their age read with statSync;
 *   - `turns`: the turn of this loop, counted by a setImmediate chain, in which each step ran:
 *     `created` (the runtime's creation was called), `syncAsk` (its first synchronous child: the
 *     login shell asked the old way), `pidFile` (the start's read of the dir's pid file, the last
 *     thing it does before its hooks), then the hooks file, the trigger set and the owner-only
 *     check of the dir;
 *   - `agesAskedWhenStarted`: the state files whose age had been asked for off the thread when
 *     the start answered (this script holds every such answer back until then, so a start that
 *     waits for them answers only at a bound); `staleWhenStarted`: the stale files still there
 *     then; `pruneFinished`: they were gone once the ages came back;
 *   - `agesHeldAtStop`, `agesAsked`, `agesBack` ('server-stop'): the ages asked for when the
 *     runtime was stopped (none back yet: the stop answers without them), and those asked for and
 *     come back once they were let go, after the stop;
 *   - `stateFiles`: which of the seeded state files are left once the runtime stopped.
 *
 * argv[2]: a temp root this script may fill (the test removes it). argv[3]: 'server' starts the
 * runtime the way a Walnut server does (startInProcessDaemon), 'server-stop' the same and stops it
 * while the state files' ages are still out, 'server-no-path' creates it as a server does when
 * that server's ask for the PATH gave nothing (bootPath resolves null: the runtime asks its login
 * shell itself), 'program' runs it as a process manager of its own.
 * MACHINE SAFETY: a temp root only; nothing is signalled.
 */
import fs from 'node:fs'
import path from 'node:path'
import { TRIGGER_STATE_TTL_MS } from '../../../src/providers/trigger-check-core.ts'

const root = process.argv[2]!
const mode = process.argv[3] as 'server' | 'server-stop' | 'server-no-path' | 'program'
/** The server asks the login shell with its thread free; in the other modes the runtime asks it synchronously. */
const askedOffThread = mode === 'server' || mode === 'server-stop'
const home = path.join(root, 'home')
const dir = path.join(root, 'd')
const stateDir = path.join(dir, 'trigger-state')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 })

// What a daemon dir holds after a while: hooks, a trigger set, and the state of triggers nobody
// arms any more (kept for the seen TTL): YOUNG of them still inside it, STALE past it.
const YOUNG = 300
const STALE = 5
fs.writeFileSync(path.join(dir, 'hooks.json'), JSON.stringify({ version: 1, scoped: 1, hash: 'h1', hooks: [] }))
fs.writeFileSync(path.join(dir, 'triggers.json'), JSON.stringify({ version: 1, scoped: 1, triggers: [] }))
for (let i = 0; i < YOUNG; i++) fs.writeFileSync(path.join(stateDir, `young-${i}.json`), '{}')
const longAgo = new Date(Date.now() - TRIGGER_STATE_TTL_MS - 86_400_000)
for (let i = 0; i < STALE; i++) {
  const file = path.join(stateDir, `stale-${i}.json`)
  fs.writeFileSync(file, '{}')
  fs.utimesSync(file, longAgo, longAgo)
}

// The login shell the runtime's PATH is asked of: a stand-in that says it began, waits for a file
// this process writes once its loop saw that (below), says what it saw and its umask, and answers
// a PATH. Asked with the thread free it waits for that file as long as it takes (its asker ends
// it at the shell's own time limit). Asked synchronously it holds this loop, so the file cannot
// come: there it looks three times and says so.
const shell = path.join(root, 'bin', 'sh')
const shellBegan = path.join(root, 'login-shell-began')
fs.mkdirSync(path.dirname(shell), { recursive: true })
fs.writeFileSync(shell, [
  '#!/bin/sh',
  `: > "${shellBegan}"`,
  `umask > "${root}/login-shell-umask"`,
  // Left behind by a killed test it ends too: once its root is gone, and at 1,200 looks at the latest.
  'i=0',
  ...(askedOffThread
    ? [`while [ ! -e "${root}/loop-turned" ] && [ -d "${root}" ] && [ "$i" -lt 1200 ]; do sleep 0.05; i=$((i+1)); done`]
    : [`while [ ! -e "${root}/loop-turned" ] && [ "$i" -lt 3 ]; do sleep 0.1; i=$((i+1)); done`]),
  `if [ -e "${root}/loop-turned" ]; then echo turned > "${root}/login-shell-saw"; else echo blocked > "${root}/login-shell-saw"; fi`,
  'printf "\\n__WALNUT_LOGIN_PATH__=%s__WALNUT_LOGIN_PATH_END__\\n" "/from-login-shell/bin:/usr/bin:/bin"',
  '',
].join('\n'), { mode: 0o755 })

// Each turn of this loop, counted.
let turn = 0
let counting = true
const tick = (): void => { turn++; if (counting) setImmediate(tick) }
setImmediate(tick)
const existsNow = fs.existsSync.bind(fs)

/** Waits for `cond`, at most `ms`: whether it came. */
async function until(cond: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 5))
  }
  return true
}

// What the runtime does synchronously on this thread, by step: recorded with the turn it happened in.
const turns: Record<string, number> = {}
let stateAgesReadHere = 0
const syncChildren: string[] = []
const real = { readFileSync: fs.readFileSync, statSync: fs.statSync, writeFileSync: fs.writeFileSync, readdirSync: fs.readdirSync, stat: fs.promises.stat }
const note = (step: string): void => { if (!(step in turns)) turns[step] = turn }
;(fs as unknown as Record<string, unknown>).readFileSync = function (...a: unknown[]) {
  if (String(a[0]) === path.join(dir, 'daemon.pid')) note('pidFile')
  if (String(a[0]) === path.join(dir, 'hooks.json')) note('hooks')
  if (String(a[0]) === path.join(dir, 'triggers.json')) note('triggers')
  return (real.readFileSync as (...b: unknown[]) => unknown).apply(fs, a)
}
;(fs as unknown as Record<string, unknown>).statSync = function (...a: unknown[]) {
  if (path.dirname(String(a[0])) === stateDir) stateAgesReadHere++
  return (real.statSync as (...b: unknown[]) => unknown).apply(fs, a)
}
;(fs as unknown as Record<string, unknown>).writeFileSync = function (...a: unknown[]) {
  // The owner-only check's own mark in a dir it has not swept before: nothing else writes it.
  if (String(a[0]) === path.join(dir, '.owner-only-swept')) note('ownerOnly')
  return (real.writeFileSync as (...b: unknown[]) => unknown).apply(fs, a)
}
// node:child_process's execFileSync, spawnSync and execSync all start their child with Bun.spawnSync.
const realSpawnSync = Bun.spawnSync
;(Bun as unknown as Record<string, unknown>).spawnSync = function (...a: unknown[]) {
  const first = a[0] as { cmd?: unknown[] } | unknown[]
  const cmd = Array.isArray(first) ? first : (first?.cmd ?? [])
  note('syncAsk')
  syncChildren.push(cmd.slice(0, 2).map((part) => path.basename(String(part))).join(' '))
  return (realSpawnSync as (...b: unknown[]) => unknown).apply(Bun, a)
}
// The ages the runtime asks for off the thread (fs.promises.stat of a state file): held back
// until `agesMayCome`, so what the start and the stop do meanwhile shows.
let agesAsked = 0
let agesBack = 0
let agesMayCome!: () => void
const agesHeld = new Promise<void>((r) => { agesMayCome = r })
;(fs.promises as unknown as Record<string, unknown>).stat = async function (...a: unknown[]) {
  if (path.dirname(String(a[0])) !== stateDir) return (real.stat as (...b: unknown[]) => unknown).apply(fs.promises, a)
  agesAsked++
  await agesHeld
  try { return await (real.stat as (...b: unknown[]) => Promise<unknown>).apply(fs.promises, a) } finally { agesBack++ }
}
const staleLeft = (): number => (real.readdirSync as (d: string) => string[]).call(fs, stateDir).filter((n) => n.startsWith('stale-')).length
const youngLeft = (): number => (real.readdirSync as (d: string) => string[]).call(fs, stateDir).filter((n) => n.startsWith('young-')).length

const STANDALONE = '../../../src/providers/daemon-standalone.ts'
const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SHELL: shell, WALNUT_DAEMON_DIR: dir, WALNUT_LEGACY_STREAMS_DIR: path.join(root, 'no-legacy') }
const out: Record<string, unknown> = { mode }
const exits: number[] = []
const shellFacts = (): void => {
  const read = (name: string): string => { try { return (real.readFileSync as (f: string, e: string) => string).call(fs, path.join(root, name), 'utf8').trim() } catch { return 'never ran' } }
  out.loginShell = read('login-shell-saw')
  out.shellUmask = read('login-shell-umask')
  // The runtime sets the PATH it runs with on the env it was given.
  out.runtimePath = String(env.PATH ?? '').split(root).join('<root>')
  out.syncChildren = [...syncChildren]
  out.turns = { ...turns }
  out.stateAgesReadHere = stateAgesReadHere
}
try {
  if (askedOffThread) {
    const ipd = await import('../../../src/providers/in-process-daemon.ts')
    // The module's load ends once the login shell has begun: a server that asks it only after the
    // load never sees that, and the load goes on at the bound. This loop saw the shell begin while
    // the shell still ran (it waits for this file): the shell is told.
    ipd.provideDaemonRuntime(async () => {
      out.shellRanWhileLoading = await until(() => existsNow(shellBegan), 15_000)
      if (out.shellRanWhileLoading) (real.writeFileSync as (f: string, d: string) => void).call(fs, path.join(root, 'loop-turned'), '1')
      return await import(STANDALONE) as never
    })
    const start = ipd.startInProcessDaemon({ dir, env })
    let answered = false
    const answer = (): void => { answered = true; out.agesAskedWhenStarted = agesAsked }
    void start.then(answer, answer)
    // A start that waits for the ages it asked for answers only once they are let go, at this bound.
    if (!(await until(() => answered, 30_000))) agesMayCome()
    out.started = (await start).kind
    shellFacts()
    out.staleWhenStarted = staleLeft()
    if (mode === 'server') {
      agesMayCome()
      out.pruneFinished = await until(() => staleLeft() === 0, 30_000)
      out.stop = await ipd.stopInProcessDaemon('fixture')
    } else {
      // A pass is out: some ages asked for, none back. The stop answers without them.
      await until(() => agesAsked > 0, 30_000)
      out.agesHeldAtStop = agesAsked
      out.stop = await ipd.stopInProcessDaemon('fixture')
      // They come back to a stopped runtime: each is dropped, and none is asked for after.
      agesMayCome()
      await until(() => agesBack === agesAsked, 30_000)
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r))
      out.agesAsked = agesAsked
      out.agesBack = agesBack
    }
  } else {
    agesMayCome()
    const { createDaemonRuntime } = await import(STANDALONE)
    note('created')
    const runtime = await createDaemonRuntime({
      env, mode: 'start', exit: (code: number) => { exits.push(code) },
      // Inside a server whose own ask gave nothing: no listener, and the PATH handed over is null.
      ...(mode === 'server-no-path' ? { listen: false, bootPath: Promise.resolve(null) } : {}),
    })
    out.started = (await runtime.start()).kind
    shellFacts()
    // The stop writes what the trigger store still had queued, its removals included.
    out.stop = await runtime.stop()
  }
  out.stateFiles = { young: youngLeft(), stale: staleLeft() }
} catch (err) {
  out.error = err instanceof Error ? (err.stack ?? err.message) : String(err)
} finally {
  counting = false
}
out.exits = exits
process.stdout.write(JSON.stringify(out) + '\n')
process.exit(0)
