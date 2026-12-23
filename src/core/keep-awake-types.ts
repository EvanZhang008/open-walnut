/**
 * The keep-awake config block (keep-awake.ts runs it).
 */

export interface KeepAwakeConfig {
  /** Master toggle. Default: false (advanced, opt-in). */
  enabled?: boolean;
  /** On battery power, release the hold at or below this charge. Default: 30. */
  battery_floor_pct?: number;
  /** Release the hold after this many minutes without internet. Default: 5. */
  offline_grace_minutes?: number;
  /** Keep holding this many minutes after the last running session ended, so
   *  back-to-back turns don't flap the hold. Default: 5. */
  linger_minutes?: number;
}
