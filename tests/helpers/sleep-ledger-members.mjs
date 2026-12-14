/**
 * The test files that move Date and reach the sleep ledger (src/lib/sleep-ledger.ts) by their imports,
 * and the vitest config each test file runs under, for tests/setup/sleep-ledger-date-clock.test.ts.
 *
 * Run as its own process (the import graph takes seconds to read, more on a loaded host, and in the
 * test's own worker it held the event loop past the test's time):
 *
 *   bun tests/helpers/sleep-ledger-members.mjs <repo root>
 *
 * prints { members, configs, loads }: `configs` maps each config a test file runs under (its tier's,
 * from scripts/test-layers.mjs configOf and quickUniverse, the focus tier's, the live tier's) to the
 * files it holds; `loads` says, for those and every vitest config at the root, whether its resolved
 * setupFiles hold tests/setup/sleep-ledger-date-clock.ts.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Comments out, so a word in one is no call. */
function codeOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

/** The file moves Date in a way the ledger's monotonic clock would not follow on the machine's clocks. */
export function movesDate(text) {
  const code = codeOnly(text)
  if (/\bsetSystemTime\s*\(/.test(code)) return true
  if (/spyOn\(\s*Date\s*,\s*['"]now['"]/.test(code) || /\bDate\.now\s*=[^=]/.test(code)) return true
  // useFakeTimers({ now }) starts Date somewhere else than the clock the ledger last looked at.
  if (/useFakeTimers\s*\(\s*\{[^)]*\bnow\s*:/.test(code)) return true
  // A toFake list with Date and without hrtime: each advance moves Date alone.
  const dateWithoutHrtime = [...code.matchAll(/toFake\s*:\s*\[([^\]]*)\]/g)].some((m) => /['"]Date['"]/.test(m[1]) && !/['"]hrtime['"]/.test(m[1]))
  return dateWithoutHrtime && /\b(advanceTimersByTime(Async)?|advanceTimersToNextTimer(Async)?|runAllTimers(Async)?|runOnlyPendingTimers(Async)?)\s*\(/.test(code)
}

async function main(root) {
  const { buildImportGraph, isTestFile } = await import(path.join(root, 'scripts/lib/import-graph.mjs'))
  const { configOf, quickUniverse } = await import(path.join(root, 'scripts/test-layers.mjs'))
  const LEDGER = 'src/lib/sleep-ledger.ts'
  const graph = buildImportGraph(root)
  // The files that reach the ledger are the ones it is imported by, at any depth: one walk back from it.
  const reach = new Set([LEDGER])
  const todo = [LEDGER]
  while (todo.length) for (const f of graph.importersOf(todo.pop())) if (!reach.has(f)) { reach.add(f); todo.push(f) }

  const tests = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walk(rel)
      else if (isTestFile(rel)) tests.push(rel)
    }
  }
  walk('tests')
  const quick = new Set(quickUniverse())
  const focusOut = ['tests/web/notes-roundtrip/', 'tests/web/diff-view/', 'tests/web/markdown/', 'tests/web/workflow-graph/']
  const configs = {}
  const add = (config, f) => { (configs[config] ??= []).push(f) }
  const members = []
  for (const f of tests.sort()) {
    if (f.endsWith('.live.test.ts')) add('vitest.live.config.ts', f)
    else {
      add(quick.has(f) ? 'vitest.quick.config.ts' : configOf(f), f)
      if (f.endsWith('.test.ts') && !focusOut.some((d) => f.startsWith(d))) add('vitest.focus.config.ts', f)
    }
    // One file at a time: a read of every file at once can run out of descriptors (EMFILE).
    if (reach.has(f) && movesDate(fs.readFileSync(path.join(root, f), 'utf8'))) members.push(f)
  }
  const SETUP = 'tests/setup/sleep-ledger-date-clock.ts'
  const loads = {}
  for (const rel of new Set([...Object.keys(configs), ...fs.readdirSync(root).filter((f) => /^vitest(\..+)?\.config\.ts$/.test(f))])) {
    const setupFiles = (await import(path.join(root, rel))).default?.test?.setupFiles ?? []
    loads[rel] = setupFiles.some((f) => f.replace(/^(\.\.\/)+/, '') === SETUP)
  }
  process.stdout.write(JSON.stringify({ members, configs, loads }))
}

if (import.meta.main) await main(path.resolve(process.argv[2] ?? '.'))
