/**
 * The words "checked 2m ago" of a session's Changed tab (GitCheckedAgo, GitGlance.tsx) and their
 * hint, drawn by real React over the app's own git status store.
 *
 * They read when the session's repos were last read (useSessionGitCheckedAt), which moves with
 * every reading, also one that found nothing new; what shows the reading itself (a row, the
 * panel's chip, the tab: useSessionGitGlance) is not drawn for such a one. Before, the tab passed
 * them the reading's own time, and every row drew for a time alone (2026-12-21).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { createElement, act } from '../../web/node_modules/react/index.js';
import { createRoot } from '../../web/node_modules/react-dom/client.js';
import type { SessionGitGlance } from '../../web/src/api/session-git-status';

const fetchGlances = vi.hoisted(() => vi.fn());
vi.mock('@/api/session-git-status', () => ({ fetchSessionGitGlances: fetchGlances }));
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {}, onConnectionChange: () => {}, offConnectionChange: () => {} } }));
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }));
const { GitCheckedAgo, GitGlanceLine } = await import('../../web/src/components/sessions/GitGlance');
const { sessionGitStore, useSessionGitGlance } = await import('../../web/src/stores/session-git-store');
const { fullTime, timeAgo } = await import('../../web/src/utils/time');

const at = (minute: number) => new Date(Date.UTC(2026, 11, 21, 10, minute)).toISOString();
const reading = (id: string, checkedAt: string, files = 1): SessionGitGlance => ({
  sessionId: id, changedFiles: 2, checkedAt,
  repos: [{ repoRoot: '/garden', branch: 'main', head: 'abc1234', upstream: 'origin/main', ahead: 0, behind: 0, files, untracked: 0, conflicted: 0, insertions: files, deletions: 0 }],
});

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement;
let sid: string;
let sequence = 0;
/** Draws of what shows the reading: the hook the panel's chip and the tab read, in a part of its own. */
let readingDraws = 0;
function Reading() {
  readingDraws++;
  const glance = useSessionGitGlance(sid);
  return createElement('i', { 'data-files': String(glance?.repos[0]?.files ?? '') });
}
/** The tab's strip as SessionDiffView lays it out: the reading, a row's line, the words. */
function Strip() {
  return createElement('div', null, createElement(Reading), createElement(GitGlanceLine, { sessionId: sid }), createElement(GitCheckedAgo, { sessionId: sid }));
}
async function render() { await act(async () => { root!.render(createElement(Strip)); }); }
async function tick(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); }
const words = () => host.querySelector('.session-diff-gitstrip-when');
const shown = () => ({ text: words()?.textContent ?? null, hint: words()?.getAttribute('title') ?? null });
const wordsFor = (time: string) => ({ text: `checked ${timeAgo(time)}`, hint: fullTime(time) });

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 21, 10, 30)));
  sid = `checked-ago-${++sequence}`;
  readingDraws = 0;
  fetchGlances.mockReset();
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => { root?.unmount(); }); root = undefined; vi.useRealTimers(); });

describe('the words that say when a session\'s repos were last read', () => {
  it('a session the server has not read yet shows none', async () => {
    fetchGlances.mockResolvedValue({ [sid]: null });
    await render();
    await tick(200);
    expect(fetchGlances).toHaveBeenCalledTimes(1);
    expect(words()).toBeNull();
  });

  it('the first reading, the same made again, a refresh by hand: the words follow each time, and what shows the reading draws for news alone', async () => {
    fetchGlances.mockResolvedValue({ [sid]: reading(sid, at(0)) });
    await render();
    await tick(200);
    expect(shown(), 'the first reading').toEqual(wordsFor(at(0)));
    expect(wordsFor(at(0)).text, 'the fixture says a time a person reads').toMatch(/^checked \S/);
    const drawn = readingDraws;

    // The keepalive's answer once nothing moves in the repos: the reading as it was, made later.
    await act(async () => { sessionGitStore.apply(reading(sid, at(10))); });
    expect(shown(), 'the same reading made ten minutes later').toEqual(wordsFor(at(10)));
    expect(wordsFor(at(10))).not.toEqual(wordsFor(at(0)));
    expect(readingDraws - drawn, 'draws of what shows the reading, for a time alone').toBe(0);

    // The Changed tab's own refresh: the server reads the repos now, and finds the same.
    fetchGlances.mockResolvedValue({ [sid]: reading(sid, at(20)) });
    await act(async () => { await sessionGitStore.refresh(sid); });
    expect(fetchGlances).toHaveBeenLastCalledWith([sid], { refresh: true });
    expect(shown(), 'after a refresh by hand').toEqual(wordsFor(at(20)));
    expect(readingDraws - drawn, 'draws of what shows the reading, for a refresh that found nothing new').toBe(0);

    // A file edited since: news for both.
    await act(async () => { sessionGitStore.apply(reading(sid, at(25), 4)); });
    expect(shown(), 'a reading with news').toEqual(wordsFor(at(25)));
    expect(readingDraws - drawn, 'what shows the reading draws once for it').toBe(1);
    expect(host.querySelector('i')?.getAttribute('data-files')).toBe('4');
  });
});
