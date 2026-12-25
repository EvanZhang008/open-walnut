/**
 * One marker line of a status answer ("FOR_USER_THREAD: ...", "**FOR_USER_THREAD_TITLE**： ..."): the
 * marker, markdown around it allowed, an ASCII or full-width colon, and the rest of the line as the
 * last group. `name` may hold groups of its own (FOR_USER_THREAD(_NEW)?), which come first. Pure.
 */
export function markerRe(name: string, flags: string): RegExp {
  return new RegExp(`^[^\\S\\n]*[*_\`]*${name}[*_\`]*[^\\S\\n]*[:\\uff1a][*_\`]*[^\\S\\n]*(.*)$`, flags);
}

/**
 * The word a FOR_USER_ASK_SAME line opens with when it names no place: "different" from every one it was
 * told of, or "none" of them. Read before any id is looked for: "different from th-..." points nowhere
 * (2026-12-25, a review: such a line hid the question behind the very card it said was another). Null: it may name one. Pure.
 */
export function wordOnAll(line: string): 'different' | 'none' | null {
  return (/^[^\p{L}\p{N}]*(different|none)\b/iu.exec(line)?.[1]?.toLowerCase() as 'different' | 'none' | undefined) ?? null;
}
