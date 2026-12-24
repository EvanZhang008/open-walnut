/**
 * Older pages of a windowed transcript: the pure folds behind "Load earlier messages"
 * on a session past the full read's byte ceiling (2026-10-04: a 38 MB session whose
 * button re-served the same tail on every click).
 *
 * Pinned here: a fresh tail never throws away pages the reader loaded above it, a
 * page only joins where it provably touches, and the cursor (a count of the array the
 * client holds, which the next anchored delta extends) moves with the pages.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { stitchHeldOlder, prependOlderPage, foldFullPayload, planDeltaMerge, mergeHistoryBackfill, cacheBehindScreen, copyBeatsScreen, heldForkPrefixIsStale, boundaryAfterFold, boundaryAfterDelta, earlierAfterOlderPage, earlierAfterFold, earlierAfterDelta, initialTextAfter, bindHeldStart, heldStartFor } from '../../web/src/hooks/history-merge';

interface Row { msgId?: string; timestamp?: string; role?: string; text?: string }

function row(i: number, extra: Partial<Row> = {}): Row {
  return {
    msgId: `m${i}`,
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `message ${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
    ...extra,
  };
}
const range = (from: number, to: number): Row[] => Array.from({ length: to - from }, (_, k) => row(from + k));
const ids = (rows: Row[]) => rows.map((r) => r.msgId);

describe('mergeHistoryBackfill', () => {
  it('keeps a newer turn that arrived while an older full snapshot was in flight', () => {
    expect(ids(mergeHistoryBackfill(range(50, 102), range(0, 100)))).toEqual(ids(range(0, 102)));
  });

  it('refuses a stale snapshot after a compaction replaced the transcript', () => {
    const held = range(1000, 1020);
    expect(mergeHistoryBackfill(held, range(0, 100))).toBe(held);
  });

  it('does not undo tool revisions that arrived while backfill was in flight', () => {
    const held = range(50, 100);
    held[10].text = 'Tool completed';
    expect(mergeHistoryBackfill(held, range(0, 100))[60].text).toBe('Tool completed');
  });

  it('accepts a full response newer than the concurrently refreshed tail', () => {
    expect(ids(mergeHistoryBackfill(range(50, 101), range(0, 102)))).toEqual(ids(range(0, 102)));
  });

  it('adopts a complete snapshot at the same newest row without duplicates', () => {
    expect(ids(mergeHistoryBackfill(range(50, 100), range(0, 100)))).toEqual(ids(range(0, 100)));
  });
});

describe('stitchHeldOlder', () => {
  it('keeps the pages above a fresh tail when the tail head is a row already held', () => {
    const held = range(0, 300);          // pages 0..199 + the old tail 200..299
    const incoming = range(200, 310);    // the server's tail, grown by 10 rows
    const out = stitchHeldOlder(held, incoming);
    expect(out).toHaveLength(310);
    expect(ids(out)[0]).toBe('m0');
    expect(ids(out)[309]).toBe('m309');
  });

  it('drops what is held when the window slid past it (no shared row, so the gap is unknown)', () => {
    const held = range(0, 100);
    const incoming = range(500, 600);
    expect(stitchHeldOlder(held, incoming)).toEqual(incoming);
  });

  it('a tail that starts where the held rows start adds nothing above it', () => {
    const held = range(200, 300);
    const incoming = range(200, 305);
    expect(stitchHeldOlder(held, incoming)).toEqual(incoming);
  });

  it('an empty tail, or one whose head has no msgId, stands alone', () => {
    const held = range(0, 50);
    expect(stitchHeldOlder(held, [])).toEqual([]);
    const idless = [{ role: 'user', text: 'x', timestamp: '2026-01-01T00:00:00.000Z' }];
    expect(stitchHeldOlder(held, idless)).toEqual(idless);
  });

  it('tells the two halves of a message split across a seam apart by timestamp', () => {
    // One assistant message written as two lines: the earlier line fell in the older
    // page, the later one opens the tail window. Same msgId, different timestamps.
    const first = row(10, { msgId: 'split', timestamp: '2026-01-01T00:00:10.000Z', role: 'assistant' });
    const second = row(11, { msgId: 'split', timestamp: '2026-01-01T00:00:11.000Z', role: 'assistant' });
    const held = [...range(0, 10), first, second, ...range(12, 20)];
    const incoming = [second, ...range(12, 25)];
    const out = stitchHeldOlder(held, incoming);
    expect(out.filter((r) => r.msgId === 'split')).toHaveLength(2);
    expect(out).toHaveLength(10 + 1 + incoming.length);
  });
});

describe('prependOlderPage', () => {
  it('puts the page above the rows held, oldest first', () => {
    const out = prependOlderPage(range(100, 150), range(50, 100));
    expect(ids(out)[0]).toBe('m50');
    expect(ids(out)[99]).toBe('m149');
    expect(out).toHaveLength(100);
  });

  it('a page fetched twice cannot double a row', () => {
    const held = [...range(50, 100), ...range(100, 150)];
    const out = prependOlderPage(held, range(50, 100));
    expect(out).toHaveLength(100);
    expect(prependOlderPage(held, range(50, 100))).toBe(held);
  });

  it('an empty page returns the same array (no re-render)', () => {
    const held = range(0, 10);
    expect(prependOlderPage(held, [])).toBe(held);
  });
});

describe('foldFullPayload', () => {
  it('a non-windowed payload is the whole answer', () => {
    const incoming = range(0, 40);
    const out = foldFullPayload(range(0, 500), { messages: incoming, cursor: 40 });
    expect(out.messages).toBe(incoming);
    expect(out.cursor).toBe(40);
    expect(out.kept).toBe(0);
  });

  it('a windowed payload keeps the loaded pages and the cursor counts them', () => {
    const held = range(0, 300);
    const out = foldFullPayload(held, { messages: range(200, 300), cursor: 100, windowed: true });
    expect(out.messages).toHaveLength(300);
    expect(out.cursor).toBe(300);
    expect(out.kept).toBe(200);
  });

  it('with nothing in common the cursor is the payload cursor, untouched', () => {
    const out = foldFullPayload(range(0, 10), { messages: range(500, 600), cursor: 100, windowed: true });
    expect(out.messages).toHaveLength(100);
    expect(out.cursor).toBe(100);
    expect(out.kept).toBe(0);
  });

  it('the next anchored delta still lines up after a page was added (no rebuild)', () => {
    // The client holds 300 rows (100 tail + 200 pages); the server's delta cursor is
    // client-anchored: `since + slice.length`. The length guard must accept it.
    const held = range(0, 300);
    const delta = range(300, 302);
    const plan = planDeltaMerge(held, { messages: delta, cursor: 300 + delta.length }, 300, { baseOffset: 0 });
    expect(plan.kind).toBe('merged');
    if (plan.kind === 'merged') expect(plan.messages).toHaveLength(302);
  });
});

describe('a full read never takes away rows already shown (2026-11-17)', () => {
  // The shape of the open that lost rows: 207 rows shown (81 older-page rows above a
  // 126-row window), the full read's 126-row window opens with the later half of a message
  // its start cut through, parsed with another timestamp than the held row of that message.
  function shapes() {
    const held = range(0, 207);
    const cutMsg = held[81]!;
    const half = { ...cutMsg, timestamp: new Date(Date.parse(cutMsg.timestamp!) + 500).toISOString(), text: 'later half' };
    return { held, windowAt81: [half, ...range(82, 207)], windowAt81Grown: [half, ...range(82, 212)] };
  }

  it('the seam half heading the window still finds where it touches the held rows', () => {
    const { held, windowAt81 } = shapes();
    const out = stitchHeldOlder(held, windowAt81);
    expect(out).toHaveLength(207);
    expect(ids(out)).toEqual(ids(held));
    expect(out[81]!.text).toBe('later half');
  });

  it.each([
    ['the same window', 'windowAt81'],
    ['a window grown by a turn', 'windowAt81Grown'],
  ] as const)('a windowed full read of %s keeps every shown row (foldFullPayload)', (_name, key) => {
    const s = shapes();
    const incoming = s[key];
    const folded = foldFullPayload(s.held, { messages: incoming, cursor: incoming.length, windowed: true });
    expect(folded.messages.length).toBeGreaterThanOrEqual(s.held.length);
    const shown = new Set(folded.messages.map((m) => m.msgId));
    expect(s.held.every((m) => shown.has(m.msgId))).toBe(true);
    expect(folded.kept).toBe(81);
  });

  it('a window that slid forward as the transcript grew keeps the rows that fell off its top (40697029 shape)', () => {
    // 2026-11-17 03:01Z, a 140 MB local session served as its 4 MB tail: the open showed 214 rows
    // (the 212-row window of 02:39 plus the 2 rows a delta appended), the file had grown 37 KB, so
    // the window start moved forward and now cut through a message (its later tool_use line, parsed
    // with that line's timestamp). The full read answered 212 rows and the 2 rows above them vanished.
    const held = range(0, 214);
    const cutMsg = held[2]!;
    const half = { ...cutMsg, timestamp: new Date(Date.parse(cutMsg.timestamp!) + 900).toISOString(), text: 'tool_use line' };
    const incoming = [half, ...range(3, 214)];
    expect(incoming).toHaveLength(212);
    const folded = foldFullPayload(held, { messages: incoming, cursor: incoming.length, windowed: true });
    expect(folded.messages).toHaveLength(214);
    expect(ids(folded.messages)).toEqual(ids(held));
    expect(folded.kept).toBe(2);
    expect(folded.cursor).toBe(214);
  });

  it('for every window start inside what is held, and every head row cut or not, no shown row is lost', () => {
    const held = range(0, 120);
    for (let start = 1; start < 110; start++) {
      for (const cut of [false, true]) {
        const head = cut ? { ...held[start]!, timestamp: new Date(Date.parse(held[start]!.timestamp!) + 250).toISOString() } : held[start]!;
        const incoming = [head, ...range(start + 1, 125)];
        const folded = foldFullPayload(held, { messages: incoming, cursor: incoming.length, windowed: true });
        const shown = new Set(folded.messages.map((m) => m.msgId));
        expect(held.filter((m) => !shown.has(m.msgId)).map((m) => m.msgId), `start ${start} cut ${cut}`).toEqual([]);
        expect(new Set(folded.messages.map((m) => `${m.msgId}|${m.timestamp}`)).size).toBe(folded.messages.length);
      }
    }
  });
});

describe('a cached copy behind the click\'s own screen is not what the open shows (2026-11-17)', () => {
  // 3cad5ec9: the IndexedDB copy ended 5 h before the open, its last rows machine turns folded out
  // of sight; it won the race at 77 ms and the chat showed nothing until the 5.8 s full read.
  it('the screen\'s newest row missing from the copy means the copy is behind', () => {
    const copy = range(0, 400);
    expect(cacheBehindScreen(copy, range(420, 460))).toBe(true);
    expect(cacheBehindScreen(copy, range(360, 400))).toBe(false);
    expect(cacheBehindScreen(range(0, 460), range(420, 460))).toBe(false);
    expect(cacheBehindScreen(copy, [])).toBe(false);
    expect(cacheBehindScreen(copy, [{ role: 'user', text: 'no id' }])).toBe(false);
  });

  it('the IndexedDB race asks before it adopts the copy, and keeps the copy as the fallback', () => {
    const hook = fs.readFileSync('web/src/hooks/useSessionHistory.ts', 'utf8');
    const race = hook.slice(hook.indexOf("stage('idbReady')"));
    const check = race.indexOf('cacheBehindScreen(persisted.messages, screen.messages)');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(race.indexOf("choose('cache')"));
    expect(race.slice(check, race.indexOf("choose('cache')"))).toMatch(/startNetworkLoad\(firstScreenRead[\s\S]*lateCache = persisted/);
    // The fallback after a failed full read never puts that older copy over newer rows on screen.
    const fallback = hook.slice(hook.indexOf('const fallBackToLateCache'), hook.indexOf('adoptCachedRows(held)'));
    expect(fallback).toContain('cacheBehindScreen(held.messages, messagesRef.current)');
  });

  // 2026-12-12: after a server restart the open is answered at once from the copy on disk, up to
  // 30 minutes old, while the host is asked. It has more rows than Phase 1's screen and lacks a
  // turn streamed since: by row count alone it replaced the screen, and the newest turn was gone
  // until the host answered.
  it('a copy sent while its host is asked replaces the screen only when it holds the screen\'s newest row', () => {
    const copy = range(0, 400);
    const phase1 = range(395, 405);
    // More rows, but the screen's newest (m404) is not in it.
    expect(copyBeatsScreen(copy, phase1.length, phase1, [])).toBe(false);
    // Behind the committed rows though not behind Phase 1's: either one keeps it off.
    expect(copyBeatsScreen(copy, 10, range(390, 400), range(398, 410))).toBe(false);
    // It holds the newest row shown: it fills the screen.
    expect(copyBeatsScreen(copy, 10, range(390, 400), [])).toBe(true);
    expect(copyBeatsScreen(copy, 0, [], [])).toBe(true);
    // Never fewer rows than are shown, as before.
    expect(copyBeatsScreen(range(395, 400), 10, range(390, 400), [])).toBe(false);
  });

  it('the open asks it for a loading answer and for a degraded payload, never the row count alone', () => {
    const hook = fs.readFileSync('web/src/hooks/useSessionHistory.ts', 'utf8');
    expect(hook).toContain('copyBeatsScreen(rows, shown(), p1Rows, messagesRef.current)');
    expect(hook).toContain('if (beatsScreen(partial.messages))');
    expect(hook).toMatch(/if \(result\.stale\) \{\s*if \(beatsScreen\(result\.messages\)\)/);
    expect(hook).not.toMatch(/\.messages\.length > shown\(\)/);
  });
});

describe('a windowed fork\'s refresh (2026-11-17)', () => {
  // fe01eb83, 2f146a91: an older server answered [parent][4 MB window], the fix answers the window.
  it('rows held from the older [ancestors][window] answer are not kept above the fork\'s own window', () => {
    const fresh = { windowed: true, forkedFromSessionId: 'parent' };
    expect(heldForkPrefixIsStale(fresh, 3, false)).toBe(true);
    // Paged to the fork's start: the ancestors above are whole, they stay.
    expect(heldForkPrefixIsStale(fresh, 3, true)).toBe(false);
    expect(heldForkPrefixIsStale({ ...fresh, forkBoundaryIndex: 3 }, 3, false)).toBe(false);
    expect(heldForkPrefixIsStale({ windowed: true }, 3, false)).toBe(false);
    expect(heldForkPrefixIsStale(fresh, undefined, false)).toBe(false);
  });

  it('a fork start paged in keeps its divider through the next refresh', () => {
    expect(boundaryAfterFold(undefined, 40, 12)).toBe(12);
    expect(boundaryAfterFold(undefined, 10, 12)).toBeUndefined();
    expect(boundaryAfterFold(5, 40, 12)).toBe(45);
  });

  it('a delta\'s boundary counts the server\'s whole list; the held rows may start elsewhere', () => {
    // All 8 rows held: the same index.
    expect(boundaryAfterDelta({ forkBoundaryIndex: 6, total: 8, cursor: 8 }, 8, 6)).toBe(6);
    // 100 rows left out above the 40 held (a lazy tail).
    expect(boundaryAfterDelta({ forkBoundaryIndex: 110, total: 140, cursor: 140 }, 40, 10)).toBe(10);
    // The fork starts among the rows left out: no held row carries its divider.
    expect(boundaryAfterDelta({ forkBoundaryIndex: 60, total: 140, cursor: 140 }, 40, undefined)).toBeUndefined();
    // 20 older rows held above the server's window: the cursor counts them, the server's list does not.
    expect(boundaryAfterDelta({ forkBoundaryIndex: 5, total: 30, cursor: 50 }, 50, 25)).toBe(25);
    // Silent on it: rows are only added below, so the held one stands.
    expect(boundaryAfterDelta({ total: 9, cursor: 9 }, 9, 6)).toBe(6);
    expect(boundaryAfterDelta({ total: 9, cursor: 9 }, 9, undefined)).toBeUndefined();
  });
});

describe('a list kept from before 2026-12-24, with rows its source wrote after the fork above the fork', () => {
  const source = range(0, 6), wroteLater = range(200, 206), own = range(100, 104);
  const ids = (rows: ReadonlyArray<{ msgId?: string }>) => rows.map((m) => m.msgId);

  it('folds to the fork\'s own rows when the server shows nothing of the source, windowed or not', () => {
    const held = [...wroteLater, ...own];
    const next = [...own, ...range(104, 106)];
    // The fork's list begins where the fork does whether its source holds an earlier part (true) or not (false).
    for (const [windowed, earlierInSource] of [[false, true], [true, true], [false, false], [true, false]]) {
      const folded = foldFullPayload(held, { messages: next, cursor: next.length, windowed, earlierInSource }, { acrossGap: true });
      expect(ids(folded.messages)).toEqual(ids(next));
      expect(folded).toMatchObject({ kept: 0, cursor: next.length, gaps: [] });
      expect(boundaryAfterFold(undefined, folded.kept, wroteLater.length)).toBeUndefined();
      expect(earlierAfterFold({ earlierInSource }, folded.kept, !earlierInSource)).toBe(earlierInSource);
    }
  });

  it('folds to fewer rows of the source: the ones older than the fork', () => {
    const payload = { messages: [...source, ...own], cursor: source.length + own.length, windowed: true, forkBoundaryIndex: source.length };
    // Held from the same stretch of the source, and from one that began later and so holds none of them.
    for (const held of [[...source, ...wroteLater, ...own], [...wroteLater, ...own]]) {
      const folded = foldFullPayload(held, payload, { acrossGap: true });
      expect(ids(folded.messages)).toEqual(ids(payload.messages));
      expect(folded.kept).toBe(0);
      expect(boundaryAfterFold(payload.forkBoundaryIndex, folded.kept, held.length - own.length)).toBe(source.length);
    }
    // The stretch moved on: what is held above its first row is the source's too, and older. It stays.
    const slid = { ...payload, messages: payload.messages.slice(2), forkBoundaryIndex: source.length - 2 };
    expect(ids(foldFullPayload([...source, ...own], slid).messages)).toEqual(ids(payload.messages));
  });

  it('is read whole when a delta says the server shows nothing of the source', () => {
    const held = [...wroteLater, ...own];
    const at = { baseOffset: 0, forkBoundary: wroteLater.length };
    for (const [messages, earlierInSource] of [[[], true], [range(104, 105), true], [[], false], [range(104, 105), false]] as const) {
      const delta = { messages: [...messages], cursor: held.length + messages.length, earlierInSource };
      expect(planDeltaMerge(held, delta, held.length, at).kind).toBe('rebuild');
      // Rows that hold nothing of the source take the delta as ever.
      expect(planDeltaMerge(own, { ...delta, cursor: own.length + messages.length }, own.length, { baseOffset: 0 }).kind).toBe(messages.length ? 'merged' : 'unchanged');
    }
  });
});

describe('where a fork\'s earlier part is, through what is folded in after it was said', () => {
  it('a delta keeps it, and takes the server\'s word when it gives one', () => {
    expect(earlierAfterDelta({}, true)).toBe(true);
    expect(earlierAfterDelta({}, false)).toBe(false);
    expect(earlierAfterDelta({ earlierInSource: true }, false)).toBe(true);
    expect(earlierAfterDelta({ earlierInSource: false }, true)).toBe(false);
    expect(earlierAfterDelta({ forkBoundaryIndex: 2 }, true)).toBe(false);
  });

  it('a full read says it, or keeps it while the fork\'s start stays held above a window of it', () => {
    expect(earlierAfterFold({}, 40, true)).toBe(true);
    expect(earlierAfterFold({}, 0, true)).toBe(false);
    expect(earlierAfterFold({ forkBoundaryIndex: 3 }, 40, true)).toBe(false);
    expect(earlierAfterFold({}, 40, false)).toBe(false);
    // Its source holds nothing earlier: the held word goes, rows kept above or not.
    expect(earlierAfterFold({ earlierInSource: false }, 40, true)).toBe(false);
    expect(earlierAfterFold({ earlierInSource: false }, 0, true)).toBe(false);
  });

  it('an older page says it, or keeps it, and never while the source\'s rows are in view above the fork', () => {
    expect(earlierAfterOlderPage({ earlierInSource: true }, false, {})).toBe(true);
    expect(earlierAfterOlderPage({ earlierInSource: false }, true, {})).toBe(false);
    // A page short of the fork's start says nothing.
    expect(earlierAfterOlderPage({}, true, {})).toBe(true);
    expect(earlierAfterOlderPage({}, false, {})).toBe(false);
    // The page brought the fork's place, at its first row too; or rows were held above the fork already.
    expect(earlierAfterOlderPage({}, true, { boundary: 0 })).toBe(false);
    expect(earlierAfterOlderPage({}, true, { boundary: 3 })).toBe(false);
    expect(earlierAfterOlderPage({ earlierInSource: true }, false, { heldBoundary: 4 })).toBe(false);
    expect(earlierAfterOlderPage({ earlierInSource: true }, false, { heldBoundary: 0 })).toBe(true);
  });

  it('the first message pinned above the list goes when an answer says the earlier part is in the source', () => {
    expect(initialTextAfter({ initialUserText: 'first' }, undefined)).toBe('first');
    // A delta or a degraded answer carries none: the held one stays.
    expect(initialTextAfter({}, 'first')).toBe('first');
    expect(initialTextAfter({ earlierInSource: false }, 'first')).toBe('first');
    expect(initialTextAfter({ earlierInSource: false, initialUserText: 'newer' }, 'first')).toBe('newer');
    // The list begins where the fork does: its first row is not the conversation's first message,
    // whatever an earlier answer or a stored copy named (2026-12-24: a compaction summary was pinned).
    expect(initialTextAfter({ earlierInSource: true }, 'a compaction summary')).toBeUndefined();
    expect(initialTextAfter({ earlierInSource: true, initialUserText: 'a compaction summary' }, undefined)).toBeUndefined();
  });
});

describe('a send seen from both sides of a seam is one row', () => {
  // A window that starts between a mid-turn send's enqueue and its take names the send by the
  // take's own time, often 1 to 3 ms before the enqueue's; the page before it holds the enqueue
  // alone (history-same-send.ts). Neither join may show the message twice.
  const sentAt = Date.UTC(2026, 0, 1, 0, 0, 30, 500);
  const send = (ms: number, extra: Partial<Row> = {}): Row => ({
    msgId: `queue-${new Date(sentAt + ms).toISOString()}`, role: 'user', text: 'show me the summary',
    timestamp: new Date(sentAt + ms).toISOString(), ...extra,
  });

  it('prependOlderPage drops the page\'s enqueue-only copy of a send held at its take', () => {
    const held = [...range(31, 34), send(-2), ...range(34, 40)];
    const page = [...range(20, 31), send(0)];
    const out = prependOlderPage(held, page);
    expect(out.filter((m) => m.text === 'show me the summary')).toHaveLength(1);
    expect(out).toHaveLength(page.length - 1 + held.length);
  });

  it('two sends of the same text far apart in time stay two', () => {
    const held = [...range(31, 34), send(0), ...range(34, 40)];
    const page = [...range(20, 31), send(-60_000)];
    expect(prependOlderPage(held, page).filter((m) => m.text === 'show me the summary')).toHaveLength(2);
  });

  it('stitchHeldOlder: a window whose first line is the take replaces the held copy', () => {
    const held = [...range(0, 30), send(0), ...range(30, 40)];
    const incoming = [send(-1), ...range(30, 42)];
    const out = stitchHeldOlder(held, incoming);
    expect(out.filter((m) => m.text === 'show me the summary')).toHaveLength(1);
    expect(ids(out).slice(0, 30)).toEqual(ids(range(0, 30)));
    expect(out).toHaveLength(30 + incoming.length);
  });

  it('stitchHeldOlder: a window that starts before the take replaces the held copy too', () => {
    const held = [...range(0, 30), send(0), ...range(30, 40)];
    const incoming = [...range(25, 30), send(-3), ...range(30, 42)];
    const out = stitchHeldOlder(held, incoming);
    expect(out.filter((m) => m.text === 'show me the summary')).toHaveLength(1);
    expect(out).toHaveLength(25 + incoming.length);
  });
});

// 2026-12-11: the page after the first asked its host again for the window still being written. A page
// answers where its rows begin in the file; sent back with the next page, the server reads only before
// it. That start is true only of the rows it came with, so it is bound to the oldest row they put on top.
describe('an older page\'s start in the file, bound to the rows it brought', () => {
  const start = { byte: 4 * 1024 * 1024, epoch: 'e1' };

  it('is sent with the next page while the page\'s oldest row is the oldest held', () => {
    const page = { messages: range(80, 100), windowStart: start };
    const merged = prependOlderPage(range(100, 140), page.messages);
    const bound = bindHeldStart(merged, page);
    expect(heldStartFor(merged, bound)).toEqual(start);
  });

  it('is dropped once the oldest row held changes (a rebuild, an open that replaced the rows)', () => {
    const page = { messages: range(80, 100), windowStart: start };
    const bound = bindHeldStart(prependOlderPage(range(100, 140), page.messages), page);
    expect(heldStartFor(range(120, 160), bound)).toBeUndefined();
    expect(heldStartFor([], bound)).toBeUndefined();
  });

  it('a page without a start (cut by time, an older server) binds none, and so the next page sends none', () => {
    const page = { messages: range(80, 100) };
    const merged = prependOlderPage(range(100, 140), page.messages);
    expect(bindHeldStart(merged, page)).toBeNull();
    expect(heldStartFor(merged, null)).toBeUndefined();
  });

  it('a page whose rows did not all land on top binds none', () => {
    // Its oldest row is held already further down: what is on top is not where the start says.
    const held = [...range(100, 140), row(80)];
    const page = { messages: range(80, 100), windowStart: start };
    expect(bindHeldStart(prependOlderPage(held, page.messages), page)).toBeNull();
  });

  it('a page with no stamped row binds to the oldest row held, which it did not move', () => {
    const held = range(100, 140);
    const page = { messages: [{ role: 'assistant', text: 'no stamp' }], windowStart: start };
    const merged = prependOlderPage(held, page.messages);
    expect(heldStartFor(merged, bindHeldStart(merged, page))).toEqual(start);
  });

  // Every console surface that pages a chat (Home and Org chat, the reader pane, a tree page, the dock)
  // draws it with useSessionHistory, so the start is kept in one place. The chat's written replies page
  // on their own from a reply they name, not from the rows the chat holds: they send no start, and are
  // paged as before. A new caller is listed here only once it is known which of the two it is.
  // (That it sends the start is seen in the browser: tests/e2e/browser/whale-history.spec.ts.)
  it('only useSessionHistory pages from the rows the chat holds; the written replies page on their own', () => {
    const src = (f: string) => fs.readFileSync(new URL(`../../web/src/${f}`, import.meta.url), 'utf8');
    const callers: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(new URL(`../../web/src/${dir}`, import.meta.url), { withFileTypes: true })) {
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) walk(rel);
        else if (/\.tsx?$/.test(e.name) && /\bfetchSessionHistoryBefore\(/.test(src(rel))) callers.push(rel);
      }
    };
    walk('');
    expect(callers.sort()).toEqual(['api/sessions.ts', 'components/sessions/written-replies.tsx', 'hooks/useSessionHistory.ts']);
  });
});
