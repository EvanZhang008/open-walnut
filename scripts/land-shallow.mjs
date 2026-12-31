#!/usr/bin/env bun
/**
 * The shallow test of a land: the guards that read the changed files, many to a process.
 *
 *   bun scripts/land-shallow.mjs pick  <base> [--times <file>] [--budget-s <n>]
 *   bun scripts/land-shallow.mjs check <base> [--times <file>] [--budget-s <n>] [--workers <n>]
 *
 * Run in a clean checkout of the land that nothing else uses, on a machine of its own beside the land's type
 * checks: `check` runs the guards, then checks the base out for the red ones. A test that fails on the land and
 * passes on its base is the land's own (exit 10, which no crash gives); one that fails on both is main's and holds
 * nobody. Exit 0: nothing of the land's own is red. Anything else: no verdict.
 * --times: { "<file>": seconds, "red:<file>": times it was red, "alone:<file>": fails beside others }, what the check after a land keeps.
 *
 * Why: `bun run test` left most whole-tree guards to the land, and the land left them to `bun run test`.
 * On one day 47 of 312 commits turned 100 guard tests red on main, each found hours later by someone else.
 * All that read a change take twenty minutes; the ones most likely to turn red (lib/guard-rank.mjs) go
 * first, for as long as RUN_MAX_S, so the whole of it ends within the type checks it runs beside.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vitestCommand } from './bun-vitest.mjs'
import { rankGuards, wordsOf } from './lib/guard-rank.mjs'
import { quickUniverse, readDurations, readsOf, scanReach, scanTests } from './test-layers.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
/** At most this many seconds of guards, as each took before (up to four processes for RUN_MAX_S); and the longest one of them. */
export const BUDGET_S = 1100
export const GUARD_MAX_S = 12
/** The guards are stopped after this long: what ended counts. */
const RUN_MAX_S = 300
/** How many of main's last commits say which words are common. */
const RECENT = 40
/** All that runs again, on the base and on the land. */
const JUDGE_MAX_S = 150
/** What the test processes may hold together (lib/land-shallow-room.ts): a test machine has 12 to 14 GB. */
const ROOM_MB = 6400
/** The exit code of a refusal. */
const OWN_RED = 10
/** The same words that send a deploy at once: such a land is told, never held. */
const URGENT = /^Deploy-Urgent: *((broken|data|security):|asked \S)/im

const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 })
const readText = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8') } catch { return '' } }
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return {} } }

const NAMED = /(ratchet|guard)[^/]*\.test\.ts$/
/** Its mocks or its environment stay for the files after it in the process: a behaviour test, unless it is named a guard. */
const STAGED = /\bvi\.(mock|doMock|hoisted|stub|useFakeTimers|resetModules)|process\.env(\.\w+|\[[^\]]+\]) *=[^=]|process\.chdir/

/**
 * The guards that read a change, with what each took before and how often it was red. A test that only reads
 * a source file on its way (it serves, spawns or mocks) may take minutes: one not named a guard is taken only
 * when it stages nothing and its time is known.
 */
export function guardsOf(changed, { times = {}, universe = quickUniverse(), durations = readDurations(), read = readText } = {}) {
  const out = []
  for (const file of scanTests(universe, durations, Infinity, read)) {
    const known = times[file] ?? (durations[file] === undefined ? undefined : durations[file] / 1000)
    const seconds = known ?? 0.9
    if (seconds > GUARD_MAX_S || times[`alone:${file}`]) continue
    const text = read(file)
    if (!NAMED.test(file) && (known === undefined || STAGED.test(text))) continue
    if (scanReach(changed, readsOf(file, text, read)) !== null) out.push({ file, text, seconds, red: times[`red:${file}`] ?? 0 })
  }
  return out
}

function pick(base, times, budgetS) {
  const changed = git(['diff', '--name-only', '--no-renames', '-z', base, 'HEAD']).split('\0').filter(Boolean)
  const recent = git(['log', `-${RECENT}`, '--no-renames', '-U0', '--format=%x00', base]).split('\0').slice(1).map(wordsOf)
  const guards = guardsOf(changed, { times })
  return { reach: guards.length, files: rankGuards(guards, { diff: git(['diff', '-U0', '--no-renames', base, 'HEAD']), recent, budgetS }) }
}

/**
 * The land's own among its red tests, by the base's run of the same files: one that passed there, or one the
 * land wrote. A title the base does not have, in a file with something red there, may be main's under a new
 * name: it holds nobody. Nor does one that ran out of time, on a machine that had little to give. `added`:
 * files the base does not have.
 */
export function landsOwn(onLand, onBase, added = []) {
  const key = (r) => `${r.file} :: ${r.test}`
  const passed = new Set(onBase.passed.map(key))
  const redFiles = new Set(filesOf(onBase.red))
  return onLand.filter((r) => !/^(Test|Hook) timed out in \d+ms/.test(r.error)).filter((r) => added.includes(r.file) || passed.has(key(r))
    || (!redFiles.has(r.file) && onBase.passed.some((b) => b.file === r.file)))
}

/** Runs the files; what failed, and the files no result came for. `shared`: all in one process. */
function runFiles(files, { shared, maxS, workers }) {
  if (!files.length) return { red: [], passed: [], missing: files, ms: {}, seconds: 0 }
  const out = path.join(os.tmpdir(), `walnut-shallow-${process.pid}-${Date.now()}.jsonl`)
  const { cmd, args } = vitestCommand(['run', '--config', shared ? 'scripts/lib/land-shallow-vitest.ts' : 'vitest.quick.config.ts', `--maxWorkers=${workers}`,
    `--reporter=${path.join(ROOT, 'scripts/lib/file-lines-reporter.mjs')}`, ...files.map((f) => path.join(ROOT, f))])
  const t0 = Date.now()
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: Math.max(1, Math.round(maxS)) * 1000, env: { ...process.env, WALNUT_FILE_LINES_OUT: out, WALNUT_SHALLOW_ROOM_MB: String(Math.floor(ROOM_MB / workers)) }, maxBuffer: 1 << 28 })
  const seconds = Math.round((Date.now() - t0) / 1000)
  let lines = []
  try { lines = fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { /* nothing ended */ }
  fs.rmSync(out, { force: true })
  const ms = {}, red = [], passed = []
  for (const l of lines) { const file = path.relative(ROOT, l.name); ms[file] = l.ms; for (const x of l.failed) red.push({ file, ...x }); for (const test of l.passed) passed.push({ file, test }) }
  if (!lines.length) console.log(`(no test file ended: ${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-5).join(' | ').slice(0, 600)})`)
  return { red, passed, missing: files.filter((f) => !(f in ms)), ms, seconds }
}

const filesOf = (red) => [...new Set(red.map((r) => r.file))]

function main(argv) {
  const [mode, base] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'))
  const opt = (name, d) => { const i = argv.indexOf(name); return i < 0 ? d : argv[i + 1] }
  if (!['pick', 'check'].includes(mode) || !base) { console.error('usage: land-shallow.mjs pick|check <base>'); return 2 }
  const workers = Number(opt('--workers', 2))
  const { reach, files: picked } = pick(base, readJson(opt('--times', '')), Number(opt('--budget-s', BUDGET_S)))
  if (mode === 'pick') { console.log(picked.join('\n')); return 0 }
  const head = git(['rev-parse', 'HEAD']).trim()
  const first = runFiles(picked, { shared: true, maxS: RUN_MAX_S, workers })
  console.log(`shallow guards: ${Object.keys(first.ms).length} of the ${reach} that read the changed files, ${first.seconds} s`)
  if (!first.red.length) return Object.keys(first.ms).length || !picked.length ? 0 : 3
  if (URGENT.test(git(['log', '--format=%B', `${base}..${head}`]))) {
    console.log(`an urgent land, told and not held: red here (on main too, perhaps): ${filesOf(first.red).join(', ')}`)
    return 0
  }
  // On the base first, as most of what is red in a busy hour is main's; then once more on the land, for what
  // is red beside other files counts once it fails in a process of its own; then on the base twice more, as a
  // test that fails at random passes once easily.
  const until = Date.now() + JUDGE_MAX_S * 1000
  const alone = (files) => runFiles(files, { shared: false, maxS: (until - Date.now()) / 1000, workers })
  const onTheBase = (files, times) => {
    try { git(['checkout', '-q', '-f', '--detach', base]); return Array.from({ length: times }, () => alone(files)) } finally { git(['checkout', '-q', '-f', '--detach', head]) }
  }
  const has = (f) => { try { git(['cat-file', '-e', `${base}:${f}`]); return true } catch { return false } }
  const files = filesOf(first.red), added = files.filter((f) => !has(f))
  const [onBase] = onTheBase(files.filter(has), 1)
  const suspect = landsOwn(first.red, onBase, added)
  const mains = filesOf(onBase.red).filter((f) => !filesOf(suspect).includes(f))
  if (mains.length) console.log(`red on main already, so not held against this land: ${mains.join(', ')}`)
  const again = alone(filesOf(suspect))
  let own = landsOwn(again.red, onBase, added)
  if (own.length) for (const b of onTheBase(filesOf(own).filter(has), 2)) own = landsOwn(own, b, added)
  if (!own.length) return onBase.missing.length || again.missing.length ? 3 : 0
  console.log(`\n${own.length} guard test${own.length > 1 ? 's' : ''} in ${filesOf(own).length} file${filesOf(own).length > 1 ? 's' : ''} pass on main and fail with these commits:`)
  for (const x of own) console.log(`\n✗ ${x.file}\n  ${x.test}\n${x.error.split('\n').map((l) => `    ${l}`).join('\n')}`)
  console.log(`\nRun them: bun run test:focus ${filesOf(own).join(' ')}`)
  return OWN_RED
}

if (import.meta.main) {
  try { process.exit(main(process.argv.slice(2))) } catch (e) { console.log(`no verdict: ${String(e?.message ?? e).split('\n').slice(0, 3).join(' | ')}`); process.exit(3) }
}
