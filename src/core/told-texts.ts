/**
 * One copy of each text the session records say a session was told.
 *
 * A record keeps the whole text of the team guidance, the user's profile, the board guide and the
 * instruction lines its session was last told (hintState.told, taskRoutingNoted, taskRoutingNotedByLeader),
 * so a reworded one can be told as a change. Every session was told nearly the same: on a server with 9,200
 * sessions they were 28 MB of the kept records' 50 MB of text, 1.5 MB of it distinct (2026-12-26). Each row
 * is parsed on its own, so each had its own copy; here an equal text already seen is used in its place.
 */

/** The texts kept, in characters: several times what is in use at once. The oldest used goes first. */
export const TOLD_TEXTS_MAX_CHARS = 6_000_000;
/** A shorter text costs about as much to look up as to keep. */
const MIN_CHARS = 48;

let texts = new Map<string, string>();
/** The texts used before the last turn of the pool: one asked for again moves back to `texts`. */
let older = new Map<string, string>();
let chars = 0;

function oneOf(text: string): string {
  if (text.length < MIN_CHARS) return text;
  let kept = texts.get(text);
  if (kept !== undefined) return kept;
  kept = older.get(text) ?? text;
  if (chars + kept.length > TOLD_TEXTS_MAX_CHARS / 2) { older = texts; texts = new Map(); chars = 0; }
  texts.set(kept, kept);
  chars += kept.length;
  return kept;
}

/** In place: every string under `value` (objects and arrays) is the one copy of its text. */
function shareUnder(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object' || depth > 6) return;
  const o = value as Record<string, unknown>;
  for (const k in o) {
    const v = o[k];
    if (typeof v === 'string') { if (v.length >= MIN_CHARS) o[k] = oneOf(v); } else if (v && typeof v === 'object') shareUnder(v, depth + 1);
  }
}

/** A session row's payload, just parsed and not handed out yet: its told texts become the shared ones. */
export function shareToldTexts(payload: Record<string, unknown>): void {
  const hints = payload.hintState as { told?: unknown } | undefined;
  if (hints && typeof hints === 'object') shareUnder(hints.told);
  shareUnder(payload.taskRoutingNoted);
  shareUnder(payload.taskRoutingNotedByLeader);
}

/** Tests: what the pool holds, in characters. */
export function _toldTextCharsForTesting(): number {
  let n = 0;
  for (const m of [texts, older]) for (const t of m.keys()) n += t.length;
  return n;
}
