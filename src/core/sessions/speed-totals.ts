/**
 * A session's average speed per model: running sums of the counted turns' output tokens and
 * generation time (SessionRecord.speedTotals). One turn swings widely (a short tool-call message
 * is mostly fixed latency), so the readout shows the token-weighted average over the session.
 *
 * Pure and import-free (types only): the server folds each final turn in under the session
 * lock (session-tracker), and the browser (`@open-walnut/speed-totals`) folds a final it already
 * holds live into a record read before that final landed, by the same rule, so both count a
 * turn once. The rule is a forward-only watermark: the latest `endedAt` the totals counted (the
 * newest entry's `lastAt`, which the cap never drops), never the record's `lastTurnSpeed`, which
 * any write may set back (an ACP journal replay re-finishes older turns, keyed by the model the
 * session runs now).
 */
import type { SessionSpeedTotal, SessionTurnSpeed } from '../types.js';

export type SpeedTotals = Record<string, SessionSpeedTotal>;

/** A rate over a shorter window than this is noise (computeReadout leaves its slot empty). */
export const MIN_RATE_WINDOW_MS = 500;
/**
 * Faster than any streamed decode (the fastest the model proxy saw on a day of real traffic was
 * under 400 tok/s at p95). A call that came faster arrived whole (sessions/turn-speed.ts), and a
 * rate over it is never shown: it describes a measuring window, not the model.
 */
export const MAX_STREAMED_TPS = 1_000;

/** Tokens per second when `ms` is a window worth dividing and the result is a possible decode rate; else null. */
export function plausibleRate(tokens: number, ms: number): number | null {
  if (!(tokens > 0) || !(ms >= MIN_RATE_WINDOW_MS)) return null;
  const tps = tokens / (ms / 1000);
  return tps <= MAX_STREAMED_TPS ? tps : null;
}

/** Models kept per session; past it the one used longest ago is dropped. */
export const MAX_SPEED_TOTAL_MODELS = 8;

type TurnFacts = Pick<SessionTurnSpeed, 'final' | 'model' | 'outputTokens' | 'generationMs' | 'endedAt'>
  & Partial<Pick<SessionTurnSpeed, 'partial' | 'durationMs' | 'startedAt'>>;

/**
 * The counting rule the sums follow. Rule 2 (2026-12-01) counts only turns measured whole; sums
 * made by rule 1 carry its bad turns (one long session read 86 tok/s against the proxy's 123), so
 * a model's sums from an older rule start over at its next counted turn. Rule 3 (2026-12-02)
 * times a call whose answer arrived whole from its request (turn-speed.ts arrivedWhole): rule 2
 * read GPT-6.2 Sol through a Converse proxy at over 1,000 tok/s. Rule 4 (2026-12-02) tells a
 * whole answer at 500 tok/s and times a call with no tool before it from the previous answer's end. The watermark (`lastAt`)
 * carries over, so no turn counts twice.
 */
export const SPEED_TOTALS_RULE = 4;

/** Clock slack between the CLI's turn time and Walnut's message windows. */
const WALL_SLACK_MS = 1_000;

/**
 * A turn the average counts: final, on a named model, counted tokens over half a second or
 * more, and measured whole. A partial turn (Walnut attached mid-turn, or missed a message's
 * start or end) has tokens or windows it never saw, and a turn whose summed message windows
 * outlast the turn itself held a window open across idle time. Checked against the model
 * proxy's own timings on 2026-12-01 (316 turns): such turns read 10 or 10,000 tok/s, while a
 * whole one matched the proxy's first-byte-to-end rate within 1%.
 */
export function countsTowardAverage(speed: TurnFacts): boolean {
  if (!speed.final || !speed.model || !(speed.outputTokens > 0) || !(speed.generationMs >= MIN_RATE_WINDOW_MS)) return false;
  if (speed.partial) return false;
  const wall = typeof speed.durationMs === 'number' && speed.durationMs > 0 ? speed.durationMs
    : typeof speed.startedAt === 'number' && typeof speed.endedAt === 'number' ? speed.endedAt - speed.startedAt
      : undefined;
  return wall === undefined || speed.generationMs <= wall + WALL_SLACK_MS;
}

/** The latest turn end the totals counted (0: none). */
export function countedThrough(totals: SpeedTotals | null | undefined): number {
  let through = 0;
  for (const t of Object.values(totals ?? {})) if (typeof t?.lastAt === 'number' && t.lastAt > through) through = t.lastAt;
  return through;
}

/**
 * Did `next` end after every turn the totals counted? A final is frozen, so the same turn written
 * again (Claude Code re-writes it when a backgrounded agent ends) has the same `endedAt`, and a
 * replay of older turns has earlier ones: neither counts twice. A final without `endedAt` cannot
 * be placed and never counts.
 */
export function laterTurn(next: TurnFacts, totals: SpeedTotals | null | undefined): boolean {
  return typeof next.endedAt === 'number' && next.endedAt > countedThrough(totals);
}

/** The totals with `next` added when it is a countable turn after every counted one; otherwise `totals` as given. */
export function foldTurnSpeed(totals: SpeedTotals | undefined, next: TurnFacts): SpeedTotals | undefined {
  if (!countsTowardAverage(next) || !laterTurn(next, totals)) return totals;
  const key = next.model!;
  const prior = totals?.[key];
  const was = prior?.rule === SPEED_TOTALS_RULE ? prior : undefined;
  const out: SpeedTotals = {
    ...(totals ?? {}),
    [key]: {
      outputTokens: (was?.outputTokens ?? 0) + next.outputTokens,
      generationMs: (was?.generationMs ?? 0) + next.generationMs,
      turns: (was?.turns ?? 0) + 1,
      lastAt: next.endedAt!,
      rule: SPEED_TOTALS_RULE,
    },
  };
  const keys = Object.keys(out);
  if (keys.length > MAX_SPEED_TOTAL_MODELS) {
    const oldest = keys.filter((k) => k !== key)
      .sort((a, b) => (out[a]!.lastAt ?? 0) - (out[b]!.lastAt ?? 0))
      .slice(0, keys.length - MAX_SPEED_TOTAL_MODELS);
    for (const k of oldest) delete out[k];
  }
  return out;
}

/** The sums over the models `match` picks, as tokens per second; null when nothing counted. */
export function averageOf(
  totals: SpeedTotals | null | undefined,
  match: (model: string) => boolean,
): { tps: number; turns: number; outputTokens: number; generationMs: number } | null {
  if (!totals) return null;
  let outputTokens = 0;
  let generationMs = 0;
  let turns = 0;
  for (const [model, t] of Object.entries(totals)) {
    if (!t || !match(model)) continue;
    if (!(t.outputTokens > 0) || !(t.generationMs > 0)) continue;
    outputTokens += t.outputTokens;
    generationMs += t.generationMs;
    turns += t.turns > 0 ? t.turns : 0;
  }
  const tps = plausibleRate(outputTokens, generationMs);
  return tps === null ? null : { tps, turns, outputTokens, generationMs };
}
