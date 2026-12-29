/**
 * `vitest run` typed with no test file runs every file of its config: hours on a shared host. An empty
 * list out of a shell line looks the same (`vitest run --config vitest.config.ts $(cat list.txt)` with
 * an empty list), and no wrapper around the shell can see it, so vitest itself is asked as its config
 * loads (2026-12-29: three such runs in a morning, one for 2.5 hours with five tasks in line behind it).
 * A tier run on purpose goes through its package script (`bun run test:quick`, ...) or one of the
 * repo's scripts (scripts/bun-vitest.mjs sets WALNUT_WHOLE_TIER=1); CI is left alone.
 */

/** Options whose value is the next word, so that word is no file. `--opt=value` needs no entry. */
const TAKES_VALUE = new Set(['--config', '-c', '--root', '-r', '--reporter', '--outputFile', '-t', '--testNamePattern',
  '--pool', '--maxWorkers', '--minWorkers', '--testTimeout', '--hookTimeout', '--teardownTimeout', '--retry', '--bail',
  '--environment', '--exclude', '--project', '--mode', '--maxConcurrency', '--slowTestThreshold', '--configLoader',
  '--sequence.seed', '--coverage.reporter', '--coverage.provider', '--coverage.reportsDirectory'])
const takesValue = (w: string) => TAKES_VALUE.has(w) || /^--(outputFile|poolOptions)\.[^=]+$/.test(w) && !/isolate|single/.test(w)
const COMMANDS = new Set(['run', 'watch', 'dev', 'related', 'bench', 'init', 'list'])

/** The words of a refusal, or undefined for a run that names files, is meant to be whole or is no run. */
export function wholeTierRefusal(argv: readonly string[], env: Record<string, string | undefined>, tty = false): string | undefined {
  // The vitest command itself: a worker's argv names a file inside the vitest package.
  if (!/(^|[\\/])vitest(\.mjs)?$/.test(argv[1] ?? '')) return undefined
  // `bun run <script>` names its script; `bun x`, `bunx` and `npx` name themselves.
  const script = env.npm_lifecycle_event && !/^(bunx|npx)$/.test(env.npm_lifecycle_event)
  if (env.WALNUT_WHOLE_TIER === '1' || env.GITHUB_ACTIONS === 'true' || script) return undefined
  const words = argv.slice(2).filter((w) => w !== '')
  const bare = words.filter((w, i) => !w.startsWith('-') && !takesValue(words[i - 1] ?? ''))
  const command = COMMANDS.has(bare[0] ?? '') ? bare.shift() : undefined
  // With no command vitest watches at a terminal, and runs once without one.
  if (command ? command !== 'run' : tty && !words.includes('--run')) return undefined
  if (bare.length > 0 || words.some((w) => /^(--(shard|changed|dir|mergeReports|help|version)\b|-h$|-v$)/.test(w))) return undefined
  return [
    'vitest run: no test file was named, so it would run every test file of this config (hours, with other tasks in line).',
    'An empty list from a shell line ($(cat list.txt), an unmatched glob, xargs with no input) ends here too: check it is not empty.',
    'Name the files: bun run test:focus tests/core/task-manager.test.ts',
    'Your change\'s own tests: bun run test. A whole tier on purpose: its script (bun run test:quick), or env WALNUT_WHOLE_TIER=1 right before bun.',
  ].join('\n')
}

export function refuseWholeTier(): void {
  const words = wholeTierRefusal(process.argv, process.env, process.stdin.isTTY === true)
  if (!words) return
  console.error(words)
  process.exit(2)
}
