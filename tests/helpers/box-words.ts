import type { Status5 } from '../../src/core/org/thread-status5.js'

/** What each box of a card says, with `unanswered` for a message of his nobody answered yet, which has no word of its own (Status5.unanswered). */
export const boxWords = (s: Pick<Status5, 'boxes' | 'unanswered'>): Record<string, string> =>
  ({ ...s.boxes, ...Object.fromEntries((s.unanswered ?? []).filter((id) => s.boxes[id] === undefined).map((id) => [id, 'unanswered'])) })
