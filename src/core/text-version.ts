/**
 * The version a save of a text was made from (`expectedHash`, as the notes routes take it), judged by
 * the text's own write inside its lock: another text there is refused, never written over.
 *
 * Optional: a save that names no version is written as before. A save that finds its own text there
 * goes through too: an earlier try landed and only its answer was lost.
 */
import { computeContentHash } from '../utils/file-ops.js';

/** The text is not the one the save was made from. Carries it, so the writer can merge. */
export class TextMovedError extends Error {
  readonly status = 409;
  readonly code = 'conflict';
  constructor(readonly current: string) {
    super('The text was changed elsewhere since it was read; nothing was written.');
    this.name = 'TextMovedError';
  }
  /** The 409's fields beside its `error`, as the notes routes name them. */
  get answer(): { code: 'conflict'; currentHash: string; serverContent: string } {
    return { code: 'conflict', currentHash: computeContentHash(this.current), serverContent: this.current };
  }
}

/** The refusal of saving `next` over `current`, or null when it may be written. */
export function textMoved(current: string | null | undefined, next: string, expectedHash: unknown): TextMovedError | null {
  if (typeof expectedHash !== 'string' || !expectedHash) return null;
  const now = current ?? '';
  return now === next || computeContentHash(now) === expectedHash ? null : new TextMovedError(now);
}
