/**
 * Every card of a turn that has no words of its own speaks for the words the turn gave its thread
 * (experiment threads_reply_is_card; fix pass 1 of the build, then review round 1, 2026-12-02).
 * A line the Stop check held (held lines keep no part: the hook's shape has no words), or a line of
 * the final message with no words above it, has lost its part. Without this, a result the session
 * wrote above a line that a hold then sent back never reached its card, and a turn ending on a
 * placement line alone gave another thread's words to that card (review round 1, M1, M2).
 *
 * One rule, at the turn's end (reply-card.ts applyReplyCards), for EVERY card with no part and no
 * summary of its own: the card takes the part of the NEWEST message of the turn that holds a line
 * for its thread with words above it (the lines as they name threads now: cardsNow). When no
 * message of the turn holds one, the turn's last message with words gives its whole text only when
 * that message holds no card line at all; otherwise the card gets no part (its state and latest
 * line only: another thread's words never land on it). reply-part.ts partWords then decides what
 * is written, as for any part.
 *
 * Where the turn's messages come from: the session's own live stream (SESSION_TEXT_DELTA, main lane
 * only), kept here per message as it arrives, with its card lines where they stood. The transcript
 * cannot give them: its rows carry the words with Walnut's lines taken out (history-parse.ts
 * splitInternalLines, the lines in `hidden` with no place) and fold a message of lines only into
 * the row before it, so which words stood above which line is gone (review round 1: the first read
 * from it gave one thread's words to another). So nothing is read at the turn's end: no I/O, never
 * on the Stop hook's path, nothing in flight. What a restart lost before the turn's end is simply
 * not there, and such a card is written with no part, as a card with no words always was. Kept only
 * while the experiment is in force, bounded in sessions, messages and characters.
 */
import { readCardTags, type CardTag } from '../../lib/card-tag.js';
import { withoutWalnutControl } from '../../lib/walnut-control-text.js';
import { replyPartText, REPLY_PART_MAX } from './reply-part.js';
import { cardsNow } from './reply-card-decision.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import type { ThreadsFile } from './threads-model.js';

/** How far back a message counts when the previous turn's end is not known. */
export const LOOK_BACK_MS = 30 * 60_000;
/** At most this many sessions keep messages (the least recently written goes first). */
export const SESSIONS_MAX = 32;
/** At most this many messages per session (the oldest goes first). */
export const MESSAGES_MAX = 12;

/** A card that carries no words of its own: no part, and no summary (an older-rule line keeps its summary as its words). Pure. */
const wordless = (c: CardTag): boolean => !replyPartText(c.part) && !c.summary?.trim();

/** A message's text with Walnut's lines out, its paragraphs folded as the chat shows them. Pure. */
const wholeText = (text: string): string => replyPartText(withoutWalnutControl(text).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n'));

/**
 * The cards with their parts taken from the turn's `messages` (oldest first, each whole with its
 * card lines: see the header). `file`: the threads now, so a line naming an id a merge put under
 * another thread speaks for that thread, as the cards do. Pure.
 */
export function partsFromTurn(cards: readonly CardTag[], messages: readonly string[], file?: ThreadsFile): CardTag[] {
  const lines = messages.map((earlier) => { const read = readCardTags(earlier, { reply: true }); return file ? cardsNow(file, read.cards) : read.cards; });
  const reply = [...messages].reverse().find((m) => wholeText(m) !== '');
  const lastWhole = reply !== undefined && !readCardTags(reply, { reply: true }).tagged ? wholeText(reply) : '';
  return cards.map((c) => {
    if (!wordless(c)) return c;
    for (let i = lines.length - 1; i >= 0; i--) {
      const own = lines[i].find((l) => l.thread === c.thread && replyPartText(l.part));
      if (own) return { ...c, part: own.part };
    }
    return lastWhole ? { ...c, part: lastWhole } : c;
  });
}

interface Kept { at: number; text: string }
/** Per session, its messages by id in the order they began. */
const kept = new Map<string, Map<string, Kept>>();

/**
 * A piece of a session's main-lane words, as the stream gave it (`msgId`: the message it belongs to;
 * none: the message before). Kept only while the experiment is in force.
 */
export function noteTurnText(sessionId: string, delta: string, msgId?: string, now = Date.now()): void {
  if (!delta || !replyIsCardNow()) return;
  let msgs = kept.get(sessionId);
  if (msgs) kept.delete(sessionId);
  else msgs = new Map();
  kept.set(sessionId, msgs);
  if (kept.size > SESSIONS_MAX) kept.delete(kept.keys().next().value!);
  const id = msgId ?? [...msgs.keys()].at(-1) ?? `none:${now}`;
  const m = msgs.get(id);
  if (m) { if (m.text.length < REPLY_PART_MAX) m.text += delta; return; }
  msgs.set(id, { at: now, text: delta });
  if (msgs.size > MESSAGES_MAX) msgs.delete(msgs.keys().next().value!);
}

/** Messages the reply-language check sent back (sessions/reply-sent-back.ts): their words were never the reply. */
export function dropTurnTexts(sessionId: string, msgIds: readonly string[]): void {
  const msgs = kept.get(sessionId);
  for (const id of msgIds) msgs?.delete(id);
}

/**
 * The turn's messages, oldest first: those that began after `since` (the previous turn's end, else
 * LOOK_BACK_MS back) and by `endedAt`. Taken: they and anything older are let go. Pure but for that.
 */
export function turnWords(sessionId: string, endedAt: string, since?: string): string[] {
  const msgs = kept.get(sessionId);
  if (!msgs) return [];
  const end = Date.parse(endedAt);
  const from = since ? Date.parse(since) : end - LOOK_BACK_MS;
  const out: string[] = [];
  for (const [id, m] of msgs) {
    if (m.at > end) continue;
    if (m.at > from) out.push(m.text);
    msgs.delete(id);
  }
  if (!msgs.size) kept.delete(sessionId);
  return out;
}

/** The turn's cards, each with no words of its own given the words the turn gave its thread (see the header). Pure but for the take. */
export function withEarlierParts(cards: CardTag[], x: { sessionId: string; endedAt: string; since?: string; file?: ThreadsFile }): CardTag[] {
  const messages = turnWords(x.sessionId, x.endedAt, x.since);
  if (!cards.some(wordless)) return cards;
  return messages.length ? partsFromTurn(cards, messages, x.file) : cards;
}

const SUBSCRIBER = 'org-reply-card-turn-texts';
/** The primary keeps each session's words of the turn as the stream gives them (thread-answers.ts startThreadAnswers). */
export async function startTurnTexts(): Promise<{ stop: () => void }> {
  const { bus, EventNames } = await import('../event-bus.js');
  bus.subscribe(SUBSCRIBER, (event) => {
    const d = event.data as { sessionId?: unknown; delta?: unknown; msgId?: unknown; msgIds?: unknown; parentToolUseId?: unknown };
    if (typeof d?.sessionId !== 'string') return;
    if (event.name === EventNames.SESSION_REPLY_SENT_BACK) {
      if (Array.isArray(d.msgIds)) dropTurnTexts(d.sessionId, d.msgIds.filter((m): m is string => typeof m === 'string'));
      return;
    }
    if (d.parentToolUseId || typeof d.delta !== 'string') return;
    noteTurnText(d.sessionId, d.delta, typeof d.msgId === 'string' ? d.msgId : undefined);
  }, { global: true, interest: [EventNames.SESSION_TEXT_DELTA, EventNames.SESSION_REPLY_SENT_BACK] });
  return { stop: () => { bus.unsubscribe(SUBSCRIBER); } };
}

/** Tests only: forget every kept message. */
export function forgetTurnTexts(): void { kept.clear(); }
