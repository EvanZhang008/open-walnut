/**
 * Which docs the vector backfill passes over because they still change (wiring.ts hands
 * docStillChanging to every batch).
 *
 * The walk goes from the newest change down, so it always began at the busiest docs, whose new
 * passages the next turn changed again. On 2026-12-23 the maintainer's Mac wrote 1,064 session docs of
 * 25,270 passages and embedded 2,821, and no pass had reached its end since the day before, so the
 * passage worker (1.2 to 2 GB) never left. A doc is embedded once it has rested instead; keyword
 * search finds it at once either way.
 *
 * SETTLE_MS. The 290 sessions with a turn that day had 2,310 rounds after 10 quiet minutes, 1,114
 * after 30, 730 after 60 and 483 after 180: each round costs its new text plus the digest and the last
 * chunk again. It must stay above the 30 minutes between two writes of a session's doc
 * (SESSION_REEMBED_MIN_INTERVAL_MS), or a session at work reads as rested before its next write. In
 * the made-up day (tests/lib/passage-day-sim.ts) 60 minutes takes about 0.7 of what no wait takes when
 * the model is always there, and 180 only 5 to 10 % less again, for vectors that come two hours later.
 */
export const SETTLE_MS = 60 * 60_000;

const HOUR_MS = 60 * 60_000;

/**
 * True: pass the doc over now. A doc that never rests is let through in one hour of each day, its own
 * by its id (rested-walk.ts goes past it again within that hour), so it is not left out for ever and a day's busy docs do not all come at once. A time in
 * the future (a clock that ran ahead) never rests either, so it does not wait.
 */
export function docStillChanging(doc: { id: number; updatedAt: number }, now: number): boolean {
  const age = now - doc.updatedAt;
  if (age < 0 || age >= SETTLE_MS) return false;
  return Math.floor(now / HOUR_MS) % 24 !== doc.id % 24;
}
