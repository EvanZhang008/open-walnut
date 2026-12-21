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
 * Only this script is guarded. A caller that starts vitest on the focus config itself (CI steps,
 * scripts/pain-guards.mjs, tests/setup/large-run.sh) names its own files and is left alone.
 */
import { spawnSync } from 'node:child_process';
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
export function focusPlan(args, env = process.env, cwd = process.cwd()) {
  if (pathsNamed(args, cwd).length === 0 && env.WALNUT_FOCUS_ALL !== '1') return { refuse: NO_PATH };
  return { run: ['run', '--config', 'vitest.focus.config.ts', ...args.filter((a) => a !== '--')] };
}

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
