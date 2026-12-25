/**
 * When a person last used this Walnut from another device: the phone app or a remote page. A deploy
 * reads it (scripts/lib/deploy-in-use.sh, dq_input_age), so production restarts as rarely while
 * someone holds the phone as while they sit at the Mac: each restart cuts the way the phone's calls
 * reach this server for seconds, and a tap made then comes back undone.
 *
 *   WALNUT_HOME/local/remote-use   "<epoch s>"
 *
 * Time tracking alone read too little: the phone posts its windows once a minute, so its first
 * minute was nobody's (2026-12-25: calls until 16:01:58Z, a restart at 16:02:44Z).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../constants.js'
import { REMOTE_HTTP_ORIGIN } from '../lib/caller-origin.js'
import { log } from '../logging/index.js'
import { isFollower } from './server-role.js'
import type { SendClient } from './sessions/sent-from.js'

/** The mark is written at most once in this long. */
export const REMOTE_USE_EVERY_MS = 5_000

export const remoteUseFile = (home = WALNUT_HOME) => path.join(home, 'local', 'remote-use')

/**
 * A call that says a person is at another device. The phone app calls only while someone has it open
 * (or a push woke it, for a moment), so each of its calls counts. A page on another computer also
 * polls and posts with nobody there, so only what a click or a key makes counts: a change it saves,
 * and the minutes of input it posts. Any other program is nobody, whatever it calls: a browser
 * extension on this very Mac reads as remote (its own Origin) and polls all day, and counting it
 * would hold every restart (found in review, 2026-12-25). `apiPath` is the path under /api.
 */
export function isRemoteUse(origin: string, client: SendClient | undefined, method: string, apiPath: string): boolean {
  if (origin !== REMOTE_HTTP_ORIGIN || !client) return false
  return client === 'iphone' || /^(PUT|PATCH|DELETE)$/i.test(method) || apiPath === '/time/heartbeats'
}

let writtenAt = 0
let writing: Promise<void> = Promise.resolve()

/** Never throws and never waits: a mark that cannot be written only costs the deploy its hold. */
export function noteRemoteUse(origin: string, client: SendClient | undefined, method: string, apiPath: string, home = WALNUT_HOME, now = Date.now()): void {
  if (!isRemoteUse(origin, client, method, apiPath) || isFollower()) return
  if (now >= writtenAt && now - writtenAt < REMOTE_USE_EVERY_MS) return
  writtenAt = now
  const file = remoteUseFile(home)
  writing = writing.then(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    await fsp.writeFile(`${file}.tmp`, `${Math.floor(now / 1000)}\n`, { mode: 0o600 })
    await fsp.rename(`${file}.tmp`, file)
  }).catch((err: unknown) => log.web.warn('remote use: the mark was not written; a deploy will not wait for the phone', {
    error: err instanceof Error ? err.message : String(err),
  }))
}

/** Tests only. */
export async function _settleRemoteUseForTesting(): Promise<void> { await writing; writtenAt = 0 }
