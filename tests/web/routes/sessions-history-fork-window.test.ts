/**
 * A fork read as a window of its own transcript never gets its ancestors joined above that
 * window (2026-11-17: two forks past the byte ceiling were served as [parent][4 MB tail],
 * months of the fork's own turns missing between the two; each turn moved the tail's start, so
 * every refresh took rows out of the middle of what the reader saw). The ancestors come with the
 * older page that reaches the fork's own start, in the web route and the /api/v1 rich history.
 *
 * A source too long to read whole is read at the fork point for a page that pages on into it
 * (2026-12-24: read only as its end, it shared no row with a fork made before that end, and the
 * fork showed nothing it inherited): the answers name the source (`olderFrom`) and the older
 * pages are asked of it (`from`), up to the first row of the first source.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

type Row = { msgId: string; role: string; text: string; timestamp: string };
const own = new Map<string, { messages: Row[]; windowed: boolean }>();
const reads: string[] = [];
let pageAnswer: { messages: Row[]; reachedStart: boolean } = { messages: [], reachedStart: false };

/** The rows at the head of a session's transcript; none for one whose head cannot be read, an error for one whose read fails. */
const heads = new Map<string, Row[] | Error>();
/** Sessions whose whole read fails just now, and the failure it throws. */
const failing = new Map<string, Error>();

const windowedArrays = new WeakSet<object>();
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>();
  return {
    ...actual,
    readSessionHistory: async (sessionId: string) => {
      reads.push(sessionId);
      const failure = failing.get(sessionId);
      if (failure) throw failure;
      const h = own.get(sessionId) ?? { messages: [], windowed: false };
      const arr = [...h.messages];
      if (h.windowed) windowedArrays.add(arr);
      return arr;
    },
    readSessionHistoryRange: async (sessionId: string) => {
      const head = heads.get(sessionId);
      if (head instanceof Error) throw head;
      return head ? { messages: head, fileSize: 1 } : null;
    },
    isWindowedHistory: (messages: object) => windowedArrays.has(messages),
  };
});
/** The reads of a transcript before a time or a row (an older page, a source read at a fork point), in the order made. */
type PageAsk = { sid: string; before: string; beforeId?: string; scanWindows?: number };
const pageAsks: PageAsk[] = [];
/**
 * A session's transcript for those reads: all its rows, and the most one read brings; `null` for
 * one that cannot be read so (it went back in place, a journal); an error for one whose read fails
 * (its host away). A session with none here answers `pageAnswer`.
 */
const transcripts = new Map<string, { rows: Row[]; most?: number } | null | Error>();
vi.mock('../../../src/core/session-history-pages.js', () => ({
  readSessionHistoryBefore: async (sid: string, _cwd: unknown, _host: unknown, before: string, want: { beforeId?: string; scanWindows?: number }) => {
    pageAsks.push({ sid, before, ...(want.beforeId ? { beforeId: want.beforeId } : {}), ...(want.scanWindows ? { scanWindows: want.scanWindows } : {}) });
    if (!transcripts.has(sid)) return pageAnswer;
    const file = transcripts.get(sid);
    if (file instanceof Error) throw file;
    if (!file) return null;
    // As the reader cuts a page: at the held row's place when the file holds it, else by its stamp.
    const at = want.beforeId ? file.rows.findIndex((m) => m.msgId === want.beforeId) : -1;
    const older = at >= 0 ? file.rows.slice(0, at) : file.rows.filter((m) => m.timestamp < before);
    const most = file.most ?? older.length;
    return { messages: older.slice(Math.max(0, older.length - most)), reachedStart: most >= older.length };
  },
  olderPageRead: async () => 'windows-only' as const,
}));

import express from 'express';
import request from 'supertest';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { readSessionRichHistory } from '../../../src/core/sessions/session-lifecycle.js';
import { joinForkPrefix, FORK_SOURCES_UNREAD, _resetSourcePartsForTests } from '../../../src/core/sessions/fork-prefix.js';
import { HostReconnectingError } from '../../../src/core/hosts/remote-read-bound.js';
import { log } from '../../../src/logging/index.js';
import { WALNUT_HOME } from '../../../src/constants.js';

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/sessions', sessionsRouter);
  a.use(errorHandler);
  return a;
}
const row = (id: string, minute: number): Row => ({
  msgId: id, role: minute % 2 ? 'assistant' : 'user', text: `row ${id}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
});
const parent = [row('p1', 1), row('p2', 2), row('p3', 3)];
const forkTail = [row('f80', 80), row('f81', 81), row('f82', 82)];

/**
 * A page's reader, as far as "Load earlier" goes (web/src/hooks/useSessionHistory.ts): it puts the
 * rows of an older page that it does not hold above those it holds, and asks the next page before
 * the first row it holds, of the source the last answer named for its own first row (`olderFrom`),
 * else of the session. `asks`: the transcript it asks its first page of.
 */
function readerOf(sid: string, holds: Row[], asks = sid) {
  let held = holds;
  let from = asks;
  return {
    ids: () => held.map((m) => m.msgId),
    loadEarlier: async (): Promise<Record<string, unknown>> => {
      const res = await request(app()).get(`/api/sessions/${sid}/history`).query({ before: held[0]!.timestamp, beforeId: held[0]!.msgId, from });
      const page: Row[] = res.body.messages;
      held = [...page.filter((m) => !held.some((h) => h.msgId === m.msgId)), ...held];
      from = res.body.olderFrom && (page.length === 0 || page[0]!.msgId === held[0]!.msgId) ? res.body.olderFrom : sid;
      return res.body;
    },
  };
}

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  _resetSessionTrackerForTesting?.();
  own.clear(); reads.length = 0; heads.clear(); failing.clear();
  pageAsks.length = 0; transcripts.clear(); _resetSourcePartsForTests();
  pageAnswer = { messages: [], reachedStart: false };
  await createSessionRecord('fw-parent', 'task-parent', 'proj');
  await createSessionRecord('fw-child', 'task-child', 'proj', undefined, { forkedFromSessionId: 'fw-parent' });
  own.set('fw-parent', { messages: parent, windowed: false });
});
afterEach(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); });

describe('a windowed fork', () => {
  it('the full read is the fork\'s own window: no ancestors above it, no read of them', async () => {
    own.set('fw-child', { messages: forkTail, windowed: true });
    const res = await request(app()).get('/api/sessions/fw-child/history?tail=400');
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['f80', 'f81', 'f82']);
    expect(res.body.windowed).toBe(true);
    expect(res.body.forkBoundaryIndex).toBeUndefined();
    expect(res.body.forkedFromSessionId).toBe('fw-parent');
    expect(reads).not.toContain('fw-parent');
  });

  it('a fork read whole still has its ancestors above it', async () => {
    own.set('fw-child', { messages: [row('f1', 10), ...forkTail], windowed: false });
    const res = await request(app()).get('/api/sessions/fw-child/history?tail=400');
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['p1', 'p2', 'p3', 'f1', 'f80', 'f81', 'f82']);
    expect(res.body.forkBoundaryIndex).toBe(3);
  });

  it('an older page pages the fork\'s own transcript; the one that reaches its start carries the ancestors', async () => {
    pageAnswer = { messages: [row('f40', 40), row('f41', 41)], reachedStart: false };
    const mid = await request(app()).get('/api/sessions/fw-child/history').query({ before: forkTail[0]!.timestamp });
    expect(mid.body).toEqual({ messages: pageAnswer.messages, reachedStart: false });
    pageAnswer = { messages: [row('f1', 10), row('f2', 11)], reachedStart: true };
    const start = await request(app()).get('/api/sessions/fw-child/history').query({ before: row('f40', 40).timestamp });
    expect(start.body.messages.map((m: Row) => m.msgId)).toEqual(['p1', 'p2', 'p3', 'f1', 'f2']);
    expect(start.body.forkBoundaryIndex).toBe(3);
    expect(start.body.reachedStart).toBe(true);
  });

  it('the /api/v1 rich history follows the same rule', async () => {
    own.set('fw-child', { messages: forkTail, windowed: true });
    const windowed = await readSessionRichHistory('fw-child', 400);
    expect(windowed.messages.map((m) => m.msgId)).toEqual(['f80', 'f81', 'f82']);
    expect(windowed.forkBoundaryIndex).toBeUndefined();
    own.set('fw-child', { messages: forkTail, windowed: false });
    const whole = await readSessionRichHistory('fw-child', 400);
    expect(whole.messages.map((m) => m.msgId)).toEqual(['p1', 'p2', 'p3', 'f80', 'f81', 'f82']);
    expect(whole.forkBoundaryIndex).toBe(3);
  });
});

describe('a fork made before the stretch of its source that a read reaches (2026-12-24)', () => {
  // The source is read as its end, all of it written after the fork's first row (minute 10).
  const wroteLater = [row('p100', 100), row('p101', 101)];
  const forkRows = [row('f1', 10), ...forkTail];
  const history = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fw-child/history').query(query);
  beforeEach(() => {
    heads.set('fw-parent', parent);
    own.set('fw-parent', { messages: wroteLater, windowed: true });
    own.set('fw-child', { messages: forkRows, windowed: false });
  });

  it('the full read is the fork\'s own rows, says where the earlier part is, and offers no older page', async () => {
    const res = await history({ tail: 400 });
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['f1', 'f80', 'f81', 'f82']);
    expect(res.body).toMatchObject({ earlierInSource: true, forkedFromSessionId: 'fw-parent', total: 4, cursor: 4 });
    expect(res.body.forkBoundaryIndex).toBeUndefined();
    // Whole from the fork's own first row: a "Load earlier" would bring nothing, and its first
    // message is not the conversation's. A fork's full answer says so in words (an empty text):
    // the page takes its word, so a text it kept from an older answer goes.
    expect(res.body.windowed).toBeUndefined();
    expect(res.body.initialUserText).toBe('');
  });

  it('a turn\'s delta and the next open\'s first paint say it too', async () => {
    await history({ tail: 400 });
    own.set('fw-child', { messages: [...forkRows, row('f83', 83)], windowed: false });
    const delta = await history({ since: 4, anchorMsgId: 'f82', anchorTail: 0 });
    expect(delta.body).toMatchObject({ delta: true, earlierInSource: true, cursor: 5 });
    expect(delta.body.messages.map((m: Row) => m.msgId)).toEqual(['f83']);
    const paint = await history({ source: 'streams', tail: 400 });
    expect(paint.body).toMatchObject({ firstPaintSource: 'snapshot', earlierInSource: true });
    expect(paint.body.messages.map((m: Row) => m.msgId)).toEqual(['f1', 'f80', 'f81', 'f82', 'f83']);
  });

  it('the quick first answer of a fork names no first message: its own rows do not begin with the conversation\'s', async () => {
    // No full answer was given yet, so no view is saved: the quick answer is the fork's own rows,
    // read whole here. Its first user row is a line it queued or the start of its copy (2026-12-24:
    // a long fork pinned its compaction summary as the "Initial Prompt", kept from this answer).
    (await import('../../../src/core/history-view-snapshot.js'))._resetHistoryViewsForTesting();
    const paint = await history({ source: 'streams', tail: 400 });
    expect(paint.body.firstPaintSource).toBe('preview');
    expect(paint.body.messages.map((m: Row) => m.msgId)).toEqual(['f1', 'f80', 'f81', 'f82']);
    expect(paint.body).not.toHaveProperty('initialUserText');
    // A session that is no fork still names its own: the same answer, the same rows.
    await createSessionRecord('fw-plain', 'task-plain', 'proj');
    own.set('fw-plain', { messages: forkRows, windowed: false });
    const plain = await request(app()).get('/api/sessions/fw-plain/history').query({ source: 'streams', tail: 400 });
    expect(plain.body).toMatchObject({ firstPaintSource: 'preview', initialUserText: 'row f1' });
  });

  it('an older page with no row of the fork brings no row newer than the one its reader holds next', async () => {
    pageAnswer = { messages: [], reachedStart: true };
    const ask = { before: forkRows[0]!.timestamp, beforeId: 'f1' };
    expect((await history(ask)).body).toEqual({ messages: [], reachedStart: true, earlierInSource: true });
    // With one row of the source older than that: it, and nothing else of the source.
    own.set('fw-parent', { messages: [row('p5', 5), ...wroteLater], windowed: true });
    expect((await history(ask)).body).toEqual({ messages: [row('p5', 5)], reachedStart: true, forkBoundaryIndex: 1 });
  });

  describe('and before its source was ever compacted: it copied the conversation from the first message', () => {
    const first = row('p0', 0);
    const whole = [first, row('p1', 1), ...forkRows];
    beforeEach(() => {
      heads.set('fw-parent', [first, ...parent]);
      own.set('fw-child', { messages: whole, windowed: false });
    });

    it('the full read says there is no earlier part, offers no older page, and names the first message', async () => {
      const res = await history({ tail: 400 });
      expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['p0', 'p1', 'f1', 'f80', 'f81', 'f82']);
      expect(res.body).toMatchObject({ earlierInSource: false, initialUserText: 'row p0', total: 6, cursor: 6 });
      expect(res.body).not.toHaveProperty('windowed');
      expect(res.body).not.toHaveProperty('forkBoundaryIndex');
    });

    it('the first message it names is the conversation\'s, not the line the fork queued above its copy', async () => {
      // Most forks: the first message sent to the fork is queued before the CLI writes the copy, so it
      // stands at the top of the fork's rows, newer than the conversation's first message below it.
      const queued = row('queue-8', 8);
      own.set('fw-child', { messages: [queued, ...whole], windowed: false });
      const res = await history({ tail: 400 });
      expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['queue-8', 'p0', 'p1', 'f1', 'f80', 'f81', 'f82']);
      expect(res.body).toMatchObject({ earlierInSource: false, initialUserText: 'row p0' });
      // The view kept for the next open's first paint names it too, after a turn's delta as well.
      expect((await history({ source: 'streams', tail: 400 })).body).toMatchObject({ firstPaintSource: 'snapshot', initialUserText: 'row p0' });
      own.set('fw-child', { messages: [queued, ...whole, row('f83', 83)], windowed: false });
      expect((await history({ since: 7, anchorMsgId: 'f82', anchorTail: 0 })).body).toMatchObject({ delta: true, earlierInSource: false, cursor: 8 });
      expect((await history({ source: 'streams', tail: 400 })).body).toMatchObject({ firstPaintSource: 'snapshot', initialUserText: 'row p0' });
    });

    it('a turn\'s delta, the next open\'s first paint and the older page say it too', async () => {
      await history({ tail: 400 });
      own.set('fw-child', { messages: [...whole, row('f83', 83)], windowed: false });
      // The delta names the first message too: a page that dropped it on an answer that said the
      // earlier part was in the source has it back with the turn, not at the next full read.
      expect((await history({ since: 6, anchorMsgId: 'f82', anchorTail: 0 })).body).toMatchObject({ delta: true, earlierInSource: false, cursor: 7, initialUserText: 'row p0' });
      const paint = await history({ source: 'streams', tail: 400 });
      expect(paint.body).toMatchObject({ firstPaintSource: 'snapshot', earlierInSource: false, initialUserText: 'row p0' });
      expect(paint.body).not.toHaveProperty('windowed');
      pageAnswer = { messages: [first, row('p1', 1)], reachedStart: true };
      expect((await history({ before: forkRows[0]!.timestamp, beforeId: 'f1' })).body)
        .toEqual({ messages: pageAnswer.messages, reachedStart: true, earlierInSource: false });
      pageAnswer = { messages: [], reachedStart: true };
      expect((await history({ before: first.timestamp, beforeId: 'p0' })).body).toEqual({ messages: [], reachedStart: true, earlierInSource: false });
    });
  });

  it.each([['cannot be read', undefined], ['fails', new Error('the host is away')]])('a source whose head %s: the earlier part is said to be there', async (_what, head) => {
    // Rows that begin at minutes no other test asked about: what is known of a fork is remembered.
    const began = head ? 12 : 14;
    if (head) heads.set('fw-parent', head); else heads.delete('fw-parent');
    own.set('fw-child', { messages: [row(`f${began}`, began), ...forkTail], windowed: false });
    const res = await history({ tail: 400 });
    expect(res.status).toBe(200);
    expect(res.body.earlierInSource).toBe(true);
    expect(res.body.initialUserText).toBe('');
  });

  it('a page short of the fork\'s start, and a fork read as a window, say nothing of it', async () => {
    pageAnswer = { messages: [row('f40', 40)], reachedStart: false };
    expect((await history({ before: forkTail[0]!.timestamp })).body).toEqual({ messages: pageAnswer.messages, reachedStart: false });
    own.set('fw-child', { messages: forkTail, windowed: true });
    const res = await history({ tail: 400 });
    expect(res.body.windowed).toBe(true);
    expect(res.body).not.toHaveProperty('earlierInSource');
  });

  it('with a row of the source older than the fork there is a boundary, and the older part is still a page away', async () => {
    own.set('fw-parent', { messages: [row('p5', 5), ...wroteLater], windowed: true });
    const res = await history({ tail: 400 });
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['p5', 'f1', 'f80', 'f81', 'f82']);
    expect(res.body).toMatchObject({ forkBoundaryIndex: 1, windowed: true });
    expect(res.body).not.toHaveProperty('earlierInSource');
    // The list begins inside the source's transcript: its first user row is not the conversation's
    // first message, and the answer says it names none.
    expect(res.body.initialUserText).toBe('');
  });
});

describe('the first message a fork\'s full answer names ("Initial Prompt")', () => {
  // 2026-12-24: three answers left the page a first message that was not the conversation's. Each
  // named none, and the page kept the text it held (the fork's own first row: a line it queued, a
  // compaction summary) or took the first user row of its list.
  const forkRows = [row('f10', 10), row('f11', 11)];
  const history = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fw-child/history').query(query);

  it('a fork always says it: its sources\' first message when it holds the conversation from there', async () => {
    own.set('fw-child', { messages: forkRows, windowed: false });
    const res = await history({ tail: 400 });
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['p1', 'p2', 'p3', 'f10', 'f11']);
    expect(res.body.initialUserText).toBe('row p2');
  });

  it('a fork whose source gives it no row says it has none: its own first row is not known to be the conversation\'s', async () => {
    own.set('fw-child', { messages: forkRows, windowed: false });
    // The source's transcript reads empty.
    own.set('fw-parent', { messages: [], windowed: false });
    const empty = await history({ tail: 400 });
    expect(empty.body.messages.map((m: Row) => m.msgId)).toEqual(['f10', 'f11']);
    expect(empty.body.initialUserText).toBe('');
    // The source's record is gone.
    await createSessionRecord('fw-orphan', 'task-orphan', 'proj', undefined, { forkedFromSessionId: 'fw-gone' });
    own.set('fw-orphan', { messages: forkRows, windowed: false });
    const orphan = await request(app()).get('/api/sessions/fw-orphan/history').query({ tail: 400 });
    expect(orphan.body.messages.map((m: Row) => m.msgId)).toEqual(['f10', 'f11']);
    expect(orphan.body.initialUserText).toBe('');
  });

  it('a fork read as a window of its own transcript says it has none', async () => {
    own.set('fw-child', { messages: forkTail, windowed: true });
    const res = await history({ tail: 400 });
    expect(res.body).toMatchObject({ windowed: true, initialUserText: '' });
  });

  it('a session that is no fork says it only when it has one, as before', async () => {
    await createSessionRecord('fw-plain', 'task-plain', 'proj');
    own.set('fw-plain', { messages: forkRows, windowed: false });
    const plain = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fw-plain/history').query(query);
    expect((await plain({ tail: 400 })).body.initialUserText).toBe('row f10');
    // Read as a window: no property at all, so its page keeps the text it stored while the session was short.
    own.set('fw-plain', { messages: forkTail, windowed: true });
    const windowed = await plain({ tail: 400 });
    expect(windowed.body.windowed).toBe(true);
    expect(windowed.body).not.toHaveProperty('initialUserText');
  });
});

describe('a source too long to read whole, read at the fork point (2026-12-24)', () => {
  // The source: 31 rows before the fork was made (minutes 0 to 30), compacted at minute 10, and two
  // it wrote long after. Its transcript is past the whole-read ceiling: a read of it answers its end.
  const sourceRows = Array.from({ length: 31 }, (_, i) => row(`s${i}`, i));
  const wroteLater = [row('s100', 100), row('s101', 101)];
  // The fork's transcript: the line it queued (its first message, minute 40), its copy of the source
  // from the compaction on, that message delivered, its reply.
  const copy = sourceRows.slice(10);
  const said = (id: string, minute: number, text: string): Row => ({ ...row(id, minute), role: 'user', text });
  const forkRows = [said('queue-40', 40, 'the first message'), ...copy, said('f41', 41, 'the first message'), row('f43', 43)];
  const ids = (res: { body: { messages: Row[] } }) => res.body.messages.map((m) => m.msgId);
  const history = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fx-fork/history').query(query);
  /** What a page that pages on into a fork's source sends with its full reads and deltas. */
  const pagesOn = { olderFromOk: 1 };

  beforeEach(async () => {
    await createSessionRecord('fx-source', 'task-fx-source', 'proj');
    await createSessionRecord('fx-fork', 'task-fx-fork', 'proj', undefined, { forkedFromSessionId: 'fx-source' });
    own.set('fx-source', { messages: wroteLater, windowed: true });
    heads.set('fx-source', sourceRows.slice(0, 4));
    transcripts.set('fx-source', { rows: [...sourceRows, ...wroteLater], most: 8 });
    own.set('fx-fork', { messages: forkRows, windowed: false });
  });

  it('the first read shows what the fork copied, its first message once below the divider, and names the source that holds what is above', async () => {
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.status).toBe(200);
    // Nothing the source wrote after the fork, and the line the fork queued is its delivered message.
    expect(ids(res)).toEqual([...copy.map((m) => m.msgId), 'f41', 'f43']);
    expect(res.body).toMatchObject({ forkBoundaryIndex: 21, windowed: true, olderFrom: 'fx-source', forkedFromSessionId: 'fx-source', total: 23, cursor: 23 });
    expect(res.body).not.toHaveProperty('earlierInSource');
    // The rows begin inside the conversation: the answer names no first message.
    expect(res.body.initialUserText).toBe('');
    // One read of the source, up to when the fork was made (the line it queued).
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: forkRows[0]!.timestamp }]);
  });

  it('a second full read and a turn\'s delta read the source there no second time', async () => {
    await history({ tail: 400, ...pagesOn });
    const again = await history({ tail: 400, ...pagesOn });
    expect(again.body).toMatchObject({ forkBoundaryIndex: 21, olderFrom: 'fx-source', total: 23 });
    own.set('fx-fork', { messages: [...forkRows, row('f44', 44), row('f45', 45)], windowed: false });
    const delta = await history({ since: 23, anchorMsgId: 'f43', anchorTail: 0, ...pagesOn });
    expect(delta.body).toMatchObject({ delta: true, cursor: 25, total: 25, forkBoundaryIndex: 21 });
    expect(ids(delta)).toEqual(['f44', 'f45']);
    expect(delta.body).not.toHaveProperty('earlierInSource');
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: forkRows[0]!.timestamp }]);
  });

  it('"Load earlier" pages on into the source: its rows before the first one held, up to its first row', async () => {
    const first = await history({ tail: 400, ...pagesOn });
    pageAsks.length = 0;
    const page = await history({ before: copy[0]!.timestamp, beforeId: 's10', from: first.body.olderFrom });
    expect(page.body).toEqual({ messages: sourceRows.slice(2, 10), reachedStart: false, olderFrom: 'fx-source' });
    // Asked of the source's transcript, the held row looked for near where its stamp points.
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: copy[0]!.timestamp, beforeId: 's10', scanWindows: 2 }]);
    const start = await history({ before: sourceRows[2]!.timestamp, beforeId: 's2', from: 'fx-source' });
    expect(start.body).toEqual({ messages: sourceRows.slice(0, 2), reachedStart: true });
  });

  it('a page asked of a session the fork does not descend from is refused, and reads nothing', async () => {
    await createSessionRecord('fx-other', 'task-fx-other', 'proj');
    await createSessionRecord('fx-kid', 'task-fx-kid', 'proj', undefined, { forkedFromSessionId: 'fx-fork' });
    for (const from of ['fx-other', 'fx-kid', 'no-such-session']) {
      const res = await history({ before: copy[0]!.timestamp, from });
      expect(res.status, from).toBe(400);
      expect(res.body.error).toBe('from must be this session or a session it was forked from');
    }
    expect(pageAsks).toEqual([]);
  });

  it('a page that does not say it pages on into a source gets the answers it knows', async () => {
    // A page open since before this: its full read is the fork's own rows and where the earlier part is.
    const res = await history({ tail: 400 });
    expect(ids(res)).toEqual(forkRows.map((m) => m.msgId));
    expect(res.body).toMatchObject({ earlierInSource: true, total: 24 });
    for (const gone of ['olderFrom', 'windowed', 'forkBoundaryIndex']) expect(res.body, gone).not.toHaveProperty(gone);
    // Its older page names no transcript: the fork's own, and the source as it was read.
    pageAnswer = { messages: [], reachedStart: true };
    const page = await history({ before: forkRows[0]!.timestamp, beforeId: 'queue-40' });
    expect(page.body).toEqual({ messages: [], reachedStart: true, earlierInSource: true });
    expect(pageAsks).toEqual([{ sid: 'fx-fork', before: forkRows[0]!.timestamp, beforeId: 'queue-40' }]);
  });

  it('a source that cannot be read there stays as it was read: the fork\'s own rows and where the earlier part is', async () => {
    // It went back in place, or keeps a journal: no page of it can be read.
    transcripts.set('fx-source', null);
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(forkRows.map((m) => m.msgId));
    expect(res.body).toMatchObject({ earlierInSource: true, initialUserText: '' });
    for (const gone of ['olderFrom', 'windowed', 'forkBoundaryIndex']) expect(res.body, gone).not.toHaveProperty(gone);
  });

  it('a read of the source there that fails answers as a failed read of a source does: the fork\'s own rows, and no word that its earlier part is elsewhere', async () => {
    // Its host away, its storage not answering: not a source that cannot be read there at all, so no
    // "Earlier messages are in the original session". The reader is told it cannot be loaded right now
    // (sessions-history-fork-unread.test.ts has the words for each cause).
    transcripts.set('fx-source', new Error('the host is away'));
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(forkRows.map((m) => m.msgId));
    for (const gone of ['earlierInSource', 'olderFrom', 'windowed', 'forkBoundaryIndex']) expect(res.body, gone).not.toHaveProperty(gone);
    expect(res.body.earlierNotReadable).toBe(FORK_SOURCES_UNREAD);
    // A turn's delta answers no rows in another cursor space: the page keeps its view and asks again.
    expect((await history({ since: 23, anchorMsgId: 'f43', anchorTail: 0, ...pagesOn })).status).toBe(503);
    // Readable again: the rows the fork inherited, by the next read.
    transcripts.set('fx-source', { rows: [...sourceRows, ...wroteLater], most: 8 });
    const back = await history({ tail: 400, ...pagesOn });
    expect(ids(back)).toEqual([...copy.map((m) => m.msgId), 'f41', 'f43']);
    expect(back.body).toMatchObject({ forkBoundaryIndex: 21, olderFrom: 'fx-source' });
  });

  it('a fork whose first send stands above its copy as a plain user line: the message once below the divider, and "Load earlier" is asked of the source', async () => {
    // 2026-12-24: one real fork begins so, with no queue line: its send, its copy, the reply.
    const sent = [said('f40', 40, 'the first message'), ...copy, row('f43', 43)];
    own.set('fx-fork', { messages: sent, windowed: false });
    const res = await history({ tail: 400, ...pagesOn });
    expect(ids(res)).toEqual([...copy.map((m) => m.msgId), 'f40', 'f43']);
    expect(res.body).toMatchObject({ forkBoundaryIndex: 21, windowed: true, olderFrom: 'fx-source', total: 23, initialUserText: '' });
    expect(res.body).not.toHaveProperty('earlierInSource');
    // The source is read up to when that message was sent, which is when the fork was made.
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: sent[0]!.timestamp }]);
    // The first row held is the copy's first, a row the source holds: the page above it is the source's.
    pageAsks.length = 0;
    const page = await history({ before: res.body.messages[0].timestamp, beforeId: res.body.messages[0].msgId, from: res.body.olderFrom });
    expect(page.body).toEqual({ messages: sourceRows.slice(2, 10), reachedStart: false, olderFrom: 'fx-source' });
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: copy[0]!.timestamp, beforeId: 's10', scanWindows: 2 }]);
  });

  it('a copy nobody wrote in shows its source\'s end and names that source for what is above: "Load earlier" is never asked of the copy\'s own transcript', async () => {
    // 2026-12-25: it named none. Its reader asked the copy's own transcript: nothing until the copy's
    // first turn, and after it that transcript's start, which brought the copy's first message a second
    // time, above the copy, and a divider beside it.
    own.set('fx-fork', { messages: [], windowed: false });
    const res = await history({ tail: 400, ...pagesOn });
    expect(ids(res)).toEqual(['s100', 's101']);
    expect(res.body).toMatchObject({ forkBoundaryIndex: 2, windowed: true, olderFrom: 'fx-source', forkedFromSessionId: 'fx-source' });
    expect(res.body).not.toHaveProperty('earlierInSource');
    // No row of the copy says when it was made: the source is not read at any point.
    expect(pageAsks).toEqual([]);
    // Its first turn: its transcript is there now, the first message queued above the copy.
    own.set('fx-fork', { messages: forkRows, windowed: false });
    transcripts.set('fx-fork', { rows: forkRows });
    const reader = readerOf('fx-fork', [...res.body.messages, forkRows.at(-2)!, forkRows.at(-1)!], res.body.olderFrom);
    const page = await reader.loadEarlier();
    expect(page).toEqual({ messages: sourceRows.slice(23), reachedStart: false, olderFrom: 'fx-source' });
    expect(pageAsks).toEqual([{ sid: 'fx-source', before: wroteLater[0]!.timestamp, beforeId: 's100', scanWindows: 2 }]);
    await reader.loadEarlier();
    expect(pageAsks.map((a) => a.sid)).toEqual(['fx-source', 'fx-source']);
    expect(reader.ids()).not.toContain('queue-40');
    expect(reader.ids().slice(0, 16)).toEqual(sourceRows.slice(15).map((m) => m.msgId));
  });

  it('a source that holds nothing older than the fork\'s copy names no older page: the fork is whole', async () => {
    // Never compacted before the fork: the copy begins with the conversation's first message.
    const whole = [said('queue-40', 40, 'the first message'), ...sourceRows, said('f41', 41, 'the first message'), row('f43', 43)];
    own.set('fx-fork', { messages: whole, windowed: false });
    const res = await history({ tail: 400, ...pagesOn });
    expect(ids(res)).toEqual([...sourceRows.map((m) => m.msgId), 'f41', 'f43']);
    expect(res.body).toMatchObject({ forkBoundaryIndex: 31, initialUserText: 'row s0' });
    for (const gone of ['olderFrom', 'windowed', 'earlierInSource']) expect(res.body, gone).not.toHaveProperty(gone);
  });

  it('the /api/v1 rich history reads the source there too', async () => {
    const rich = await readSessionRichHistory('fx-fork', 400);
    expect(rich.messages.map((m) => m.msgId)).toEqual([...copy.map((m) => m.msgId), 'f41', 'f43']);
    expect(rich).toMatchObject({ forkBoundaryIndex: 21, windowed: true });
  });

  describe('an older page that reaches a transcript\'s start while that transcript\'s own sources cannot be read', () => {
    // 2026-12-24: such a page said it had reached the start of everything. Its reader took "Load
    // earlier" away for good, so what the fork inherited never came, also after its source could be
    // read again. For a reader that pages on into a source it never says so: the reader keeps its
    // button, asks again, and has the inherited rows by the ask after the source can be read.
    const UNREADABLE = 'older page: fork ancestors unreadable, serving the page without them';
    const childRows = [row('f1', 10), row('f2', 11), ...forkTail];
    afterEach(() => { vi.restoreAllMocks(); });

    it('the fork\'s own start, its source too long to read whole: its rows from where the copy begins, and by the next ask what it inherited', async () => {
      transcripts.set('fx-fork', { rows: forkRows });
      transcripts.set('fx-source', new Error('the host is away'));
      const reader = readerOf('fx-fork', forkRows.slice(-2));
      expect(await reader.loadEarlier()).toEqual({ messages: copy, reachedStart: false, earlierNotReadable: FORK_SOURCES_UNREAD });
      // Asked again while it lasts: the page holds only the line the fork queued above its copy, which
      // stays for the page that joins the sources. Asked before that line, the source would be read
      // where the line was sent, the end of a copy the reader already holds.
      expect(await reader.loadEarlier()).toEqual({ messages: [], reachedStart: false, earlierNotReadable: FORK_SOURCES_UNREAD });
      transcripts.set('fx-source', { rows: [...sourceRows, ...wroteLater], most: 8 });
      expect(await reader.loadEarlier()).toEqual({ messages: [...sourceRows.slice(2, 10), forkRows[0]], reachedStart: false, forkBoundaryIndex: 8, olderFrom: 'fx-source' });
      expect(await reader.loadEarlier()).toEqual({ messages: sourceRows.slice(0, 2), reachedStart: true });
      // The rows, in the order, of a reader whose source could be read all along.
      const fine = readerOf('fx-fork', forkRows.slice(-2));
      await fine.loadEarlier();
      await fine.loadEarlier();
      expect(reader.ids()).toEqual(fine.ids());
      expect(reader.ids()).toEqual([...sourceRows.slice(0, 10), ...forkRows].map((m) => m.msgId));
    });

    it('the fork\'s own start, its source read whole and its host away: the same, in the host\'s words', async () => {
      transcripts.set('fw-child', { rows: childRows });
      failing.set('fw-parent', new HostReconnectingError('devbox', 'Devbox'));
      const reader = readerOf('fw-child', forkTail);
      expect(await reader.loadEarlier()).toEqual({ messages: childRows.slice(0, 2), reachedStart: false, earlierNotReadable: 'Reconnecting to Devbox' });
      expect(await reader.loadEarlier()).toEqual({ messages: [], reachedStart: false, earlierNotReadable: 'Reconnecting to Devbox' });
      failing.clear();
      expect(await reader.loadEarlier()).toEqual({ messages: parent, reachedStart: true, forkBoundaryIndex: 3 });
      expect(reader.ids()).toEqual([...parent, ...childRows].map((m) => m.msgId));
    });

    it('a reader that names no transcript (a page open since before 2026-12-24) keeps the answer it knows', async () => {
      transcripts.set('fw-child', { rows: childRows });
      failing.set('fw-parent', new Error('the host is away'));
      const page = await request(app()).get('/api/sessions/fw-child/history').query({ before: forkTail[0]!.timestamp, beforeId: 'f80' });
      expect(page.body).toEqual({ messages: childRows.slice(0, 2), reachedStart: true });
    });

    it('told once at its level: the asks that repeat while it lasts are written below warn', async () => {
      const warn = vi.spyOn(log.web, 'warn');
      const info = vi.spyOn(log.web, 'info');
      const told = (spy: typeof warn) => spy.mock.calls.filter(([m]) => m === UNREADABLE).length;
      transcripts.set('fw-child', { rows: childRows });
      const ask = () => request(app()).get('/api/sessions/fw-child/history').query({ before: forkTail[0]!.timestamp, beforeId: 'f80', from: 'fw-child' });
      failing.set('fw-parent', new Error('the transcript could not be parsed'));
      for (let i = 0; i < 3; i++) expect((await ask()).body.reachedStart).toBe(false);
      expect([told(warn), told(info)]).toEqual([1, 2]);
      // Read once, then failing again: another failure, told again.
      failing.clear();
      expect((await ask()).body.reachedStart).toBe(true);
      failing.set('fw-parent', new Error('the transcript could not be parsed'));
      await ask();
      expect(told(warn)).toBe(2);
      // A host that is away is the expected answer while it is: never a warn, the first time either.
      failing.set('fw-parent', new HostReconnectingError('devbox', 'Devbox'));
      await ask();
      expect([told(warn), told(info)]).toEqual([2, 3]);
    });
  });

  describe('a fork of a fork', () => {
    // The middle one: made from the source at minute 40 as the fork above was, then its own rows
    // (minutes 41 to 70), compacted at minute 50, and two it wrote long after. Too long to read whole too.
    const midOwn = Array.from({ length: 29 }, (_, i) => row(`m${42 + i}`, 42 + i));
    const midRows = [said('queue-40', 40, 'the middle one\'s first'), ...copy, said('m41', 41, 'the middle one\'s first'), ...midOwn];
    const midLater = [row('m210', 210), row('m211', 211)];
    // The fork looked at: made from the middle one at minute 80, its copy from that compaction on.
    const leafCopy = midOwn.slice(8);
    const leafRows = [said('queue-80', 80, 'the last one\'s first'), ...leafCopy, said('l81', 81, 'the last one\'s first'), row('l83', 83)];
    const leaf = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fy-leaf/history').query(query);

    beforeEach(async () => {
      await createSessionRecord('fy-mid', 'task-fy-mid', 'proj', undefined, { forkedFromSessionId: 'fx-source' });
      await createSessionRecord('fy-leaf', 'task-fy-leaf', 'proj', undefined, { forkedFromSessionId: 'fy-mid' });
      own.set('fy-mid', { messages: midLater, windowed: true });
      heads.set('fy-mid', midRows.slice(0, 4));
      transcripts.set('fy-mid', { rows: [...midRows, ...midLater], most: 8 });
      own.set('fy-leaf', { messages: leafRows, windowed: false });
    });

    it('the first read begins inside the middle one, with nothing either source wrote later; the pages go up through it into the first source', async () => {
      const first = await leaf({ tail: 400, ...pagesOn });
      expect(ids(first)).toEqual([...leafCopy.map((m) => m.msgId), 'l81', 'l83']);
      expect(first.body).toMatchObject({ forkBoundaryIndex: 21, windowed: true, olderFrom: 'fy-mid', initialUserText: '' });
      // Only the middle one is read at a fork point: the first source comes with the pages.
      expect(pageAsks).toEqual([{ sid: 'fy-mid', before: leafRows[0]!.timestamp }]);

      // A page of the middle one's own rows.
      const page = await leaf({ before: leafCopy[0]!.timestamp, beforeId: leafCopy[0]!.msgId, from: 'fy-mid' });
      expect(page.body).toEqual({ messages: midOwn.slice(0, 8), reachedStart: false, olderFrom: 'fy-mid' });

      // The page that reaches the middle one's first row: above it, the first source read where
      // the middle one's copy begins, and the pages go on in that source.
      transcripts.get('fy-mid')!.most = 100;
      pageAsks.length = 0;
      const start = await leaf({ before: midOwn[0]!.timestamp, beforeId: midOwn[0]!.msgId, from: 'fy-mid' });
      expect(start.body).toEqual({
        messages: [...sourceRows.slice(2, 10), ...midRows.slice(0, 23)], reachedStart: false, olderFrom: 'fx-source',
      });
      expect(pageAsks).toEqual([
        { sid: 'fy-mid', before: midOwn[0]!.timestamp, beforeId: midOwn[0]!.msgId, scanWindows: 2 },
        { sid: 'fx-source', before: copy[0]!.timestamp },
      ]);

      // And on to the first source's first row: the start of everything.
      const top = await leaf({ before: sourceRows[2]!.timestamp, beforeId: 's2', from: 'fx-source' });
      expect(top.body).toEqual({ messages: sourceRows.slice(0, 2), reachedStart: true });
      // No row either source wrote after the session below it was made, on any page.
      const shown = [first, page, start, top].flatMap((r) => ids(r));
      for (const later of [...wroteLater, ...midLater]) expect(shown).not.toContain(later.msgId);
    });

    it('a page that reaches the middle one\'s first row while the first source cannot be read names the middle one again, never "the start", and the next ask goes on into the first source', async () => {
      // 2026-12-24: that page said it had reached the start of everything, and the first source's rows never came.
      transcripts.set('fy-mid', { rows: [...midRows, ...midLater], most: 100 });
      transcripts.set('fx-source', new Error('the host is away'));
      // The reader holds the middle one's own rows, and pages its transcript.
      const reader = readerOf('fy-leaf', midOwn, 'fy-mid');
      expect(await reader.loadEarlier()).toEqual({ messages: midRows.slice(1, 23), reachedStart: false, olderFrom: 'fy-mid', earlierNotReadable: FORK_SOURCES_UNREAD });
      expect(await reader.loadEarlier()).toEqual({ messages: [], reachedStart: false, olderFrom: 'fy-mid', earlierNotReadable: FORK_SOURCES_UNREAD });
      transcripts.set('fx-source', { rows: [...sourceRows, ...wroteLater], most: 8 });
      expect(await reader.loadEarlier()).toEqual({ messages: [...sourceRows.slice(2, 10), midRows[0]], reachedStart: false, olderFrom: 'fx-source' });
      expect(await reader.loadEarlier()).toEqual({ messages: sourceRows.slice(0, 2), reachedStart: true });
      // The rows, in the order, of a reader whose sources could be read all along.
      const fine = readerOf('fy-leaf', midOwn, 'fy-mid');
      await fine.loadEarlier();
      await fine.loadEarlier();
      expect(reader.ids()).toEqual(fine.ids());
      expect(reader.ids()).toEqual([...sourceRows.slice(0, 10), ...midRows].map((m) => m.msgId));
    });
  });
});

describe('joinForkPrefix', () => {
  it('a fork that copied its parent into its own transcript is not given the parent twice', () => {
    const embedded = [...parent, row('f1', 10)];
    expect(joinForkPrefix(parent, embedded)).toEqual({ messages: embedded, forkBoundaryIndex: 3 });
    expect(joinForkPrefix([], forkTail)).toEqual({ messages: forkTail });
    // An older page of a long fork: the start of its copy of the parent, the copy's end not on it.
    const pageOfCopy = [parent[0]!, parent[1]!];
    expect(joinForkPrefix(parent, pageOfCopy, { page: true })).toEqual({ messages: pageOfCopy });
  });
});

describe('every reader that joins a fork\'s ancestors', () => {
  it('goes through fork-prefix.ts (find too: it pages the fork first, then joins its ancestors there)', () => {
    // Each joiner cuts the ancestors at a rewind point; a new joiner shows up as a new caller.
    const files: string[] = [];
    const walk = (dir: string) => readdirSync(dir, { withFileTypes: true }).forEach((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p);
    });
    walk('src');
    const callers = files.filter((f) => /cutAncestorHistoryAtRewindPoint\(/.test(readFileSync(f, 'utf8'))
      && !f.endsWith('session-rewind.ts')).map((f) => f.split(path.sep).join('/')).sort();
    expect(callers).toEqual(['src/core/sessions/fork-prefix.ts']);
  });
});
