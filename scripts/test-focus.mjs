#!/usr/bin/env bun
/**
 * `bun run test:focus <path...>`: vitest on the focus config, for the paths named.
 *
 * The focus config collects every test file in the repo on purpose (vitest.focus.config.ts), so
 * with no path vitest runs them all: hours of work, on a machine other runs share. That happened
 * twice from a shell line whose file list came out empty (an unmatched glob, a missing builtin),
 * and both runs had to be stopped by hand. A focus run with no path is refused here instead.
 *
 * A name filter alone (`-t 'reorder'`) is refused too: vitest still loads every file to find the
 * tests of that name. Name a file or a folder beside it. So is a word that holds for every test
 * file (`.`, `tests`, the repo's own folder).
 *
 * WALNUT_FOCUS_ALL=1 runs every file, for the one who means it.
 *
 * Every path named must hold for at least one test file: vitest reads a word that matches no file
 * as one more filter and says nothing, so a mistyped path ran the other files and showed all green
 * (2026-12-21: tests/org/guidance-kept.test.ts for tests/core/org/guidance-kept.test.ts, 4 of 5
 * files ran). And a run of more than FOCUS_WIDE_FILES files is refused: a focus run is the look at
 * a few files, `bun run test` picks the change's own tests, and a whole folder run again after each
 * edit took 8 minutes a time (2026-12-21: tests/core/org, 536 files, five times for one change).
 * WALNUT_FOCUS_WIDE=1 runs such a folder anyway.
 *
 * Only this script is guarded. A caller that starts vitest on the focus config itself (CI steps,
 * scripts/pain-guards.mjs, tests/setup/large-run.sh) names its own files and is left alone.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { vitestCommand } from './bun-vitest.mjs';

/**
 * Options of `vitest run` that never take a value: the word after one is a path. Any option not
 * here is taken to have a value, and the word after it is that value, never a path, whatever it
 * looks like (`--config x.ts`, `--outputFile out/x.xml`, `--shard 1/4`, `-t tests/a`): counting
 * such a value as a path would let a run with an empty file list through. An option with an
 * optional value (`--changed [since]`, `--silent [value]`) is left out for the same reason. The
 * cost is a refusal of `--someOption word`, which says to put the path first.
 */
const NO_VALUE = new Set([
  '--run', '--watch', '-w', '--ui', '--update', '-u', '--coverage', '--globals', '--dom',
  '--passWithNoTests', '--allowOnly', '--hideSkippedTests', '--printConsoleTrace',
  '--logHeapUsage', '--includeTaskLocation', '--clearScreen', '--color', '--isolate', '--fileParallelism',
  '--expandSnapshotDiff', '--dangerouslyIgnoreUnhandledErrors', '--help', '-h', '--version', '-v',
]);

/**
 * A word that names every test file, and so is no path: vitest keeps a file whose path holds the
 * word, and every test file is `tests/.../<name>.test.ts`, so a part of `tests/` or of `.test.ts`
 * (`.`, `tests`, `test`, `ts`) holds for all of them, as does the repo's own folder or one above it
 * (`"$REPO/$FILE"` with FILE empty).
 */
export function namesEveryFile(word, cwd = process.cwd()) {
  const rel = word.replace(/^(\.\/)+/, '');
  if (rel === '' || 'tests/'.includes(rel) || '.test.ts'.includes(rel)) return true;
  if (!path.isAbsolute(word)) return false;
  const at = path.resolve(word);
  const root = path.resolve(cwd);
  return at === root || at === path.join(root, 'tests') || root.startsWith(at.endsWith(path.sep) ? at : at + path.sep);
}

/**
 * The paths (file names, folders, or parts of a name) among a focus run's arguments: every word
 * that is not an option, not the value of the option before it, and not a name for every file.
 * `--name=value` holds its own value; `--no-...` and the options of NO_VALUE take none. A `--` is
 * skipped: the words after it are read the same way.
 */
export function pathsNamed(args, cwd = process.cwd()) {
  const paths = [];
  let afterOption = false;
  for (const arg of args) {
    if (arg === '--') { afterOption = false; continue; }
    if (arg.startsWith('-')) {
      afterOption = !(arg.includes('=') || arg.startsWith('--no-') || NO_VALUE.has(arg));
      continue;
    }
    if (!afterOption && !namesEveryFile(arg, cwd)) paths.push(arg);
    afterOption = false;
  }
  return paths;
}

export const NO_PATH = [
  'test:focus: no test path was named, so vitest would run every test file in the repo.',
  'Name the files or a folder first, before any option: bun run test:focus tests/core/task-manager.test.ts -t "reorder"',
  'A word that holds for every test file (".", "tests", the repo folder) is not a path, and the word after an option is its value.',
  'An empty list from a shell line (an unmatched glob, an unset variable) ends here too: check it is not empty.',
  'WALNUT_FOCUS_ALL=1 runs them all.',
].join('\n');

/**
 * What a focus run with these arguments does: `{ refuse }` with the words to print, or `{ run }`
 * with vitest's arguments. A `--` is left out of them, so the words after it reach vitest as file
 * filters whether or not its own reader would keep them apart (`test:focus -- tests/core`).
 */
export function focusPlan(args, env = process.env, cwd = process.cwd(), tests = () => testFilesUnder(cwd)) {
  const paths = pathsNamed(args, cwd);
  if (paths.length === 0 && env.WALNUT_FOCUS_ALL !== '1') return { refuse: NO_PATH };
  if (paths.length > 0) {
    const all = tests();
    const keys = paths.map((p) => filterKey(p, cwd));
    const missed = paths.filter((_p, i) => !all.some((f) => f.includes(keys[i])));
    if (missed.length > 0) return { refuse: noMatchText(missed) };
    const matched = all.filter((f) => keys.some((k) => f.includes(k)));
    if (matched.length > FOCUS_WIDE_FILES && env.WALNUT_FOCUS_WIDE !== '1') return { refuse: wideText(paths, matched.length) };
  }
  return { run: ['run', '--config', 'vitest.focus.config.ts', ...args.filter((a) => a !== '--')] };
}

/** A focus run of more files than this is refused unless WALNUT_FOCUS_WIDE=1 (about 1 s a file). */
export const FOCUS_WIDE_FILES = 150;

/**
 * What vitest compares a path word with: the word relative to the repo, without a leading `./` or
 * a `:line` (`a.test.ts:12`). A word outside the repo keeps its whole path, which no test holds.
 */
export function filterKey(word, cwd = process.cwd()) {
  let w = word.replace(/:\d+(:\d+)?$/, '');
  if (path.isAbsolute(w)) {
    const rel = path.relative(path.resolve(cwd), w);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) w = rel;
  }
  return w.replace(/^(\.\/)+/, '').split(path.sep).join('/');
}

/**
 * What the focus config leaves out (vitest.focus.config.ts reads this list): live tests, and the web
 * folders with a config of their own, which cannot resolve under a repo-root config.
 */
export const FOCUS_EXCLUDE = [
  '**/*.live.test.ts',
  'tests/web/notes-roundtrip/**',
  'tests/web/diff-view/**',
  'tests/web/markdown/**',
  'tests/web/workflow-graph/**',
];
const EXCLUDED_DIRS = FOCUS_EXCLUDE.filter((g) => g.endsWith('/**')).map((g) => g.slice(0, -2));
export const focusExcludes = (f) => f.endsWith('.live.test.ts') || EXCLUDED_DIRS.some((d) => f.startsWith(d));

/** The test files the focus config collects (`tests/**\/*.test.ts` less FOCUS_EXCLUDE), relative to the repo. */
export function testFilesUnder(cwd = process.cwd()) {
  const out = [];
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(cwd, dir), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(rel); } else if (e.name.endsWith('.test.ts')) out.push(rel);
    }
  };
  walk('tests');
  return out.filter((f) => !focusExcludes(f));
}

export const noMatchText = (missed) => [
  `test:focus: ${missed.length === 1 ? 'this path matches' : 'these paths match'} no test file, so vitest would skip ${missed.length === 1 ? 'it' : 'them'} and say nothing:`,
  ...missed.map((p) => `  ${p}`),
  'Check the spelling and the folder (tests/core/org/..., not tests/org/...), then run again.',
  'test:focus never runs a .live.test.ts file nor tests/web/{notes-roundtrip,diff-view,markdown,workflow-graph}: those run under their own config (bun run test:frontend:ci).',
].join('\n');

export const wideText = (paths, n) => [
  `test:focus: ${paths.join(' ')} holds ${n} test files, about ${Math.round(n / 60)} minutes or more, too many for a focus run (at most ${FOCUS_WIDE_FILES}).`,
  'Name the files you changed, or run `bun run test`: it picks the tests your change reaches. The land and the deep test run the rest.',
  'WALNUT_FOCUS_WIDE=1 runs them all anyway.',
].join('\n');

if (import.meta.main) {
  const plan = focusPlan(process.argv.slice(2));
  if (plan.refuse) {
    console.error(plan.refuse);
    process.exit(2);
  }
  const vitest = vitestCommand(plan.run);
  const r = spawnSync(vitest.cmd, vitest.args, { stdio: 'inherit' });
  if (r.error) {
    console.error(`test:focus: vitest did not start: ${r.error.message}`);
    process.exit(1);
  }
  if (r.signal) console.error(`test:focus: vitest was ended by ${r.signal}`);
  process.exit(r.status ?? 1);
}
