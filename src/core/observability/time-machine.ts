/**
 * Keeping a kept folder out of Time Machine: one small file that the kept logs (kept-logs.ts) and the
 * kept sent files (core/kept-sent-files.ts) both import, so neither depends on the other.
 */
import { promisify } from 'node:util'
import { execFile } from '../../lib/spawn-off-thread.js'
import { log } from '../../logging/index.js'

const execFileP = promisify(execFile)

/**
 * Keep a folder out of Time Machine (macOS; anywhere else a no-op answering false). The exclusion
 * is the sticky kind, an attribute on the folder itself, so it holds wherever a backup disk is
 * added later, and asking again is harmless.
 */
export async function excludeFromTimeMachine(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  run: (cmd: string, args: string[], opts: { timeout: number }) => Promise<unknown> = execFileP,
): Promise<boolean> {
  if (platform !== 'darwin') return false
  try {
    await run('tmutil', ['addexclusion', dir], { timeout: 15_000 })
    return true
  } catch (err) {
    log.web.warn('kept folder: could not exclude a kept folder from Time Machine', { dir, error: String(err) })
    return false
  }
}
