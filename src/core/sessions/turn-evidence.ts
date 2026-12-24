import type { SessionRecord } from '../types.js';

/**
 * When a record's facts show a model turn ran, else undefined: a turn's speed with a finished message
 * (from its start), the prompt cache facts of a main-loop request (Claude Code), an ACP turn's context.
 * Reads the record it is given and nothing else, so the session classes use it without the tracker port.
 */
export function turnEvidenceAt(r: Partial<SessionRecord>): string | undefined {
  const speed = r.lastTurnSpeed;
  if (speed && speed.messages > 0) return new Date(speed.startedAt ?? Date.now()).toISOString();
  if (r.promptCache?.requestAt) return r.promptCache.requestAt;
  if (r.contextTokens != null) return new Date().toISOString();
  return undefined;
}
