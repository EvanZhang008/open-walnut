/**
 * One program for the guards of a Bash call, where each used to be its own.
 *
 * The engine starts a shell for every hook of every call, and each guard's shell started `cat` to
 * read the call, only to find in its first `case` that the command is none of its business. With
 * eight guards that was about 25 processes before every command of every session; on a Mac with
 * twenty sessions the hooks were the largest source of new processes (88 a second, 2026-12-23), and
 * a security agent looks at each one.
 *
 * So the guards whose text has that shape (the call read into `in`, then a `case` that leaves at
 * once) are run by one shell: it reads the call once, tries each guard's own `case`, and starts a
 * guard only when its `case` holds. The pattern is read from the guard's text and the text runs
 * in a subshell, unchanged but for its read of the call, which finds `in` as the shell read it: so a
 * guard decides exactly as it does alone and is still written, exported and tested alone. (Handing
 * each its stdin again was four processes a guard, and a real command meets the `case` of two to
 * four guards: 2026-12-29, 51 processes of Walnut's hooks a command on the Mac.) The first refusal
 * answers and ends it. A shell holds at
 * most GROUP_MAX_CHARS of guards (one hook script must fit an argv string, hook-files.ts); the
 * guards past it share the next one.
 *
 * Only refusals are merged: a hook that adds context prints JSON of its own, and two answers cannot
 * share one stdout. Those, and a guard with another first test, stay programs of their own.
 */

interface Hook { type: string; command: string; timeout?: number }
export interface HookGroup { matcher?: string; hooks: Hook[] }

export const GUARD_GROUP_MARK = '# Walnut guards of a Bash call, in one shell: src/providers/guard-group.ts'

/** Of guards in one shell: well under the 100 KB one hook script may have. */
export const GROUP_MAX_CHARS = 64 * 1024

/**
 * A guard that waits on something outside its text (the process list, who is at the screen) runs after
 * the others: the engine lets a call go when the shell runs out of time, so one that hangs must not
 * keep a refusal of another from being said.
 */
const WAITS = /\bps -A\b|\bwalnut_screen_gate\b/

const READ = 'in=$(cat 2>/dev/null)'
const BAIL = /^case \$in in (.+)\) ;; \*\) exit 0 ;; esac$/

/** The pattern of a guard's first `case`, when nothing but tests that can only leave (`|| exit 0`) comes before it; else null. */
export function guardPattern(command: string): string | null {
  const lines = command.split('\n').filter((l) => !l.startsWith('#'))
  const read = lines.indexOf(READ)
  if (read < 0 || !lines.slice(0, read).every((l) => /^\[ [^;&|]+ \] \|\| exit 0$/.test(l) || /^[a-z]+=\w*$/.test(l))) return null
  // It refuses, and never adds context.
  if (!command.includes('"permissionDecision":"deny"') || command.includes('additionalContext')) return null
  return BAIL.exec(lines[read + 1] ?? '')?.[1] ?? null
}

/** A guard's text as the shared shell runs it: the call is in `in` already. */
export function guardInGroup(command: string): string {
  return command.split('\n').filter((l) => l !== READ).join('\n')
}

function groupCommand(guards: ReadonlyArray<{ pattern: string; command: string }>): string {
  return [
    GUARD_GROUP_MARK,
    // Each runs inside `try`'s $( ), a subshell: its `exit` ends that guard only.
    ...guards.map((g, i) => `g${i}() {\n${guardInGroup(g.command)}\n}`),
    READ,
    `try() { out=$("$1" </dev/null); case $out in *'"permissionDecision":"deny"'*) printf '%s\\n' "$out"; exit 0 ;; esac; }`,
    ...guards.map((g, i) => `case $in in ${g.pattern}) try g${i} ;; esac`),
    'exit 0',
  ].join('\n')
}

/** `groups` (PreToolUse's) with the Bash guards that can share a shell in one group; every other tool and hook as it was. */
export function groupBashGuards(groups: readonly HookGroup[]): HookGroup[] {
  const guards: Array<{ pattern: string; command: string; timeout: number }> = []
  const rest: HookGroup[] = []
  for (const group of groups) {
    const tools = (group.matcher ?? '').split('|')
    const patterns = group.hooks.map((h) => guardPattern(h.command))
    if (!tools.includes('Bash') || !tools.every((t) => /^\w+$/.test(t)) || patterns.some((p) => p === null)) { rest.push(group); continue }
    group.hooks.forEach((h, i) => guards.push({ pattern: patterns[i]!, command: h.command, timeout: h.timeout ?? 60 }))
    const others = tools.filter((t) => t !== 'Bash')
    if (others.length > 0) rest.push({ ...group, matcher: others.join('|') })
  }
  if (guards.length < 2) return [...groups]
  const shells: Array<typeof guards> = []
  for (const g of [...guards.filter((x) => !WAITS.test(x.command)), ...guards.filter((x) => WAITS.test(x.command))]) {
    const last = shells.at(-1)
    if (last && last.reduce((sum, x) => sum + x.command.length, g.command.length) <= GROUP_MAX_CHARS) last.push(g)
    else shells.push([g])
  }
  // The engine lets a call go when its hook runs out of time: a shell gets the sum of its guards' times.
  return [...shells.map((list) => ({
    matcher: 'Bash',
    hooks: [{ type: 'command', command: list.length === 1 ? list[0]!.command : groupCommand(list), timeout: list.reduce((sum, g) => sum + g.timeout, 0) }],
  })), ...rest]
}
