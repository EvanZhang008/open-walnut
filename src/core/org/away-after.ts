/**
 * How long without the user before a node counts him away from its chat (user-away.ts). Its own
 * module so a pure rule (thread-settle.ts, read inside threads-model.ts) reads it without the event
 * bus user-away.ts subscribes to.
 */

/** How long without the user before a node counts him away. `WALNUT_AWAY_AFTER_MINUTES` overrides. */
export const AWAY_AFTER_MS = 30 * 60_000;

export function awayAfterMs(env: NodeJS.ProcessEnv = process.env): number {
  const m = Number(env.WALNUT_AWAY_AFTER_MINUTES);
  return Number.isFinite(m) && m > 0 ? m * 60_000 : AWAY_AFTER_MS;
}
