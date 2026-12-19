/**
 * Where Walnut keeps what a person sent: the KEPT sent-file dirs.
 *
 * The pictures a person attaches to a message and the oversized pastes they send are saved in
 * IMAGES_DIR and PASTES_DIR (constants.ts), the paths every message names them by:
 * `/tmp/open-walnut/images/<ms>-<hash>.<ext>`, `/tmp/open-walnut/pastes/<ms>-<hash>.txt`. A path is
 * a spelling and stays one: a running process manager only reads a picture whose path starts with
 * the dir it was started with, and a picture is found in a message by a pattern that takes no
 * spaces or non-ASCII letters, which a home dir may have. The BYTES live here, in
 * `${XDG_STATE_HOME:-$HOME/.local/state}/open-walnut/<kind>`, and the dir a message names is a link
 * to it that every server start makes again (core/kept-sent-files.ts). 2026-12-17: a reboot emptied
 * /tmp and every picture sent before it was gone, though the messages that carry them are kept
 * (2026-11-23, the user: messages, and what they carry, are never lost). A paste is the same class.
 *
 * The caches under the picture dir (`remote/`, `mobile/`, `drawings/`) can be fetched or drawn again;
 * only the files directly in a dir are the person's. Nothing ages the kept dirs.
 *
 * An isolated server (tests, ephemeral and demo servers: WALNUT_DAEMON_DIR names a dir of its own),
 * a server whose log dir is already in the home dir, and a process with no absolute $HOME keep them
 * in `<log dir>/<kind>`, as before. WALNUT_KEPT_IMAGES_DIR and WALNUT_KEPT_PASTES_DIR name a dir
 * outright (a test or an ephemeral server that must act like a reboot).
 */
import path from 'node:path'
import type { LogDirLocalChoice } from './daemon-dir.js'
import { accountKeptDir, chooseKeptDir } from './kept-state-dir.js'

type Env = Record<string, string | undefined>

/** The things a person sends that a message names by a path: each is a folder of the log dir and of the state dir. */
export const SENT_KINDS = ['images', 'pastes'] as const
export type SentKind = (typeof SENT_KINDS)[number]

const OVERRIDE: Record<SentKind, string> = { images: 'WALNUT_KEPT_IMAGES_DIR', pastes: 'WALNUT_KEPT_PASTES_DIR' }

/** `$XDG_STATE_HOME/open-walnut/<kind>`, `$HOME/.local/state/open-walnut/<kind>`, or null. */
export const accountKeptSentDir = (env: Env, kind: SentKind): string | null => accountKeptDir(env, kind)

/** The dir this process's `kind` files are really in, given its LOG dir choice (the same as `<log dir>/<kind>` when nothing is kept apart). */
export function chooseKeptSentDir(env: Env, logDir: LogDirLocalChoice, kind: SentKind): string {
  return chooseKeptDir(env, {
    name: kind,
    scratch: path.join(logDir.dir, kind),
    stayInScratch: logDir.explicit || logDir.fallback,
    override: OVERRIDE[kind],
  })
}
