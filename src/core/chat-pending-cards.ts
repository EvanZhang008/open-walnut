/**
 * Hidden notification cards of a conversation that wait for a write of its store.
 *
 * Every write of a conversation parses and writes its whole store (chat-history.ts writeStore).
 * 2026-12-10, a live server: the main conversation was 4.7 MB, and the only entries it gained in
 * twelve hours were hidden triage cards, 6 to 22 an hour, each one a write of the whole file (60 to
 * 170 MB of disk writes an hour). In a server (startHoldingCards; any other process writes each at
 * once, as before) a card of a hidden source (chat-archive.ts isHiddenCard: the sources the phone
 * API and the companion copy never show) now waits here instead:
 *
 *   - it is one line appended to a journal beside the store (cardsJournalPathOf), so a crash does
 *     not lose it: the first read of a store in a process reads its journal, and those cards wait
 *     again. A card whose line cannot be appended writes the store at once;
 *   - every reader in this process sees it at once: chat-history.ts lays the waiting cards over
 *     each store it reads, after the entries on disk, where a write will put them;
 *   - it rides the next write of that store by any writer (the writer's read holds it), and is off
 *     this list only once that write is made. Then the journal goes, or is written again with the
 *     cards that still wait: the store first, the journal second;
 *   - else one write CARD_WRITE_GAP_MS after the first waiting card carries all of them, and the
 *     server's stop writes what waits (flushWaitingCards). A write that fails, or that a leader
 *     switch's stop held back, keeps the cards and is asked for again after the gap.
 *
 * Never doubled: a waiting card the store already holds (same timestamp, equal JSON) is left out of
 * what is laid over it, and a writer's read counts it as written. That covers a crash between the
 * store's write and the journal's removal, and a second server on the home (a deploy) that wrote
 * the cards it read from the journal. The cards are added to the file as it is at the write, so a
 * change made to it from outside meanwhile is kept.
 *
 * Accepted: a read that overlaps the write that carries the cards may miss them once (they are off
 * this list a moment before a parse kept from before the write is replaced). A power loss can lose
 * the last appended lines, as it could the store's own last write (no fsync). An older Walnut
 * started on this home does not read the journal: its cards stay there until a Walnut that knows it
 * starts. Of two servers on one home (a deploy's old and new one), each takes the journal lines it
 * does not know as its own waiting cards before it writes the journal again or removes it
 * (syncJournal), so a card whose server is killed still reaches the store; only a line the other
 * appended between that read and the rewrite goes, and stays in the other's memory until its write.
 */

import fsp from 'node:fs/promises';
import type { ChatEntry, ChatHistoryStore } from './types.js';
import { isHiddenCard } from './chat-archive.js';
import { createSpacedWrites } from '../utils/spaced-writes.js';
import { writeTextFile } from '../utils/fs.js';
import { gated } from '../utils/write-gate.js';
import { homeWritesStopped } from '../lib/leader-clocks.js';
import { noteDiskWrite } from './observability/disk-writes.js';
import { registerMemoryHolder } from './observability/memory-ledger.js';
import { log } from '../logging/index.js';

/** The longest a hidden card waits for its write. */
export const CARD_WRITE_GAP_MS = 10 * 60_000;
/** Past this many cards waiting for one store, its writes are failing: said once each time it is passed. */
const WAITING_MANY = 200;
/** The most the waiting cards should come to: a card is a few KB, and a healthy server holds a handful. */
const WAITING_BUDGET_BYTES = 8 * 1024 * 1024;
/** What a write held back by a leader switch's stop throws: the cards wait on, and nothing is logged. */
const HELD_BY_SWITCH_STOP = new Error('home writes are stopped');

interface Waiting {
  agentId: string | undefined;
  conversationId: string | undefined;
  cards: ChatEntry[];
  /** When the newest of them was held: what a reader takes as the store's last update. */
  lastAt: string;
}

/** By store path. */
const waiting = new Map<string, Waiting>();
/** The waiting cards a writer's read was given (overlayForWrite): its write puts exactly these on disk. */
const given = new WeakMap<object, readonly ChatEntry[]>();
/** The one read of each store's journal in this process, by store path. */
const loaded = new Map<string, Promise<void>>();
/** Whose store each path is, as its readers named it: a card found in its journal later waits under these. */
const owners = new Map<string, { agentId: string | undefined; conversationId: string | undefined }>();
/** How many times each store was cleared or removed: a journal step asked before the last one takes no card back from the journal. */
const drops = new Map<string, number>();
/** The journals whose read failed and was said: said once a journal in this process, asked again at every read. */
const unreadSaid = new Set<string>();
/** The journal's appends, rewrites and removals of each store, one after another in the order asked. */
const journalTurns = new Map<string, Promise<void>>();
/** Reads and writes the store under its write lock (chat-history.ts registers it: no import cycle). */
let writer: ((agentId: string | undefined, conversationId: string | undefined) => Promise<void>) | undefined;
/** Hidden cards wait here: only in a server, from its start to its stop. */
let holding = false;
/** The server's own stop is writing: a leader switch's stop does not hold this write back. */
let stopping = false;

const cardChars = (card: ChatEntry): number => (typeof card.content === 'string' ? card.content.length : JSON.stringify(card.content ?? '').length);
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

registerMemoryHolder({
  name: 'chat-history.waiting-cards',
  budgetBytes: WAITING_BUDGET_BYTES,
  read: () => {
    const cards = [...waiting.values()].flatMap((w) => w.cards);
    return { entries: cards.length, chars: cards.reduce((sum, card) => sum + cardChars(card), 0) };
  },
});

const writes = createSpacedWrites<string>({
  gapMs: () => CARD_WRITE_GAP_MS,
  // Every ask here waits a whole gap (holdCard), and a start writes the cards its journal held.
  lastWrittenAt: null,
  write: async (file) => {
    const w = waiting.get(file);
    if (!w?.cards.length || !writer) return;
    // A leader switch's stop began: nothing more is written until this server's own stop writes it.
    if (!stopping && homeWritesStopped()) throw HELD_BY_SWITCH_STOP;
    await writer(w.agentId, w.conversationId);
  },
  // The cards wait on, stay readable here and in the journal, and their write is asked for again.
  onError: (file, err) => {
    if (waiting.get(file)?.cards.length) writes.ask(file, CARD_WRITE_GAP_MS);
    if (err === HELD_BY_SWITCH_STOP) return;
    log.agent.warn('chat store: the waiting cards were not written; their write is asked for again', {
      path: file, waiting: waiting.get(file)?.cards.length ?? 0, error: errorText(err),
    });
  },
});

/** chat-history.ts: how a store is read and written under its lock, so the waiting cards reach the file. */
export function setCardWriter(fn: typeof writer): void {
  writer = fn;
}

/** A server's start: from here its hidden cards wait (flushWaitingCards(true), its stop, ends it). */
export function startHoldingCards(): void {
  holding = true;
}

/** May this entry wait for a write? A hidden card, in a server that has not begun to stop. */
export function cardMayWait(entry: ChatEntry): boolean {
  return holding && !!writer && isHiddenCard(entry);
}

/** The journal of the store at `storePath`: its waiting cards, one JSON card a line (the archive's family, chat-archive.ts archivePathOf). */
export function cardsJournalPathOf(storePath: string): string {
  return `${storePath.replace(/\.json$/, '')}.cards.jsonl`;
}

/**
 * One step on the journal of `file`, after the ones asked before it; rejects when the step fails.
 * Through the standby copy's write gate first, as utils/fs.ts writeTextFile goes (a step asked
 * inside a gated section never waits behind one a hold keeps out).
 */
function journalTurn(file: string, step: () => Promise<unknown>): Promise<void> {
  return gated(() => {
    const run = (journalTurns.get(file) ?? Promise.resolve()).then(step).then(() => {});
    const tail = run.catch(() => {});
    journalTurns.set(file, tail);
    void tail.then(() => { if (journalTurns.get(file) === tail) journalTurns.delete(file); });
    return run;
  });
}

const isMissing = (err: unknown): boolean => (err as { code?: string } | null)?.code === 'ENOENT';

/**
 * The cards a journal's text holds: whole lines only (a last line a crash tore is dropped), a line
 * twice is one card (a rewrite and an append that passed each other), and a line that is no hidden
 * card (a hand edit) is skipped.
 */
function cardsOf(text: string): ChatEntry[] {
  const cards: ChatEntry[] = [];
  const seen = new Set<string>();
  for (const line of text.slice(0, text.lastIndexOf('\n') + 1).split('\n')) {
    if (!line || seen.has(line)) continue;
    seen.add(line);
    let card: unknown;
    try { card = JSON.parse(line); } catch { continue; }
    if (card && typeof card === 'object' && typeof (card as ChatEntry).timestamp === 'string' && isHiddenCard(card as ChatEntry)) cards.push(card as ChatEntry);
  }
  return cards;
}

/**
 * The journal as the waiting cards are when its turn comes: gone when none wait, else written again
 * with them (temp file and rename). It is read first: a line that is neither a card waiting here
 * nor one of `written` (the cards a write of this process just put in the store) is another
 * server's on this home (a deploy's old and new server overlap, and each reads the journal only
 * once), so its card waits here too instead of going with the file; the store's own entries keep
 * it from being written twice (notStored). `adopt: false`: the store was cleared or removed, and
 * everything goes. Never throws: a journal left behind, or one that could not be read, stays for
 * the next write or the next start.
 */
function syncJournal(file: string, written: readonly ChatEntry[] = [], opts: { adopt?: boolean } = {}): Promise<void> {
  const path = cardsJournalPathOf(file);
  const asked = drops.get(file) ?? 0;
  return journalTurn(file, async () => {
    let onDisk: string | undefined;
    if (opts.adopt !== false) {
      let text = '';
      try { text = await fsp.readFile(path, 'utf-8'); } catch (err) { if (!isMissing(err)) throw err; }
      // The store was cleared or removed since this was asked (while it waited its turn, or during
      // the read): what the journal still holds went with it.
      if ((drops.get(file) ?? 0) === asked) {
        onDisk = text;
        const known = new Set([...(waiting.get(file)?.cards ?? []), ...written].map((card) => JSON.stringify(card)));
        const others = cardsOf(text).filter((card) => !known.has(JSON.stringify(card)));
        if (others.length) {
          const owner = owners.get(file);
          const w = waitingOf(file, owner?.agentId, owner?.conversationId);
          w.cards.push(...others);
          w.lastAt = new Date().toISOString();
          writes.ask(file, CARD_WRITE_GAP_MS);
          log.agent.info('chat store: hidden cards another server left in the journal wait for a write here', { path: file, cards: others.length });
        }
      }
    }
    const text = (waiting.get(file)?.cards ?? []).map((card) => `${JSON.stringify(card)}\n`).join('');
    // As it is already (no journal and none waiting too): nothing to write.
    if (text === onDisk) return;
    await (text ? writeTextFile(path, text, { always: true }) : fsp.unlink(path));
  }).catch((err: unknown) => {
    if (isMissing(err)) return;
    log.agent.warn('chat store: the journal of its waiting cards was not brought up to date', { path, error: errorText(err) });
  });
}

function waitingOf(file: string, agentId: string | undefined, conversationId: string | undefined): Waiting {
  let w = waiting.get(file);
  if (!w) waiting.set(file, w = { agentId, conversationId, cards: [], lastAt: '' });
  return w;
}

/**
 * Read the journal of the store at `file`, once in this process (its first read, and before its
 * first held card): the cards a process before this one left waiting wait again.
 */
export function loadWaitingCards(file: string, agentId: string | undefined, conversationId: string | undefined): Promise<void> {
  let load = loaded.get(file);
  if (!load) {
    owners.set(file, { agentId, conversationId });
    loaded.set(file, load = readJournal(file, agentId, conversationId));
  }
  return load;
}

async function readJournal(file: string, agentId: string | undefined, conversationId: string | undefined): Promise<void> {
  let text: string;
  try {
    text = await fsp.readFile(cardsJournalPathOf(file), 'utf-8');
  } catch (err) {
    if (isMissing(err)) return;
    // Not read: the next read of the store asks again, and no write takes the journal away unread (syncJournal reads it first).
    loaded.delete(file);
    if (!unreadSaid.has(file)) {
      unreadSaid.add(file);
      log.agent.warn('chat store: the journal of its waiting cards was not read; every read of the store asks again', { path: file, error: errorText(err) });
    }
    return;
  }
  unreadSaid.delete(file);
  // A card held here while the journal could not be read is in it too: it waits once.
  const here = new Set((waiting.get(file)?.cards ?? []).map((card) => JSON.stringify(card)));
  const cards = cardsOf(text).filter((card) => !here.has(JSON.stringify(card)));
  if (cards.length) {
    const w = waitingOf(file, agentId, conversationId);
    w.cards.unshift(...cards);
    w.lastAt = new Date().toISOString();
    writes.ask(file, CARD_WRITE_GAP_MS);
    log.agent.info('chat store: hidden cards of an earlier process wait for a write again', { path: file, cards: cards.length });
  }
  // A torn last line (a crash, a full disk) would join the next appended line into one that reads as no card: written again whole.
  if (text && !text.endsWith('\n')) void syncJournal(file);
}

/**
 * Keep `card` for the next write of the store at `file`; its own write comes CARD_WRITE_GAP_MS
 * after the first that waits. Resolves once its line is in the journal. A line that cannot be
 * appended: the store is written at once, as a card that never waits is, and a failure of that
 * write is the caller's (the card does not wait on).
 */
export async function holdCard(file: string, agentId: string | undefined, conversationId: string | undefined, card: ChatEntry): Promise<void> {
  await loadWaitingCards(file, agentId, conversationId);
  const w = waitingOf(file, agentId, conversationId);
  w.cards.push(card);
  w.lastAt = new Date().toISOString();
  if (w.cards.length === WAITING_MANY) {
    log.agent.warn('chat store: many hidden cards wait for a write; its writes are failing', { path: file, waiting: w.cards.length });
  }
  const line = `${JSON.stringify(card)}\n`;
  try {
    await journalTurn(file, () => fsp.appendFile(cardsJournalPathOf(file), line));
    noteDiskWrite(cardsJournalPathOf(file), Buffer.byteLength(line));
  } catch (err) {
    log.agent.warn('chat store: a hidden card\'s journal line was not appended; the store is written now', { path: file, error: errorText(err) });
    try {
      await writer!(w.agentId, w.conversationId);
    } catch (writeErr) {
      const still = waiting.get(file);
      if (still) still.cards = still.cards.filter((c) => c !== card);
      throw writeErr;
    }
    return;
  }
  if (waiting.get(file)?.cards.length) writes.ask(file, CARD_WRITE_GAP_MS);
}

/** How many cards wait for the store at `file`. */
export function waitingCardCount(file: string): number {
  return waiting.get(file)?.cards.length ?? 0;
}

/**
 * The waiting `cards` that `entries` (a store's, as read) do not hold yet. Held: an entry with the
 * same timestamp whose JSON is equal. Entries are not strictly in time order, so each one's
 * timestamp is looked up, and only those that share a card's timestamp are serialized: one set
 * lookup an entry.
 */
function notStored(cards: readonly ChatEntry[], entries: readonly ChatEntry[]): ChatEntry[] {
  const stamps = new Set(cards.map((card) => card.timestamp));
  const stored = new Set<string>();
  for (const entry of entries) if (stamps.has(entry.timestamp)) stored.add(JSON.stringify(entry));
  return stored.size ? cards.filter((card) => !stored.has(JSON.stringify(card))) : [...cards];
}

/**
 * A store a writer read, with the waiting cards after its entries: the writer adds its own after
 * them, and its write (cardsWrittenWith) is what takes them off the list. A card the store holds
 * already is off the list now, as written. Changes `store`.
 */
export function overlayForWrite<S extends ChatHistoryStore>(store: S, file: string): S {
  const w = waiting.get(file);
  if (!w?.cards.length) return store;
  const cards = notStored(w.cards, store.entries ?? []);
  if (cards.length < w.cards.length) {
    const left = new Set(cards);
    const stored = w.cards.filter((card) => !left.has(card));
    w.cards = [...cards];
    if (!cards.length) forget(file);
    void syncJournal(file, stored);
    if (!cards.length) return store;
  }
  // Copies: what a writer does to its entries never changes a card that still waits (its write may fail).
  (store.entries ??= []).push(...cards.map((card) => structuredClone(card)));
  given.set(store, cards);
  return store;
}

/** A store a reader only looks at, with the waiting cards it does not hold after its entries: a copy, the shared parse is frozen. */
export function overlayForRead<S extends Readonly<ChatHistoryStore>>(store: S, file: string): S {
  const w = waiting.get(file);
  if (!w?.cards.length) return store;
  const cards = notStored(w.cards, store.entries ?? []);
  if (!cards.length) return store;
  return { ...store, entries: [...(store.entries ?? []), ...cards], lastUpdated: w.lastAt > store.lastUpdated ? w.lastAt : store.lastUpdated };
}

/**
 * `store` was written to `file`: the waiting cards its read was given are on disk (or went where
 * the writer put them), so they are off the list, and then out of the journal.
 */
export async function cardsWrittenWith(store: object, file: string): Promise<void> {
  const cards = given.get(store);
  if (!cards) return;
  given.delete(store);
  const w = waiting.get(file);
  if (w) {
    const done = new Set(cards);
    w.cards = w.cards.filter((card) => !done.has(card));
    if (!w.cards.length) forget(file);
  }
  await syncJournal(file, cards);
}

/** The store at `file` was cleared or removed: its waiting cards and their journal go with it. */
export async function dropWaitingCards(file: string): Promise<void> {
  // A first read of the journal under way would put its cards back after this.
  await loaded.get(file)?.catch(() => {});
  drops.set(file, (drops.get(file) ?? 0) + 1);
  if (waiting.has(file)) forget(file);
  await syncJournal(file, [], { adopt: false });
}

function forget(file: string): void {
  waiting.delete(file);
  writes.drop(file);
}

/**
 * Write what waits now (the gap's write in tests, the server's stop), whatever the gap. Never
 * throws. `atStop`: the server's stop. Holding ends before the write, so a card that comes after
 * the stop began writes at once; a card the stop missed is in the journal, for the next start.
 */
export async function flushWaitingCards(atStop = false): Promise<void> {
  if (atStop) { holding = false; stopping = true; }
  try {
    for (const [file, w] of waiting) if (w.cards.length) writes.ask(file);
    await writes.flush();
    await Promise.all([...journalTurns.values()]);
  } finally {
    // A server started again in this process (tests) is held back by a later switch's stop as before.
    if (atStop) stopping = false;
  }
}

/** Tests: forget every waiting card, journal read and write clock, as a process that ended would (nothing on disk changes). */
export function _resetWaitingCardsForTesting(): void {
  waiting.clear();
  loaded.clear();
  owners.clear();
  drops.clear();
  unreadSaid.clear();
  journalTurns.clear();
  writes.clear();
  holding = false;
  stopping = false;
}
