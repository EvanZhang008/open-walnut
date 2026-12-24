/**
 * A fork read as a window of its own transcript never gets its ancestors joined above that
 * window (2026-11-17: two forks past the byte ceiling were served as [parent][4 MB tail],
 * months of the fork's own turns missing between the two; each turn moved the tail's start, so
 * every refresh took rows out of the middle of what the reader saw). The ancestors come with the
 * older page that reaches the fork's own start, in the web route and the /api/v1 rich history.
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

const windowedArrays = new WeakSet<object>();
vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>();
  return {
    ...actual,
    readSessionHistory: async (sessionId: string) => {
      reads.push(sessionId);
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
vi.mock('../../../src/core/session-history-pages.js', () => ({
  readSessionHistoryBefore: async () => pageAnswer,
  olderPageRead: async () => 'windows-only' as const,
}));

import express from 'express';
import request from 'supertest';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { readSessionRichHistory } from '../../../src/core/sessions/session-lifecycle.js';
import { joinForkPrefix } from '../../../src/core/sessions/fork-prefix.js';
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

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  _resetSessionTrackerForTesting?.();
  own.clear(); reads.length = 0; heads.clear();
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
    // message is not the conversation's.
    expect(res.body.windowed).toBeUndefined();
    expect(res.body.initialUserText).toBeUndefined();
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
      expect((await history({ since: 6, anchorMsgId: 'f82', anchorTail: 0 })).body).toMatchObject({ delta: true, earlierInSource: false, cursor: 7 });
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
    expect(res.body).not.toHaveProperty('initialUserText');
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
