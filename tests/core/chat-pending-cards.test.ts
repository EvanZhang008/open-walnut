/**
 * A hidden notification card waits for a write of its conversation's store instead of making one
 * (src/core/chat-pending-cards.ts, wired in src/core/chat-history.ts).
 *
 * 2026-12-10, a live server: the main conversation was 4.7 MB and the only entries it gained in
 * twelve hours were hidden triage cards, 6 to 22 an hour, each one a write of the whole file.
 *
 * Pinned:
 *   - hidden cards write nothing, and every reader here reads them at once, in order;
 *   - the next write of the store by any writer holds them once, before that writer's own entries;
 *   - else one write CARD_WRITE_GAP_MS after the first waiting card carries all of them;
 *   - a write that fails keeps them, and a change made to the file from outside is kept;
 *   - clearing or deleting the conversation drops them; a visible card still writes at once;
 *   - the server's stop writes them, also under a leader switch's stop, where the gap's own write is not made;
 *   - a crash loses none: each waiting card is a line in a journal beside the store, read again by
 *     the next process, and a card the store already holds is never written twice;
 *   - only a server holds cards, from its start to its stop: any other process writes each at once.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-pending-cards'));

import { WALNUT_HOME, conversationFile } from '../../src/constants.js';
import * as chatHistory from '../../src/core/chat-history.js';
import { createConversation, deleteConversation, getMainConversationId } from '../../src/core/conversations.js';
import { ARCHIVED_SOURCES, ARCHIVE_AFTER_MS, ARCHIVE_BATCH, archivePathOf, isHiddenCard } from '../../src/core/chat-archive.js';
import {
  CARD_WRITE_GAP_MS, _resetWaitingCardsForTesting, cardsJournalPathOf, cardsWrittenWith, dropWaitingCards, flushWaitingCards, holdCard, loadWaitingCards, overlayForWrite,
  startHoldingCards, waitingCardCount,
} from '../../src/core/chat-pending-cards.js';
import { _resetJsonKeptForTesting } from '../../src/utils/json-kept.js';
import { log } from '../../src/logging/index.js';
import type { ChatEntry, ChatHistoryStore } from '../../src/core/types.js';

let mainId: string;
let file: string;

const onDisk = (at = file): ChatHistoryStore => JSON.parse(fs.readFileSync(at, 'utf8')) as ChatHistoryStore;
const diskTexts = (at = file): unknown[] => (onDisk(at).entries ?? []).map((e) => e.content);
/** A write replaces the file (a rename): the same inode is a file nobody wrote. */
const inode = () => fs.statSync(file).ino;
/** The journal's cards, a line each; none when there is no journal. */
const journalTexts = (at = file): unknown[] => {
  const path = cardsJournalPathOf(at);
  if (!fs.existsSync(path)) return [];
  return fs.readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as ChatEntry).content);
};
const hasJournal = (at = file): boolean => fs.existsSync(cardsJournalPathOf(at));
/** The process ends without its stop: memory is gone, the files stay, and a server starts on them. */
const crashAndStartAgain = (): void => {
  _resetWaitingCardsForTesting();
  _resetJsonKeptForTesting();
  startHoldingCards();
};
const hidden = (content: string, conversationId = mainId, source: ChatEntry['source'] = 'triage') => chatHistory.addNotification({
  role: 'assistant', content, source, notification: true, taskId: 'task-3', agentId: 'general', conversationId,
});
const visible = (content: string) => chatHistory.addNotification({
  role: 'user', content, source: 'cron', notification: true, agentId: 'general', conversationId: mainId,
});
/** What the console's history reads, oldest first. */
const shown = async (conversationId = mainId): Promise<unknown[]> =>
  (await chatHistory.getDisplayEntries(1, 500, 'general', conversationId)).messages.map((m) => m.content);

beforeEach(async () => {
  _resetWaitingCardsForTesting();
  _resetJsonKeptForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  mainId = await getMainConversationId('general');
  file = conversationFile('general', mainId);
  // A first visible write, so the store is a file with an entry in it.
  await visible('first');
  // A server: its hidden cards wait.
  startHoldingCards();
});

afterAll(async () => {
  _resetWaitingCardsForTesting();
  _resetJsonKeptForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('a hidden card waits for a write', () => {
  it('hidden cards write nothing, and every reader reads them at once, in order', async () => {
    const before = inode();
    await hidden('card 1');
    await hidden('card 2', mainId, 'session');
    await hidden('card 3', mainId, 'subagent');
    expect(inode()).toBe(before);
    expect(diskTexts()).toEqual(['first']);
    expect(waitingCardCount(file)).toBe(3);
    expect(await shown()).toEqual(['first', 'card 1', 'card 2', 'card 3']);
    // A task's triage history (newest first) holds the triage card, counted.
    const triage = await chatHistory.getTriageEntries(50, 'task-3', 'general', mainId);
    expect(triage.entries.map((e) => e.content)).toEqual(['card 1']);
    expect(triage.total).toBe(1);
  });

  it('every source the archive may hold waits, and no other does', async () => {
    for (const source of ARCHIVED_SOURCES) {
      expect(isHiddenCard({ tag: 'ui', role: 'assistant', content: 'x', timestamp: new Date().toISOString(), source: source as ChatEntry['source'], notification: true })).toBe(true);
    }
    const before = inode();
    for (const source of ARCHIVED_SOURCES) await hidden(`card of ${source}`, mainId, source as ChatEntry['source']);
    expect(inode()).toBe(before);
    expect(waitingCardCount(file)).toBe(ARCHIVED_SOURCES.size);
    // A visible card (a source the phone shows) and a hidden source's line that is no notification write at once.
    await visible('cron card');
    const afterVisible = inode();
    expect(afterVisible).not.toBe(before);
    await chatHistory.addNotification({ role: 'assistant', content: 'a triage line shown as a message', source: 'triage', agentId: 'general', conversationId: mainId });
    expect(inode()).not.toBe(afterVisible);
    expect(waitingCardCount(file)).toBe(0);
  });

  it('the next write of the store holds them once, before the writer\'s own entries', async () => {
    await hidden('card 1');
    await hidden('card 2');
    await chatHistory.addAIMessages([{ role: 'user', content: 'a question' }, { role: 'assistant', content: 'an answer' }], { agentId: 'general', conversationId: mainId });
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'a question', 'an answer']);
    expect(waitingCardCount(file)).toBe(0);
    // Read once too, and a later write does not write them again.
    await vi.waitFor(async () => expect(await shown()).toEqual(['first', 'card 1', 'card 2', 'a question', 'an answer']));
    await visible('later');
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'a question', 'an answer', 'later']);
    // Nothing waits: the flush (the gap's, the stop's) writes nothing.
    const written = inode();
    await flushWaitingCards(true);
    expect(inode()).toBe(written);
  });

  it('one write CARD_WRITE_GAP_MS after the first waiting card carries all of them', async () => {
    const timers = vi.spyOn(globalThis, 'setTimeout');
    let armed: Array<() => void>;
    try {
      await hidden('card 1');
      await hidden('card 2');
      await hidden('card 3');
      armed = timers.mock.calls.filter((c) => c[1] === CARD_WRITE_GAP_MS).map((c) => c[0] as () => void);
    } finally {
      timers.mockRestore();
    }
    expect(CARD_WRITE_GAP_MS).toBeGreaterThanOrEqual(5 * 60_000);
    expect(armed).toHaveLength(1);
    const before = inode();
    armed[0]();
    await vi.waitFor(() => expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'card 3']));
    expect(inode()).not.toBe(before);
    expect(waitingCardCount(file)).toBe(0);
    await vi.waitFor(async () => expect(await shown()).toEqual(['first', 'card 1', 'card 2', 'card 3']));
  });

  it('a card that arrives after a writer read the store waits for the next write: that write takes off only the cards its read held', async () => {
    // Which of the two comes first under the store's lock is not this test's to say, so the two
    // steps a writer takes (chat-history.ts readStore, then writeStore) are taken here by hand.
    const card = (content: string): ChatEntry => ({ tag: 'ui', role: 'assistant', content, timestamp: new Date().toISOString(), source: 'triage', notification: true });
    const other = `${file}.other`;
    await holdCard(other, 'general', 'conv-other', card('card 1'));
    const read = overlayForWrite({ version: 2, lastUpdated: '', compactionCount: 0, compactionSummary: null, entries: [] } as ChatHistoryStore, other);
    expect(read.entries!.map((e) => e.content)).toEqual(['card 1']);
    await holdCard(other, 'general', 'conv-other', card('card 2'));
    expect(journalTexts(other)).toEqual(['card 1', 'card 2']);
    // A store that was not read with the cards takes none off; the one that was takes its own.
    await cardsWrittenWith({}, other);
    expect(waitingCardCount(other)).toBe(2);
    await cardsWrittenWith(read, other);
    expect(waitingCardCount(other)).toBe(1);
    // The journal is written again with the one that still waits.
    expect(journalTexts(other)).toEqual(['card 2']);
    const next = overlayForWrite({ version: 2, lastUpdated: '', compactionCount: 0, compactionSummary: null, entries: [] } as ChatHistoryStore, other);
    expect(next.entries!.map((e) => e.content)).toEqual(['card 2']);
    // The same store written twice (a writer that writes again) takes nothing more.
    await cardsWrittenWith(read, other);
    expect(waitingCardCount(other)).toBe(1);
    await cardsWrittenWith(next, other);
    expect(waitingCardCount(other)).toBe(0);
    expect(hasJournal(other)).toBe(false);
  });

  it('a hidden card and a visible write asked together both reach the file, the card once', async () => {
    await hidden('card 1');
    const write = chatHistory.addAIMessages([{ role: 'user', content: 'a question' }], { agentId: 'general', conversationId: mainId });
    await hidden('card 2');
    await write;
    await flushWaitingCards();
    expect([...diskTexts()].sort()).toEqual(['a question', 'card 1', 'card 2', 'first']);
    expect(diskTexts().indexOf('card 1')).toBeLessThan(diskTexts().indexOf('a question'));
    expect(waitingCardCount(file)).toBe(0);
  });

  it('a write that fails keeps the cards, and the next write has them once', async () => {
    await hidden('card 1');
    const kept = fs.readFileSync(file);
    // A directory where the file belongs: the write's rename is refused.
    fs.rmSync(file);
    fs.mkdirSync(file);
    fs.writeFileSync(`${file}/in-the-way`, 'x');
    await flushWaitingCards();
    expect(waitingCardCount(file)).toBe(1);
    await hidden('card 2');
    fs.rmSync(file, { recursive: true });
    fs.writeFileSync(file, kept);
    _resetJsonKeptForTesting();
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    expect(waitingCardCount(file)).toBe(0);
  });

  it('a change made to the file from outside while cards wait is kept: they are added to the file as it is then', async () => {
    await hidden('card 1');
    const outside = onDisk();
    outside.entries!.push({ tag: 'ui', role: 'user', content: 'written by another hand', timestamp: new Date().toISOString(), source: 'cron', notification: true });
    fs.writeFileSync(file, JSON.stringify(outside));
    await vi.waitFor(async () => expect(await shown()).toEqual(['first', 'written by another hand', 'card 1']));
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'written by another hand', 'card 1']);
  });

  it('clearing the conversation drops its waiting cards, as it drops the stored ones', async () => {
    await hidden('card 1');
    expect(hasJournal()).toBe(true);
    await chatHistory.clear('general', mainId);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
    expect(await shown()).toEqual([]);
    await flushWaitingCards(true);
    expect(diskTexts()).toEqual([]);
  });

  it('deleting a conversation drops its waiting cards: no write brings its file back', async () => {
    const other = await createConversation('general', 'Another');
    const otherFile = conversationFile('general', other.id);
    await hidden('card of the other', other.id);
    await hidden('card of main');
    expect(waitingCardCount(otherFile)).toBe(1);
    expect(hasJournal(otherFile)).toBe(true);
    await deleteConversation('general', other.id);
    expect(waitingCardCount(otherFile)).toBe(0);
    expect(hasJournal(otherFile)).toBe(false);
    await flushWaitingCards(true);
    expect(fs.existsSync(otherFile)).toBe(false);
    // The other conversation's cards were its own: main's are written.
    expect(diskTexts()).toEqual(['first', 'card of main']);
  });

  it('compaction keeps the waiting cards: they are after its boundary', async () => {
    for (let i = 0; i < 14; i++) {
      await chatHistory.addAIMessages([{ role: 'user', content: `question ${i}` }, { role: 'assistant', content: `answer ${i}` }], { agentId: 'general', conversationId: mainId });
    }
    await hidden('card 1');
    const result = await chatHistory.compact(async () => 'a summary', undefined, 'general', mainId);
    expect(result?.summary).toBe('a summary');
    expect(diskTexts().at(-1)).toBe('card 1');
    expect(diskTexts().filter((t) => t === 'card 1')).toHaveLength(1);
    expect(waitingCardCount(file)).toBe(0);
  });
});

describe('the server\'s stop and a leader switch', () => {
  it('the stop writes what waits, under a leader switch\'s stop too, where the gap\'s own write is not made', async () => {
    const { stopLeaderClocks, resumeLeaderClocks } = await import('../../src/lib/leader-clocks.js');
    await hidden('card 1');
    stopLeaderClocks();
    try {
      const before = inode();
      // The write held back is asked for again, CARD_WRITE_GAP_MS on.
      const timers = vi.spyOn(globalThis, 'setTimeout');
      try {
        await flushWaitingCards();
        expect(timers.mock.calls.filter((c) => c[1] === CARD_WRITE_GAP_MS)).toHaveLength(1);
      } finally {
        timers.mockRestore();
      }
      expect(inode()).toBe(before);
      expect(waitingCardCount(file)).toBe(1);
      expect(await shown()).toEqual(['first', 'card 1']);
      await flushWaitingCards(true);
      expect(diskTexts()).toEqual(['first', 'card 1']);
      // A server started again in this process is held back as before: the stop's leave does not last.
      startHoldingCards();
      await hidden('card 2');
      const after = inode();
      await flushWaitingCards();
      expect(inode()).toBe(after);
    } finally { resumeLeaderClocks(); }
  });

  it('the stop\'s step in the server writes them', () => {
    const server = fs.readFileSync('src/web/server.ts', 'utf8');
    const step = server.slice(server.indexOf("shutdownStep('waiting chat cards'"));
    expect(step.slice(0, step.indexOf('budgetMs'))).toContain('flushWaitingCards(true)');
  });

  it('every hidden card the server adds goes through addNotification, the one place that holds it', () => {
    // A new writer that pushes a hidden card into a store itself would write the whole file for it again.
    const source = fs.readFileSync('src/core/chat-history.ts', 'utf8');
    expect(source.match(/holdCard\(/g)).toHaveLength(1);
    expect(source.slice(source.indexOf('export async function addNotification'), source.indexOf('export async function getTriageEntries'))).toContain('cardMayWait(entry)');
  });
});

describe('the journal beside the store: a crash loses no card', () => {
  const card = (content: string, timestamp = new Date().toISOString()): ChatEntry => ({ tag: 'ui', role: 'assistant', content, timestamp, source: 'triage', notification: true, taskId: 'task-3' });
  const lines = (...cards: ChatEntry[]): string => cards.map((c) => `${JSON.stringify(c)}\n`).join('');

  it('a held card is a line in the journal, and the store is not written', async () => {
    const before = inode();
    await hidden('card 1');
    await hidden('card 2');
    expect(journalTexts()).toEqual(['card 1', 'card 2']);
    expect(cardsJournalPathOf(file)).toBe(`${file.slice(0, -'.json'.length)}.cards.jsonl`);
    expect(inode()).toBe(before);
    expect(diskTexts()).toEqual(['first']);
  });

  it('after a crash the cards are read again at once, and written once', async () => {
    await hidden('card 1');
    await hidden('card 2');
    const before = inode();
    crashAndStartAgain();
    expect(waitingCardCount(file)).toBe(0);
    // The first read of the store reads its journal.
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    expect(waitingCardCount(file)).toBe(2);
    expect(inode()).toBe(before);
    // A card held after the start is behind the ones read, and the journal's lines stay one each.
    await hidden('card 3');
    expect(journalTexts()).toEqual(['card 1', 'card 2', 'card 3']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'card 3']);
    expect(hasJournal()).toBe(false);
    const written = inode();
    await flushWaitingCards(true);
    expect(inode()).toBe(written);
    await vi.waitFor(async () => expect(await shown()).toEqual(['first', 'card 1', 'card 2', 'card 3']));
  });

  it('a card held first thing after a crash waits behind the journal\'s, which are not read twice', async () => {
    await hidden('card 1');
    crashAndStartAgain();
    await hidden('card 2');
    expect(waitingCardCount(file)).toBe(2);
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
  });

  it('a journal whose cards the store already holds (a crash after the store\'s write) doubles nothing, and the journal goes', async () => {
    await hidden('card 1');
    await hidden('card 2');
    const journal = fs.readFileSync(cardsJournalPathOf(file), 'utf8');
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    // The crash came before the journal's removal: it is still there.
    fs.writeFileSync(cardsJournalPathOf(file), journal);
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    const before = inode();
    await flushWaitingCards();
    expect(inode()).toBe(before);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
    // A writer's own read takes them off too: its write holds each once.
    fs.writeFileSync(cardsJournalPathOf(file), journal);
    crashAndStartAgain();
    await visible('later');
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'later']);
    await vi.waitFor(() => expect(hasJournal()).toBe(false));
  });

  it('a journal that holds one written card and one not writes only the one the store lacks', async () => {
    await hidden('card 1');
    const journal = fs.readFileSync(cardsJournalPathOf(file), 'utf8');
    await flushWaitingCards();
    fs.writeFileSync(cardsJournalPathOf(file), journal + lines(card('card 2')));
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    expect(hasJournal()).toBe(false);
  });

  it('a torn last line is ignored, and a line that is no card is skipped', async () => {
    fs.writeFileSync(cardsJournalPathOf(file), `${lines(card('card 1'))}not a card\n${lines(card('card 2'))}${JSON.stringify(card('torn')).slice(0, 40)}`);
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    expect(hasJournal()).toBe(false);
  });

  it('the journal is gone after the write that carried its cards', async () => {
    await hidden('card 1');
    expect(hasJournal()).toBe(true);
    await visible('later');
    expect(diskTexts()).toEqual(['first', 'card 1', 'later']);
    expect(hasJournal()).toBe(false);
    // The next card starts a new one.
    await hidden('card 2');
    expect(journalTexts()).toEqual(['card 2']);
  });

  it('an append that fails writes the store at once', async () => {
    // A directory where the journal belongs: the append is refused.
    fs.mkdirSync(cardsJournalPathOf(file));
    fs.writeFileSync(`${cardsJournalPathOf(file)}/in-the-way`, 'x');
    const before = inode();
    await hidden('card 1');
    expect(inode()).not.toBe(before);
    expect(diskTexts()).toEqual(['first', 'card 1']);
    expect(waitingCardCount(file)).toBe(0);
  });

  it('cards another server on this home wrote meanwhile are not doubled', async () => {
    await hidden('card 1');
    await hidden('card 2');
    // The other server read the journal and wrote its first card with a message of its own.
    const outside = onDisk();
    const first = JSON.parse(fs.readFileSync(cardsJournalPathOf(file), 'utf8').split('\n')[0]!) as ChatEntry;
    outside.entries!.push(first, { tag: 'ui', role: 'user', content: 'written by the other server', timestamp: new Date().toISOString(), source: 'cron', notification: true });
    fs.writeFileSync(file, JSON.stringify(outside));
    await vi.waitFor(async () => expect(await shown()).toEqual(['first', 'card 1', 'written by the other server', 'card 2']));
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'written by the other server', 'card 2']);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });

  it('a line another server appended after this one read the journal is kept: its card waits here, and is written once', async () => {
    await hidden('card 1');
    // A deploy's other server on this home holds a card of its own: a line this process never read.
    fs.appendFileSync(cardsJournalPathOf(file), lines(card('theirs')));
    // This write carries card 1 and brings the journal up to date: the other's line is not taken away.
    await visible('later');
    expect(diskTexts()).toEqual(['first', 'card 1', 'later']);
    expect(journalTexts()).toEqual(['theirs']);
    expect(waitingCardCount(file)).toBe(1);
    expect(await shown()).toEqual(['first', 'card 1', 'later', 'theirs']);
    // The other server is killed before its write: this one's write holds its card.
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'later', 'theirs']);
    expect(hasJournal()).toBe(false);
  });

  it('a line another server appended, whose card it then wrote itself, is not doubled', async () => {
    await hidden('card 1');
    const theirs = card('theirs');
    fs.appendFileSync(cardsJournalPathOf(file), lines(theirs));
    await visible('later');
    expect(waitingCardCount(file)).toBe(1);
    // The other server's own write put its card in the store.
    const outside = onDisk();
    outside.entries!.push(theirs);
    fs.writeFileSync(file, JSON.stringify(outside));
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'later', 'theirs']);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });

  it('a journal that could not be read is read at the next read, and no write takes it away unread', async () => {
    const journal = cardsJournalPathOf(file);
    fs.writeFileSync(journal, lines(card('card 1')));
    crashAndStartAgain();
    const read = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    const failing = vi.spyOn(fsp, 'readFile').mockImplementation(((path: unknown, ...rest: unknown[]) => (String(path) === journal
      ? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }))
      : read(path, ...rest))) as typeof fsp.readFile);
    try {
      expect(await shown()).toEqual(['first']);
      // A card held and written meanwhile: its write would have removed the journal as "none wait".
      await hidden('card 2');
      await visible('later');
      expect(diskTexts()).toEqual(['first', 'card 2', 'later']);
      expect(journalTexts()).toEqual(['card 1', 'card 2']);
    } finally {
      failing.mockRestore();
    }
    // Readable again: the next read of the store reads it, and the card the store holds is not doubled.
    expect(await shown()).toEqual(['first', 'card 2', 'later', 'card 1']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 2', 'later', 'card 1']);
    expect(hasJournal()).toBe(false);
  });

  it('a card held while the journal could not be read waits once after it is read, and the failed read is said once', async () => {
    const journal = cardsJournalPathOf(file);
    fs.writeFileSync(journal, lines(card('card 1')));
    crashAndStartAgain();
    const read = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    const failing = vi.spyOn(fsp, 'readFile').mockImplementation(((path: unknown, ...rest: unknown[]) => (String(path) === journal
      ? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' }))
      : read(path, ...rest))) as typeof fsp.readFile);
    const warned = vi.spyOn(log.agent, 'warn');
    try {
      expect(await shown()).toEqual(['first']);
      await hidden('card 2');
      expect(await shown()).toEqual(['first', 'card 2']);
      expect(warned.mock.calls.filter(([message]) => String(message).includes('was not read'))).toHaveLength(1);
    } finally {
      failing.mockRestore();
      warned.mockRestore();
    }
    // The journal holds card 2's line too: read now, it is the card that already waits here.
    expect(journalTexts()).toEqual(['card 1', 'card 2']);
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
    expect(waitingCardCount(file)).toBe(2);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    expect(hasJournal()).toBe(false);
  });

  it('a journal step asked before the store was cleared takes no card back from the journal', async () => {
    const journal = cardsJournalPathOf(file);
    // A torn last line: the load asks for the journal to be written again whole.
    fs.writeFileSync(journal, `${lines(card('card 1'))}${JSON.stringify(card('torn')).slice(0, 40)}`);
    crashAndStartAgain();
    await loadWaitingCards(file, 'general', mainId);
    expect(waitingCardCount(file)).toBe(1);
    // Cleared before that step's read of the journal came back.
    await dropWaitingCards(file);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
    expect(await shown()).toEqual(['first']);
  });

  it('a torn last line is taken out at the load, so the next card\'s line is whole', async () => {
    const journal = cardsJournalPathOf(file);
    fs.writeFileSync(journal, `${lines(card('card 1'))}${JSON.stringify(card('torn')).slice(0, 40)}`);
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1']);
    await hidden('card 2');
    // Every line parses (journalTexts): the new one is not joined to the torn one.
    expect(fs.readFileSync(journal, 'utf8').endsWith('\n')).toBe(true);
    expect(journalTexts()).toEqual(['card 1', 'card 2']);
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1', 'card 2']);
  });

  it('a line that is no hidden card (null, a number, a visible entry) is skipped, and reads go on', async () => {
    fs.writeFileSync(cardsJournalPathOf(file), `null\n7\n${JSON.stringify({ tag: 'ui', role: 'user', content: 'visible', timestamp: new Date().toISOString() })}\n${lines(card('card 1'))}`);
    crashAndStartAgain();
    expect(await shown()).toEqual(['first', 'card 1']);
    expect(await shown()).toEqual(['first', 'card 1']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1']);
    expect(hasJournal()).toBe(false);
  });

  it('a write that carries the cards and moves old cards to the archive keeps both', async () => {
    const old = new Date(Date.now() - ARCHIVE_AFTER_MS - 60_000).toISOString();
    const outside = onDisk();
    outside.entries!.push(...Array.from({ length: ARCHIVE_BATCH }, (_, n) => card(`old ${n}`, old)));
    fs.writeFileSync(file, JSON.stringify(outside));
    await hidden('card 1');
    await visible('later');
    expect(diskTexts()).toEqual(['first', 'card 1', 'later']);
    expect(fs.readFileSync(archivePathOf(file), 'utf8').split('\n').filter(Boolean)).toHaveLength(ARCHIVE_BATCH);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });

  it('what a writer does to the entries it was given does not change a card that still waits', async () => {
    await hidden('card 1');
    // A writer's read, whose write never comes: the entry it changed was its own copy.
    const read = overlayForWrite({ ...onDisk() }, file);
    read.entries!.at(-1)!.content = 'changed by the writer';
    expect(await shown()).toEqual(['first', 'card 1']);
    await flushWaitingCards();
    expect(diskTexts()).toEqual(['first', 'card 1']);
  });

  it('a card the other server wrote whole leaves nothing to write: the store is not written again', async () => {
    await hidden('card 1');
    const outside = onDisk();
    outside.entries!.push(JSON.parse(fs.readFileSync(cardsJournalPathOf(file), 'utf8')) as ChatEntry);
    fs.writeFileSync(file, JSON.stringify(outside));
    const before = inode();
    await flushWaitingCards();
    expect(inode()).toBe(before);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });
});

describe('only a server holds cards, from its start to its stop', () => {
  it('with holding off (a process that is no server) a hidden card writes at once, and no journal is made', async () => {
    _resetWaitingCardsForTesting();
    const before = inode();
    await hidden('card 1');
    expect(inode()).not.toBe(before);
    expect(diskTexts()).toEqual(['first', 'card 1']);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });

  it('a process that is no server still reads a journal a server left, and its write carries the cards', async () => {
    await hidden('card 1');
    _resetWaitingCardsForTesting();
    _resetJsonKeptForTesting();
    expect(await shown()).toEqual(['first', 'card 1']);
    await hidden('card 2');
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    expect(hasJournal()).toBe(false);
  });

  it('after the stop\'s flush began a new card writes at once', async () => {
    await hidden('card 1');
    const stop = flushWaitingCards(true);
    // Asked while the stop still writes: it is not held.
    await hidden('card 2');
    expect(diskTexts()).toContain('card 2');
    await stop;
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2']);
    const before = inode();
    await hidden('card 3');
    expect(inode()).not.toBe(before);
    expect(diskTexts()).toEqual(['first', 'card 1', 'card 2', 'card 3']);
    expect(waitingCardCount(file)).toBe(0);
    expect(hasJournal()).toBe(false);
  });

  it('a write that fails is asked for again, CARD_WRITE_GAP_MS on, and that write carries the cards', async () => {
    await hidden('card 1');
    const kept = fs.readFileSync(file);
    // A directory where the file belongs: the write's rename is refused.
    fs.rmSync(file);
    fs.mkdirSync(file);
    fs.writeFileSync(`${file}/in-the-way`, 'x');
    const timers = vi.spyOn(globalThis, 'setTimeout');
    let armed: Array<() => void>;
    try {
      await flushWaitingCards();
      armed = timers.mock.calls.filter((c) => c[1] === CARD_WRITE_GAP_MS).map((c) => c[0] as () => void);
    } finally {
      timers.mockRestore();
    }
    expect(armed).toHaveLength(1);
    expect(waitingCardCount(file)).toBe(1);
    expect(journalTexts()).toEqual(['card 1']);
    fs.rmSync(file, { recursive: true });
    fs.writeFileSync(file, kept);
    _resetJsonKeptForTesting();
    armed[0]!();
    await vi.waitFor(() => expect(diskTexts()).toEqual(['first', 'card 1']));
    await vi.waitFor(() => expect(hasJournal()).toBe(false));
    expect(waitingCardCount(file)).toBe(0);
  });

  it('two conversations with waiting cards are both written by one flush', async () => {
    const other = await createConversation('general', 'Another');
    const otherFile = conversationFile('general', other.id);
    await hidden('card of main');
    await hidden('card of the other', other.id);
    await hidden('second of the other', other.id);
    expect(journalTexts(otherFile)).toEqual(['card of the other', 'second of the other']);
    await flushWaitingCards(true);
    expect(diskTexts()).toEqual(['first', 'card of main']);
    expect(diskTexts(otherFile)).toEqual(['card of the other', 'second of the other']);
    expect(hasJournal()).toBe(false);
    expect(hasJournal(otherFile)).toBe(false);
  });

  it('the server turns holding on at its start, and its stop\'s step comes right after the http close', () => {
    const server = fs.readFileSync('src/web/server.ts', 'utf8');
    const start = server.slice(server.indexOf('export async function startServer('));
    expect(start.slice(0, start.indexOf('bootCompleted = false'))).toContain('startHoldingCards()');
    const afterClose = server.slice(server.indexOf("await shutdownStep('http close'"));
    const next = afterClose.slice(afterClose.indexOf('await shutdownStep(', 10));
    expect(next.startsWith("await shutdownStep('waiting chat cards'")).toBe(true);
  });

  it('the journal stays out of the data home\'s git sync, in a new home and in one that predates it', () => {
    // Conversations are synced through git: another machine that pulled the journal would load its
    // cards and write them into its own copy of the store.
    const sync = fs.readFileSync('src/integrations/git-sync.ts', 'utf8');
    const line = 'conversations/**/*.cards.jsonl';
    const template = sync.slice(sync.indexOf('const GITIGNORE_BODY'), sync.indexOf('export const GITIGNORE_CONTENT'));
    expect(template.split('\n')).toContain(line);
    const extra = sync.slice(sync.indexOf('const EXTRA_IGNORE_PATTERNS = ['));
    expect(extra.slice(0, extra.indexOf('];'))).toContain(`'${line}'`);
    expect(cardsJournalPathOf('/home/conversations/general/conv-1.json')).toBe('/home/conversations/general/conv-1.cards.jsonl');
  });
});
