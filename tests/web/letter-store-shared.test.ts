/**
 * One browser, one letter store.
 *
 * The rail's Inbox and a session panel's Inbox tab used to be two independent
 * client copies of the same letters, reconciled only by a debounced full re-GET
 * that some UNRELATED letter event happened to trigger. `pinned` has no WS echo at
 * all, so pinning in the rail left the session tab showing "Pin", no glyph, and
 * the old date order until a reload.
 *
 * What is pinned here is the shared store that replaced both copies:
 *   - one in-flight GET however many surfaces ask;
 *   - a patch reaches every reader immediately, on whichever shelf holds the row;
 *   - a failed write re-reads instead of leaving a lie on screen;
 *   - the archive shelf is a SEPARATE list, so archived rows never leak into a
 *     session tab's list.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { LetterEnvelope } from '../../web/src/api/human-inbox';

const listLetters = vi.hoisted(() => vi.fn());
const setLetterPinned = vi.hoisted(() => vi.fn());

vi.mock('@/api/human-inbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../web/src/api/human-inbox')>();
  return { ...actual, listLetters, setLetterPinned };
});

import {
  applyLetterChange, ensureLetters, getLetterSnapshot, loadArchivedLetters, loadLetters,
  markLettersStale, patchLetter, resetLetterStore, subscribeLetters,
} from '../../web/src/components/inbox/letter-store';
import { lettersForSession } from '../../web/src/components/inbox/session-letters';

function letter(over: Partial<LetterEnvelope> & { id: string }): LetterEnvelope {
  return {
    subject: `Subject ${over.id}`,
    type: 'info',
    bodyFormat: 'markdown',
    textPreview: 'preview',
    sender: { sessionId: 'sess-a', host: 'local' },
    createdAt: 1_000,
    read: true,
    pinned: false,
    archived: false,
    ...over,
  };
}

const LIVE = [
  letter({ id: 'lt-1', createdAt: 3_000 }),
  letter({ id: 'lt-2', createdAt: 2_000 }),
];
const SHELF = [letter({ id: 'lt-old', archived: true, createdAt: 1_000 })];

/** Answer the live list and the archive list from the same mock. */
function serve(live = LIVE, shelf = SHELF): void {
  listLetters.mockImplementation(async (opts?: { archived?: boolean }) => (
    opts?.archived ? shelf : live
  ));
}

beforeEach(() => {
  resetLetterStore();
  listLetters.mockReset();
  setLetterPinned.mockReset();
  serve();
});

describe('one fetch, many surfaces', () => {
  it('shares a single in-flight GET', async () => {
    await Promise.all([loadLetters(), loadLetters(), loadLetters()]);
    expect(listLetters).toHaveBeenCalledTimes(1);
    expect(getLetterSnapshot().letters.map(l => l.id)).toEqual(['lt-1', 'lt-2']);
  });

  it('a second surface mounting reuses a fresh list instead of re-fetching', async () => {
    await loadLetters();
    ensureLetters();
    ensureLetters();
    expect(listLetters).toHaveBeenCalledTimes(1);
  });

  // 2026-11-25: every focus and show re-reads the list, and each answer equal to
  // the last handed every open session panel a new snapshot to draw its whole body again for.
  it('a re-read that answers the same list wakes nobody and keeps the snapshot', async () => {
    listLetters.mockImplementation(async () => structuredClone(LIVE));
    await loadLetters();
    const shown = getLetterSnapshot();
    let woken = 0;
    const off = subscribeLetters(() => { woken++; });
    await loadLetters();
    expect(listLetters).toHaveBeenCalledTimes(2);
    expect(woken).toBe(0);
    expect(getLetterSnapshot()).toBe(shown);
    listLetters.mockImplementation(async () => [...structuredClone(LIVE), letter({ id: 'lt-3', createdAt: 4_000 })]);
    await loadLetters();
    expect(woken).toBe(1);
    expect(getLetterSnapshot().letters[0]).toBe(shown.letters[0]);
    off();
  });

  it('an answer the letter no longer has goes with the re-read, and one field changed here takes nothing off', async () => {
    serve([letter({ id: 'lt-1', type: 'action_required', answered: { actionId: 'a', label: 'Sign it', at: 2_000 } }), LIVE[1]!]);
    await loadLetters();
    patchLetter('lt-1', { read: false });
    expect(getLetterSnapshot().letters[0]!.answered?.actionId).toBe('a');
    serve([letter({ id: 'lt-1', type: 'action_required' }), LIVE[1]!]);
    await loadLetters();
    expect(getLetterSnapshot().letters[0]).not.toHaveProperty('answered');
  });

  it('an answer given here while a read was out stays: that read may be from before it', async () => {
    const open = letter({ id: 'lt-1', type: 'action_required' });
    serve([open, LIVE[1]!]);
    await loadLetters();
    let give = (_: LetterEnvelope[]): void => {};
    listLetters.mockImplementationOnce(() => new Promise<LetterEnvelope[]>((r) => { give = r; }));
    const read = loadLetters();
    patchLetter('lt-1', { answered: { actionId: 'a', label: 'Sign it', at: 2_000 }, read: true });
    give([structuredClone(open), LIVE[1]!]);
    await read;
    expect(getLetterSnapshot().letters.find((l) => l.id === 'lt-1')!.answered?.actionId).toBe('a');
  });

  it('a load failure is reported without wiping what is on screen', async () => {
    await loadLetters();
    listLetters.mockRejectedValueOnce(new Error('offline'));
    await loadLetters();

    const snap = getLetterSnapshot();
    expect(snap.error).toBe('Could not load letters');
    expect(snap.letters.map(l => l.id)).toEqual(['lt-1', 'lt-2']);
  });
});

describe('the archive shelf is its own list', () => {
  it('never leaks archived rows into a session tab list', async () => {
    await loadLetters();
    await loadArchivedLetters();

    const snap = getLetterSnapshot();
    expect(snap.archived.map(l => l.id)).toEqual(['lt-old']);
    // The per-session lens reads the LIVE list, so the shelf cannot reach it.
    expect(lettersForSession(snap.letters, 'sess-a').map(l => l.id)).toEqual(['lt-1', 'lt-2']);
  });

  it('is not fetched until a surface asks for it', async () => {
    ensureLetters();
    await loadLetters();
    expect(listLetters).toHaveBeenCalledWith();
    expect(getLetterSnapshot().archivedLoaded).toBe(false);
  });
});

/**
 * A letter event that lands while NOTHING is on screen.
 *
 * The rail's own handler only runs while the bell is mounted, and plugin subscriptions (the mail
 * digest's, for one) run whatever is open. So an event can arrive with no surface wanting a request
 * at all, and the 15s freshness window then serves the stale list to whoever opens next. Fifteen
 * seconds is exactly how long a human takes to reach for the bell after a letter lands, so the
 * letter they came to read was missing from the list.
 */
describe('an event with nobody watching invalidates the cache without fetching', () => {
  it('forgets how fresh the list is and costs no request', async () => {
    await loadLetters();
    expect(listLetters).toHaveBeenCalledTimes(1);
    // Still fresh: `ensureLetters` serves what it has.
    ensureLetters();
    expect(listLetters).toHaveBeenCalledTimes(1);

    markLettersStale();
    // No request of its own, which is what makes it safe to call on every event.
    expect(listLetters).toHaveBeenCalledTimes(1);
    // And the list is still on screen while it is being re-read: marking it stale is not clearing it.
    expect(getLetterSnapshot().letters.map(l => l.id)).toEqual(['lt-1', 'lt-2']);

    ensureLetters();
    expect(listLetters).toHaveBeenCalledTimes(2);
  });

  it('re-reads the archive shelf too, but only once a surface has one', async () => {
    await loadLetters();
    markLettersStale();
    ensureLetters({ archived: true });
    // Both lists, because the caller asked for the shelf and neither is trusted any more.
    expect(listLetters).toHaveBeenCalledTimes(3);
  });
});

describe('a patch reaches every reader at once', () => {
  it('notifies subscribers and flips the field, on whichever shelf holds the row', async () => {
    await loadLetters();
    await loadArchivedLetters();
    let notified = 0;
    const off = subscribeLetters(() => { notified += 1; });

    patchLetter('lt-2', { pinned: true });
    patchLetter('lt-old', { pinned: true });

    expect(notified).toBe(2);
    const snap = getLetterSnapshot();
    expect(snap.letters.find(l => l.id === 'lt-2')?.pinned).toBe(true);
    expect(snap.archived.find(l => l.id === 'lt-old')?.pinned).toBe(true);
    // Pinned sorts first — the order the other surface must adopt immediately.
    expect(lettersForSession(snap.letters, 'sess-a').map(l => l.id)).toEqual(['lt-2', 'lt-1']);
    off();
  });

  it('an unknown id changes nothing and wakes nobody', async () => {
    await loadLetters();
    let notified = 0;
    const off = subscribeLetters(() => { notified += 1; });
    const before = getLetterSnapshot();

    patchLetter('lt-nope', { pinned: true });

    expect(notified).toBe(0);
    expect(getLetterSnapshot()).toBe(before);
    off();
  });

  it('the optimistic patch lands BEFORE the route answers', async () => {
    await loadLetters();
    let release = (): void => {};
    const call = vi.fn(() => new Promise<void>((r) => { release = () => r(); }));

    const done = applyLetterChange('lt-1', { pinned: true }, call, 'pin');
    // This is the whole point: the other surface already reads `pinned`.
    expect(getLetterSnapshot().letters.find(l => l.id === 'lt-1')?.pinned).toBe(true);
    expect(listLetters).toHaveBeenCalledTimes(1);

    release();
    await done;
    // A successful write does NOT trigger a re-read: the echo confirms, nothing more.
    expect(listLetters).toHaveBeenCalledTimes(1);
  });

  it('a failed write re-reads instead of leaving a lie on screen', async () => {
    await loadLetters();
    await applyLetterChange('lt-1', { pinned: true }, async () => { throw new Error('nope'); }, 'pin');

    expect(listLetters).toHaveBeenCalledTimes(2);
    // The re-read is the server's answer, so the optimistic pin is gone.
    expect(getLetterSnapshot().letters.find(l => l.id === 'lt-1')?.pinned).toBe(false);
  });
});

describe('readAt follows read (the grace-window clock)', () => {
  // The store owns the stamp so every surface (rail, session tab, reader) starts
  // a read decision's Needs Action window the moment the human acts, and so a
  // stale record merged later cannot close it early.
  const T0 = 1_800_000_000_000;

  it('stamps a read flip that arrives without a stamp, from whichever surface', async () => {
    serve([letter({ id: 'lt-d', type: 'action_required', read: false })]);
    await loadLetters();
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    patchLetter('lt-d', { read: true });
    expect(getLetterSnapshot().letters[0]).toMatchObject({ read: true, readAt: T0 });
    vi.setSystemTime(T0 + 5_000);
    patchLetter('lt-d', { read: false });
    expect(getLetterSnapshot().letters[0]).toMatchObject({ read: false, readAt: T0 + 5_000 });
    vi.useRealTimers();
  });

  it('does not restart the window when read is re-asserted unchanged', async () => {
    serve([letter({ id: 'lt-d', type: 'action_required', read: true, readAt: T0 })]);
    await loadLetters();
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 60_000);
    patchLetter('lt-d', { read: true });
    patchLetter('lt-d', { pinned: true });
    expect(getLetterSnapshot().letters[0].readAt).toBe(T0);
    vi.useRealTimers();
  });

  it('never moves the stamp BACKWARDS: the reader GET that raced its own read POST', async () => {
    // Marked unread an hour ago (server stamp T0), opened now: the optimistic
    // flip stamps now, then the detail fetched before the POST comes back still
    // carrying T0. Taking it would close the five-minute window on the spot.
    serve([letter({ id: 'lt-d', type: 'action_required', read: false, readAt: T0 })]);
    await loadLetters();
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 3_600_000);
    patchLetter('lt-d', { read: true });
    const staleDetail = { ...letter({ id: 'lt-d', type: 'action_required', read: false, readAt: T0 }), read: true };
    patchLetter('lt-d', staleDetail);
    expect(getLetterSnapshot().letters[0]).toMatchObject({ read: true, readAt: T0 + 3_600_000 });
    vi.useRealTimers();
  });

  it('takes a NEWER server stamp, and keeps a record with no stamp at all', async () => {
    serve([letter({ id: 'lt-d', type: 'action_required', read: true, readAt: T0 })]);
    await loadLetters();
    patchLetter('lt-d', { read: false, readAt: T0 + 10 });
    expect(getLetterSnapshot().letters[0].readAt).toBe(T0 + 10);
    // A legacy record (read before the stamp existed) stays unstamped through an
    // unrelated patch — nothing invents a time the server never recorded.
    serve([letter({ id: 'lt-old', type: 'action_required', read: true })]);
    resetLetterStore();
    await loadLetters();
    patchLetter('lt-old', { pinned: true });
    expect('readAt' in getLetterSnapshot().letters[0]).toBe(false);
  });
});

describe('item receipts across list detail and flag writes', () => {
  it('keeps the greater receipt revision through a late list and a flag mutation', async () => {
    const source = { kind: 'mail' as const, account: 'fixture-account-a', message: 'fixture-message-a' };
    const receipt = { actionId: 'read-a', requestId: 'request-a', planId: 'plan-a', planVersion: 1,
      revision: 3, updatedAt: '2026-10-22T00:00:03Z', status: 'success' as const, intent: 'mark_read' as const,
      source, input: {}, stage: 'finished' as const, recovery: [] };
    const item = { id: 'item-a', subject: 'Mail update', summary: 'Summary', source, actions: [], receipts: [receipt] };
    serve([letter({ id: 'lt-item', items: [item] })]);
    await loadLetters();
    serve([letter({ id: 'lt-item', items: [{ ...item, receipts: [{ ...receipt, revision: 1, status: 'pending' }] }] })]);
    await loadLetters();
    patchLetter('lt-item', { pinned: true, read: true });
    expect(getLetterSnapshot().letters[0].items?.[0].receipts?.[0]).toEqual(receipt);
  });
});
