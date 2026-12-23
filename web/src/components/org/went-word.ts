/** The word of a thread that lives on elsewhere, in place of a closed one's: merged into another thread, or moved to another task. Pure. */
export const wentWord = (t: { closed?: unknown; mergedInto?: unknown; movedTo?: unknown }): 'Merged' | 'Moved' | null => (t.closed && t.mergedInto ? 'Merged' : t.closed && t.movedTo ? 'Moved' : null);
