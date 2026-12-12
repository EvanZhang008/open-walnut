/**
 * GET /:sessionId/history?before=<ISO> — one page of history older than the oldest row
 * the client holds, for a transcript past the full read's byte ceiling.
 *
 * The reported failure (2026-10-04, a 38 MB session): "Load earlier messages" did
 * nothing, because the only read past the tail was the full read, which that file
 * can never complete, so every click re-served the same 4 MB tail. The route now
 * pages such a transcript in bounded windows; the window reader has its own tests
 * (tests/core/session-projection-paging.test.ts). Pinned here is the route contract:
 *   · a page is {messages, reachedStart} and never carries the tail-sized `windowed`
 *     payload, cursor, or `unsettled` stamps;
 *   · a journal session and an unknown session answer `unavailable`, not an error and
 *     not a wrong page (a fork pages its own transcript: sessions-history-fork-window.test.ts);
 *   · a transcript the window reader cannot read answers `unavailable: unreadable`;
 *   · a bad `before` is a 400; a reader failure is a 502 the client retries.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

type Row = { msgId: string; role: string; text: string; timestamp: string; tools?: unknown[]; rawTail?: string; rawText?: string };
type Want = { minMessages: number; minText: number; isText: (m: Row) => boolean; beforeId?: string };
type FileStart = { byte: number; epoch?: string };
type Page = { messages: Row[]; reachedStart: boolean; windowStart?: FileStart };
const calls: Array<{ sessionId: string; cwd?: string; host?: string; before: string; want: Want; held?: FileStart; at: number; ask?: { answerByAt: number; preferCopy: boolean } }> = [];
let pageAnswer: Page | null | Error = { messages: [], reachedStart: true };
/** Pages before this stamp end only once the test lets them (`letHeldEnd`). */
let heldBefore: string | null = null;
/** The page answered for one `before` (else pageAnswer). */
const pageFor = new Map<string, Page>();
let held: Promise<void> = Promise.resolve();
let letHeldEnd = () => {};

vi.mock('../../../src/core/session-history-pages.js', () => ({
  readSessionHistoryBefore: async (sessionId: string, cwd: string | undefined, host: string | undefined, before: string, want: Want, heldStart?: FileStart) => {
    const { countForPage, currentReadAsk } = await import('../../../src/core/hosts/read-progress.js');
    calls.push({ sessionId, cwd, host, before, want, held: heldStart, at: Date.now(), ask: currentReadAsk() });
    // One host ask of 7 ms, as the page's read would count it (sessions/host-history-reads.ts).
    countForPage((t) => { t.asks++; t.askMs += 7; t.answers.same = (t.answers.same ?? 0) + 1; t.copyMissed['not-final'] = 1; });
    if (before === heldBefore) await held;
    const answer = pageFor.get(before) ?? pageAnswer;
    if (answer instanceof Error) throw answer;
    return answer;
  },
  olderPageRead: async () => 'windows-only' as const,
}));

/** Sessions whose size probe the route asked to keep fresh (host-history-probe-keep.ts). */
const probeKeeps: Array<{ sid: string; host: string }> = [];
vi.mock('../../../src/core/sessions/host-history-probe-keep.js', () => ({
  keepProbeFresh: (sid: string, _cwd: string | undefined, host: string) => { probeKeeps.push({ sid, host }); },
}));

// A connected host that answers pings (a session on another host).
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  daemonConnectWouldWait: () => 'connected',
  probeDaemonLiveness: async () => true,
  daemonHeardBytes: () => -1,
  daemonLinkSilent: () => false,
  daemonRoundTripMs: () => 0,
  waitDaemonHandover: async () => false,
}));

vi.mock('../../../src/core/sessions/session-lifecycle.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/core/sessions/session-lifecycle.js')>();
  return {
    ...actual,
    // The full read must never be reached by a `before` request.
    readProviderSessionHistory: async () => { throw new Error('full read must not run for ?before='); },
  };
});

import express from 'express';
import request from 'supertest';
import { sessionsRouter } from '../../../src/web/routes/sessions.js';
import { errorHandler } from '../../../src/web/middleware/error-handler.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { WALNUT_HOME } from '../../../src/constants.js';
import { resetSharedHostReadsForTest } from '../../../src/core/hosts/remote-read-bound.js';
import { assistantRawTextFilter } from '../../../src/web/routes/raw-text-json.js';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sessions', sessionsRouter);
  app.use(errorHandler);
  return app;
}

function row(i: number, extra: Partial<Row> = {}): Row {
  return {
    msgId: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `message ${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    ...extra,
  };
}

const BEFORE = '2026-01-01T01:00:00.000Z';

describe('GET /:sessionId/history?before=', () => {
  beforeEach(async () => {
    await fs.mkdir(WALNUT_HOME, { recursive: true });
    calls.length = 0;
    probeKeeps.length = 0;
    pageAnswer = { messages: [], reachedStart: true };
    heldBefore = null;
    pageFor.clear();
    resetSharedHostReadsForTest();
  });

  afterEach(async () => {
    _resetSessionTrackerForTesting();
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it('serves the page oldest first with reachedStart, and no cursor or windowed flag', async () => {
    const sid = 'before-page-001';
    await createSessionRecord(sid, 'task-1', 'p');
    await updateSessionRecord(sid, { cwd: '/tmp/marina/pages' });
    pageAnswer = { messages: [row(1), row(2), row(3)], reachedStart: false };

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });

    expect(res.status).toBe(200);
    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['m1', 'm2', 'm3']);
    expect(res.body.reachedStart).toBe(false);
    expect(res.body).not.toHaveProperty('cursor');
    expect(res.body).not.toHaveProperty('windowed');
    expect(res.body).not.toHaveProperty('delta');
    expect(res.body).not.toHaveProperty('unavailable');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ sessionId: sid, cwd: '/tmp/marina/pages', before: BEFORE });
    expect(calls[0].want.minMessages).toBeGreaterThanOrEqual(400);
  });

  it('a page with raw=1 keeps an assistant row\'s written reply (rawText); without it, it does not', async () => {
    // The chat's written replies read the rows an older page brought this way (web/src/components/sessions/written-replies.tsx).
    const sid = 'before-raw-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    const tail = '\n<walnut-card thread="th-00000000be02" state="answered" latest="The peas are in"/>';
    pageAnswer = { messages: [row(0), row(1, { text: 'The peas are in.', rawTail: tail })], reachedStart: true };
    const app = express();
    app.use(express.json());
    app.use('/api', assistantRawTextFilter);
    app.use('/api/sessions', sessionsRouter);
    app.use(errorHandler);

    const raw = await request(app).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, raw: '1' });
    expect(raw.status).toBe(200);
    expect(raw.body.messages[1]).toMatchObject({ msgId: 'm1', rawText: `The peas are in.${tail}` });
    expect(raw.body.messages[1]).not.toHaveProperty('rawTail');

    const plain = await request(app).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });
    expect(plain.status).toBe(200);
    expect(plain.body.messages[1].msgId).toBe('m1');
    expect(plain.body.messages[1]).not.toHaveProperty('rawText');
    expect(plain.body.messages[1]).not.toHaveProperty('rawTail');
  });

  it('never stamps a page row unsettled: the client would re-ask for ids the tail cannot answer', async () => {
    const sid = 'before-unsettled-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    const openCall = row(1, { role: 'assistant', tools: [{ toolUseId: 'tu-1', name: 'Bash' }] });
    pageAnswer = { messages: [openCall], reachedStart: true };

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });

    expect(res.status).toBe(200);
    expect(res.body.messages[0]).not.toHaveProperty('unsettled');
    expect(res.body.reachedStart).toBe(true);
  });

  it('counts a page in prose: the human\'s words and the assistant\'s, not injected lines or empty rows', async () => {
    const sid = 'before-prose-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });

    const { isText, minText } = calls[0].want;
    expect(minText).toBeGreaterThan(0);
    expect(isText(row(0, { role: 'user', text: 'please clean up' }))).toBe(true);
    expect(isText(row(1, { role: 'assistant', text: 'Done.' }))).toBe(true);
    expect(isText(row(2, { role: 'assistant', text: '   ' }))).toBe(false);
    expect(isText(row(3, { role: 'user', text: 'x', ...{ injected: true } } as Partial<Row>))).toBe(false);
  });

  it('an unknown session answers unavailable, not a 500', async () => {
    const res = await request(createApp()).get('/api/sessions/no-such-session/history').query({ before: BEFORE });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [], reachedStart: false, unavailable: 'session-not-found' });
  });

  it('a transcript the window reader cannot read (rewound, path unresolved) answers unavailable: unreadable', async () => {
    const sid = 'before-unreadable-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    pageAnswer = null;

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ messages: [], reachedStart: false, unavailable: 'unreadable' });
  });

  it('a reader failure is a 502 the client can retry, and the full read never runs', async () => {
    const sid = 'before-fail-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    pageAnswer = new Error('Remote read timeout (30s)');

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE });

    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/timeout/i);
  });

  // 2026-12-11, a 1 GB session on a host behind the user's relay: each older page asked that host 3 to 5
  // times on the click (1.2 to 1.5 s). The next page is read as the page is answered, so its windows
  // are kept here by the next click (tests/core/sessions/host-history-final-range.test.ts).
  it('on another host, the next older page is read in the background, as the console will ask it', async () => {
    const sid = 'before-ahead-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { cwd: '/tmp/marina/pages', host: 'clouddev' } as never);
    pageAnswer = { messages: [row(1), row(2)], reachedStart: false };

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' });

    expect(res.body.messages.map((m: Row) => m.msgId)).toEqual(['m1', 'm2']);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ sessionId: sid, host: 'clouddev', before: row(1).timestamp, want: { minMessages: 0, minText: 20, beforeId: 'm1' } });
  });

  // 2026-12-11 on the Mac: the read ahead ran under its request's ceiling, long past once the page had
  // gone, so its host reads had -561 ms left and skipped their copies on disk: every window crossed whole.
  it('a read ahead started after the response has time of its own to load its copies from disk', async () => {
    const sid = 'before-ahead-time';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { host: 'clouddev' } as never);
    pageAnswer = { messages: [row(1), row(2)], reachedStart: false };

    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    const { DISK_LOAD_MS, STALE_ANSWER_MARGIN_MS } = await import('../../../src/core/sessions/host-history-kept.js');
    const { READ_AHEAD_MS } = await import('../../../src/web/routes/sessions.js');
    const ahead = calls[1]!;
    // A ceiling of its own, counted from its start, never the answered request's.
    expect(ahead.ask?.preferCopy).toBe(false);
    expect(ahead.ask!.answerByAt - ahead.at).toBeGreaterThan(READ_AHEAD_MS - 5_000);
    // What host-history-kept.ts heldFromDisk waits for its copy: all of DISK_LOAD_MS.
    expect(ahead.ask!.answerByAt - ahead.at - STALE_ANSWER_MARGIN_MS).toBeGreaterThanOrEqual(DISK_LOAD_MS);
  });

  /** The "older page answered" lines logged while `run` ran. */
  async function olderPageLines(run: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> {
    const { log } = await import('../../../src/logging/index.js');
    const info = vi.spyOn(log.web, 'info');
    try {
      await run();
      return info.mock.calls.filter(([msg]) => msg === 'older page answered').map(([, data]) => data as Record<string, unknown>);
    } finally {
      info.mockRestore();
    }
  }

  it('each older page answered logs one line: who read it, what it asked, and the work after the read', async () => {
    const sid = 'before-log-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { host: 'clouddev' } as never);
    pageAnswer = { messages: [row(1), row(2)], reachedStart: true };

    const lines = await olderPageLines(() => request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' }));

    expect(lines).toHaveLength(1);
    // The read's own counts reach the line (the tally travels with the page it made).
    expect(lines[0]).toMatchObject({
      sessionId: sid, host: 'clouddev', outcome: 'page', by: 'click', asks: 1, askMs: 7, answers: { same: 1 }, joins: 0,
      finalCopies: 0, recentCopies: 0, probeReused: false, probeAsks: 0, copyMissed: { 'not-final': 1 },
      rows: 2, imageChecks: 0, imageAsks: 0, ms: expect.any(Number), readMs: expect.any(Number), assemblyMs: expect.any(Number),
    });
  });

  it('a page that does not arrive logs its line too, with what its read asked; a session here logs none', async () => {
    const sid = 'before-log-fail';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { host: 'clouddev' } as never);
    pageAnswer = new Error('Remote read timeout (30s)');

    const failed = await olderPageLines(() => request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' }));
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ sessionId: sid, outcome: 'failed', asks: 1, askMs: 7 });
    expect(failed[0]).not.toHaveProperty('rows');

    const here = 'before-log-here';
    await createSessionRecord(here, `task-${here}`, 'p');
    pageAnswer = { messages: [row(1)], reachedStart: true };
    expect(await olderPageLines(() => request(createApp()).get(`/api/sessions/${here}/history`).query({ before: BEFORE }))).toEqual([]);
  });

  // 2026-12-11: where a page begins in the file goes to the console, which sends it back with the next
  // page; that page then reads only the whole windows below it (session-history-pages.ts OlderPage).
  it('a page answers where it begins in the file, and the next page and its read ahead read before it', async () => {
    const sid = 'before-held-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { host: 'clouddev' } as never);
    const start = { byte: 8 * 1024 * 1024, epoch: 'e1' };
    pageAnswer = { messages: [row(1), row(2)], reachedStart: false, windowStart: start };

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`)
      .query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1', heldByte: '12582912', heldEpoch: 'e1' });

    expect(res.body.windowStart).toEqual(start);
    expect(calls[0]!.held).toEqual({ byte: 12582912, epoch: 'e1' });
    // The read ahead asks the next page as the console will: before its first row, from its start.
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ before: row(1).timestamp, want: { beforeId: 'm1' }, held: start });
  });

  it('an older console (no heldByte), a bad heldByte, and a start naming no file page as before; a page with no start answers none', async () => {
    const sid = 'before-held-002';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    pageAnswer = { messages: [row(1)], reachedStart: false };

    const old = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9' });
    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm8', heldByte: '-4', heldEpoch: 'e1' });
    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm7', heldByte: '1e9', heldEpoch: 'e1' });
    // A start that names no incarnation of the file could be of one replaced since.
    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm6', heldByte: '4096' });

    expect(old.body).not.toHaveProperty('windowStart');
    expect(calls.map((c) => c.held)).toEqual([undefined, undefined, undefined, undefined]);
  });

  // 2026-12-12: a click after a minute of reading paid a round trip for the size probe alone.
  it('an older page of a host session with more before it keeps its size probe fresh; the start, a rewound session, a session here keep none', async () => {
    const remote = 'before-keep-remote';
    await createSessionRecord(remote, `task-${remote}`, 'p');
    await updateSessionRecord(remote, { host: 'clouddev' } as never);
    const rewound = 'before-keep-rewound';
    await createSessionRecord(rewound, `task-${rewound}`, 'p');
    await updateSessionRecord(rewound, { host: 'clouddev', inPlaceRewinds: [{ uuid: 'u1', lastUuidAtCommit: 'u0', at: '2026-12-12T00:00:00Z' }] } as never);
    const here = 'before-keep-here';
    await createSessionRecord(here, `task-${here}`, 'p');

    pageAnswer = { messages: [row(1)], reachedStart: true };
    await request(createApp()).get(`/api/sessions/${remote}/history`).query({ before: BEFORE, beforeId: 'm9' });
    expect(probeKeeps).toEqual([]);

    pageAnswer = { messages: [row(1)], reachedStart: false };
    await request(createApp()).get(`/api/sessions/${remote}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' });
    await request(createApp()).get(`/api/sessions/${rewound}/history`).query({ before: BEFORE, beforeId: 'm9' });
    await request(createApp()).get(`/api/sessions/${here}/history`).query({ before: BEFORE, beforeId: 'm9' });

    expect(probeKeeps).toEqual([{ sid: remote, host: 'clouddev' }]);
  });

  it('a click on the page being read ahead joins that read', async () => {
    const sid = 'before-ahead-002';
    await createSessionRecord(sid, `task-${sid}`, 'p');
    await updateSessionRecord(sid, { host: 'clouddev' } as never);
    pageAnswer = { messages: [row(1), row(2)], reachedStart: false };
    pageFor.set(row(1).timestamp, { messages: [row(0)], reachedStart: false });
    heldBefore = row(1).timestamp;
    held = new Promise<void>((r) => { letHeldEnd = r; });

    await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: BEFORE, beforeId: 'm9', turns: '20', loadingOk: '1' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    let res: { body: { messages: Row[] } } | undefined;
    const lines = await olderPageLines(async () => {
      const click = request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: row(1).timestamp, beforeId: 'm1', turns: '20', loadingOk: '1' }).then((r) => r);
      await new Promise((r) => setTimeout(r, 50));
      letHeldEnd();
      res = await click;
    });

    expect(res!.body.messages.map((m: Row) => m.msgId)).toEqual(['m0']);
    expect(calls.filter((c) => c.before === row(1).timestamp)).toHaveLength(1);
    // The click's line names the read ahead it joined, and that read's ask.
    expect(lines.find((l) => l.rows === 1)).toMatchObject({ outcome: 'page', by: 'read-ahead', asks: 1 });
  });

  it('no read ahead past the start, nor for a session on this machine', async () => {
    const remote = 'before-ahead-003';
    await createSessionRecord(remote, `task-${remote}`, 'p');
    await updateSessionRecord(remote, { host: 'clouddev' } as never);
    pageAnswer = { messages: [row(1), row(2)], reachedStart: true };
    await request(createApp()).get(`/api/sessions/${remote}/history`).query({ before: BEFORE, turns: '20' });
    const here = 'before-ahead-004';
    await createSessionRecord(here, `task-${here}`, 'p');
    pageAnswer = { messages: [row(1), row(2)], reachedStart: false };
    await request(createApp()).get(`/api/sessions/${here}/history`).query({ before: BEFORE, turns: '20' });
    // A page that is read ahead, asked after both: its read ahead starts as theirs would have, so once
    // it is seen, theirs would be too.
    const marker = 'before-ahead-005';
    await createSessionRecord(marker, `task-${marker}`, 'p');
    await updateSessionRecord(marker, { host: 'clouddev' } as never);
    await request(createApp()).get(`/api/sessions/${marker}/history`).query({ before: BEFORE, turns: '20' });
    await vi.waitFor(() => expect(calls.filter((c) => c.sessionId === marker)).toHaveLength(2));

    expect(calls.map((c) => c.sessionId)).toEqual([remote, here, marker, marker]);
  });

  it('a before that is not a timestamp is a 400 and reads nothing', async () => {
    const sid = 'before-bad-001';
    await createSessionRecord(sid, `task-${sid}`, 'p');

    const res = await request(createApp()).get(`/api/sessions/${sid}/history`).query({ before: 'yesterday-ish' });

    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
