/** The speed answers are read at (`tts.speed`), as the server applies it (speed.ts) and Settings and the voice bar show it. */

import type { Config } from '../types.js';

export const SPEED_MIN = 0.5;
/** The local voice is made at 0.3 to 0.7 of real time (engine-qwen.ts): any faster and it would run dry inside a sentence. */
export const SPEED_MAX = 1.5;

/** The speeds to pick from; asked for in words (voice_settings), any other between the two ends. */
export const SPEED_PICKS: readonly number[] = [0.8, 1, 1.25, 1.5];

/** The speed the settings name, held to what stays clear; 1 for none, or for a value that is no number. */
export function voiceSpeed(config: Pick<Config, 'tts'>): number {
  const speed = config.tts?.speed;
  return typeof speed === 'number' && Number.isFinite(speed) ? Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed)) : 1;
}

/** The picks, and the speed in use when it is none of them: what is on always shows as picked. */
export function speedPicks(now: number): number[] {
  return SPEED_PICKS.includes(now) ? [...SPEED_PICKS] : [...SPEED_PICKS, now].sort((a, b) => a - b);
}
