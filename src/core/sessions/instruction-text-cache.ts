/**
 * The long texts the instruction diff reads again and again (spawn prompts, the current default
 * instructions), hashed and parsed once while they are in use (instruction-diff.ts hash,
 * parseInstructions).
 *
 * The host slice asks for every active session's prompt at every push, for every connected host,
 * in turn (host-slice.ts buildHostSlice). Until 2026-11-30 the two caches were capped by count
 * (128 hashes, 200 parses) and dropped the least recently used: a working set one text over the
 * cap then misses on every read, since each build asks for the texts in the same order. On the
 * Mac that day 190 sessions had been active within a day (135 on one dev host), each with its own
 * prompt of about 27 KB, so every push hashed and parsed every prompt again and the notice diff
 * keyed by the parse (instruction-notice.ts heldAndDue) never hit: about a fifth of the server's
 * CPU in its memory-burst profiles, and the garbage of it.
 *
 * Here a text is kept while there is room in a character budget; when the budget is full only an
 * entry unread for TEXT_IDLE_MS makes room, and otherwise the new text is not kept. A working set
 * larger than the budget still hits for the part that fits, never thrashes, and texts no session
 * reads any more leave within the idle age.
 */

import { createHash } from 'node:crypto';
import { BudgetLru } from '../budget-lru.js';
import { registerMemoryHolder, registerSampleNote } from '../observability/memory-ledger.js';

const sha = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/**
 * Shorter texts (lines) are hashed as they come: sha256 of a 15 KB prompt is about 60 us and of a
 * 60 KB one about 220 us, a hit well under a microsecond; a line costs about as much as a lookup.
 */
const LONG_TEXT_CHARS = 2_048;
/**
 * Characters held by both caches together (a parse weighs PARSE_WEIGHT times its text, a hash its
 * text): about 290 active sessions of 27 KB prompts. The Mac on 2026-11-30 needed about 15M for 190.
 */
const DEFAULT_BUDGET_CHARS = 24 * 1024 * 1024;
/** A parse holds every line of its text again (a Set of lines, the plain lines, the blocks' words). */
const PARSE_WEIGHT = 2;
/** An entry unread this long may go: every active session's prompt is read at each push, every few seconds. */
const TEXT_IDLE_MS = 30 * 60_000;
/** Idle entries are looked for at most this often. */
const SWEEP_EVERY_MS = 60_000;

let budgetChars = DEFAULT_BUDGET_CHARS;
let sweptAt = 0;
const hashes = new BudgetLru<string>();
const parses = new BudgetLru<unknown>();
/** What the caches cost, for tests and the memory sample: hashes and parses computed, and texts not kept for want of room. */
const stats = { shas: 0, parses: 0, notKept: 0 };

const heldChars = () => hashes.chars + parses.chars;

/**
 * Keep `value` when there is room. A full cache refuses a newcomer rather than evict a hot entry
 * (190 prompts read in the same order at every push thrashed an LRU), except a `hot` one: the
 * default instructions every session's diff is measured against, read at every build, take the
 * place of the least recently read entries, or every identity-keyed memo would miss each build.
 */
function keep<V>(cache: BudgetLru<V>, key: string, value: V, chars: number, hot = false): void {
  const at = Date.now();
  if (at - sweptAt >= SWEEP_EVERY_MS) {
    sweptAt = at;
    hashes.dropIdle(() => TEXT_IDLE_MS, at);
    parses.dropIdle(() => TEXT_IDLE_MS, at);
  }
  if (heldChars() + chars > budgetChars) {
    if (!hot) { stats.notKept += 1; return; }
    const other = (cache as unknown) === hashes ? parses.chars : hashes.chars;
    cache.set(key, value, chars);
    cache.fit(budgetChars, other, 'budget', key);
    return;
  }
  cache.set(key, value, chars);
}

/** A short, stable hash of `text`; a long text's is remembered while it is in use. */
export function textHash(text: string): string {
  return hashOf(text, false);
}

function hashOf(text: string, hot: boolean): string {
  if (text.length < LONG_TEXT_CHARS) return sha(text);
  const hit = hashes.get(text);
  if (hit !== undefined) return hit;
  stats.shas += 1;
  const h = sha(text);
  keep(hashes, text, h, text.length, hot);
  return h;
}

/** `parse(text)`, remembered by the text's hash while in use: the same object for the same text. */
export function parsedText<V>(text: string, parse: (text: string) => V, hot = false): V {
  const key = hashOf(text, hot);
  const hit = parses.get(key) as V | undefined;
  if (hit !== undefined) return hit;
  stats.parses += 1;
  const value = parse(text);
  keep(parses, key, value as unknown, text.length * PARSE_WEIGHT, hot);
  return value;
}

registerMemoryHolder({
  name: 'instruction-diff.texts',
  budgetBytes: DEFAULT_BUDGET_CHARS * 2,
  read: () => ({ entries: hashes.size + parses.size, chars: heldChars() }),
});
registerSampleNote('instructionTexts', () => `hashes=${hashes.size} parses=${parses.size} chars=${heldChars()} computedShas=${stats.shas} computedParses=${stats.parses} notKept=${stats.notKept}`);

export function _instructionTextStatsForTesting(): Readonly<typeof stats> { return { ...stats }; }
/** Empty both caches; `budget`: their character budget until the next reset (default when omitted). */
export function _resetInstructionTextCachesForTesting(budget = DEFAULT_BUDGET_CHARS): void {
  hashes.clear();
  parses.clear();
  budgetChars = budget;
  sweptAt = 0;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
}
