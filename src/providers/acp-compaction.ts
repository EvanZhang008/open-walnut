/**
 * How Walnut sees that an ACP engine compacted its own conversation. Pure.
 *
 * Codex names it (a `contextCompaction` item, codex-app-server/events.ts). Gemini, OpenCode, Goose, Pi and
 * a custom engine say nothing on the wire but their context use, which only a compaction (or a rewind)
 * makes fall by half between two model calls of one conversation.
 */

/** Below this a conversation is too short for an engine to compact: a fall there is noise. */
export const FALL_MIN_TOKENS = 20_000
/** What is left after a compaction, at most, of the context before it. */
export const FALL_LEFT_MAX = 0.6

export function contextFell(prev: { used: number; size: number } | null, next: { used: number; size: number }): boolean {
  return !!prev && prev.used >= FALL_MIN_TOKENS && next.used > 0 && next.used <= prev.used * FALL_LEFT_MAX
}

/** A tool update that is the engine's own compaction. */
export function isCompactionUpdate(update: Record<string, unknown>): boolean {
  const meta = update._meta as { contextCompaction?: unknown } | undefined
  return !!meta && typeof meta === 'object' && meta.contextCompaction !== undefined && update.status === 'completed'
}
