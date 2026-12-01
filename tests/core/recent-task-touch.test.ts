/** Only a person's action joins the shared list; all agent sources leave it byte-identical. */
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';
vi.mock('../../src/constants.js', () => createMockConstants('walnut-recent-touch'));
// The message capture looks up its session's task: one session of a known task is enough here.
vi.mock('../../src/core/session-tracker.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getSessionByClaudeId: async (sid: string) => (sid === 'sid-typed' ? { taskId: 'typed-task' } : null),
}));
import { WALNUT_HOME, UI_PREFS_FILE } from '../../src/constants.js';
import { recordRecentTaskTouch, recentTouchWait, noteRecentHumanMessage, _settleRecentTouchesForTesting } from '../../src/core/recent-task-touch.js';
import { RECENT_OPENED_KEY, parseRecentOpened } from '../../src/core/recent-opened-list.js';
import { withTestRun } from '../../src/core/test-run.js';
import { _resetTestRunPrefsForTest } from '../../src/core/test-run-prefs.js';
import { PERSON_SEND_SOURCES, PERSON_START_SOURCES } from '../../src/core/sessions/send-sent-by.js';
const read = async () => parseRecentOpened(JSON.parse(await fs.readFile(UI_PREFS_FILE, 'utf8'))[RECENT_OPENED_KEY].v);
// The 1 s cap keeps a send fast; here every touch must land before the file is read (a loaded machine is slower).
recentTouchWait.ms = 120_000;
beforeEach(async () => { _resetTestRunPrefsForTest(); await fs.mkdir(WALNUT_HOME, { recursive: true }); });
afterEach(async () => { recentTouchWait.ms = 120_000; try { await _settleRecentTouchesForTesting(); } finally { await fs.rm(WALNUT_HOME, { recursive: true, force: true }); } });
describe('recent human touches', () => {
  it('every person send and start source counts, but background writes cannot add or reorder', async () => {
    const sources = [...PERSON_SEND_SOURCES, ...PERSON_START_SOURCES, 'human-inbox', 'side-thread', 'cloud-fallback'];
    for (const [i, source] of sources.entries()) await recordRecentTaskTouch(source, source, new Date(1000 + i).toISOString());
    const before = await fs.readFile(UI_PREFS_FILE, 'utf8');
    for (const source of ['api-agent', 'api-agent-cli', 'routine', 'cron', 'trigger', 'peer-message', 'session', 'heartbeat', 'hook', undefined]) {
      await recordRecentTaskTouch('agent-only', source);
      await recordRecentTaskTouch(sources[0], source);
      expect(await fs.readFile(UI_PREFS_FILE, 'utf8'), source).toBe(before);
    }
    expect((await read()).map((e) => e.id)).toEqual(sources.reverse());
  });
  it('agent rows rejected even if marked as human do not change an existing list', async () => {
    await recordRecentTaskTouch('mine', 'ui');
    const before = await fs.readFile(UI_PREFS_FILE, 'utf8');
    await recordRecentTaskTouch('mine', 'api-agent', new Date(Date.now() + 1000).toISOString());
    expect(await fs.readFile(UI_PREFS_FILE, 'utf8')).toBe(before);
  });
  it('a test run human touch never changes the real preference file', async () => {
    await recordRecentTaskTouch('mine', 'ui');
    const before = await fs.readFile(UI_PREFS_FILE, 'utf8');
    await withTestRun('recent-fixture', () => recordRecentTaskTouch('test-human', 'ui'));
    expect(await fs.readFile(UI_PREFS_FILE, 'utf8')).toBe(before);
  });
  it('parallel devices keep both; a stale retry cannot move an existing row backward', async () => {
    await Promise.all([
      recordRecentTaskTouch('phone', 'mobile', '2026-11-09T20:00:01Z'),
      recordRecentTaskTouch('mac', 'ui', '2026-11-09T20:00:02Z'),
    ]);
    await recordRecentTaskTouch('mac', 'ui', '2026-11-09T19:00:00Z');
    expect(await read()).toEqual([{ id: 'mac', at: '2026-11-09T20:00:02Z', human: true }, { id: 'phone', at: '2026-11-09T20:00:01Z', human: true }]);
  });
});

// A save goes on after its caller (a send waits recentTouchWait at most, a message capture not at
// all): the settle is what a test's teardown awaits before its store goes (2026-12-01: a late save
// wrote ui-prefs.json into the removed home of host-resume.test.ts).
describe('a touch save that outlives its caller', () => {
  it('a send that stopped waiting: the settle ends only once its touch is in the file', async () => {
    recentTouchWait.ms = 0;
    await recordRecentTaskTouch('late-send', 'ui');
    await _settleRecentTouchesForTesting();
    expect((await read()).map((e) => e.id)).toEqual(['late-send']);
  });
  it('a queued line of the person, never waited for: the settle ends only once its touch is in the file', async () => {
    noteRecentHumanMessage('sid-typed', 'please look at this', '2026-12-01T10:00:00Z');
    await _settleRecentTouchesForTesting();
    expect(await read()).toEqual([{ id: 'typed-task', at: '2026-12-01T10:00:00Z', human: true }]);
  });
});
