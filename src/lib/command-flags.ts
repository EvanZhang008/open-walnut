/**
 * The options of the data commands (src/cli-fast.ts), read one way. An option a command does not
 * have is refused with the closest one it has, as commander does for the full CLI: until 2026-12-27
 * `walnut add "x" -c Work` dropped `-c Work` without a word and saved the task in the wrong place.
 */
import { unknownOption } from '../ops/arg-hints.js'

export interface CommandOption {
  /** `--priority` */
  long: string
  /** `-p` */
  short?: string
  /** The value's name in the usage line; none: the option takes no value. */
  value?: string
}

/** The options of one command, and what the usage line calls its arguments. */
export interface CommandSpec {
  args?: string
  options?: readonly CommandOption[]
}

/** Every data command that reads its own words here (tools and peers have their own parsers). */
export const DATA_COMMANDS = {
  add: {
    args: '<title>',
    options: [
      { long: '--project', value: 'name' },
      { long: '--list', short: '-l', value: 'name' },
      { long: '--priority', short: '-p', value: 'level' },
      { long: '--due', short: '-d', value: 'YYYY-MM-DD' },
    ],
  },
  tasks: { options: [{ long: '--status', short: '-s', value: 'status' }, { long: '--project', value: 'name' }] },
  done: { args: '<id>' },
  recall: { args: '<query>' },
  projects: {},
  sessions: {},
  guide: {},
  start: { args: '<task_id>', options: [{ long: '--message', value: 'text' }] },
} as const satisfies Record<string, CommandSpec>

export function usageLine(command: string, spec: CommandSpec): string {
  const options = (spec.options ?? []).map((o) => `[${o.short ? `${o.short}, ` : ''}${o.long}${o.value ? ` <${o.value}>` : ''}]`)
  return ['usage: walnut', command, spec.args, ...options, '[--json]'].filter(Boolean).join(' ')
}

export type ParsedCommand =
  | { ok: true; args: string[]; value: (long: string) => string | undefined }
  | { ok: false; message: string }

/** `--project X`, `--project=X`, `-p X` and `-pX`; everything after a bare `--` is an argument. */
export function parseCommandArgs(argv: readonly string[], spec: CommandSpec): ParsedCommand {
  const options = spec.options ?? []
  const known = [...options.flatMap((o) => [o.long, ...(o.short ? [o.short] : [])]), '--json']
  const args: string[] = []
  const values = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i]
    if (word === '--') { args.push(...argv.slice(i + 1)); break }
    if (!word.startsWith('-') || word === '-') { args.push(word); continue }
    // `-pimportant` is `-p important`, as commander reads it.
    const joined = word.startsWith('--') || word.length < 3 ? undefined : options.find((o) => o.value && o.short === word.slice(0, 2))
    const eq = joined ? (word[2] === '=' ? 2 : 1) : word.indexOf('=')
    const name = joined ? word.slice(0, 2) : eq > 0 ? word.slice(0, eq) : word
    const option = options.find((o) => o.long === name || o.short === name)
    if (!option) return { ok: false, message: unknownOption(word, known) }
    if (!option.value) {
      if (eq > 0) return { ok: false, message: `option '${name}' takes no value` }
      values.set(option.long, '')
      continue
    }
    const value = eq > 0 ? word.slice(eq + 1) : argv[++i]
    if (value === undefined) return { ok: false, message: `option '${name}' needs a value: ${name} <${option.value}>` }
    values.set(option.long, value)
  }
  // `walnut add Fix the bug` saved a task named "Fix", and `done a b` closed only a.
  const most = spec.args ? 1 : 0
  if (args.length > most) {
    return { ok: false, message: `too many arguments: ${args.slice(most).join(' ')}${most ? ` (one ${spec.args} at a time; quote one of several words)` : ''}` }
  }
  return { ok: true, args, value: (long) => values.get(long) }
}
