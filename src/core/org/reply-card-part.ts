/**
 * The note for what a card line got wrong and was read without (lib/card-tag.ts CardRead `left`). A part he needs (lib/card-line-words.ts
 * LINE_PARTS) is asked for alone by the one call that adds it, never the words again; else nothing is to be written. Pure.
 */
import { LINE_PARTS } from '../../lib/card-line-words.js';
import { clause } from '../../utils/format.js';
import type { PartFault } from '../../lib/card-tag-types.js';
import type { LineRefusal } from './reply-card-told.js';

/** The one note for the parts a line of `thread` got wrong. */
export function partRefusal(thread: string, parts: readonly PartFault[]): LineRefusal {
  const why = [...new Set(parts.map((p) => p.error.replace(`${thread}: `, '')))].join('; ');
  const needs = [...new Set(parts.flatMap((p) => { const n = LINE_PARTS[p.part]; return n ? [`${n.misses}: ${n.call(thread)}.`] : []; }))];
  return { kind: 'part', thread, key: `part:${thread}:${why}`, reason: `${thread}: your line was read without this part: ${clause(why)}. ${needs.length ? needs.join(' ') : 'Write nothing again for it.'}`, standing: true, notice: true, ...(needs.length ? { acts: true as const } : {}) };
}

/** One note per thread for the parts its lines got wrong. */
export function partRefusals(parts: readonly PartFault[]): LineRefusal[] {
  return [...new Set(parts.map((p) => p.thread ?? ''))].map((id) => partRefusal(id, parts.filter((p) => (p.thread ?? '') === id)));
}
