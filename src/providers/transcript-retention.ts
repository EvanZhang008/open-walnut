/**
 * How long the CLI on this host keeps a transcript nobody writes (`cleanupPeriodDays`), for what may
 * leave words to that transcript (daemon-stream-compaction.ts). The CLI takes the setting from the
 * user's file and from what a company manages, and the managed one wins, so the lowest value found is
 * the one counted on. A source that is there and cannot be read could say anything: null. A project's
 * own settings are not looked at: which projects a CLI will be started in is not known here.
 */
import path from 'node:path'

/** The CLI's own when no source sets it. */
const CLI_DEFAULT_DAYS = 30

const MANAGED_DIRS = ['/etc/claude-code', '/Library/Application Support/ClaudeCode']
/** A Mac's managed preferences: a binary file, not read here, so with one there nothing is known. */
const MANAGED_PREFERENCES = '/Library/Managed Preferences/com.anthropic.claudecode.plist'

export async function cliTranscriptDays(fsp: Pick<typeof import('node:fs/promises'), 'readFile' | 'readdir' | 'stat'>, configDir: string, managedDirs: readonly string[] = MANAGED_DIRS, preferences = MANAGED_PREFERENCES): Promise<number | null> {
  const absent = (err: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((err as NodeJS.ErrnoException).code ?? '')
  const files = [path.join(configDir, 'settings.json'), path.join(configDir, 'settings.local.json'), path.join(configDir, 'remote-settings.json')]
  try { await fsp.stat(preferences); return null } catch (err) { if (!absent(err)) return null }
  let user: number | undefined
  let lowest: number | undefined
  for (const dir of managedDirs) {
    files.push(path.join(dir, 'managed-settings.json'))
    const more = path.join(dir, 'managed-settings.d')
    try { files.push(...(await fsp.readdir(more)).filter((n) => n.endsWith('.json')).map((n) => path.join(more, n))) } catch (err) { if (!absent(err)) return null }
  }
  for (const [i, file] of files.entries()) {
    let days: unknown
    try { days = (JSON.parse(await fsp.readFile(file, 'utf-8')) as { cleanupPeriodDays?: unknown } | null)?.cleanupPeriodDays } catch (err) { if (absent(err)) continue; return null }
    if (days === undefined) continue
    if (typeof days !== 'number' || !(days >= 0)) return null
    if (i === 0) user = days
    lowest = Math.min(lowest ?? days, days)
  }
  // Only the user's own file raises it above the default; a source beside it can only lower it here.
  return Math.min(user ?? CLI_DEFAULT_DAYS, lowest ?? CLI_DEFAULT_DAYS)
}
