/**
 * A fork whose sources could not be read just now (their host away, the history storage signed out
 * or not answering, a read that failed): the history route answers the fork's own rows and says
 * why, in words for the reader (`earlierNotReadable`). The page shows "Earlier messages can't be
 * loaded right now" above them and asks again by itself (tests/web/fork-sources-unread.test.ts).
 *
 * 2026-12-24: the answer was the fork's own rows with nothing said, so a fork opened while its
 * source's host was away looked as if it had no earlier part, and the failure was logged at warn
 * on every ask of a page that asks every few seconds.
 *
 * Mocked: the transcript readers (a source's read throws the failure). Real: the route, the join,
 * the words (fork-prefix.ts forkSourcesUnread, stored-history-words.ts) and the log call.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

type Row = { msgId: string; role: string; text: string; timestamp: string };
/** Each session's own transcript as a whole read answers it, or the failure its read throws. */
const own = new Map<string, Row[] | Error>();

vi.mock('../../../src/core/session-history.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/session-history.js')>();
  return {
    ...actual,
    readSessionHistory: async (sessionId: string) => {
      const rows = own.get(sessionId) ?? [];
      if (rows instanceof Error) throw rows;
      return [...rows];
    },
    readSessionHistoryRange: async () => null,
    isWindowedHistory: () => false,
  };
});
vi.mock('../../../src/core/session-history-pages.js', () => ({
  readSessionHistoryBefore: async () => null,
  olderPageRead: async () => 'windows-only' as const,
}));

import express from 'express';
import request from 'supertest';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { FORK_SOURCES_UNREAD, forkSourcesUnread, _resetSourcePartsForTests } from '../../../src/core/sessions/fork-prefix.js';
import { HISTORY_STORAGE_NO_ANSWER, HISTORY_STORAGE_SIGNED_OUT, HISTORY_STORAGE_UNREADABLE } from '../../../src/core/history-remote/stored-history-words.js';
import { REMOTE_CREDENTIALS_FAILED } from '../../../src/core/history-remote/credential-failure.js';
import { HOST_RECONNECTING, HostReconnectingError } from '../../../src/core/hosts/remote-read-bound.js';
import { OUTAGE_REPEAT_WINDOW_MS } from '../../../src/logging/outage-repeat.js';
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
const source = [row('p1', 1), row('p2', 2), row('p3', 3)];
const forkRows = [row('f10', 10), row('f11', 11)];
const ids = (res: { body: { messages: Row[] } }) => res.body.messages.map((m) => m.msgId);
const history = (query: Record<string, string | number>) => request(app()).get('/api/sessions/fu-fork/history').query(query);
/** What a page of this build sends with its full reads and deltas. */
const pagesOn = { olderFromOk: 1 };

/** The failures a source's read can end in, and the words the reader gets for each. */
const FAILURES: Array<[string, () => Error, string]> = [
  ['its history storage is signed out', () => new Error(`${REMOTE_CREDENTIALS_FAILED}: the sign-in has expired`), HISTORY_STORAGE_SIGNED_OUT],
  ['its history storage does not answer', () => new Error('could not read acme/fu-source.jsonl.zst from remote storage: connect ETIMEDOUT'), HISTORY_STORAGE_NO_ANSWER],
  ['its host is away', () => new HostReconnectingError('devbox', 'Devbox'), 'Reconnecting to Devbox'],
  ['its read fails for a cause the reader cannot act on', () => new Error('Remote read failed (devbox): ssh -o ProxyCommand="acme-proxy %h" devbox cat /x/y.jsonl\n    at read (reader.ts:12:3)'), FORK_SOURCES_UNREAD],
];

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  _resetSessionTrackerForTesting?.();
  own.clear(); _resetSourcePartsForTests();
  await createSessionRecord('fu-source', 'task-fu-source', 'proj');
  await createSessionRecord('fu-fork', 'task-fu-fork', 'proj', undefined, { forkedFromSessionId: 'fu-source' });
  own.set('fu-source', source);
  own.set('fu-fork', forkRows);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
});

describe('a fork whose sources could not be read just now', () => {
  it.each(FAILURES)('%s: the answer is the fork\'s own rows, and says why in words for the reader', async (_what, failure, words) => {
    own.set('fu-source', failure());
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.status).toBe(200);
    expect(ids(res)).toEqual(['f10', 'f11']);
    expect(res.body.earlierNotReadable).toBe(words);
    // None of what an answer that read the sources says: where the fork begins, that its earlier
    // part is elsewhere, the conversation's first message. A page that holds one of those keeps it.
    for (const gone of ['forkBoundaryIndex', 'earlierInSource', 'olderFrom', 'windowed']) expect(res.body, gone).not.toHaveProperty(gone);
    expect(res.body.initialUserText).toBe('');
    // The error's own text stays in the server's log.
    expect(JSON.stringify(res.body)).not.toMatch(/ProxyCommand|reader\.ts|ETIMEDOUT|sign-in has expired/);
  });

  it('a failure of the storage that names no cause carries its raw reason after the sentence, as the storage\'s other readers do', async () => {
    own.set('fu-source', new Error('could not read acme/fu-source.jsonl.zst from remote storage: AccessDenied'));
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.body.earlierNotReadable.startsWith(`${HISTORY_STORAGE_UNREADABLE} `)).toBe(true);
    expect(res.body.earlierNotReadable).toContain('AccessDenied');
  });

  it('a page open since before this word reads the same rows, and a turn\'s delta still answers no rows in another cursor space', async () => {
    own.set('fu-source', new Error('the transcript could not be parsed'));
    const old = await history({ tail: 400 });
    expect(ids(old)).toEqual(['f10', 'f11']);
    expect(old.body).toMatchObject({ total: 2, cursor: 2, earlierNotReadable: FORK_SOURCES_UNREAD });
    expect((await history({ since: 2, anchorMsgId: 'f11', anchorTail: 0, ...pagesOn })).status).toBe(503);
  });

  it('a turn\'s delta while it lasts answers 503 in one fixed sentence for the reader, whatever the cause; a host that is away answers for itself', async () => {
    // 2026-12-24: the text was a programmer's ("fork ancestor history unavailable (transient)"), and the
    // page puts a failed delta's text in its banner. Not the storage's own sentence either: the page
    // shows that one at once, and the full read it makes next names the cause above the rows.
    const delta = () => history({ since: 2, anchorMsgId: 'f11', anchorTail: 0, ...pagesOn });
    for (const [what, failure, words] of FAILURES) {
      if (words === 'Reconnecting to Devbox') continue;
      own.set('fu-source', failure());
      const res = await delta();
      expect(res.status, what).toBe(503);
      expect(res.body, what).toEqual({ error: FORK_SOURCES_UNREAD });
    }
    own.set('fu-source', new HostReconnectingError('devbox', 'Devbox'));
    const away = await delta();
    expect(away.status).toBe(503);
    expect(away.body).toMatchObject({ error: 'Reconnecting to Devbox', code: HOST_RECONNECTING });
  });

  it('readable again: the next read brings what the fork inherited, and the word is gone', async () => {
    own.set('fu-source', new HostReconnectingError('devbox', 'Devbox'));
    expect((await history({ tail: 400, ...pagesOn })).body.earlierNotReadable).toBe('Reconnecting to Devbox');
    own.set('fu-source', source);
    const back = await history({ tail: 400, ...pagesOn });
    expect(ids(back)).toEqual(['p1', 'p2', 'p3', 'f10', 'f11']);
    expect(back.body).toMatchObject({ forkBoundaryIndex: 3, initialUserText: 'row p2' });
    expect(back.body).not.toHaveProperty('earlierNotReadable');
  });

  it('a fork that ran no turn yet says it too, not that it is an empty conversation', async () => {
    own.set('fu-fork', []);
    own.set('fu-source', new HostReconnectingError('devbox', 'Devbox'));
    const res = await history({ tail: 400, ...pagesOn });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ messages: [], total: 0, earlierNotReadable: 'Reconnecting to Devbox' });
    expect(res.body).not.toHaveProperty('historyUnavailable');
  });
});

describe('how loud a failed read of a fork\'s sources is', () => {
  const told = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter(([m]) => m === 'failed to load fork source history').length;

  it('told once: the page asks again every few seconds, and those repeats are written below warn', async () => {
    const warn = vi.spyOn(log.web, 'warn');
    const info = vi.spyOn(log.web, 'info');
    own.set('fu-source', new Error('the transcript could not be parsed'));
    for (let i = 0; i < 4; i++) await history({ tail: 400, ...pagesOn });
    expect(told(warn)).toBe(1);
    expect(told(info)).toBe(3);

    // Read once, then failing again: another failure, told again.
    own.set('fu-source', source);
    await history({ tail: 400, ...pagesOn });
    own.set('fu-source', new Error('the transcript could not be parsed'));
    await history({ tail: 400, ...pagesOn });
    expect(told(warn)).toBe(2);

    // Another cause is another failure.
    own.set('fu-source', new Error(`${REMOTE_CREDENTIALS_FAILED}: the sign-in has expired`));
    await history({ tail: 400, ...pagesOn });
    await history({ tail: 400, ...pagesOn });
    expect(told(warn)).toBe(3);

    // A host that is away is the expected answer while it is: never a warn, the first time either.
    own.set('fu-source', new HostReconnectingError('devbox', 'Devbox'));
    await history({ tail: 400, ...pagesOn });
    expect(told(warn)).toBe(3);
  });

  it('forkSourcesUnread: the same words for the same fork repeat until the logger\'s window is over', () => {
    const err = new Error('the transcript could not be parsed');
    expect(forkSourcesUnread('fork-a', err, undefined, 0)).toEqual({ reason: FORK_SOURCES_UNREAD, repeated: false });
    expect(forkSourcesUnread('fork-a', err, undefined, 60_000).repeated).toBe(true);
    expect(forkSourcesUnread('fork-b', err, undefined, 60_000).repeated).toBe(false);
    expect(forkSourcesUnread('fork-a', err, undefined, OUTAGE_REPEAT_WINDOW_MS + 1).repeated).toBe(false);
    // The host's words when it is away, and the storage's sentence before either.
    expect(forkSourcesUnread('fork-c', err, 'Reconnecting to Devbox', 0).reason).toBe('Reconnecting to Devbox');
    expect(forkSourcesUnread('fork-c', new Error(`${REMOTE_CREDENTIALS_FAILED}: expired`), 'Reconnecting to Devbox', 0).reason).toBe(HISTORY_STORAGE_SIGNED_OUT);
    // The raw reason some storage failures carry differs at every ask: the sentence is what repeats.
    const denied = (n: number) => new Error(`could not read a.jsonl.zst from remote storage: AccessDenied, request ${n}`);
    expect(forkSourcesUnread('fork-d', denied(1), undefined, 0).repeated).toBe(false);
    expect(forkSourcesUnread('fork-d', denied(2), undefined, 1).repeated).toBe(true);
  });

  it('forkSourcesUnread remembers a bounded number of forks: the oldest is told again', () => {
    const err = new Error('the transcript could not be parsed');
    forkSourcesUnread('fork-first', err, undefined, 0);
    for (let i = 0; i < 300; i++) forkSourcesUnread(`fork-${i}`, err, undefined, 1);
    expect(forkSourcesUnread('fork-299', err, undefined, 2).repeated).toBe(true);
    expect(forkSourcesUnread('fork-first', err, undefined, 2).repeated).toBe(false);
  });
});
