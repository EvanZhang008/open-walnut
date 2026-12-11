/**
 * What a session record's Walnut mount verdict (SessionRecord.mcpMountStatus.walnut, written from the
 * CLI's init) says about its process: one list, read by the session classes (claude-code-session.ts)
 * and by a session's "What it reads" (session-context-layers.ts). Pure: it reads no data, so a session
 * class imports it directly (tests/core/sessions/session-port-ratchet.test.ts).
 */
/** A Walnut mount verdict (SessionRecord.mcpMountStatus.walnut) that started it, or is still starting it. */
export const WALNUT_MOUNT_STARTED: ReadonlySet<string> = new Set(['connected', 'pending'])

/** A Walnut mount verdict (the init's, reconcileMcpMountStatus) that leaves the process without the tools. */
export const WALNUT_MOUNT_NOT_HAD: ReadonlySet<string> = new Set(['blocked', 'failed', 'needs-auth'])

/**
 * The session's process has Walnut's tools, as the send path reads it (claude-code-session.ts
 * ensureLiveWalnutMount): requested, by its profile or a verdict that started it, and not refused.
 * The mount is added at each spawn, never stored in the profile, so the verdict is what says so.
 */
export function walnutMountHad(record: { mcpMountStatus?: Record<string, string>; profile?: { mcpServers?: Record<string, unknown> } | null }): boolean {
  const verdict = record.mcpMountStatus?.walnut
  const requested = !!record.profile?.mcpServers?.walnut || (verdict !== undefined && WALNUT_MOUNT_STARTED.has(verdict))
  return requested && !WALNUT_MOUNT_NOT_HAD.has(verdict ?? '')
}
