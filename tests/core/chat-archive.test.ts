/**
 * Old hidden notification cards leave a conversation's store for the archive beside it, and
 * every reader of the whole history reads the same as before (core/chat-archive.ts).
 *
 * 2026-12-01 on the Mac: the main conversation was 19.3 MB, 16,698 of its 17,319 entries triage
 * cards, about 300 more a day; each new card parsed and rewrote the whole file.
 *
 * Pinned:
 *   - a batch of old hidden cards moves; model entries, visible cards and the last week stay;
 *   - every page of the console's history and a task's triage history read the same after;
 *   - a roll cut short by a crash neither loses nor doubles a card; an archive with no mark
 *     (a cleared store) reads as empty, one shorter than its mark is counted again;
 *   - compaction drops the archived cards before its boundary;
 *   - clearing or deleting a conversation removes its archive;
 *   - every source the archive may hold is one the phone API hides, so its message ids hold.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';
import { quotedStrings } from '../helpers/source-literals.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-chat-archive'));

import { WALNUT_HOME, conversationFile } from '../../src/constants.js';
import * as chatHistory from '../../src/core/chat-history.js';
import { createConversation, deleteConversation, getMainConversationId } from '../../src/core/conversations.js';
import { ARCHIVED_SOURCES, ARCHIVE_BATCH, archivePathOf, trimArchiveBefore } from '../../src/core/chat-archive.js';
import { writeJsonFile, readJsonFile } from '../../src/utils/fs.js';
import { _resetJsonKeptForTesting } from '../../src/utils/json-kept.js';
import type { ChatEntry, ChatHistoryStore } from '../../src/core/types.js';

const ROOT = path.resolve(__dirname, '../..');
const DAY = 24 * 60 * 60_000;
const settle = () => new Promise((r) => setTimeout(r, 150));

let mainId: string;
let file: string;

/**
 * A history like the Mac's: model turns early on, then many triage cards for a few tasks, with
 * visible cron cards among them, then a few recent cards. Times strictly increase.
 */
function history(oldCards: number, recentCards: number): ChatEntry[] {
  const out: ChatEntry[] = [];
  let at = Date.now() - 60 * DAY;
  const next = () => new Date(at += 60_000).toISOString();
  for (let i = 0; i < 30; i++) {
    out.push({ tag: 'ai', role: 'user', content: `question ${i}`, timestamp: next(), turnId: `turn-${i}` });
    out.push({ tag: 'ai', role: 'assistant', content: [{ type: 'text', text: `answer ${i}` }], timestamp: next() });
  }
  for (let i = 0; i < oldCards; i++) {
    out.push({ tag: 'ui', role: 'assistant', content: `**Triage** card ${i}`, timestamp: next(), source: 'triage', notification: true, taskId: `task-${i % 7}` });
    if (i % 40 === 0) out.push({ tag: 'ui', role: 'user', content: `cron result ${i}`, timestamp: next(), source: 'cron', notification: true });
    if (i % 90 === 0) out.push({ tag: 'ui', role: 'assistant', content: `session card ${i}`, timestamp: next(), source: 'session', notification: true, taskId: 'task-1' });
  }
  at = Date.now() - 2 * DAY;
  for (let i = 0; i < recentCards; i++) {
    out.push({ tag: 'ui', role: 'assistant', content: `**Triage** recent ${i}`, timestamp: next(), source: 'triage', notification: true, taskId: `task-${i % 7}` });
    // Recent model turns with a tool call, whose tool_result-only entry is no message of its
    // own, and an error card that never counts: both sit where pages are cut.
    if (i % 11 === 0) {
      out.push({ tag: 'ai', role: 'assistant', content: [{ type: 'tool_use', id: `tu-${i}`, name: 'search', input: {} }], timestamp: next() });
      out.push({ tag: 'ai', role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${i}`, content: 'ok' }], timestamp: next() });
    }
    if (i % 17 === 0) out.push({ tag: 'ui', role: 'assistant', content: `error ${i}`, timestamp: next(), source: 'agent-error', notification: true });
  }
  return out;
}

async function seed(entries: ChatEntry[], extra: Partial<ChatHistoryStore> = {}): Promise<void> {
  await writeJsonFile(file, { version: 2, lastUpdated: new Date().toISOString(), compactionCount: 0, compactionSummary: null, entries, ...extra });
  await settle();
  _resetJsonKeptForTesting();
}

/** Old triage cards dated after `afterMs`, still older than the archive age. */
function oldCards(n: number, afterMs: number, tag: string): ChatEntry[] {
  return Array.from({ length: n }, (_, i) => ({
    tag: 'ui' as const, role: 'assistant' as const, content: `**Triage** ${tag} ${i}`,
    timestamp: new Date(afterMs + (i + 1) * 1000).toISOString(), source: 'triage' as const, notification: true, taskId: 'task-9',
  }));
}

const store = () => readJsonFile<ChatHistoryStore>(file, null as unknown as ChatHistoryStore);
const key = (e: ChatEntry) => `${e.timestamp}|${e.source ?? ''}|${typeof e.content === 'string' ? e.content : JSON.stringify(e.content)}`;
const notify = (content: string) => chatHistory.addNotification({
  role: 'assistant', content, source: 'triage', notification: true, taskId: 'task-3', agentId: 'general', conversationId: mainId,
});

beforeEach(async () => {
  _resetJsonKeptForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  mainId = await getMainConversationId('general');
  file = conversationFile('general', mainId);
});

afterAll(async () => {
  _resetJsonKeptForTesting();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('old hidden cards move to the archive', () => {
  it('a write moves a batch of old hidden cards and keeps model entries, visible cards and the last week', async () => {
    const entries = history(ARCHIVE_BATCH + 100, 40);
    await seed(entries);
    await notify('new card');

    const after = await store();
    const kept = after.entries!;
    expect(kept.some((e) => e.source === 'triage' && e.content.toString().startsWith('**Triage** card'))).toBe(false);
    expect(kept.filter((e) => e.tag === 'ai')).toHaveLength(entries.filter((e) => e.tag === 'ai').length);
    expect(kept.filter((e) => e.source === 'cron')).toHaveLength(entries.filter((e) => e.source === 'cron').length);
    expect(kept.filter((e) => typeof e.content === 'string' && e.content.startsWith('**Triage** recent'))).toHaveLength(40);
    const moved = entries.length + 1 - kept.length;
    expect(after.archive).toMatchObject({ count: moved, triage: ARCHIVE_BATCH + 100 });
    expect(Object.values(after.archive!.triageByTask).reduce((a, b) => a + b, 0)).toBe(ARCHIVE_BATCH + 100);
    const lines = (await fs.readFile(archivePathOf(file), 'utf-8')).trim().split('\n');
    expect(lines).toHaveLength(moved);
    expect((await fs.stat(archivePathOf(file))).size).toBe(after.archive!.bytes);
  });

  it('fewer than a batch due moves nothing', async () => {
    await seed(history(ARCHIVE_BATCH - 50, 5));
    await notify('new card');
    expect((await store()).archive).toBeUndefined();
    await expect(fs.stat(archivePathOf(file))).rejects.toThrow();
  });

  it('every page of the history and every triage history read the same after the move', async () => {
    const entries = history(ARCHIVE_BATCH * 2 + 37, 250);
    await seed(entries);
    await notify('new card');
    const whole = [...entries, (await store()).entries!.at(-1)!];
    expect((await store()).archive?.count).toBeGreaterThan(ARCHIVE_BATCH);
    _resetJsonKeptForTesting();

    for (const pageSize of [100, 37, 7, 1, 23]) {
      const expectedPages = chatHistory.pageDisplayEntries(whole, 1, pageSize).pagination.totalPages;
      for (let page = 1; page <= expectedPages + 1; page++) {
        const want = chatHistory.pageDisplayEntries(whole, page, pageSize);
        const got = await chatHistory.getDisplayEntries(page, pageSize, 'general', mainId);
        expect(got.pagination).toEqual(want.pagination);
        expect(got.messages.map(key)).toEqual(want.messages.map(key));
      }
    }
    const all = await chatHistory.getDisplayEntries(1, Number.MAX_SAFE_INTEGER, 'general', mainId);
    expect(all.messages.map(key)).toEqual(whole.filter((e) => !chatHistory.isNotificationOnlyError(e)).map(key));

    for (const taskId of [undefined, 'task-0', 'task-3', 'task-none']) {
      for (const limit of [50, 0]) {
        const want = whole.filter((e) => e.source === 'triage' && (!taskId || e.taskId === taskId)).reverse();
        const got = await chatHistory.getTriageEntries(limit, taskId, 'general', mainId);
        expect(got.total).toBe(want.length);
        expect(got.entries.map(key)).toEqual((limit > 0 ? want.slice(0, limit) : want).map(key));
      }
    }
  });

  it('the phone API reader skips the archive and still sees every entry it shows', async () => {
    const entries = history(ARCHIVE_BATCH + 10, 5);
    await seed(entries);
    await notify('new card');
    _resetJsonKeptForTesting();
    const hot = await chatHistory.getDisplayEntries(1, Number.MAX_SAFE_INTEGER, 'general', mainId, { archived: false });
    const all = await chatHistory.getDisplayEntries(1, Number.MAX_SAFE_INTEGER, 'general', mainId);
    const shown = (list: ChatEntry[]) => list.filter((e) => !(e.tag === 'ui' && e.notification && e.source && ARCHIVED_SOURCES.has(e.source))).map(key);
    expect(shown(hot.messages)).toEqual(shown(all.messages));
    expect(hot.messages.length).toBeLessThan(all.messages.length);
  });
});

describe('a roll cut short or a store cleared elsewhere', () => {
  it('a crash after the archive append and before the store write neither loses nor doubles a card', async () => {
    const entries = history(ARCHIVE_BATCH + 20, 3);
    await seed(entries);
    // The crashed roll: its lines reached the archive, the store kept its entries and no mark.
    const leftover = entries.filter((e) => e.source === 'triage').slice(0, 30).map((e) => JSON.stringify(e)).join('\n') + '\n';
    await fs.writeFile(archivePathOf(file), leftover);
    _resetJsonKeptForTesting();
    // Before the next roll the leftover is not read.
    expect((await chatHistory.getTriageEntries(0, undefined, 'general', mainId)).total).toBe(ARCHIVE_BATCH + 23);

    await notify('new card');
    const after = await store();
    const triage = await chatHistory.getTriageEntries(0, undefined, 'general', mainId);
    expect(triage.total).toBe(ARCHIVE_BATCH + 24);
    expect(new Set(triage.entries.map(key)).size).toBe(triage.entries.length);
    expect((await fs.stat(archivePathOf(file))).size).toBe(after.archive!.bytes);
  });

  it('archive bytes past the mark are ignored by readers and cut by the next roll', async () => {
    await seed(history(ARCHIVE_BATCH + 20, 3));
    await notify('first');
    const mark = (await store()).archive!;
    await fs.appendFile(archivePathOf(file), JSON.stringify({ tag: 'ui', role: 'assistant', content: 'ghost', timestamp: '2026-01-01T00:00:00Z', source: 'triage', notification: true }) + '\n{"torn');
    _resetJsonKeptForTesting();
    expect((await chatHistory.getTriageEntries(0, undefined, 'general', mainId)).entries.some((e) => e.content === 'ghost')).toBe(false);

    // A second batch comes due: the roll writes at the mark, over the leftover.
    const s1 = await store();
    s1.entries = [...oldCards(ARCHIVE_BATCH, Date.parse(mark.newestAt), 'second'), ...s1.entries!];
    await seed(s1.entries, { archive: mark });
    await notify('second');
    const after = await store();
    expect(after.archive!.count).toBe(mark.count + ARCHIVE_BATCH);
    expect((await fs.stat(archivePathOf(file))).size).toBe(after.archive!.bytes);
    const triage = await chatHistory.getTriageEntries(0, undefined, 'general', mainId);
    expect(triage.entries.some((e) => e.content === 'ghost')).toBe(false);
    expect(triage.entries).toHaveLength(triage.total);
    expect(new Set(triage.entries.map(key)).size).toBe(triage.total);
  });

  it('an archive shorter than its mark is counted again at the next roll, so the totals stay true', async () => {
    await seed(history(ARCHIVE_BATCH + 20, 3));
    await notify('first');
    const mark = (await store()).archive!;
    // Half of it is gone (restored from a backup, or synced apart from its store), mid-line.
    await fs.truncate(archivePathOf(file), Math.floor(mark.bytes / 2));
    const s1 = await store();
    await seed([...oldCards(ARCHIVE_BATCH, Date.parse(mark.newestAt), 'second'), ...s1.entries!], { archive: mark });
    await notify('second');
    const after = await store();
    expect((await fs.stat(archivePathOf(file))).size).toBe(after.archive!.bytes);
    const triage = await chatHistory.getTriageEntries(0, undefined, 'general', mainId);
    expect(triage.entries).toHaveLength(triage.total);
    expect(after.archive!.count).toBeLessThan(mark.count + ARCHIVE_BATCH);
  });

  it('compaction drops the archived cards before its boundary', async () => {
    await seed(history(ARCHIVE_BATCH + 20, 3));
    await notify('first');
    const mark = (await store()).archive!;
    const path0 = archivePathOf(file);
    const archived = (await fs.readFile(path0, 'utf-8')).trim().split('\n').map((l) => JSON.parse(l) as ChatEntry);
    const middle = archived[200]!.timestamp;
    const kept = await trimArchiveBefore(path0, mark, middle);
    expect(kept!.count).toBe(archived.filter((e) => e.timestamp >= middle).length);
    expect((await fs.stat(path0)).size).toBe(kept!.bytes);
    expect(await trimArchiveBefore(path0, kept, new Date().toISOString())).toBeUndefined();
    await expect(fs.stat(path0)).rejects.toThrow();
  });

  it('clearing the conversation removes its archive', async () => {
    await seed(history(ARCHIVE_BATCH + 20, 3));
    await notify('first');
    await expect(fs.stat(archivePathOf(file))).resolves.toBeTruthy();
    await chatHistory.clear('general', mainId);
    await expect(fs.stat(archivePathOf(file))).rejects.toThrow();
    expect((await chatHistory.getDisplayEntries(1, 100, 'general', mainId)).pagination.totalMessages).toBe(0);
  });

  it('an archive left by a clear that did not know it (an older version) reads as empty', async () => {
    await seed(history(ARCHIVE_BATCH + 20, 3));
    await notify('first');
    // An older Walnut clears the store and leaves the archive file behind.
    await seed([]);
    expect((await chatHistory.getTriageEntries(0, undefined, 'general', mainId)).total).toBe(0);
    expect((await chatHistory.getDisplayEntries(1, 100, 'general', mainId)).pagination.totalMessages).toBe(0);
  });

  it('deleting a conversation removes its archive', async () => {
    const conv = await createConversation('general', 'Side chat');
    const side = conversationFile('general', conv.id);
    await writeJsonFile(side, { version: 2, lastUpdated: new Date().toISOString(), compactionCount: 0, compactionSummary: null, entries: history(ARCHIVE_BATCH + 5, 1) });
    await settle();
    _resetJsonKeptForTesting();
    await chatHistory.addNotification({ role: 'assistant', content: 'x', source: 'triage', notification: true, agentId: 'general', conversationId: conv.id });
    await expect(fs.stat(archivePathOf(side))).resolves.toBeTruthy();
    await deleteConversation('general', conv.id);
    await expect(fs.stat(archivePathOf(side))).rejects.toThrow();
  });
});

describe('the archive holds only what the phone API hides', () => {
  it('every archived source is in api-v1 HIDDEN_NOTIFICATION_SOURCES', async () => {
    // A source added to the archive that the phone API shows would shift the positional
    // message ids it hands out (api-v1.ts stampApiV1Ids) once its old cards move.
    const text = await fs.readFile(path.join(ROOT, 'src/web/routes/api-v1.ts'), 'utf-8');
    const m = /HIDDEN_NOTIFICATION_SOURCES[^=]*=\s*new Set\(\[([^\]]*)\]/.exec(text);
    expect(m).not.toBeNull();
    const hidden = new Set(quotedStrings(m![1]!));
    for (const s of ARCHIVED_SOURCES) expect(hidden.has(s), s).toBe(true);
  });
});
