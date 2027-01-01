/**
 * The one switch for windows that move to a newer build by themselves (web/src/utils/self-move.ts). It is a file
 * of its own in the server's home, written by hand and by nothing in Walnut, so no browser can turn it: not a
 * prefs sync from an old copy, not a crash recovery that clears a browser's prefs, not a window on an older build.
 * GET /api/config carries it beside the bundle served, and a window asks for both in one request before it moves.
 *
 *   echo off > ~/.open-walnut/self-move     (or on; the file removed: never set, the web app's default holds)
 *   curl -s <server>/api/config | jq .selfMove
 *
 * Read anew for each answer: turned off, the next window that asks is told so.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { isFollower } from '../core/server-role.js'

export type SelfMoveSwitch = 'on' | 'off' | 'unset'

/** Anything that is not the word `on`, and a file that cannot be read, is off. */
export async function selfMoveSwitch(): Promise<SelfMoveSwitch> {
  try {
    return (await fs.readFile(path.join(WALNUT_HOME, 'self-move'), 'utf8')).trim() === 'on' ? 'on' : 'off'
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return 'off'
    // A follower that answers for itself does not have the leader's file, and an `off` there must hold here too.
    return isFollower() ? 'off' : 'unset'
  }
}
