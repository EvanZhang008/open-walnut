/** Between two keys of the watched threads' line (thread-watch-bar.css has the same number). */
export const WATCH_GAP = 2;

/**
 * How many of the keys (`keys`, their widths in his order) stand in `room`: all of them after the eye, or as many as leave room for
 * "+N" at the end. 0: not one, and the eye with their number stands for all. Pure.
 */
export function watchKeysThatFit(room: number, eye: number, more: number, keys: readonly number[]): number {
  let used = eye;
  const whole = keys.reduce((sum, w) => sum + WATCH_GAP + w, eye);
  if (whole <= room) return keys.length;
  let n = 0;
  for (const w of keys) {
    used += WATCH_GAP + w;
    if (used + WATCH_GAP + more > room) break;
    n += 1;
  }
  return n;
}
