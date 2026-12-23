/**
 * The words a gone working folder is reported in (folder-gone.ts), in a module of its own
 * so the server, the notification copy and the web build can read them without loading
 * the session machinery.
 *
 * Sources: the server's pre-flight (providers/cwd-check.ts: "Working directory no longer
 * exists[ on <host>]: <cwd>") and a daemon's own start check (both twins: "start: cwd does
 * not exist on this host (<host>): <cwd>"). "Working directory not set" is not a gone folder.
 */
export const FOLDER_GONE_RE = /working directory (no longer exists|not available)|cwd does not exist on this host/i

/**
 * Why a message waits while Walnut brings its session's folder back by itself (a released workspace
 * made again, a swept task directory): a wait, never a failure (2026-12-23: ten messages to reopened
 * tasks were recorded as failed for the 13 to 117 s their workspace took). Its words match
 * FOLDER_GONE_RE, so every reader of a gone-folder park, an older version included, still knows it.
 */
export const FOLDER_COMING_REASON = 'Waiting while Walnut makes its session\'s folder again; it goes by itself then (working directory not available yet)'

/** A gone folder in the pre-flight's own words (providers/cwd-check.ts), for a park that says it later. */
export function folderGoneWords(cwd: string, host?: string | null): string {
  return `Working directory no longer exists${host ? ` on ${host}` : ''}: ${cwd}`
}

/** Whether an error or park reason says the session's folder is gone. */
export function isFolderGoneReason(text: unknown): boolean {
  return typeof text === 'string' && FOLDER_GONE_RE.test(text)
}
