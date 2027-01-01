/**
 * host-learning: Walnut describes each execution host from the sessions that
 * ran there, the way project-summary describes each project. Pinned:
 *   - only sessions on that host with a self-reported overview count
 *   - regenerated on threshold crossings, never between them
 *   - the prompt carries the probe, the user's note, the previous summary and
 *     the newest sessions; the result lands on the profile as `learned`
 *   - a session's recap event schedules its host (debounced) and nothing else
 *   - a failed or empty generation stores nothing
 *
 * Real: host profiles and the session store on a temp WALNUT_HOME, the event
 * bus. Fake: sendMessage.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('host-learning'));

const sendMessageMock = vi.fn();
vi.mock('../../../src/model/model.js', () => ({
  sendMessage: (...args: unknown[]) => sendMessageMock(...args),
}));
vi.mock('../../../src/core/cheap-model.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/cheap-model.js')>()),
  backgroundAiDisabled: () => false,
}));

import { WALNUT_HOME } from '../../../src/constants.js';
import { maybeLearnHost, runHostLearningCatchUp, startHostLearning, stopHostLearning } from '../../../src/core/hosts/host-learning.js';
import { readHostProfile, updateHostProfile } from '../../../src/core/hosts/host-profile.js';
import { bus, EventNames } from '../../../src/core/event-bus.js';
import {
  createSessionRecord, updateSessionRecordConditionally, hostSessionsWithOverview, hostSessionOverviewCount, _resetSessionTrackerForTesting,
  _hostOverviewReadsForTesting, hostsWithSessionOverviews,
} from '../../../src/core/session-tracker.js';
import { OVERVIEW_HOST_INDEX, _hostOverviewPathsForTesting } from '../../../src/core/sessions/host-overviews.js';
import { buildLateIndexesNow, hasIndex } from '../../../src/lib/sqlite-late-index.js';
import { log } from '../../../src/logging/index.js';
import { closeDb, getDb } from '../../../src/core/session-db.js';

/** One session row; `overview: ''` is a session that never reported. */
async function session(i: number, host: string | undefined, overview = `Worked on part ${i} of the marina build.`): Promise<void> {
  const sid = `s-${host ?? 'local'}-${i}`;
  await createSessionRecord(sid, '', 'marina', '/home/dev/src/marina', { title: `Marina task ${i}`, ...(host ? { host } : {}) });
  // An explicit activity time: a plain update stamps "now", and rows written in
  // the same millisecond would tie.
  await updateSessionRecordConditionally(sid, overview ? { overview } : {}, () => true,
    { setLastActiveAt: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString() });
}
async function sessions(...rows: Array<[number, string | undefined, string?]>): Promise<void> {
  for (const [i, host, overview] of rows) await session(i, host, overview);
}
const reply = (text: string) => ({ content: [{ type: 'text', text }], stopReason: 'end_turn' });

/** The machines in config.yaml. */
async function machines(...names: string[]): Promise<void> {
  const { updateConfig } = await import('../../../src/core/config-manager.js');
  await updateConfig({ hosts: Object.fromEntries(names.map((n) => [n, { hostname: `${n}.invalid` }])) } as never);
}

beforeEach(async () => {
  closeDb();
  _resetSessionTrackerForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  await machines('devbox', 'other');
  sendMessageMock.mockReset();
  sendMessageMock.mockResolvedValue(reply('{"summary":"Builds and tests the marina service."}'));
  process.env.WALNUT_HOST_LEARNING_DEBOUNCE_MS = '0';
});
afterEach(() => {
  stopHostLearning();
  closeDb();
  _resetSessionTrackerForTesting();
  delete process.env.WALNUT_HOST_LEARNING_DEBOUNCE_MS;
});

describe('which sessions teach Walnut about a host', () => {
  it('only that host, only sessions that said what they did, newest first', async () => {
    await sessions([1, 'devbox'], [2, 'devbox', ''], [3, 'other'], [4, undefined], [5, 'devbox']);
    const devbox = await hostSessionsWithOverview('devbox', 30);
    expect(devbox.count).toBe(2);
    expect(devbox.sessions.map((s) => s.claudeSessionId)).toEqual(['s-devbox-5', 's-devbox-1']);
    expect(devbox.sessions[0]).toMatchObject({ cwd: '/home/dev/src/marina', title: 'Marina task 5', overview: 'Worked on part 5 of the marina build.' });
    // A session with no host ran on this Mac.
    expect((await hostSessionsWithOverview('__local__', 30)).sessions.map((s) => s.claudeSessionId)).toEqual(['s-local-4']);
    // The limit bounds the lines, never the count.
    expect(await hostSessionsWithOverview('devbox', 1)).toMatchObject({ count: 2, sessions: [{ claudeSessionId: 's-devbox-5' }] });
  });

  it('the word "overview" elsewhere in a payload, a non-object payload or a malformed one never counts', async () => {
    await sessions([1, 'devbox'], [2, 'devbox', '']);
    await createSessionRecord('s-devbox-named', '', 'marina', '/w', { title: 'Write the overview doc', host: 'devbox' });
    const db = getDb()!;
    db.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run('{"meta":{"overview":"nested"}}', 's-devbox-2');
    db.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run('["overview"]', 's-devbox-named');
    await createSessionRecord('s-devbox-cut', '', 'marina', '/w', { host: 'devbox' });
    db.prepare('UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run('{"overview":"cut off', 's-devbox-cut');
    expect(await hostSessionOverviewCount('devbox')).toBe(1);
    expect((await hostSessionsWithOverview('devbox', 30)).sessions.map((s) => s.claudeSessionId)).toEqual(['s-devbox-1']);
  });
});

describe('the overview index (sessions/host-overviews.ts)', () => {
  /** Every answer host learning reads, for the hosts these tests write. */
  async function answers() {
    return {
      hosts: (await hostsWithSessionOverviews()).sort(),
      devbox: await hostSessionOverviewCount('devbox'),
      local: await hostSessionOverviewCount('__local__'),
      blank: await hostSessionOverviewCount(''),
      lines: (await hostSessionsWithOverview('devbox', 30)).sessions.map((s) => s.claudeSessionId),
    };
  }
  /** `answers()`, and the one path that gave all of its reads. */
  async function answersBy(): Promise<[Awaited<ReturnType<typeof answers>>, 'index' | 'scan']> {
    const before = _hostOverviewPathsForTesting();
    const out = await answers();
    const after = _hostOverviewPathsForTesting();
    const by = after.indexed > before.indexed && after.scanned === before.scanned ? 'index'
      : after.scanned > before.scanned && after.indexed === before.indexed ? 'scan' : `mixed ${JSON.stringify({ before, after })}`;
    return [out, by as 'index' | 'scan'];
  }

  it('a write shows in the next read: an overview reported, cleared, or a row moved to another host', async () => {
    await sessions([1, 'devbox'], [2, 'devbox', '']);
    // A new store builds its index at its first open, so these reads are the index's.
    expect(hasIndex(getDb()!, OVERVIEW_HOST_INDEX)).toBe(true);
    expect(await answersBy()).toEqual([{ hosts: ['devbox'], devbox: 1, local: 0, blank: 0, lines: ['s-devbox-1'] }, 'index']);
    await updateSessionRecordConditionally('s-devbox-2', { overview: 'Ran the marina tests.' }, () => true);
    await session(3, undefined);
    expect(await answersBy()).toEqual([{ hosts: ['__local__', 'devbox'], devbox: 2, local: 1, blank: 1, lines: ['s-devbox-2', 's-devbox-1'] }, 'index']);
    await updateSessionRecordConditionally('s-devbox-1', { overview: '' }, () => true);
    // A row whose host is '' or '__local__' is this Mac's, like one with none.
    getDb()!.prepare("UPDATE sessions SET host = '' WHERE claude_session_id = 's-devbox-2'").run();
    expect(await answersBy()).toEqual([{ hosts: ['__local__'], devbox: 0, local: 2, blank: 2, lines: [] }, 'index']);
  });

  it('the index and the scan agree on every payload shape, and a malformed payload never fails a write', async () => {
    const shapes: Array<[string, string | null]> = [
      ['text', '{"overview":"Built the marina."}'], ['empty', '{"overview":""}'], ['null', '{"overview":null}'],
      ['number', '{"overview":5}'], ['object', '{"overview":{"a":1}}'], ['nested key', '{"meta":{"overview":"x"}}'],
      ['array payload', '["overview"]'], ['malformed', '{"overview":"cut off'], ['escaped key', '{"over\\u0076iew":"x"}'],
      ['no payload', null],
    ];
    const rows = ['devbox', undefined, '', '__local__'].flatMap((host) => shapes.map(([, payload]) => ({ host, payload })));
    // Every record first, then the raw payloads: the store's own writes never see these shapes.
    for (const [i, row] of rows.entries()) await createSessionRecord(`s-shape-${i}`, '', 'marina', '/w', row.host ? { host: row.host } : {});
    for (const [i, row] of rows.entries()) {
      getDb()!.prepare('UPDATE sessions SET payload = ?, host = ?, last_active_at = ? WHERE claude_session_id = ?')
        .run(row.payload, row.host ?? null, new Date(Date.UTC(2026, 9, 1, 0, i % 7)).toISOString(), `s-shape-${i}`);
    }
    // A malformed payload rewritten as another malformed one: the index's condition never raises.
    getDb()!.prepare("UPDATE sessions SET payload = '{{{' WHERE payload = '{\"overview\":\"cut off'").run();
    const [indexed, by] = await answersBy();
    expect(by).toBe('index');
    // Only a text overview counts (host learning trims each into its prompt); no other shape does.
    expect(indexed).toMatchObject({ hosts: ['__local__', 'devbox'], devbox: 1, local: 3, blank: 3 });
    getDb()!.exec(`DROP INDEX ${OVERVIEW_HOST_INDEX}`);
    expect(await answersBy()).toEqual([indexed, 'scan']);
  });

  it('without the index (dropped by hand, or a store opened before its build ran), the scan answers, and the build brings the index back', async () => {
    await sessions([1, 'devbox'], [2, 'devbox', ''], [3, undefined], [4, 'other']);
    const [indexed] = await answersBy();
    expect(indexed).toEqual({ hosts: ['__local__', 'devbox', 'other'], devbox: 1, local: 1, blank: 1, lines: ['s-devbox-1'] });
    // Dropped on this handle after hasIndex saw it: the first INDEXED BY read fails, says so once,
    // and every read after it goes to the scan without trying the index.
    getDb()!.exec(`DROP INDEX ${OVERVIEW_HOST_INDEX}`);
    const warn = vi.spyOn(log.session, 'warn');
    const lost = _hostOverviewPathsForTesting().lostIndex;
    expect(await answersBy()).toEqual([indexed, 'scan']);
    expect(await answersBy()).toEqual([indexed, 'scan']);
    expect(_hostOverviewPathsForTesting().lostIndex - lost).toBe(1);
    expect(warn.mock.calls.filter(([m]) => String(m).includes('overview index is gone'))).toHaveLength(1);
    warn.mockRestore();
    // Reopened: a store with rows gets the index later, on a worker; meanwhile the scan answers.
    closeDb();
    _resetSessionTrackerForTesting();
    expect(await answersBy()).toEqual([indexed, 'scan']);
    expect(hasIndex(getDb()!, OVERVIEW_HOST_INDEX)).toBe(false);
    expect(await buildLateIndexesNow()).toContain(OVERVIEW_HOST_INDEX);
    expect(await answersBy()).toEqual([indexed, 'index']);
  });
});

describe('maybeLearnHost', () => {
  it('writes the description from the probe, the note, the previous summary and the sessions', async () => {
    await updateHostProfile('devbox', (p) => {
      p.userNote = 'Use the build cache in /data';
      p.probed = { os: { platform: 'linux', release: '6', prettyName: 'Ubuntu 24.04' }, arch: 'arm64', home: '/home/dev', tools: { git: '2.43', docker: null } } as never;
      p.learned = { summary: 'Runs marina builds.', sessionCount: 1, at: '2026-10-01T00:00:00.000Z' };
    });
    await sessions([1, 'devbox'], [2, 'devbox']);
    expect(await maybeLearnHost('devbox')).toBe(true);

    const prompt = String(sendMessageMock.mock.calls[0][0].messages[0].content);
    expect(prompt).toContain('Ubuntu 24.04 arm64');
    expect(prompt).toContain('Tools found: git.');
    expect(prompt).toContain("The user's note: Use the build cache in /data");
    expect(prompt).toContain('Previous summary:\nRuns marina builds.');
    expect(prompt.indexOf('Marina task 2')).toBeLessThan(prompt.indexOf('Marina task 1'));
    expect(sendMessageMock.mock.calls[0][0].purpose).toBe('background');

    const p = await readHostProfile('devbox');
    expect(p.learned).toMatchObject({ summary: 'Builds and tests the marina service.', sessionCount: 2 });
    expect(p.userNote).toBe('Use the build cache in /data');
  });

  it('between thresholds the model is not called, and only the count is read', async () => {
    await updateHostProfile('devbox', (p) => { p.learned = { summary: 'x', sessionCount: 4, at: 'x' }; });
    for (const i of [1, 2, 3, 4, 5, 6, 7]) await session(i, 'devbox');
    // Every recap asks: a check that decides nothing reads one count pass, never the lines
    // (each pass parses the payloads of the host's rows; 2026-11-30 they held the loop up to 1.2 s).
    const before = _hostOverviewReadsForTesting();
    expect(await maybeLearnHost('devbox')).toBe(false);
    expect(_hostOverviewReadsForTesting()).toEqual({ counts: before.counts + 1, lines: before.lines });
    await session(8, 'devbox');
    expect(await maybeLearnHost('devbox')).toBe(true);
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });

  it('a host with no sessions, a bad reply, or a failed call stores nothing', async () => {
    expect(await maybeLearnHost('devbox')).toBe(false);
    await session(1, 'devbox');
    sendMessageMock.mockResolvedValueOnce(reply('not json'));
    expect(await maybeLearnHost('devbox')).toBe(false);
    sendMessageMock.mockRejectedValue(new Error('offline'));
    expect(await maybeLearnHost('devbox')).toBe(false);
    expect((await readHostProfile('devbox')).learned).toBeUndefined();
  });

  it('a call cut off by its deadline (a busy local model) is a quiet skip, not a parse failure', async () => {
    // 2026-10-30: "JSON Parse error: Unexpected EOF" on every run while Ollama was busy.
    const { log } = await import('../../../src/logging/index.js');
    const warn = vi.spyOn(log.session, 'warn');
    const info = vi.spyOn(log.session, 'info');
    await session(1, 'devbox');
    sendMessageMock.mockResolvedValueOnce({ content: [], stopReason: null, aborted: true });
    expect(await maybeLearnHost('devbox')).toBe(false);
    expect(warn.mock.calls.map((c) => c[0])).not.toContain('host-learning: generation failed');
    expect(info.mock.calls.map((c) => c[0])).toContain('host-learning: skipped, the model was busy');
    expect((await readHostProfile('devbox')).learned).toBeUndefined();
    // The next pass gets its answer and stores it.
    expect(await maybeLearnHost('devbox')).toBe(true);
    warn.mockRestore(); info.mockRestore();
  });

  it('a removed machine is never described: its sessions outlive it, its profile file stays deleted', async () => {
    const { existsSync } = await import('node:fs');
    const file = (h: string) => `${WALNUT_HOME}/hosts/${h}.json`;
    await sessions([1, 'devbox'], [2, 'pod-gone'], [3, undefined]);
    expect(await runHostLearningCatchUp()).toBe(2);
    expect(sendMessageMock).toHaveBeenCalledTimes(2);
    expect(existsSync(file('pod-gone'))).toBe(false);
    expect(existsSync(file('devbox'))).toBe(true);
    // Removed while the model writes: the answer is dropped.
    await session(4, 'other');
    sendMessageMock.mockImplementationOnce(async () => { await machines('devbox'); return reply('{"summary":"x"}'); });
    expect(await maybeLearnHost('other')).toBe(false);
    expect(existsSync(file('other'))).toBe(false);
  });

  it('guard: every file that writes a host profile is known not to bring a removed machine back', async () => {
    // A write creates the file when it is gone. A new writer checks that the host still has its row
    // (a job that takes its hosts from history does), or is named here with why it cannot outlive it.
    const writers: Record<string, string> = {
      'core/hosts/host-profile.ts': 'the store itself',
      'core/hosts/host-learning.ts': 'asks stillAHost before the model call and before the write',
      'core/hosts/fleet.ts': 'walks the rows of config.yaml, and writes only what a machine that answered said',
      'core/hosts/same-daemon-record.ts': 'a connected host, told by its own hello',
      'core/hosts/kept-names.ts': 'names that prove one machine now and a marked one\'s own row; a forget changes only what a profile holds already',
      'core/hosts/local-held.ts': 'a host that takes the copies, so one with a row or a link',
      'core/plugins/plugin-hosts.ts': 'a connected host',
      'core/pods/host.ts': 'describes a pod as it joins, learns one only while podRowThere',
      'core/sessions/start-placement.ts': 'the host a session starts on',
      'core/transfer/workspace.ts': 'the two hosts of a running move',
      'providers/daemon-connection.ts': 'the host whose link came up',
      'web/routes/transfer-v1.ts': 'one host a person or an agent names in a request, never a job over many',
    };
    const path = await import('node:path');
    const root = path.resolve(__dirname, '../../../src');
    const found: string[] = [];
    for (const f of await fsp.readdir(root, { recursive: true })) {
      if (!/\.tsx?$/.test(f)) continue;
      const code = await fsp.readFile(path.join(root, f), 'utf-8');
      if (/\b(updateHostProfile|recordProbedFacts|recordHostConnected|recordRepoPath|recordReach)\(/.test(code)) found.push(f);
    }
    expect(found.sort()).toEqual(Object.keys(writers).sort());
  });

  it('the catch-up pass learns every host that has sessions', async () => {
    await sessions([1, 'devbox'], [2, undefined], [3, 'other', '']);
    expect(await runHostLearningCatchUp()).toBe(2);
    expect((await readHostProfile('devbox')).learned?.sessionCount).toBe(1);
    expect((await readHostProfile('__local__')).learned?.sessionCount).toBe(1);
    expect((await readHostProfile('other')).learned).toBeUndefined();
  });
});

describe('the background maintainer', () => {
  it('a session recap schedules its own host', async () => {
    await sessions([1, 'devbox'], [2, 'other']);
    startHostLearning();
    bus.emit(EventNames.SESSION_RECAP_UPDATED, { sessionId: 's-devbox-1', taskId: 't1' }, ['web-ui'], { source: 'test' });
    await vi.waitFor(async () => expect((await readHostProfile('devbox')).learned).toBeDefined(), { timeout: 3000 });
    expect((await readHostProfile('other')).learned).toBeUndefined();
    expect(sendMessageMock).toHaveBeenCalledTimes(1);
  });
});
