/**
 * The screen gate: an agent acts on a machine's screen (clicks, keys, accessibility actions, the
 * iPhone Mirroring window) only while its person is not using that machine, and one task at a time.
 *
 * Why (2026-12-02): three tasks drove a Mac and its iPhone Mirroring window. Each named a reason of
 * its own (WALNUT_INPUT_REASON, sound-rules.ts) or set a helper's own override variable, and that was
 * all any check asked. One clicked and typed in System Settings while its person typed: his keys
 * landed in its search field. Two drove the same Mirroring window in the same minute, and each read
 * the other's steps as the person's. A rule each task kept for itself did not hold.
 *
 * One POSIX sh function, `walnut_screen_gate`, is the whole rule, and it runs on the machine whose
 * screen it is, because only that machine knows when its keyboard and mouse were last used:
 *
 * - the Bash hook of every Claude Code session runs it before a command the judge calls gated input
 *   (sound-guard-hook.ts), and stamps the end after it (a PostToolUse hook);
 * - host_exec puts it in front of such a command, in the line the host runs (core/hosts/host-exec.ts);
 * - `walnut screen-gate begin|end` runs it for a helper script that drives the screen itself, which
 *   no command line shows (runScreenGateCli below, in both CLIs).
 *
 * The rule, at `begin <owner> <what> [<token>]` (owner: the task, else the session; token: this one
 * command, a tool call's id or a job's):
 * 1. Another owner holds the screen (its command runs, or ended under QUIET seconds ago): refused.
 * 2. This owner drove it last and no input came after its own last command ended: allowed. Input
 *    after that is the person's (the owner's own synthetic input ends with its command), so they
 *    are back. The idle time alone cannot tell the two apart: a synthetic click resets it like a
 *    key press (measured 2026-12-03: 24 s after a cliclick the Mac's idle time was 24 s).
 * 3. No keyboard or mouse input for AWAY seconds: allowed.
 * 4. The person said yes for this owner (`walnut approve --screen-pass`, a pass file that names
 *    when it ends): allowed.
 * 5. Else refused: the person is using the machine.
 * An allowed begin writes the lease `<owner> <start> 0 <token>`; `end <owner> [<token>]` writes its
 * end time, only for the command that began it (another command of the same owner ending later
 * must not move the end past input the person made in between). A command whose end was never
 * stamped (it was killed, or ran where no end is stamped) counts as ended END_GUESS seconds after
 * it began, and holds the screen against other tasks RUN_MAX seconds at most.
 *
 * Only macOS has the reading (ioreg's HIDIdleTime, which needs no permission and no window server).
 * On any other system the gate allows: a reason on the line is the rule there, as before. On a Mac
 * whose reading fails it refuses: it cannot tell that nobody is there.
 *
 * What it is not: a wall. The lease and the passes are files of the account the agents run as. The
 * guards refuse a command line or a Write that names them (approvals-guard-hook.ts, host_exec), and
 * the gate reads no variable of its caller, so no override an agent can write on its own line is
 * left; a program that sets out to forge them still can.
 */

import fs from 'node:fs'
import { execFile } from 'node:child_process'

/** Where the lease and the passes live on a machine: one place every caller there reads, gone at a reboot. */
export const SCREEN_GATE_DIR = '/tmp/open-walnut/screen-gate'
/** Seconds without keyboard or mouse input before an agent may act on the screen. */
export const SCREEN_AWAY_SECONDS = 300
/** Seconds after an owner's last command ended during which no other owner takes the screen. */
export const SCREEN_QUIET_SECONDS = 120
/** A command whose end was never stamped holds the screen against others this long at most. */
export const SCREEN_RUN_MAX_SECONDS = 300
/** A command whose end was never stamped counts as ended this long after it began, when telling its input from the person's. */
export const SCREEN_END_GUESS_SECONDS = 10
/** How long a person's yes holds. */
export const SCREEN_PASS_SECONDS = 1800
/** The exit code of a host_exec line the gate refused. */
export const SCREEN_REFUSED_EXIT = 97
/** What every refusal starts with. */
export const SCREEN_REFUSED = 'Walnut refused this command: '

export interface ScreenGateOptions {
  /** Seconds of no input that count as away. */
  away?: number
  /** The lease and pass directory. */
  dir?: string
  /** A shell command that prints whole seconds since the last keyboard or mouse input (tests give a fake one). */
  idleProbe?: string
  /** A shell test that holds on a machine with the reading (tests: `true`). */
  platform?: string
  /** A shell command that prints the epoch second (tests give a clock they move). */
  clock?: string
}

const IDLE_PROBE = "/usr/sbin/ioreg -c IOHIDSystem 2>/dev/null | awk '/HIDIdleTime/ {print int($NF / 1000000000); exit}'"
const PLATFORM = '[ "$(uname -s 2>/dev/null)" = Darwin ]'
/** How long a begin or an end waits for another one on this machine to finish, in tenths of a second. */
const LOCK_TRIES = 30

/** A string as one single-quoted shell word. */
const shq = (s: string) => `'${s.split("'").join(`'\\''`)}'`

/** Off only with WALNUT_SCREEN_GATE=0 on the Walnut server: a reason on the line is then the whole rule again. */
export function screenGateOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.WALNUT_SCREEN_GATE !== '0'
}

/** The away time a server sets with WALNUT_SCREEN_AWAY_SECONDS (60 at least), else the default. */
export function screenAwaySeconds(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.WALNUT_SCREEN_AWAY_SECONDS)
  return Number.isInteger(n) && n >= 60 ? n : SCREEN_AWAY_SECONDS
}

/** An owner or a token as the gate writes it: the same letters the shell keeps (`tr -c`). */
export function screenOwner(owner: string): string {
  return owner.replace(/[^A-Za-z0-9_.-]/g, '_') || 'unknown'
}

/** The file a person's yes for `owner` is written to: one line, the epoch second it ends. */
export function screenPassFile(owner: string, dir = SCREEN_GATE_DIR): string {
  return `${dir}/pass-${screenOwner(owner)}`
}

/**
 * The gate as shell functions. Every statement is whole on one line and none ends in `;`, so a
 * body joins with newlines (the hook) or with `; ` (one line in front of a host_exec command).
 * `walnut_screen_gate` takes the machine's lock (a directory: one begin or end at a time, so two
 * tasks beginning in the same second cannot both pass), then runs the rule, `wsg_rule`.
 */
function functions(o: ScreenGateOptions): Array<{ name: string; body: string[] }> {
  const away = o.away ?? SCREEN_AWAY_SECONDS
  const say = (...parts: string[]) => `printf '%s' ${parts.join(' ')}`
  const head = [shq(`${SCREEN_REFUSED}it would act on this machine's screen (`), '"$wsg_w"']
  const busy = say(...head, shq(') while another task ('), '"$wsg_l"',
    shq(`) is driving it, and two at once collide. Try again once that task has left the screen alone for ${SCREEN_QUIET_SECONDS} s. Nothing ran.`))
  const blind = say(...head, shq('), and Walnut could not read when its keyboard and mouse were last used (ioreg gave no idle time), so it cannot tell that nobody is using it. Nothing ran.'))
  const present = say(...head, shq(') while its person is using it: the last keyboard or mouse input there was '), '"$wsg_idle"',
    shq(` s ago, and an agent acts on the screen only after ${away} s with none. Do the job with no screen (a CLI, a file, an API), or wait until they leave `
      + '(a Walnut trigger whose check reads the idle time: ioreg -c IOHIDSystem, HIDIdleTime). Only when they asked for this now and it cannot wait, a session '
      + `on this machine asks them: walnut approve --screen-pass '<what you will do on their screen>' (their yes holds ${SCREEN_PASS_SECONDS / 60} minutes for every step of that session's task). Nothing ran.`))
  const write = (end: string) => `{ printf '%s %s %s %s\\n' "$wsg_o" ${end} "$wsg_t" > "$wsg_d/lease.$$" && mv -f "$wsg_d/lease.$$" "$wsg_d/lease"; } 2>/dev/null`
  const number = (v: string, then: string) => `case "$${v}" in ''|*[!0-9]*) ${then} ;; esac`
  return [
    { name: 'wsg_clean', body: [`printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '_'`] },
    {
      // $1: begin or end. Reads wsg_o (owner), wsg_w (what), wsg_t (token), wsg_d, wsg_now.
      name: 'wsg_rule',
      body: [
        "wsg_l=''",
        'wsg_s=0',
        'wsg_e=0',
        'wsg_lt=-',
        '[ -r "$wsg_d/lease" ] && { read -r wsg_l wsg_s wsg_e wsg_lt < "$wsg_d/lease" || :; }',
        number('wsg_s', "wsg_l=''"),
        number('wsg_e', "wsg_l=''"),
        // A lease from the future (a clock that stepped back) is no lease.
        'if [ -n "$wsg_l" ] && [ "$wsg_s" -gt "$wsg_now" ]; then wsg_l=\'\'; fi',
        'wsg_l=$(wsg_clean "$wsg_l")',
        'wsg_lt=$(wsg_clean "$wsg_lt")',
        'if [ -z "$wsg_l" ]; then wsg_s=0; wsg_e=0; fi',
        // end: the command that began this lease ended now.
        `if [ "$1" = end ]; then if [ "$wsg_l" = "$wsg_o" ] && [ "$wsg_e" = 0 ] && [ "$wsg_lt" = "$wsg_t" ]; then ${write('"$wsg_s" "$wsg_now"')}; fi; return 0; fi`,
        `wsg_idle=$(${o.idleProbe ?? IDLE_PROBE})`,
        number('wsg_idle', `${blind}; return 1`),
        // When the lease's last command ended; one never stamped: a guess from its start.
        'wsg_end=$wsg_e',
        `if [ "$wsg_e" = 0 ]; then wsg_end=$((wsg_s + ${SCREEN_END_GUESS_SECONDS})); fi`,
        'wsg_fresh=0',
        `if [ -n "$wsg_l" ]; then if [ "$wsg_e" = 0 ]; then if [ $((wsg_now - wsg_s)) -le ${SCREEN_RUN_MAX_SECONDS} ]; then wsg_fresh=1; fi; elif [ $((wsg_now - wsg_e)) -le ${SCREEN_QUIET_SECONDS} ]; then wsg_fresh=1; fi; fi`,
        `if [ "$wsg_fresh" = 1 ] && [ "$wsg_l" != "$wsg_o" ]; then ${busy}; return 1; fi`,
        'wsg_ok=0',
        // It drove the screen last, and the last input is no later than its own last command: nobody came back.
        'if [ "$wsg_l" = "$wsg_o" ] && [ $((wsg_now - wsg_idle)) -le $((wsg_end + 2)) ]; then wsg_ok=1'
          + `; elif [ "$wsg_idle" -ge ${away} ]; then wsg_ok=1`
          + `; elif [ "$wsg_o" != unknown ] && [ -r "$wsg_d/pass-$wsg_o" ]; then wsg_u=0; read -r wsg_u < "$wsg_d/pass-$wsg_o" || :; ${number('wsg_u', 'wsg_u=0')}; if [ "$wsg_u" -gt "$wsg_now" ]; then wsg_ok=1; fi; fi`,
        `if [ "$wsg_ok" = 1 ]; then ${write('"$wsg_now" 0')}; return 0; fi`,
        present,
        'return 1',
      ],
    },
    {
      name: 'walnut_screen_gate',
      body: [
        `${o.platform ?? PLATFORM} || return 0`,
        `wsg_d=${shq(o.dir ?? SCREEN_GATE_DIR)}`,
        'wsg_o=$(wsg_clean "$2")',
        'if [ -z "$wsg_o" ]; then wsg_o=unknown; fi',
        // begin <owner> <what> [<token>]; end <owner> [<token>].
        'if [ "$1" = end ]; then wsg_w=; wsg_t=$(wsg_clean "${3:-}"); else wsg_w=$(printf \'%s\' "${3:-}" | tr -c \'A-Za-z0-9 _.,:-\' \'_\'); wsg_t=$(wsg_clean "${4:-}"); fi',
        'if [ -z "$wsg_t" ]; then wsg_t=-; fi',
        `wsg_now=$(${o.clock ?? 'date +%s'})`,
        number('wsg_now', 'return 0'),
        // The lock: where the directory cannot be made or written, the rule still reads the machine, and records nothing.
        'wsg_k=0',
        `if mkdir -p -m 700 "$wsg_d" 2>/dev/null && [ -w "$wsg_d" ]; then while ! mkdir "$wsg_d/lock" 2>/dev/null; do wsg_k=$((wsg_k + 1)); if [ "$wsg_k" -gt ${LOCK_TRIES} ]; then break; fi; sleep 0.1; done; else wsg_k=-1; fi`,
        'wsg_rc=0',
        'wsg_rule "$1" || wsg_rc=$?',
        'if [ "$wsg_k" != -1 ]; then rmdir "$wsg_d/lock" 2>/dev/null || :; fi',
        'return "$wsg_rc"',
      ],
    },
  ]
}

/** The gate as shell function definitions, one statement a line. Call: `walnut_screen_gate begin <owner> <what> [<token>]`, `walnut_screen_gate end <owner> [<token>]`. */
export function screenGateFunction(o: ScreenGateOptions = {}): string {
  return functions(o).map((f) => [`${f.name}() {`, ...f.body.map((l) => '  ' + l), '}'].join('\n')).join('\n')
}

/** The same definitions on one line, so a line that follows them keeps its line numbers. */
export function screenGateFunctionLine(o: ScreenGateOptions = {}): string {
  return functions(o).map((f) => `${f.name}() { ${f.body.join('; ')}; }`).join('; ')
}

/**
 * The owner of the session a hook or a helper runs in, as shell: its task (the name of its task
 * directory, the same on every host), else its session.
 */
export const SCREEN_OWNER_SH = 'wsg_owner=${WALNUT_TASK_DIR:-}; wsg_owner=${wsg_owner%/}; wsg_owner=${wsg_owner##*/}; [ -n "$wsg_owner" ] || wsg_owner=${WALNUT_SESSION_ID:-}'

/**
 * A host_exec line behind the gate, on the host that runs it: refused (exit SCREEN_REFUSED_EXIT, the
 * refusal on stderr) before any of it runs; else run as it is, in a subshell, so that its end is
 * stamped whatever it does (`exit`, `exec`, a trap of its own). The line is a quoted word the
 * subshell evals, so nothing in it (a heredoc, a comment, a syntax error) meets the gate's own text.
 * `stampEnd: false` (a kept shell, whose state a subshell would lose; a strict run, whose failing
 * step is named by its own traps) runs the line in the gate's shell, on the gate's line: its end is guessed.
 */
export function gatedLine(line: string, owner: string, what: string, o: ScreenGateOptions & { stampEnd?: boolean; token?: string } = {}): string {
  const who = shq(screenOwner(owner))
  const token = shq(screenOwner(o.token ?? '-'))
  const begin = `${screenGateFunctionLine(o)}; walnut_screen_gate begin ${who} ${shq(what)} ${token} >&2 || { echo >&2; exit ${SCREEN_REFUSED_EXIT}; }`
  // The command comes first, so that what a host records of a line (its first characters) is the command, not the gate.
  if (o.stampEnd === false) return `: ${shq(line.slice(0, GATED_PREVIEW_CHARS).replace(/\s+/g, ' '))}; ${begin}; ${line}`
  return `wsg_line=${shq(line)}; ${begin}; ( eval "$wsg_line" ); wsg_exit=$?; walnut_screen_gate end ${who} ${token}; exit "$wsg_exit"`
}

/** How much of a line that runs in the gate's own shell is named in front of the gate. */
const GATED_PREVIEW_CHARS = 150

/** The owner of the session this process runs in (SCREEN_OWNER_SH, in TypeScript). */
export function screenOwnerOf(env: NodeJS.ProcessEnv = process.env): string {
  const dir = (env.WALNUT_TASK_DIR ?? '').replace(/\/$/, '')
  return screenOwner(dir.slice(dir.lastIndexOf('/') + 1) || env.WALNUT_SESSION_ID || '')
}

/**
 * After a person's yes to `walnut approve --screen-pass`: the pass the gate on this machine reads,
 * for this session's task, until SCREEN_PASS_SECONDS from now. Returns its path, or null where
 * this process has no task and no session to name (a pass for nobody would open the gate for
 * every such caller).
 */
export function writeScreenPass(env: NodeJS.ProcessEnv = process.env, nowMs = Date.now(), dir = SCREEN_GATE_DIR): string | null {
  const owner = screenOwnerOf(env)
  if (owner === 'unknown') return null
  const file = screenPassFile(owner, dir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, `${Math.floor(nowMs / 1000) + SCREEN_PASS_SECONDS}\n`)
  return file
}

/** The token of every `walnut screen-gate` call: a helper's begin and its end are one command. */
const CLI_TOKEN = 'cli'

export const SCREEN_GATE_USAGE = 'usage: walnut screen-gate begin "<what it does on the screen>" | walnut screen-gate end\n'
  + '  For a script that clicks, types or drives a window on this machine by itself: begin before it acts\n'
  + '  (exit 0: go on; exit 3: refused, the reason on stderr, do nothing), end when it is done.'

/**
 * `walnut screen-gate begin "<what>" | end`: the gate for a helper script that drives the screen
 * itself, where no command line shows it (a wrapper around cliclick, an iPhone Mirroring driver).
 * Exit 0: go on (begin) or stamped (end); 3: refused, the refusal on stderr; 2: usage.
 */
export async function runScreenGateCli(argv: readonly string[], io: { err: (line: string) => void; env?: NodeJS.ProcessEnv; gate?: ScreenGateOptions } = { err: (l) => process.stderr.write(l + '\n') }): Promise<number> {
  const [phase, ...rest] = argv
  const what = rest.join(' ').trim()
  if ((phase !== 'begin' && phase !== 'end') || (phase === 'begin' && !what) || (phase === 'end' && what)) {
    io.err(SCREEN_GATE_USAGE)
    return 2
  }
  const env = io.env ?? process.env
  const script = `${screenGateFunction({ away: screenAwaySeconds(env), ...io.gate })}\nif [ "$1" = end ]; then walnut_screen_gate end "$2" "$4"; else walnut_screen_gate begin "$2" "$3" "$4"; fi`
  const r = await new Promise<{ code: unknown; stdout: string }>((resolve) => {
    // The script names every program it runs but the coreutils every system has; no `walnut` is looked up.
    execFile('/bin/sh', ['-c', script, 'sh', phase, screenOwnerOf(env), what, CLI_TOKEN], { encoding: 'utf8', env, timeout: 10_000 }, (err, stdout) => resolve({ code: err ? (err as { code?: unknown }).code : 0, stdout }))
  })
  // A gate that could not run at all (no sh, a timeout) allows, as the hook does.
  if (r.code !== 1) return 0
  io.err(r.stdout.trim())
  return 3
}
