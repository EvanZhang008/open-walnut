/**
 * Unit tests for the pure halves of session rewind + pinned-message validation.
 *
 * Deliberately NOT covered here (they need a live CLI / spawn): the
 * `rewind_files` control round-trip and the `--resume-session-at` fork spawn.
 * What IS covered is every rule that decides whether a rewind is even offered,
 * plus the acceptance behaviour of a committed rewind cut — the piece whose
 * failure mode is silent ("the messages I rewound away came back").
 *
 * The last describe replaces the deleted `applyInPlaceRewindCuts` offset-slicer
 * block, re-expressed against the recorded-cut filter
 * (computeRewindDeadSet, src/core/transcript-chain.ts). The fine-grained region
 * rules (index math, duplicate uuids, per-cut degrade, queue dead keys) and the
 * CLI-chain machinery (leaf rule, walk termination, parallel-tool DAG) live in
 * tests/core/transcript-chain.test.ts; the end-to-end read is
 * tests/core/session-history-chain-walk.test.ts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isRewindableMessageId,
  cutAncestorHistoryAtRewindPoint,
  lastRowKeptByRewind,
  rewindCutRowOf,
  REWIND_KEEPS_NO_ROW,
} from '../../src/core/sessions/session-rewind.js';
import { parseSessionMessages } from '../../src/core/history-parse.js';
import { normalizePinnedMessages } from '../../src/core/sessions/session-lifecycle.js';
import { computeRewindDeadSet } from '../../src/core/transcript-chain.js';
import { transcript, survivingUuids, cutHere } from '../helpers/transcript-fixtures.js';

describe('isRewindableMessageId', () => {
  it('accepts a CLI transcript uuid', () => {
    expect(isRewindableMessageId('0199f8b1-4c2a-4f77-9b31-2c8de5a91f04')).toBe(true);
    // Case-insensitive: some transcripts carry upper-case uuids.
    expect(isRewindableMessageId('0199F8B1-4C2A-4F77-9B31-2C8DE5A91F04')).toBe(true);
  });

  it('rejects the id shapes the CLI cannot resolve', () => {
    // API assistant message id — real, but not a transcript line uuid.
    expect(isRewindableMessageId('msg_01ABCdefGHIjklMNOpqrst')).toBe(false);
    // Walnut's synthetic ids for lines that carried no uuid.
    expect(isRewindableMessageId('queue-2026-08-28T10:00:00.000Z')).toBe(false);
    expect(isRewindableMessageId('2026-08-28T10:00:00.000Z-4')).toBe(false);
    expect(isRewindableMessageId(undefined)).toBe(false);
    expect(isRewindableMessageId('')).toBe(false);
    // Nearly-a-uuid shapes must not slip through (a spawn with one exits 1).
    expect(isRewindableMessageId('0199f8b1-4c2a-4f77-9b31-2c8de5a91f0')).toBe(false);
    expect(isRewindableMessageId('0199f8b14c2a4f779b312c8de5a91f04')).toBe(false);
  });
});

describe('cutAncestorHistoryAtRewindPoint', () => {
  const msgs = (...ids: string[]) => ids.map((msgId) => ({ msgId }));

  it('keeps the rewind point and drops everything after it', () => {
    const cut = cutAncestorHistoryAtRewindPoint(msgs('a', 'b', 'c', 'd'), 'b');
    expect(cut.found).toBe(true);
    expect(cut.messages.map((m) => m.msgId)).toEqual(['a', 'b']);
    expect(cut.dropped).toBe(2);
  });

  it('cuts at the LAST occurrence — the immediate parent is the array tail', () => {
    // A re-forked chain concatenates root…parent, so the same uuid can appear
    // once per ancestor. Cutting at the first would throw away the parent's copy
    // of the whole conversation.
    const cut = cutAncestorHistoryAtRewindPoint(msgs('a', 'b', 'c', 'a', 'b', 'c'), 'b');
    expect(cut.messages.map((m) => m.msgId)).toEqual(['a', 'b', 'c', 'a', 'b']);
    expect(cut.dropped).toBe(1);
  });

  it('is a no-op when the anchor is gone, and says so', () => {
    const input = msgs('a', 'b');
    const cut = cutAncestorHistoryAtRewindPoint(input, 'zz');
    expect(cut.found).toBe(false);
    expect(cut.dropped).toBe(0);
    expect(cut.messages).toBe(input);
  });

  it('is a no-op for an ordinary (non-rewound) fork', () => {
    const input = msgs('a', 'b');
    expect(cutAncestorHistoryAtRewindPoint(input, undefined).messages).toBe(input);
  });

  it('drops nothing when the rewind point is the last message', () => {
    const cut = cutAncestorHistoryAtRewindPoint(msgs('a', 'b'), 'b');
    expect(cut.found).toBe(true);
    expect(cut.dropped).toBe(0);
    expect(cut.messages.map((m) => m.msgId)).toEqual(['a', 'b']);
  });
});

describe('where a rewind\'s copy ends, among the rows of its parent\'s history', () => {
  // 2026-12-23: the copy recorded only the transcript line its CLI resumes at. The rows are what
  // is cut, and an answer's row is named by its API message id, so the cut found the place only
  // when the row before the message was one of the human's own. After an answer (the usual case)
  // it found nothing, and the copy showed its parent whole until its first turn. The rows here
  // come from the reader itself, never named by hand: a fixture of his messages alone hid this.
  const U = (n: number) => `0199cc01-0000-4000-8000-00000000000${n}`;
  const A = (n: number) => `0199cc02-0000-4000-8000-00000000000${n}`;
  const rowsOf = (t: ReturnType<typeof transcript>) => parseSessionMessages(t.text());
  const words = (rows: ReadonlyArray<{ text: string }>) => rows.map((r) => r.text);
  /** The cut a copy's history read makes, from what its row holds. */
  const keptBy = (rows: ReturnType<typeof rowsOf>, row: { rewoundAtMessageUuid: string; rewoundAtRowId?: string }) =>
    cutAncestorHistoryAtRewindPoint(rows, rewindCutRowOf(row));

  it('after an answer, the copy ends at the answer\'s row, which the line it resumes at does not name', () => {
    const t = transcript();
    t.user(U(1), 'first').assistant(A(1), 'answer one').user(U(2), 'second').assistant(A(2), 'answer two').user(U(3), 'third').assistant(A(3), 'answer three');
    const rows = rowsOf(t);
    const target = rows.find((r) => r.msgId === U(2))!;
    const row = lastRowKeptByRewind(rows, target);
    // The line before the ask is the answer's, A(1): no row carries a line's uuid for an answer.
    expect(row).toBe(`msg_${A(1)}`);
    expect(keptBy(rows, { rewoundAtMessageUuid: A(1) }).found).toBe(false);
    const cut = keptBy(rows, { rewoundAtMessageUuid: A(1), rewoundAtRowId: row });
    expect(cut.found).toBe(true);
    expect(words(cut.messages)).toEqual(['first', 'answer one']);
    expect(cut.dropped).toBe(4);
  });

  it('an answer written as several lines is one row, and the copy ends at the last answer before the ask', () => {
    const t = transcript();
    t.user(U(1), 'first')
      .toolUse(A(1), 'toolu_one', { msgId: 'msg_tool' })
      .toolResult(U(8), 'toolu_one', 'ran')
      .assistant(A(2), 'done', { msgId: 'msg_done' })
      .user(U(2), 'second').assistant(A(3), 'answer two');
    const rows = rowsOf(t);
    const row = lastRowKeptByRewind(rows, rows.find((r) => r.msgId === U(2))!);
    expect(row).toBe('msg_done');
    const cut = keptBy(rows, { rewoundAtMessageUuid: A(2), rewoundAtRowId: row });
    expect(cut.messages.at(-1)!.msgId).toBe('msg_done');
    expect(cut.messages.some((r) => r.msgId === U(2))).toBe(false);
  });

  it('after a message of his own, the row is that message: the same id the line carries', () => {
    const t = transcript();
    t.user(U(1), 'first').user(U(2), 'second').user(U(3), 'third');
    const rows = rowsOf(t);
    expect(lastRowKeptByRewind(rows, rows.find((r) => r.msgId === U(3))!)).toBe(U(2));
    // A copy made before the row was recorded: the line's uuid is looked for, as before.
    expect(words(keptBy(rows, { rewoundAtMessageUuid: U(2) }).messages)).toEqual(['first', 'second']);
  });

  it('a notice shown before the ask stays, as it does in place, and a row still queued is never the one', () => {
    // The line before the ask is the one the CLI resumes at, a notice's too; in place its row stays.
    const rows = [
      { msgId: U(1), role: 'user' as const },
      { msgId: 'msg_one', role: 'assistant' as const },
      { msgId: U(7), role: 'system' as const },
      { msgId: 'queue-2026-12-23T00:00:00.000Z', role: 'user' as const, queued: true },
      { msgId: U(2), role: 'user' as const },
    ];
    expect(lastRowKeptByRewind(rows, rows[4])).toBe(U(7));
    expect(lastRowKeptByRewind([rows[0], rows[1], rows[3], rows[4]], rows[4])).toBe('msg_one');
  });

  it('messages he sent together are one line: all of it goes, whichever of them he went back to', () => {
    // history-parse.ts `lineUuid`: the earlier sends of a joined line name the line they were written on.
    const rows = [
      { msgId: U(1), role: 'user' as const },
      { msgId: 'msg_one', role: 'assistant' as const },
      { msgId: U(4), role: 'user' as const, lineUuid: U(5) },
      { msgId: U(5), role: 'user' as const },
    ];
    expect(lastRowKeptByRewind(rows, rows[3])).toBe('msg_one');
    expect(lastRowKeptByRewind(rows, rows[2])).toBe('msg_one');
  });

  it('back to before the first row, the copy keeps none of them: said as such, never left to the line\'s uuid', () => {
    // The line it resumes at draws no row (a hook's, at the start of the transcript). Looked for
    // among the rows it was found nowhere, and the copy showed its source whole, for good.
    const t = transcript();
    t.user(U(1), 'first').assistant(A(1), 'answer one');
    const rows = rowsOf(t);
    const row = lastRowKeptByRewind(rows, rows[0]);
    expect(row).toBe(REWIND_KEEPS_NO_ROW);
    const cut = keptBy(rows, { rewoundAtMessageUuid: '0199cc03-0000-4000-8000-000000000001', rewoundAtRowId: row });
    expect(cut).toEqual({ messages: [], found: true, dropped: 2 });
    // A window of a long history begins in its middle: what lies before it is not known, and nothing is claimed.
    expect(lastRowKeptByRewind(rows, rows[0], false)).toBeUndefined();
    // A message that is not among the rows names no row either.
    expect(lastRowKeptByRewind(rows, { msgId: U(9) })).toBeUndefined();
    // A copy from before the row was recorded: the line's uuid, as before.
    expect(rewindCutRowOf({ rewoundAtMessageUuid: A(1) })).toBe(A(1));
  });
});

describe('normalizePinnedMessages', () => {
  const pin = (over: Record<string, unknown> = {}) => ({
    msgId: 'm1', label: 'Ship the release', role: 'user',
    timestamp: '2026-08-28T10:00:00.000Z', pinnedAt: '2026-08-28T10:01:00.000Z',
    ...over,
  });

  it('round-trips a well-formed list', () => {
    const out = normalizePinnedMessages([pin(), pin({ msgId: 'm2', role: 'assistant' })]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({
      msgId: 'm1', label: 'Ship the release', role: 'user',
      timestamp: '2026-08-28T10:00:00.000Z', pinnedAt: '2026-08-28T10:01:00.000Z',
    });
    expect(out[1].role).toBe('assistant');
  });

  it('collapses duplicate msgIds to the first entry', () => {
    // A double-clicked pin button must not produce two outline rows for one message.
    const out = normalizePinnedMessages([pin({ label: 'first' }), pin({ label: 'second' })]);
    expect(out).toHaveLength(1);
    expect(out[0].label).toBe('first');
  });

  it('trims and caps the label, and tolerates a missing one', () => {
    const out = normalizePinnedMessages([
      pin({ label: `  ${'x'.repeat(400)}  ` }),
      pin({ msgId: 'm2', label: undefined }),
    ]);
    expect(out[0].label).toHaveLength(300);
    expect(out[1].label).toBe('');
  });

  it('defaults an unknown role to assistant and stamps a missing pinnedAt', () => {
    const out = normalizePinnedMessages([pin({ role: 'robot', pinnedAt: undefined })]);
    expect(out[0].role).toBe('assistant');
    expect(Number.isNaN(Date.parse(out[0].pinnedAt))).toBe(false);
  });

  it('rejects the whole patch on a bad entry rather than dropping it silently', () => {
    // A pin the user believes they saved, that vanished on reload, is worse than
    // a visible error.
    expect(() => normalizePinnedMessages('nope')).toThrow(/must be an array/);
    expect(() => normalizePinnedMessages([null])).toThrow(/must be an object/);
    expect(() => normalizePinnedMessages([pin({ msgId: '' })])).toThrow(/msgId/);
    expect(() => normalizePinnedMessages([pin({ msgId: 42 })])).toThrow(/msgId/);
    expect(() => normalizePinnedMessages([pin({ msgId: 'x'.repeat(201) })])).toThrow(/msgId/);
  });

  it('caps the list length', () => {
    const many = Array.from({ length: 201 }, (_, i) => pin({ msgId: `m${i}` }));
    expect(() => normalizePinnedMessages(many)).toThrow(/at most 200/);
    expect(normalizePinnedMessages(many.slice(0, 200))).toHaveLength(200);
  });

  // ── Quote pins (a passage inside a message, not the whole message) ──
  const quotePin = (over: Record<string, unknown> = {}) => pin({
    id: 'aaaaaaaa-1111-4aaa-8bbb-000000000001',
    label: 'rewrites the index',
    quote: { exact: 'rewrites the index', prefix: 'Phase two ', suffix: ' in place' },
    ...over,
  });

  it('round-trips a quote pin with its selector', () => {
    const out = normalizePinnedMessages([quotePin()]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('aaaaaaaa-1111-4aaa-8bbb-000000000001');
    expect(out[0].quote).toEqual({
      exact: 'rewrites the index', prefix: 'Phase two ', suffix: ' in place',
    });
  });

  it('keeps a whole-message pin and several quote pins on ONE message', () => {
    const out = normalizePinnedMessages([
      pin(),
      quotePin(),
      quotePin({ id: 'aaaaaaaa-2222-4aaa-8bbb-000000000002', quote: { exact: 'verifies checksums' } }),
    ]);
    expect(out).toHaveLength(3);
    expect(out.filter((p) => p.quote)).toHaveLength(2);
    // The msgId collapse applies to whole-message pins only — a passage is a
    // separate mark the user made deliberately.
    expect(out.every((p) => p.msgId === 'm1')).toBe(true);
  });

  it('collapses a double-clicked quote pin by id AND by identical selector', () => {
    const byId = normalizePinnedMessages([quotePin(), quotePin({ label: 'second' })]);
    expect(byId).toHaveLength(1);
    expect(byId[0].label).toBe('rewrites the index');
    // Two different uuids for the same passage still collapse: two identical
    // outline rows are indistinguishable to the person reading them.
    const bySelector = normalizePinnedMessages([
      quotePin(),
      quotePin({ id: 'aaaaaaaa-3333-4aaa-8bbb-000000000003' }),
    ]);
    expect(bySelector).toHaveLength(1);
  });

  it('rejects a malformed quote or id for the whole patch', () => {
    expect(() => normalizePinnedMessages([quotePin({ quote: { exact: '' } })])).toThrow(/quote\.exact/);
    expect(() => normalizePinnedMessages([quotePin({ quote: { exact: '  ' } })])).toThrow(/quote\.exact/);
    expect(() => normalizePinnedMessages([quotePin({ quote: { exact: 42 } })])).toThrow(/quote\.exact/);
    expect(() => normalizePinnedMessages([quotePin({ quote: 'nope' })])).toThrow(/quote must be an object/);
    expect(() => normalizePinnedMessages([quotePin({ quote: { exact: 'x'.repeat(2001) } })]))
      .toThrow(/quote\.exact/);
    expect(() => normalizePinnedMessages([quotePin({
      quote: { exact: 'ok', prefix: 'y'.repeat(65) },
    })])).toThrow(/quote\.prefix/);
    expect(() => normalizePinnedMessages([quotePin({ id: 'z'.repeat(65) })])).toThrow(/\[\]\.id/);
    expect(() => normalizePinnedMessages([quotePin({ id: 42 })])).toThrow(/\[\]\.id/);
  });

  it('SYNTHESIZES an id for a quote pin that arrives without one', () => {
    // Rejecting it would brick the list: every pin write PATCHes the whole array,
    // so one id-less entry would 400 each later write and nothing could be unpinned.
    const out = normalizePinnedMessages([quotePin({ id: undefined })]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(out[0].quote?.exact).toBe('rewrites the index');
    // A whole-message pin still stays id-less: it is addressed by msgId.
    expect(normalizePinnedMessages([pin()])[0].id).toBeUndefined();
  });

  it('gives two id-less quote pins on one message distinct ids, and still collapses identical ones', () => {
    const out = normalizePinnedMessages([
      quotePin({ id: undefined }),
      quotePin({ id: undefined, quote: { exact: 'verifies checksums' } }),
      quotePin({ id: undefined }), // identical selector to the first — collapses
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].id).not.toBe(out[1].id);
  });

  it('reads a null quote as "no quote" rather than losing the whole list', () => {
    const out = normalizePinnedMessages([pin({ quote: null, id: null })]);
    expect(out).toHaveLength(1);
    expect(out[0].quote).toBeUndefined();
    expect(out[0].id).toBeUndefined();
  });
});

afterEach(() => { vi.restoreAllMocks(); });

describe('in-place rewind cut (recorded, replayed against the file)', () => {
  /** Uuids the recorded cuts keep, in file order. */
  const live = (t: ReturnType<typeof transcript>, cuts: Parameters<typeof computeRewindDeadSet>[1] = []) => {
    const res = computeRewindDeadSet(t.lines, cuts);
    return { res, uuids: survivingUuids(t.lines, res.deadUuids) };
  };

  it('drops nothing while the rewind point is still the file tip (nothing appended yet)', () => {
    // The death window: the human pressed rewind, the CLI was respawned with
    // --resume-session-at, and nobody has spoken since. lastUuidAtCommit IS the
    // rewind point, so the region is empty and the file is served whole.
    const t = transcript().user('u1', 'first').assistant('a1', 'reply one').user('u2', 'second');
    const { res, uuids } = live(t, [cutHere(t, 'u2')]);
    expect(res.deadUuids).toBeNull();       // identity fast path — no filtering at all
    expect(res.droppedCount).toBe(0);
    expect(uuids).toEqual(['u1', 'a1', 'u2']);
  });

  it('excises the abandoned branch once the new turn is appended after the rewind', () => {
    // U1 A1 U2 A2 U3 A3, rewound to U2; the CLI then appended U2' A2' hung off U2
    // (live-verified: the first post-rewind line's parentUuid IS the rewind point).
    // The commit-time anchor is A3, so the new branch sits past it and is safe.
    const t = transcript()
      .user('u1', 'first').assistant('a1', 'reply one').user('u2', 'second')
      .assistant('a2', 'ABANDONED reply two').user('u3', 'ABANDONED third')
      .assistant('a3', 'ABANDONED reply three');
    const cut = cutHere(t, 'u2');
    t.from('u2').user('u2b', 'second take').assistant('a2b', 'new reply two');

    const { res, uuids } = live(t, [cut]);
    expect(uuids).toEqual(['u1', 'a1', 'u2', 'u2b', 'a2b']);
    expect(res.droppedCount).toBe(3);       // a2 u3 a3
    expect([...res.deadUuids!]).toEqual(['a2', 'u3', 'a3']);
  });

  it('takes a sidechain branch that sits INSIDE the region, and leaves one outside alone', () => {
    // Region membership is positional, so a legacy inline sidechain written as
    // part of the abandoned turn dies with it. The deliberate difference from the
    // reverted chain walk: a sidechain hanging off a LIVE uuid is off the
    // conversation chain but was never rewound away, so it stays.
    const t = transcript()
      .user('u1', 'first').assistant('a1', 'reply one').user('u2', 'second')
      .assistant('a2', 'ABANDONED reply two')
      .user('s1', 'sidechain of the abandoned turn', { isSidechain: true });
    const cut = cutHere(t, 'u2');
    t.from('u2').user('sl1', 'sidechain off a live uuid', { isSidechain: true })
      .from('u2').user('u2b', 'second take');

    const { res, uuids } = live(t, [cut]);
    expect([...res.deadUuids!].sort()).toEqual(['a2', 's1']);
    expect(uuids).toEqual(['u1', 'a1', 'u2', 'sl1', 'u2b']);
  });

  it('composes two rewinds — the newest branch survives, neither abandoned one leaks back', () => {
    // Rewind to u2, the CLI writes a branch, then rewind again to u1. The second
    // cut's region swallows the first cut's region AND its replacement.
    const t = transcript()
      .user('u1', 'first').assistant('a1', 'reply one').user('u2', 'second')
      .assistant('a2', 'reply two').user('u3', 'third');
    const cut1 = cutHere(t, 'u2');
    t.from('u2').user('u2b', 'second take').assistant('a2b', 'new two');
    const cut2 = cutHere(t, 'u1');
    t.from('u1').user('u1c', 'first again');

    expect(live(t, [cut1, cut2]).uuids).toEqual(['u1', 'u1c']);
  });

  it('serves the file UNFILTERED when a cut can no longer be located', () => {
    // The named failure mode that replaces the fingerprint check: the file was
    // rewritten between commit and read, so the cut refuses to guess and the whole
    // transcript is served (the caller logs the degrade rather than 404ing a
    // history route, which is what the CLI does at print.ts:5110-5116).
    const t = transcript()
      .user('u1', 'first').assistant('a1', 'reply one').user('u2', 'second')
      .assistant('a2', 'reply two')
      .from('u2').user('u2b', 'second take');
    const { res, uuids } = live(t, [{ uuid: 'not-in-this-file', lastUuidAtCommit: 'a2', at: '2026-08-30T00:00:00.000Z' }]);
    expect(res.deadUuids).toBeNull();
    expect(res.droppedCount).toBe(0);
    // Reported for the caller to warn about — the filter itself has no logger.
    expect(res.skippedCuts).toHaveLength(1);
    expect(uuids).toEqual(['u1', 'a1', 'u2', 'a2', 'u2b']);  // a2 kept, unfiltered
  });

  it('never throws on an empty, malformed or cut-less transcript', () => {
    // The offset slicer needed a bounds check (afterLine past a shrunken file).
    // The uuid-anchored replay has no index math to get wrong, but it must still
    // survive junk: blank input, non-objects, tree lines with no uuid at all.
    expect(computeRewindDeadSet([], []).deadUuids).toBeNull();
    expect(computeRewindDeadSet([], [{ uuid: 'x', lastUuidAtCommit: 'y', at: 'z' }]).deadUuids).toBeNull();
    expect(computeRewindDeadSet([
      null as never, 42 as never, { foo: 'bar' } as never,
      { type: 'user', message: { content: 'no uuid' } },
    ], []).deadUuids).toBeNull();
    // A never-rewound session is byte-identical service, whatever the topology.
    const flat = transcript().user('x1', 'a', { parent: null }).assistant('x2', 'b', { parent: null });
    expect(computeRewindDeadSet(flat.lines, []).deadUuids).toBeNull();
  });
});
