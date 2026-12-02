/**
 * Formatting for the turn speed readout row. Pure, so the row's numbers are
 * unit-tested without React.
 *
 * Honesty rules (the row compares two models side by side, so every number
 * must mean the same thing on both panels):
 *   - token counts are the CLI's. While a message is still streaming the row
 *     shows the finished messages' real count plus a "~" estimate for the open
 *     message (characters ÷ 4), and the "~" disappears at the message boundary.
 *   - tok/s divides real tokens by Walnut's summed generation windows. Only
 *     while the FIRST message of a turn is still open, when there is no real
 *     count yet, is the rate an estimate, and it carries the same "~": the
 *     characters seen so far over the time since the first of them appeared
 *     (the model may have decoded unstreamed thinking before that, which the
 *     final number includes and this one cannot see).
 *   - the total is the CLI's turn wall time once final; before that it is the
 *     time since the turn's start on this browser's clock.
 */
import type { SessionTurnSpeed, SessionTurnSpeedLane } from '@open-walnut/core';
import { averageOf, MIN_RATE_WINDOW_MS, plausibleRate, type SpeedTotals } from '@open-walnut/speed-totals';

/** Same heuristic the streaming block's progress number uses. */
const CHARS_PER_TOKEN = 4;

export interface SpeedReadout {
  /** Real or estimated output tokens, e.g. "840 tok" / "~1,210 tok". */
  tokens: string;
  tokensEstimated: boolean;
  /** "1.2s" once the first content delta arrived; while waiting, the time spent
   *  waiting so far with an ellipsis; null when never observed (final). */
  ttft: string | null;
  ttftPending: boolean;
  /** "38 tok/s" / "~41 tok/s"; null when there is nothing to divide yet. */
  tps: string | null;
  tpsEstimated: boolean;
  /** Turn wall time: "24.3s", "1m 05s"; null when the start was never seen. */
  duration: string | null;
  /** "$1.71" / "~$0.03" / "" when unknown. */
  cost: string;
  costEstimated: boolean;
  live: boolean;
  interrupted: boolean;
  partial: boolean;
}

export function formatTokens(n: number): string {
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  return `${m}m ${rest.toString().padStart(2, '0')}s`;
}

export function formatCost(usd: number): string {
  if (usd >= 0.01) return `$${usd.toFixed(2)}`;
  if (usd >= 0.001) return `$${usd.toFixed(3)}`;
  return '<$0.001';
}

/** A rate over a shorter window than this is noise (a four-token reply that
 *  arrives in one delta reads as thousands of tok/s), so the slot stays empty.
 *  One constant with the session average's rule for which turns count. */
export { MIN_RATE_WINDOW_MS };
/** An interim rate from fewer characters than this rounds to noise ("~0 tok/s"). */
export const MIN_ESTIMATE_TOKENS = 20;

export function computeReadout(speed: SessionTurnSpeed, now: number): SpeedReadout {
  const live = !speed.final;
  const realTokens = speed.final ? (speed.turnOutputTokens ?? speed.outputTokens) : speed.outputTokens;
  // Messages that closed without a CLI count (a Stop mid-stream) keep their
  // character estimate. The CLI's whole-turn total never includes such a
  // message (it adds a message's usage at its message_stop, which a stopped
  // message never reaches), so the estimate is added on top of whatever the
  // CLI did count, and the row keeps its "~".
  const closedEstimate = speed.estimatedTokens ?? 0;
  const openEstimate = live && speed.inFlight ? Math.round(speed.inFlightChars / CHARS_PER_TOKEN) : 0;
  const estimateTokens = openEstimate + closedEstimate;
  const tokensEstimated = estimateTokens > 0;
  const tokens = `${tokensEstimated ? '~' : ''}${formatTokens(realTokens + estimateTokens)} tok`;

  let ttft: string | null = null;
  let ttftPending = false;
  if (speed.ttftMs !== null) {
    ttft = formatSeconds(speed.ttftMs);
  } else if (live && speed.startedAt !== undefined) {
    ttft = `${formatSeconds(now - speed.startedAt)}…`;
    ttftPending = true;
  }

  // A stopped turn whose only tokens are estimated gets no rate here: its
  // window includes thinking that was never streamed, so characters over it
  // would understate the model, and there is no real count to divide.
  let tps: string | null = null;
  let tpsEstimated = false;
  // Never a rate no model decodes at (plausibleRate): that is a measuring window, not the model.
  const counted = plausibleRate(speed.outputTokens, speed.generationMs);
  const interim = live && speed.inFlight && openEstimate >= MIN_ESTIMATE_TOKENS && speed.inFlightVisibleMs >= 1000
    ? plausibleRate(openEstimate, speed.inFlightVisibleMs) : null;
  if (counted !== null) {
    tps = `${Math.round(counted)} tok/s`;
  } else if (!(speed.outputTokens > 0 && speed.generationMs >= MIN_RATE_WINDOW_MS) && interim !== null) {
    tps = `~${Math.round(interim)} tok/s`;
    tpsEstimated = true;
  }

  let duration: string | null = null;
  if (speed.final) {
    const wall = speed.durationMs
      ?? (speed.endedAt !== undefined && speed.startedAt !== undefined ? speed.endedAt - speed.startedAt : undefined);
    if (wall !== undefined) duration = formatSeconds(wall);
  } else if (speed.startedAt !== undefined) {
    duration = formatSeconds(now - speed.startedAt);
  }

  const costEstimated = !!speed.costEstimated;
  const cost = typeof speed.costUsd === 'number' && speed.costUsd > 0
    ? `${costEstimated ? '~' : ''}${formatCost(speed.costUsd)}`
    : '';

  return {
    tokens, tokensEstimated,
    ttft, ttftPending,
    tps, tpsEstimated,
    duration,
    cost, costEstimated,
    live,
    interrupted: !!speed.interrupted,
    partial: !!speed.partial,
  };
}

/**
 * One row of the readout for the subagents of a turn that ran on one model
 * (the user compares models, so agents on the same model share a row). The
 * slots mirror the main row's, and mean the same thing where they can:
 *   - tokens: always an estimate ("~"), characters ÷ 4 of the agent's
 *     messages and its final answer: the CLI reports no output count for an
 *     agent (its lane lines and its result carry placeholders);
 *   - first: the Agent call to its first message (not its first token: a
 *     subagent does not stream), the earliest of the row's agents;
 *   - tok/s: tokens over the summed model-call windows (the lane's last input
 *     to its message's arrival; thinking included, the agent's tool runs
 *     excluded), "~" while the tokens are;
 *   - time: the first start to the last end (or now while one runs).
 */
export interface TurnModelSlot {
  /** Every model the turn ran on, in order: "Opus 5.5", "Fable 5.1 → Opus 5.5";
   *  "" when the turn named none (the caller falls back to the session's model). */
  label: string;
  /** While the turn runs: the model a switch made after its latest call takes
   *  from the next call on, when it differs from that call's. */
  next?: string;
}

/** A display name without its window suffix: "Opus 5.5 1M" and "Opus 5.5" are one model. */
const baseName = (name: string) => name.replace(/\s+1M$/i, '');
const familyOf = (name: string) => name.split(/\s+/)[0]!.toLowerCase();
const hasVersion = (name: string) => /\d/.test(baseName(name));

/** Two display names of one model? An alias with no version ("Opus") matches
 *  any version of its family, so a session saved as an alias never reads as a
 *  switch away from the version the CLI resolved it to. */
function sameModel(a: string, b: string): boolean {
  if (hasVersion(a) && hasVersion(b)) return baseName(a) === baseName(b);
  return familyOf(a) === familyOf(b);
}

/**
 * The model slot of the main row. A switch in the model picker applies from
 * the turn's next model call (2026-11-06: a turn that began on Fable 5.1 was
 * switched to Opus 5.5 mid-turn; the row went on naming Fable 5.1 alone while
 * the picker above it said Opus 5.5). So the slot names every model the turn
 * ran on, and while it runs, the switched-to model still waiting for its call.
 * `sessionModel` is the session's current model (its record); pass it only
 * when `name` can read it (a Claude Code id).
 */
export function turnModelSlot(
  speed: Pick<SessionTurnSpeed, 'model' | 'models' | 'final'>,
  sessionModel: string | undefined,
  name: (model: string | undefined) => string | undefined,
): TurnModelSlot {
  const ids = speed.models?.length ? speed.models : (speed.model ? [speed.model] : []);
  const labels: string[] = [];
  for (const id of ids) {
    const label = name(id) || id;
    if (labels[labels.length - 1] !== label) labels.push(label);
  }
  const label = labels.join(' \u2192 ');
  if (speed.final || !speed.model || !sessionModel) return { label };
  const now = name(speed.model);
  const switched = name(sessionModel);
  if (!now || !switched || sameModel(now, switched)) return { label };
  return { label, next: switched };
}

/** The session's average on one model: "128 tok/s" over `turns` counted turns. */
export interface SpeedAverage { tps: string; turns: number }

/**
 * The session's token-weighted average tok/s on `model` (SessionRecord.speedTotals): its own
 * entry, else the entries `name` gives the same display name (the 1M window of the same version
 * is the same model), summed. An alias without a version ("opus") matches none: it does not say
 * which version ran. null while nothing matches (the caller shows the last turn's rate then).
 */
export function speedAverage(
  totals: SpeedTotals | null | undefined,
  model: string | undefined,
  name?: (model: string) => string | undefined,
): SpeedAverage | null {
  if (!totals || !model) return null;
  let avg = averageOf(totals, (k) => k === model);
  const want = !avg && name ? name(model) : undefined;
  if (want && hasVersion(want)) avg = averageOf(totals, (k) => { const n = name!(k); return !!n && baseName(n) === baseName(want); });
  return avg ? { tps: `${Math.round(avg.tps)} tok/s`, turns: avg.turns } : null;
}

export interface LaneReadout {
  /** Row key: the model id, or the lane id when the model is not known yet. */
  key: string;
  model: string | undefined;
  /** Agent subagent_type / description of a row whose model is not known yet. */
  label: string | undefined;
  /** Agents on this row. */
  count: number;
  tokens: string;
  tokensEstimated: boolean;
  first: string | null;
  firstPending: boolean;
  tps: string | null;
  tpsEstimated: boolean;
  duration: string | null;
  /** 'running' while any agent of the row still works. */
  status: 'running' | 'done' | 'failed' | 'stopped';
}

export function computeLaneRows(lanes: SessionTurnSpeedLane[] | undefined, now: number): LaneReadout[] {
  if (!lanes || lanes.length === 0) return [];
  const groups = new Map<string, SessionTurnSpeedLane[]>();
  for (const lane of lanes) {
    const key = lane.model ?? `lane:${lane.id}`;
    const g = groups.get(key);
    if (g) g.push(lane); else groups.set(key, [lane]);
  }
  const rows: LaneReadout[] = [];
  for (const [key, group] of groups) {
    const running = group.some((l) => l.status === 'running');
    const total = group.reduce((n, l) => n + l.estimatedTokens, 0);
    const tokensEstimated = true;
    const tokens = `~${formatTokens(total)} tok`;

    const firsts = group.map((l) => l.firstReplyMs).filter((v): v is number => v !== null);
    let first: string | null = null;
    let firstPending = false;
    if (firsts.length > 0) first = formatSeconds(Math.min(...firsts));
    else if (running) {
      const earliest = Math.min(...group.map((l) => l.startedAt));
      first = `${formatSeconds(now - earliest)}…`;
      firstPending = true;
    }

    const generationMs = group.reduce((n, l) => n + l.generationMs, 0);
    let tps: string | null = null;
    let tpsEstimated = false;
    const laneRate = total >= MIN_ESTIMATE_TOKENS ? plausibleRate(total, generationMs) : null;
    if (laneRate !== null) {
      tps = `${tokensEstimated ? '~' : ''}${Math.round(laneRate)} tok/s`;
      tpsEstimated = tokensEstimated;
    }

    const start = Math.min(...group.map((l) => l.startedAt));
    const end = running ? now : Math.max(...group.map((l) => l.endedAt ?? l.startedAt));
    const duration = end > start ? formatSeconds(end - start) : null;

    const status: LaneReadout['status'] = running ? 'running'
      : group.some((l) => l.status === 'failed') ? 'failed'
      : group.some((l) => l.status === 'stopped') ? 'stopped'
      : 'done';
    rows.push({
      key, model: group[0]!.model, label: group.find((l) => l.label)?.label, count: group.length,
      tokens, tokensEstimated, first, firstPending, tps, tpsEstimated, duration, status,
    });
  }
  return rows;
}
