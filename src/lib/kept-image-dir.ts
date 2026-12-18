/**
 * Where Walnut keeps the pictures a person sent: the KEPT image dir.
 *
 * The pictures a person attaches to a message are saved in IMAGES_DIR (constants.ts), the path every
 * message names them by: `/tmp/open-walnut/images/<ms>-<hash>.<ext>`. That path is a spelling and
 * stays one: a running process manager only reads a picture whose path starts with the dir it was
 * started with, and a picture is found in a message by a pattern that takes no spaces or non-ASCII
 * letters, which a home dir may have. The BYTES live here, in `${XDG_STATE_HOME:-$HOME/.local/state}/
 * open-walnut/images`, and `IMAGES_DIR` is a link to this dir that every server start makes again
 * (core/kept-pictures.ts). 2026-12-17: a reboot emptied /tmp and every picture sent before it was
 * gone, though the messages that carry them are kept (2026-11-23, the user: messages, and what they
 * carry, are never lost).
 *
 * The caches under the same dir (`remote/`, `mobile/`, `drawings/`) can be fetched or drawn again;
 * only the files directly in the dir are the person's, and nothing ever ages those.
 *
 * An isolated server (tests, ephemeral and demo servers: WALNUT_DAEMON_DIR names a dir of its own),
 * a server whose log dir is already in the home dir, and a process with no absolute $HOME keep their
 * pictures in `<log dir>/images`, as before. WALNUT_KEPT_IMAGES_DIR names the dir outright (a test
 * or an ephemeral server that must act like a reboot).
 */
import path from 'node:path'
import type { LogDirLocalChoice } from './daemon-dir.js'

type Env = Record<string, string | undefined>

/** `$XDG_STATE_HOME/open-walnut/images`, `$HOME/.local/state/open-walnut/images`, or null. */
export function accountKeptImagesDir(env: Env): string | null {
  const xdg = env.XDG_STATE_HOME
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'open-walnut', 'images')
  const home = env.HOME
  return home && path.isAbsolute(home) ? path.join(home, '.local', 'state', 'open-walnut', 'images') : null
}

/** The dir this process's pictures are really in, given its LOG dir choice (the same as `<log dir>/images` when nothing is kept apart). */
export function chooseKeptImagesDir(env: Env, logDir: LogDirLocalChoice): string {
  const named = env.WALNUT_KEPT_IMAGES_DIR
  if (named && path.isAbsolute(named)) return named
  const scratch = path.join(logDir.dir, 'images')
  if (logDir.explicit || logDir.fallback) return scratch
  return accountKeptImagesDir(env) ?? scratch
}
