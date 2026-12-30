/**
 * The walnut CLI on a machine that does not hold the user's Walnut data answers no `tools call` into a
 * file: the answer of almost every op is the user's data (their tasks, sessions, notes, Threads,
 * inbox), and a file of it on a dev host is a copy of it there (2026-12-19: 1,487 such files in 69
 * task folders of a dev host, each made with `walnut tools call ... > file.json`). It looks at where
 * its stdout goes, so it sees every way a shell sends it to a file (`>`, `bash -c`, `exec >`, a
 * `{ ...; } > f` group, an eval), which the Bash hook (user-data-export-guard-hook.ts) reads from the
 * text; a pipe it cannot see, and the hook judges that. Only inside an agent session
 * (WALNUT_SESSION_ID set): a trigger check or a person at the shell is not held to it.
 *
 * Only a file where an agent keeps its work is refused: under the user's home, the task's folder or
 * the command's folder, and not in the temp folder. An engine's own capture of a command's output is
 * no export: Claude Code's Bash tool hands each command a regular file of its own as stdout
 * (`<tmp>/claude-<uid>/<project>/<session>/tasks/<id>.output`, 2026-12-19 review: fstat said "regular
 * file" for a bare `walnut tools call` there), which lies in the temp folder and is known by its
 * shape too, so an engine that moves it keeps working. The path is read from /proc (Linux); where it
 * cannot be read (macOS has no /proc), the CLI refuses nothing and the hook stays the brake.
 *
 * No imports beyond node: the host's Walnut server ships it (scripts/build-daemon.sh SOURCES).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const CLI_EXPORT_CODE = 'user_data_export'

/** The file an engine captures a tool command's output in: Claude Code's Bash and Monitor tools. */
export const ENGINE_CAPTURE_RE = /\/claude-[0-9]+\/[^\n]*\/tasks\/[A-Za-z0-9_-]+\.output$/

/** The folders an agent keeps its work in, and the temp folder, all resolved (a home may be a link). */
export interface WorkPlaces { keep: string[]; temp: string }

const real = (p: string) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
const under = (file: string, dir: string) => file === dir || file.startsWith(dir.endsWith('/') ? dir : dir + '/')

/** This process's work places: the home, the task folder, the current folder; and the temp folder. */
export function workPlaces(env: NodeJS.ProcessEnv = process.env): WorkPlaces {
  const keep = [os.homedir(), env.WALNUT_TASK_DIR, process.cwd()].filter((p): p is string => !!p).map(real)
  return { keep, temp: real(os.tmpdir()) }
}

/** What the Walnut service installed on a machine runs as (src/binary/service-mode.ts), under the user's home: Linux, macOS. */
export const SERVICE_MODE_PATHS = [
  '.local/share/open-walnut/daemon/service-mode.json',
  'Library/Application Support/Open Walnut/Daemon/service-mode.json',
]

/**
 * Whether this machine holds the user's Walnut data. The service installed here says so first: one
 * that follows a Walnut led on another machine has the data there, whatever lies in `~/.open-walnut`
 * here (an old copy, the empty files of a trial run), and a mode that does not say leader follows.
 * With no service, the user's own Walnut home answers: it has a sessions store or settings.
 * The hook asks the same in sh (DATA_HERE_SH, user-data-export-guard-hook.ts).
 */
export function holdsUserData(home: string = os.homedir()): boolean {
  const mode = SERVICE_MODE_PATHS.map((p) => path.join(home, p)).find((p) => fs.existsSync(p))
  if (mode) {
    try { return /"role"[ \t\r\n]*:[ \t\r\n]*"leader"/.test(fs.readFileSync(mode, 'utf8')) } catch { return false }
  }
  return ['sessions.sqlite', 'config.yaml'].some((f) => fs.existsSync(path.join(home, '.open-walnut', f)))
}

/**
 * The path of the regular file this process's stdout writes to, or null for a terminal, a pipe, a
 * device, or a machine where the path cannot be read.
 */
export function stdoutFile(procFd = '/proc/self/fd/1'): string | null {
  try {
    if (!fs.fstatSync(1).isFile()) return null
    return fs.readlinkSync(procFd)
  } catch {
    return null
  }
}

/** What to do instead of saving an answer, with the reason: both brakes say it the same way. */
export const EXPORT_INSTEAD = 'Read the answer where it lands (pipe it to jq or head) and never into a file: a copy left here outlives the task that made it. '
  + 'To count or compare many, run that on the machine Walnut runs on (host_exec with host "__local__"), leave its files there and bring back only numbers and findings. '
  + 'A test here makes its data up.'

/** Why this call must not run, or null: in a session, stdout a file in a work place that is not the engine's capture, on a machine without the data. */
export function cliExportRefusal(env: NodeJS.ProcessEnv, stdout: string | null, dataHere: boolean, placesOf: () => WorkPlaces): string | null {
  if (env.WALNUT_USER_DATA_EXPORT_GUARD === '0' || !env.WALNUT_SESSION_ID || stdout === null || dataHere) return null
  // A file removed while open reads back with this mark.
  const outFile = stdout.replace(/ \(deleted\)$/, '')
  if (ENGINE_CAPTURE_RE.test(outFile)) return null
  // Resolved only here: stdout was read from /proc, so this is Linux, where no place asks for consent.
  const places = placesOf()
  if (under(outFile, places.temp) || !places.keep.some((d) => under(outFile, d))) return null
  return `Walnut refused this call: its answer would go into a file on this machine (${outFile}), which does not hold the user's data, and an answer of Walnut is their data. `
    + 'Nothing was sent. ' + EXPORT_INSTEAD
}
