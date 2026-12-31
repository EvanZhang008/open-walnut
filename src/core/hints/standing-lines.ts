/**
 * A standing line: a fixed sentence a Walnut notice closes or opens with, the same words on every
 * notice of its kind (2026-12-23: one lead read the status note's closing sentence 101 times in a
 * day, 17,000 characters). Content that adds to a session's context arrives once: the whole
 * sentence goes with the first notice a conversation reads, and again after a compaction and every
 * STANDING_FULL_EVERY messages; between those the notice carries its short form.
 *
 * One mechanism for every notice: the module that owns a sentence registers it here with its short
 * form, and the one send path every message takes (hint-send.ts) swaps it. No builder keeps a
 * record of its own. What a session was told is where a message hint's is (`hintState.told`, under
 * `line:<key>`), so a fork's hook statement, a compaction and a new conversation are read the same
 * way. Pure but for the registry; a line no module registered is never touched.
 */
import type { SessionHintState, SessionRecord } from '../types.js';
import { heldStatement } from '../sessions/hook-statement.js';
import { withoutReadBack } from '../sessions/words-told.js';
import { forgetNoticeContent, noticeContentOnce, type ContentOnce } from '../sessions/notice-content-once.js';

/** Messages after which a line is whole again: a net for a conversation that moved far from it. */
export const STANDING_FULL_EVERY = 20;
const KEY_PREFIX = 'line:';

interface StandingLine { key: string; full: string; short: string; every: number }
const lines: StandingLine[] = [];

/**
 * Register a sentence and what stands for it once the conversation holds it. Several sentences may
 * share a key (variants of one sentence): reading any of them whole counts for all. The short form
 * must be shorter and must not contain the whole one. `every`: whole again after this many messages, for a long text
 * whose next notice is usually further away than STANDING_FULL_EVERY.
 */
export function standingLine(key: string, full: string, short: string, every = STANDING_FULL_EVERY): void {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(key) || short.length >= full.length || short.includes(full)) throw new Error(`standing line ${key}: a short form shorter than its sentence is needed`);
  if (!lines.some((l) => l.full === full)) lines.push({ key, full, short, every });
}

/** Where a text holds a standing part whole, and what stands for it there ('' drops it). */
export interface PartSpan { start: number; end: number; short: string }
interface StandingPart { key: string; find: (text: string) => PartSpan[] }
const parts: StandingPart[] = [];

/**
 * Fixed words that are no line of their own: an attribute of an envelope's tag, a sentence that closes
 * a line, a command list whose ids differ (hints/envelope-once.ts registers them). `find` answers
 * every place `text` holds them whole, in order, and none for the short form. The same record and rules as a line,
 * except that a message holding it several times says it whole in the first place only.
 */
export function standingPart(key: string, find: (text: string) => PartSpan[]): void {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(key)) throw new Error(`standing part ${key}: not a key`);
  if (!parts.some((p) => p.key === key)) parts.push({ key, find });
}

/** The registered keys (tests, the "What it reads" view). */
export const standingLineKeys = (): string[] => [...new Set([...lines, ...parts].map((l) => l.key))];

type LineRecord = Pick<SessionRecord, 'hintState' | 'lastCompactUuid' | 'lastCompactAt' | 'inPlaceRewinds'>;

/** What a told line is recorded as: an in-place rewind may drop it from the model's view, so it counts. */
const wholeIn = (record: Pick<SessionRecord, 'inPlaceRewinds'>): string => (record.inPlaceRewinds?.length ? `whole:r${record.inPlaceRewinds.length}` : 'whole');

/** The conversation of `record` holds the sentence of `kind` whole, told as `hash`: a fork's hook statement never stands for it (hook-statement.ts). */
function holdsWhole(record: LineRecord, kind: string, hash: string, every: number): boolean {
  const state: SessionHintState | undefined = record.hintState, held = heldStatement(state?.told[kind], record);
  return !!held && held.hash === hash && (held.compact ?? '') === (record.lastCompactUuid ?? '') && (state?.sends ?? 0) + 1 - held.send < every;
}

/**
 * Only where the sentence is a whole line (its note's closing tag may follow it): words that quote
 * it inside a line (a peer's message, a held note) stay as written.
 */
const isLine = (line: string, full: string): boolean => line.startsWith(full) && /^(<\/[a-z-]+>)?$/.test(line.slice(full.length));
const swapLines = (text: string, full: string, short: string): string => text.split('\n').map((line) => (isLine(line, full) ? short + line.slice(full.length) : line)).join('\n');
const hasLine = (text: string, full: string): boolean => text.includes(full) && text.split('\n').some((line) => isLine(line, full));

export interface StandingSwap {
  text: string;
  /** Kind → identity, for each line this message carries whole: recorded as told once it is queued. */
  told: Record<string, string>;
}

/**
 * `message` with each registered sentence the conversation already holds replaced by its short
 * form. With no record (a session not known yet) nothing is swapped. `saidWhole`: the kinds another
 * note of the same message says whole already (parts only). Pure given the registry.
 */
export function swapStandingLines(message: string, record: LineRecord | null | undefined, saidWhole?: Readonly<Record<string, string>>): StandingSwap {
  const told: Record<string, string> = {};
  if (!record) return { text: message, told };
  let text = message;
  const whole = new Set<string>();
  for (const l of lines) {
    if (!hasLine(text, l.full)) continue;
    const kind = KEY_PREFIX + l.key;
    if (holdsWhole(record, kind, wholeIn(record), l.every) && !whole.has(l.key)) text = swapLines(text, l.full, l.short);
    else { whole.add(l.key); told[kind] = wholeIn(record); }
  }
  for (const p of parts) {
    const spans = p.find(text);
    if (!spans.length) continue;
    const kind = KEY_PREFIX + p.key;
    const held = holdsWhole(record, kind, wholeIn(record), STANDING_FULL_EVERY) || saidWhole?.[kind] !== undefined;
    if (!held) told[kind] = wholeIn(record);
    for (const s of (held ? spans : spans.slice(1)).reverse()) text = text.slice(0, s.start) + s.short + text.slice(s.end);
  }
  return { text, told };
}

/** The swap for the notes that ride one message into `sessionId` (session-message-queue.ts). */
export interface StandingRiders {
  /** `text` with what the conversation holds in its short form; '' when its notices tell nothing new (notice-content-once.ts). */
  swap(text: string): string;
  /** Record the sentences `carrier` (the row as stored) carries whole. Never throws. */
  told(carrier: string): Promise<void>;
}

/**
 * The notes Walnut adds to a message in the queue (a status note, held notices, an org update) are
 * composed after the hint pipeline, so they are swapped here, against the same record. Never throws:
 * a record that cannot be read leaves every sentence whole.
 */
export async function standingFor(sessionId: string): Promise<StandingRiders> {
  const none: StandingRiders = { swap: (t) => noticeContentOnce(sessionId, null, t).text, told: async () => {} };
  try {
    await import('./envelope-once.js');
    // What a session was told is the leader's to keep (session-row-owner.ts): a replica's copy can lag.
    if ((await import('../server-role.js')).role() !== 'leader') return none;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const record = await getSessionByClaudeId(sessionId);
    if (!record) return none;
    const whole: Record<string, string> = {};
    const contents: ContentOnce[] = [];
    return {
      swap(text) {
        const once = noticeContentOnce(sessionId, record, text);
        contents.push(once);
        const s = swapStandingLines(once.text, record, whole);
        Object.assign(whole, s.told);
        return s.text;
      },
      async told(carrier) {
        // The row is stored by now: a record that cannot be kept must not fail its send.
        if (!carrier) return;
        for (const once of contents) once.told(carrier);
        const kinds = Object.keys(whole).filter((kind) => lines.some((l) => KEY_PREFIX + l.key === kind && hasLine(carrier, l.full))
          || parts.some((p) => KEY_PREFIX + p.key === kind && p.find(carrier).length > 0));
        if (!kinds.length) return;
        const { advanceHintState, writeHintState } = await import('./hint-send.js');
        await writeHintState(sessionId, (cur) => ({
          hintState: advanceHintState(cur.hintState, cur, Object.fromEntries(kinds.map((k) => [k, whole[k]!])), { now: Date.now(), count: false }),
        }));
      },
    };
  } catch {
    return none;
  }
}

/**
 * A sentence in the answer of a call, which no message carries, so no swap reads it: `full` with the first answer the conversation
 * reads it in, `short` after that, and whole again when any standing line is (a compaction, STANDING_FULL_EVERY messages, a new
 * conversation). `about`: what it is said of; of something else it is said whole. Never throws: a record that cannot be read or is not
 * this server's to keep leaves it whole.
 */
export async function saidOnce(sessionId: string | undefined, key: string, about: string, full: string, short: string): Promise<string> {
  if (!sessionId || short.length >= full.length) return full;
  try {
    if ((await import('../server-role.js')).role() !== 'leader') return full;
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const { advanceHintState, writeHintState } = await import('./hint-send.js');
    const kind = KEY_PREFIX + key, record = await getSessionByClaudeId(sessionId);
    if (!record) return full;
    const hash = `${wholeIn(record)}:${about}`;
    if (holdsWhole(record, kind, hash, STANDING_FULL_EVERY)) return short;
    await writeHintState(sessionId, (cur) => ({ hintState: advanceHintState(cur.hintState, cur, { [kind]: hash }, { now: Date.now(), count: false }) }));
  } catch { /* said whole */ }
  return full;
}

/**
 * Message hints whose later sends say only what changed since the one given whole (the node's thread
 * list): when that whole one may never have been read, the record of it goes too, and the next
 * message carries it whole again. Nothing else resends it (it has no clock of its own).
 */
const WHOLE_ONCE_KINDS: ReadonlySet<string> = new Set(['threads-held', 'threads-pile']);
const readOnce = (kind: string): boolean => kind.startsWith(KEY_PREFIX) || WHOLE_ONCE_KINDS.has(kind);

/**
 * `state` without what it says of standing lines, of the hints given whole once and of which of the
 * user's messages were read back whole (words-told.ts): a new conversation under the same record holds
 * none of them.
 */
export function withoutStandingLines(state: SessionHintState | undefined): SessionHintState | undefined {
  const kept = withoutReadBack(state);
  if (!kept || !Object.keys(kept.told).some(readOnce)) return kept;
  return { ...kept, told: Object.fromEntries(Object.entries(kept.told).filter(([k]) => !readOnce(k))) };
}

/** Is `kind` a standing line's entry in `hintState.told` (not a message hint: views leave it out)? */
export const isStandingLineKind = (kind: string): boolean => kind.startsWith(KEY_PREFIX);

/**
 * A queued row was removed, edited or cancelled before the session read it: a sentence only it
 * carried whole was never read, so the next notice says it whole. Which row carried it is not
 * kept, so every line is forgotten, and so are a list given whole once (the thread list) and the list of his
 * messages read back whole: the cost is one whole sentence, one whole list and one whole readback. What a
 * notice told of each subtask goes the same way (notice-content-once.ts). Never throws.
 */
export async function forgetStandingLines(sessionId: string): Promise<void> {
  forgetNoticeContent(sessionId);
  try {
    const { writeHintState } = await import('./hint-send.js');
    await writeHintState(sessionId, (cur) => {
      const next = withoutStandingLines(cur.hintState);
      return next === cur.hintState ? null : { hintState: next };
    });
  } catch { /* the sentence stays short until its window ends */ }
}
