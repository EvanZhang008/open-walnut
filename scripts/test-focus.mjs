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
 * tests of that name. Name a file or a folder beside it.
 *
 * WALNUT_FOCUS_ALL=1 runs every file, for the one who means it.
 *
 * Only this script is guarded. A caller that starts vitest on the focus config itself (CI steps,
 * scripts/pain-guards.mjs, tests/setup/large-run.sh) names its own files and is left alone.
 */
import { spawnSync } from 'node:child_process';
import { vitestCommand } from './bun-vitest.mjs';

/** Options of `vitest run` that take no value: the argument after one is a path, not its value. */
const NO_VALUE = new Set([
  '--run', '--watch', '-w', '--ui', '--update', '-u', '--silent', '--coverage', '--globals', '--dom',
  '--passWithNoTests', '--allowOnly', '--changed', '--hideSkippedTests', '--printConsoleTrace',
  '--logHeapUsage', '--includeTaskLocation', '--clearScreen', '--color', '--isolate', '--fileParallelism',
  '--expandSnapshotDiff', '--dangerouslyIgnoreUnhandledErrors', '--typecheck', '--help', '-h', '--version', '-v',
]);

/** Options whose value is a test's name, never a path, whatever it looks like. */
const NAME_VALUE = new Set(['-t', '--testNamePattern']);

/** An argument that reads as a path whatever stands before it: it has a slash or a script's ending. */
const LOOKS_LIKE_PATH = /\/|\.[cm]?[jt]sx?$/;

/**
 * The paths (file names, folders, or parts of a name) among a focus run's arguments: every
 * argument that is not an option and not the value of the option before it. `--name=value` holds
 * its own value; `--no-...` and the options of NO_VALUE take none; any other option is taken to
 * have one, so a bare word after an option nobody listed here counts as its value, not as a path
 * (the refusal says to put the path first); a word with a slash or a script's ending is a path
 * even there, except after `-t`. Everything after `--` is read the same way.
 */
export function pathsNamed(args) {
  const paths = [];
  let valueOf = null;
  for (const arg of args) {
    if (arg === '--') { valueOf = null; continue; }
    if (arg.startsWith('-')) {
      valueOf = arg.includes('=') || arg.startsWith('--no-') || NO_VALUE.has(arg) ? null : arg;
      continue;
    }
    if (arg !== '' && (valueOf === null || (!NAME_VALUE.has(valueOf) && LOOKS_LIKE_PATH.test(arg)))) paths.push(arg);
    valueOf = null;
  }
  return paths;
}

export const NO_PATH = [
  'test:focus: no test path was named, so vitest would run every test file in the repo.',
  'Name the files or a folder first: bun run test:focus tests/core/task-manager.test.ts -t "reorder"',
  'An empty list from a shell line (an unmatched glob, an unset variable) ends here too: check it is not empty.',
  'WALNUT_FOCUS_ALL=1 runs them all.',
].join('\n');

/** What a focus run with these arguments does: `{ refuse }` with the words to print, or `{ run }` with vitest's arguments. */
export function focusPlan(args, env = process.env) {
  if (pathsNamed(args).length === 0 && env.WALNUT_FOCUS_ALL !== '1') return { refuse: NO_PATH };
  return { run: ['run', '--config', 'vitest.focus.config.ts', ...args] };
}

if (import.meta.main) {
  const plan = focusPlan(process.argv.slice(2));
  if (plan.refuse) {
    console.error(plan.refuse);
    process.exit(2);
  }
  const vitest = vitestCommand(plan.run);
  const r = spawnSync(vitest.cmd, vitest.args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.error) {
    console.error(`test:focus: vitest did not start: ${r.error.message}`);
    process.exit(1);
  }
  process.exit(r.status ?? 1);
}
