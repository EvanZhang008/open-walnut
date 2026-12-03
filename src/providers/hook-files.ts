/**
 * A spawn template's hook scripts ride argv strings of their own (hook-files-v1; the daemon
 * side is cli-argv-files-core.ts).
 *
 * Why (2026-11-11): every guard is a hook script in the session's `--settings` JSON, and it had
 * grown to 100 KB, 28 bytes under the room of one host spawn template string (host-start-core.ts
 * MAX_TEMPLATE_STRING, 120 KB), so the next hook change from any team would fail. A session start
 * sends the inline settings as before (the daemon writes each long hook to a file of its own when
 * it writes the settings file); the template pushes (spawn-template.ts) send each long hook
 * command as a token (`@walnut-hook-file:<sha256-32>`) with its text beside the settings as
 * `--walnut-hook-file <text>`, one template string per script, to a daemon that advertises
 * hook-files-v1. The daemon puts the texts back before a start records its args (inlineArgs),
 * so its registry never holds this form.
 *
 * An older daemon takes the settings as one string, hooks inline. There each long hook rides
 * gzipped and in base64, unpacked by the shell that runs it (packHookArgs): the scripts as they
 * are no longer fit that string (2026-12-03: 124 KB of 120), and a guard must not be left out of
 * a session because its daemon is old. A session start to such a daemon packs them the same way
 * (startParamsFor): it hands the CLI the settings as one argv string, and Linux refuses one over
 * 128 KB, so the session would not start at all.
 */
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'

export const HOOK_FILES_CAPABILITY = 'hook-files-v1'
/** Mirrored inside createCliArgvFiles (it can reference nothing at module scope); a test pins both. */
export const HOOK_FILE_FLAG = '--walnut-hook-file'
export const HOOK_FILE_TOKEN = '@walnut-hook-file:'
/** A command this long or longer rides a file; a short one (a `walnut tools call ...`) stays inline. */
export const HOOK_FILE_MIN_CHARS = 512

type Group = { hooks?: Array<{ command?: unknown }> }

/**
 * argv (an entry that is not a string, a spawn template slot, is kept as it is) with the
 * long hook commands of its `--settings <json>` moved out: the settings name each by its
 * hash, and each text follows the settings value as `--walnut-hook-file <text>`, once per
 * distinct text. Anything else (no settings, a path, nothing long) comes back unchanged.
 */
export function compactHookArgs<T>(argv: ReadonlyArray<string | T>): Array<string | T> {
  const at = argv.findIndex((a, i) => a === '--settings' && typeof argv[i + 1] === 'string')
  if (at < 0) return argv.slice()
  const raw = argv[at + 1] as string
  let settings: { hooks?: Record<string, unknown> }
  try { settings = JSON.parse(raw) } catch { return argv.slice() }
  const hooks = settings && typeof settings === 'object' ? settings.hooks : undefined
  if (!hooks || typeof hooks !== 'object') return argv.slice()
  const texts = new Map<string, string>()
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue
    for (const group of groups as Group[]) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        const command = hook?.command
        if (typeof command !== 'string' || command.length < HOOK_FILE_MIN_CHARS) continue
        const hash = createHash('sha256').update(command, 'utf8').digest('hex').slice(0, 32)
        texts.set(hash, command)
        hook.command = HOOK_FILE_TOKEN + hash
      }
    }
  }
  if (texts.size === 0) return argv.slice()
  const pairs = [...texts.values()].flatMap((text) => [HOOK_FILE_FLAG, text])
  return [...argv.slice(0, at), '--settings', JSON.stringify(settings), ...pairs, ...argv.slice(at + 2)]
}

/** A command this long or longer is packed for a daemon that takes hooks inline: under it, packing saves little. */
export const HOOK_PACK_MIN_CHARS = 2048

/**
 * A hook command gzipped and in base64, as a command that unpacks and runs it in the same shell:
 * the script reads the hook's stdin and exits as it would alone. macOS before 13 decodes with -D,
 * every other base64 with -d. A shell that cannot unpack it (no gzip, no base64) runs nothing and
 * exits 0, as a hook that fails does.
 */
export function packedHookCommand(command: string): string {
  const b = gzipSync(Buffer.from(command, 'utf8'), { level: 9 }).toString('base64')
  return `walnut_hook='${b}'\neval "$( (printf '%s' "$walnut_hook" | base64 -d 2>/dev/null || printf '%s' "$walnut_hook" | base64 -D 2>/dev/null) | gzip -dc 2>/dev/null)"`
}

/** argv with the long hook commands of its `--settings <json>` packed in place (packedHookCommand). */
export function packHookArgs<T>(argv: ReadonlyArray<string | T>): Array<string | T> {
  const at = argv.findIndex((a, i) => a === '--settings' && typeof argv[i + 1] === 'string')
  if (at < 0) return argv.slice()
  let settings: { hooks?: Record<string, unknown> }
  try { settings = JSON.parse(argv[at + 1] as string) } catch { return argv.slice() }
  const hooks = settings && typeof settings === 'object' ? settings.hooks : undefined
  if (!hooks || typeof hooks !== 'object') return argv.slice()
  let packed = 0
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue
    for (const group of groups as Group[]) {
      for (const hook of Array.isArray(group?.hooks) ? group.hooks : []) {
        if (typeof hook?.command !== 'string' || hook.command.length < HOOK_PACK_MIN_CHARS) continue
        hook.command = packedHookCommand(hook.command)
        packed++
      }
    }
  }
  if (packed === 0) return argv.slice()
  return [...argv.slice(0, at), '--settings', JSON.stringify(settings), ...argv.slice(at + 2)]
}

/**
 * A session start's params for the daemon they go to. One that files a start's settings and hooks
 * (hook-files-v1) gets them as they are. Any other passes the settings to the CLI as one argv
 * string, and Linux refuses a string over 128 KB (E2BIG: the session never starts), so its long
 * hooks go packed. A daemon whose capabilities are not known yet counts as one that does not.
 */
export function startParamsFor<P extends Record<string, unknown>>(daemon: { hasCapability(cap: string): boolean }, params: P): P {
  if (!Array.isArray(params.args) || daemon.hasCapability(HOOK_FILES_CAPABILITY)) return params
  return { ...params, args: packHookArgs(params.args as unknown[]) }
}

/** compactHookArgs when the daemon reads hook files, else the hooks inline and packed. */
export function hookArgsFor<T>(daemon: { hasCapability(cap: string): boolean } | null | undefined, argv: ReadonlyArray<string | T>): Array<string | T> {
  return daemon?.hasCapability(HOOK_FILES_CAPABILITY) ? compactHookArgs(argv) : packHookArgs(argv)
}
