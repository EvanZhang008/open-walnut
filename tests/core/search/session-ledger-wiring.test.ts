/**
 * The live sync keeps a long session findable by a file an early turn wrote (search/session-ledger.ts):
 * a session event, the real wiring and stores, a transcript past the 4 MB read on disk.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-ledger-wiring'));
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());
// The ledger reads this machine's sessions through its process manager's ledger.scan.
vi.mock('../../../src/providers/daemon-connection.js', async (orig) => {
  const { localLedgerConnection } = await import('../../helpers/mock-local-ledger-daemon.js');
  const local = localLedgerConnection();
  return { ...(await orig<object>()), getConnectedDaemonConnection: (host: string) => host === '__local__' ? local : null };
});

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js';
import { EventBus, EventNames } from '../../../src/core/event-bus.js';
import { addTask } from '../../../src/core/task-manager.js';
import { createSessionRecord } from '../../../src/core/session-tracker.js';
import { encodeProjectPath } from '../../../src/core/session-history.js';
import { getSearchV2Index, resetSearchV2IndexForTests, searchV2Lane, startSearchV2Wiring, type SearchV2Wiring } from '../../../src/core/search/wiring.js';
import { ledgerNamesOf } from '../../../src/core/search/session-ledger.js';

const CWD = '/tmp/ledger-wiring-project';
const FILE = 'cedar-golden-cases.local.yaml';
let wiring: SearchV2Wiring | null = null;

beforeAll(() => { process.env.WALNUT_SEARCH_V2_SEMANTIC = '0'; });
afterAll(() => { delete process.env.WALNUT_SEARCH_V2_SEMANTIC; resetSearchV2IndexForTests(); });
afterEach(async () => {
  await wiring?.stop();
  wiring = null;
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true }).catch(() => {});
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true }).catch(() => {});
});

async function waitFor(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !check()) await new Promise((r) => setTimeout(r, 100));
  expect(check()).toBe(true);
}

describe('a session event', () => {
  it('indexes the session with the files its whole transcript touched', async () => {
    const { task } = await addTask({ title: 'Thread view rework', project: 'marina' });
    const sid = 'ledger-wiring-1';
    await createSessionRecord(sid, task.id, 'marina', CWD, { title: 'Thread view rework' });
    const file = path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const rows: unknown[] = [{
      type: 'assistant', uuid: 'a-1', timestamp: '2026-12-09T09:33:24.000Z',
      message: { role: 'assistant', id: 'm-1', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: { command: `cat >> ~/.claude/${FILE} <<'EOF'\n# note\nEOF` } }] },
    }];
    for (let i = 0; i < 700; i++) {
      rows.push({ type: 'user', uuid: `u-${i}`, timestamp: '2026-12-10T00:00:00.000Z', message: { role: 'user', content: `later ${i} ${'q'.repeat(8000)}` } });
    }
    await fsp.writeFile(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');

    const bus = new EventBus();
    wiring = startSearchV2Wiring(bus, { firstPassDelayMs: null });
    bus.emit(EventNames.SESSION_RESULT, { sessionId: sid }, ['*'], { source: 'test' });
    const index = getSearchV2Index();
    await waitFor(() => index.getDoc('session', sid) !== null);
    expect(index.getDoc('session', sid)!.note.toLowerCase()).not.toContain(FILE);
    expect(ledgerNamesOf(index, sid)).toContain(FILE);
    expect((await searchV2Lane(FILE, { kinds: ['session'] })).map((h) => h.ref)).toContain(sid);
  }, 60_000);
});
