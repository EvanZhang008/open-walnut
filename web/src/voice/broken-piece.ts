/**
 * An answer the local voice reads goes on after its server was away (voice-speaker.ts): where a
 * piece whose stream broke off goes on from, and asking for a piece until the server answers.
 *
 * The usual reason is a restart of the server. Measured 2026-12-21 to 24 on one machine, 241
 * restarts: from the last request answered to listening again took 4.6 s (median), 7.1 s (95th
 * percentile), 15.4 s at most; the local voice was adopted 3.3 s at most after that. Hence
 * SERVER_AWAY_MS, for both: a server in front of the one that restarts answers for it meanwhile.
 */

import { charsSaid, clauseStart } from './read-position';
import { estimatedSeconds } from './stream-reader';

/** The longest an answer waits for a server that does not answer or has no local voice yet, or for the rest of a piece that broke off. */
export const SERVER_AWAY_MS = 20_000;
const ASK_EVERY_MS = 500;

/** How long to wait for what, in ms; a test makes them short. */
export interface Waits { awayMs: number; everyMs: number }
export const WAITS: Waits = { awayMs: SERVER_AWAY_MS, everyMs: ASK_EVERY_MS };

/** The voice may take this much longer than its words' estimate, and this much sound is not counted as said. */
const SLOWER = 1.1;
const BEHIND_S = 0.5;

/**
 * Where a piece that broke off goes on from: the start of the last sentence or clause that surely
 * began, 0 (all of it again) when none did. How long the whole piece would have been is not known,
 * so two things must agree: the sound that came is long enough for the words before it, and that
 * many pauses were heard in it. The pauses hold where the estimate runs ahead of the voice (a
 * number or an abbreviation is one word to it, and takes several to say).
 *
 * Worked out 2026-12-24 for 60 measured pieces, cut every 50 ms: no word left out, 0.34 s between
 * a clause's last word and the first cut that goes on after it; said again: 1.5 s median, 2.9 s
 * at the 90th percentile, 6.2 s at most (a long first clause).
 */
export function goesOnFrom(text: string, seconds: number, pauses: number): number {
  const total = estimatedSeconds(text) * SLOWER;
  if (total <= 0) return 0;
  return clauseStart(text, charsSaid(text, Math.min(1, Math.max(0, seconds - BEHIND_S) / total)), pauses);
}

/** The server is away, or up without its voice yet: anything but a refusal of the request itself. */
export function mayPass(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status < 400 || status >= 500;
}

/**
 * `ask` until it answers, for as long as a restart may take: `awayMs` from the first failure, or
 * from now for a piece that `broke` off already. A refusal that will not pass (a bad request) and
 * `signal` end it at once. `ask` is told how long it may take (0: as long as ever); `onMiss` hears
 * that one try failed and another follows.
 */
export async function askUntilAnswered<T>(
  ask: (withinMs: number) => Promise<T>,
  signal: AbortSignal,
  { broke = false, waits: { awayMs, everyMs } = WAITS, onMiss }: { broke?: boolean; waits?: Waits; onMiss?: () => void } = {},
): Promise<T> {
  // A piece that did not break off is asked as ever the first time: the server's own deadlines hold.
  let until = broke ? performance.now() + awayMs : null;
  for (;;) {
    try {
      return await ask(until === null ? 0 : Math.max(1, until - performance.now()));
    } catch (err) {
      if (signal.aborted || !mayPass(err)) throw err;
      until ??= performance.now() + awayMs;
      if (performance.now() + everyMs >= until) throw err;
      onMiss?.();
      await pause(everyMs, signal);
    }
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}
