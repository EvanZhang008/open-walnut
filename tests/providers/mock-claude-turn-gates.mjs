/**
 * A slow turn's timed steps held on files the test writes, instead of on the clock.
 *
 * `MOCK_GATES:<prefix>` in a slow message's words, with `gate` in place of a step's milliseconds:
 *   - `slow:gate`: the result lands once `<prefix>-done` exists;
 *   - `MOCK_SPEAK_AT:gate`: the first words go out once `<prefix>-speak` exists;
 *   - `MOCK_TAG_SWITCH:<n>:gate`: the move to question n once `<prefix>-switch` exists.
 * While a step waits, `<prefix>-<step>.held` says so. A spec that checks a state between two
 * steps (waiting, then answering, then the answer) opens the next step only after those checks:
 * on a loaded machine a clock step fired in the middle of them (2026-12-18,
 * session-ask-mark-states.spec.ts read a waiting line that the first words had just replaced).
 */
import fs from 'node:fs';

const GATES = /\s*MOCK_GATES:(\S+)\s*/;
/** How long a gate may wait at most: the mock's own hard stop (5 minutes). */
const GATE_CAP_MS = 5 * 60_000;
const POLL_MS = 50;

/** The gate prefix in `words`, and the words without it. */
export function takeTurnGates(words) {
  const m = GATES.exec(words);
  return m ? { prefix: m[1], words: words.replace(m[0], ' ').trim() } : { prefix: null, words };
}

/**
 * Run `then` when the step is due: after `ms` on the clock, or, for `'gate'`, once
 * `<prefix>-<step>` exists. Returns the cancel.
 */
export function atStep(ms, prefix, step, then) {
  if (ms !== 'gate') {
    const t = setTimeout(then, ms);
    return () => clearTimeout(t);
  }
  if (!prefix) {
    // `gate` with no MOCK_GATES: say why the turn never moves, and do not hang it.
    process.stderr.write(`mock-claude: ${step} is gated but the message has no MOCK_GATES:<prefix>\n`);
    const t = setTimeout(then, 0);
    return () => clearTimeout(t);
  }
  const file = `${prefix}-${step}`;
  const capAt = Date.now() + GATE_CAP_MS;
  let cancelled = false;
  let timer = null;
  try { fs.writeFileSync(`${file}.held`, ''); } catch { /* the folder is the test's; a missing note only costs a hint */ }
  const poll = () => {
    if (cancelled) return;
    if (fs.existsSync(file) || Date.now() >= capAt) { then(); return; }
    timer = setTimeout(poll, POLL_MS);
  };
  // Never inside the caller's own tick: it sets up its interrupt after this returns.
  timer = setTimeout(poll, 0);
  return () => { cancelled = true; if (timer) clearTimeout(timer); };
}

/**
 * The deltas the mock CLI streams a reply in: whole words, so a path is never half drawn as another one. Joined they are the
 * text itself, as the real CLI's are. The space a part began with (after `[[gate]]`) was left out once, so the whole message
 * after the deltas read as other words: the server sent it again, and the chat drew every card of the reply twice, then none
 * till the reply as written was read (2026-12-27, chat-thread-card-turns.spec.ts).
 */
export const wordPieces = (text) => text.match(/^\s+|\S+\s*/g) ?? [];
