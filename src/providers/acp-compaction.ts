/**
 * How Walnut sees that an ACP engine compacted its own conversation. Pure.
 *
 * Codex names it (a `contextCompaction` item, codex-app-server/events.ts). Pi's adapter says it in a line
 * of its own (PI_COMPACTED) and sends no context use. Gemini, OpenCode, Goose and a custom engine are
 * seen by the context use they report, which only a compaction (or a rewind) makes fall by half between
 * two model calls of one conversation; one that reports none gives nothing to see.
 */

/** Below this, or half of a smaller window, a conversation is too short for an engine to compact: a fall there is noise. */
export const FALL_MIN_TOKENS = 20_000
/** What is left after a compaction, at most, of the context before it. */
export const FALL_LEFT_MAX = 0.6

export function contextFell(prev: { used: number; size: number } | null, next: { used: number; size: number }): boolean {
  if (!prev || next.used <= 0) return false
  // Another window is another model, which counts the same conversation its own way.
  if (prev.size > 0 && next.size > 0 && prev.size !== next.size) return false
  const least = next.size > 0 ? Math.min(FALL_MIN_TOKENS, next.size / 2) : FALL_MIN_TOKENS
  return prev.used >= least && next.used <= prev.used * FALL_LEFT_MAX
}

/** A tool update that is the engine's own compaction. */
export function isCompactionUpdate(update: Record<string, unknown>): boolean {
  const meta = update._meta as { contextCompaction?: unknown } | undefined
  return !!meta && typeof meta === 'object' && meta.contextCompaction !== undefined && update.status === 'completed'
}

/** The lines pi-acp sends when Pi compacted, by itself and by /compact (tests/providers/acp-compaction.test.ts reads them in the installed adapter). */
export const PI_COMPACTED = ['Automatic compaction finished; context was summarized', 'Compaction completed.'] as const

const PI_LINE_RE = /^\s*(?:Automatic compaction finished; context was summarized to continue the session\.\s*$|Compaction completed\.(?: \(custom instructions applied\))?(?:\n|\s*$))/

/** A message of the engine's adapter that says it compacted. */
export function saysCompacted(engine: string | undefined, text: string): boolean {
  // The adapter sends its line as one piece; a reply of the model that opens with the words comes in smaller ones.
  return engine === 'pi' && PI_LINE_RE.test(text)
}
