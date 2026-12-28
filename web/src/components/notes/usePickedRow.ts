import { useMemo, useState, type MouseEvent } from 'react';

/** The key of the row that makes what was typed. No note, tag or task has it. */
const NEW = '';

interface Rows<T> {
  /** Every row that answers the words, in order; `limit` of them are shown. */
  found: readonly T[];
  limit: number;
  /** What tells a row from the others in another reading of the list. */
  keyOf: (row: T) => string;
  /** One row more is shown last, to make what was typed. */
  withNew?: boolean;
  /** Is this row what `withNew` would have made? Someone made it meanwhile. */
  isNew?: (row: T) => boolean;
}

/**
 * The picked row of a list a note opens at the caret ([[, #, Link to another note, Link to a task).
 *
 * The first row is picked when the list opens and when the words typed (`query`) change. From then on the row
 * itself is held, by its key: the list is read again behind it (what is typed in a note is saved, and a save
 * has the notes list read again). Held by its number, the pick went back to the first row or on to another
 * note, and Enter linked that one (2026-12-28). It stays among the rows shown for as long as it answers.
 * The row that makes what was typed is held only once he went to it: picked because nothing else answered, it
 * gives way to the first row that does, or Enter would make a second note.
 */
export function usePickedRow<T>(query: string, { found, limit, keyOf, withNew = false, isNew }: Rows<T>) {
  const [held, setHeld] = useState<{ query: string; key: string | null }>({ query, key: null });
  let was = held.query === query ? held.key : null;
  if (was === NEW && !withNew && isNew) {
    const made = found.find(isNew);
    if (made) was = keyOf(made);
  }
  const rows = useMemo(() => {
    const shown = found.slice(0, limit);
    const row = was ? found.find((r) => keyOf(r) === was) : undefined;
    if (row && !shown.includes(row)) shown[limit - 1] = row;
    return shown;
  }, [found, limit, keyOf, was]);
  const keys = rows.map(keyOf);
  if (withNew) keys.push(NEW);
  const picked = was === null ? 0 : Math.max(0, keys.indexOf(was));
  const key = keys[picked] ?? null;
  const hold = key === NEW && was === null ? null : key;
  if (held.query !== query || held.key !== hold) setHeld({ query, key: hold });

  /** Pick the row at `i`; past either end, the last one there. */
  const pick = (i: number) => {
    const to = keys[Math.max(0, Math.min(i, keys.length - 1))];
    if (to !== undefined && to !== key) setHeld({ query, key: to });
  };
  return { rows, picked, pick };
}

/**
 * The mouse picks a row by moving over it. A list that opens or scrolls under a mouse at rest has the row
 * there told of a `mouseenter`, and Enter then took that one and not the first.
 */
export const pickOnMove = (pick: () => void) => ({
  onMouseMove: (e: MouseEvent) => { if (e.movementX || e.movementY) pick(); },
});
