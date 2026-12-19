/**
 * The one chooser behind every "kept" dir (what must outlive a reboot, kept in the account's XDG
 * state dir instead of the log dir that /tmp empties): lib/kept-log-dir.ts for the logs and
 * lib/kept-sent-dirs.ts for what a person sent.
 */
import path from 'node:path'

type Env = Record<string, string | undefined>

/** `$XDG_STATE_HOME/open-walnut/<name>`, `$HOME/.local/state/open-walnut/<name>`, or null (no absolute home). */
export function accountKeptDir(env: Env, name: string): string | null {
  const xdg = env.XDG_STATE_HOME
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'open-walnut', name)
  const home = env.HOME
  return home && path.isAbsolute(home) ? path.join(home, '.local', 'state', 'open-walnut', name) : null
}

export interface KeptDirChoice {
  /** The folder's name in the account's state dir. */
  name: string
  /** Where it stays when it is not kept apart: the log dir, or a folder in it. */
  scratch: string
  /** An isolated server (or one whose log dir is already in the home dir) keeps it in `scratch`. */
  stayInScratch: boolean
  /** An env var that names the dir outright when absolute (a test or an ephemeral server that must act like a reboot). */
  override?: string
}

/** The dir this process keeps `name` in. */
export function chooseKeptDir(env: Env, choice: KeptDirChoice): string {
  const named = choice.override ? env[choice.override] : undefined
  if (named && path.isAbsolute(named)) return named
  if (choice.stayInScratch) return choice.scratch
  return accountKeptDir(env, choice.name) ?? choice.scratch
}
