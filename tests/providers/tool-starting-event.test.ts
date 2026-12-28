/**
 * `session:tool-starting`, through ClaudeCodeSession's own stream handler: said once per tool call the main
 * lane begins, after the words before it; never for a text or thinking block or a subagent's call.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js';

vi.mock('../../src/constants.js', () => createMockConstants());
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());

import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js';
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js';
import { WALNUT_HOME, SESSION_STREAMS_DIR } from '../../src/constants.js';
import { createSessionRecord } from '../../src/core/session-tracker.js';
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js';

const SID = 'tool-starting-1';
let daemon: MockDaemon;

beforeAll(async () => { daemon = await createMockDaemon(); });
afterAll(async () => { await daemon.stop().catch(() => {}); });
beforeEach(async () => {
  bus.clear();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(SESSION_STREAMS_DIR, { recursive: true });
});
afterEach(async () => {
  bus.clear();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
});

describe('session:tool-starting', () => {
  it('comes right after the words, before the whole call, once', async () => {
    const record = await createSessionRecord(SID, 'task-ts', 'proj', '/tmp', { pid: 4242, outputFile: '/tmp/nonexistent.jsonl', messageCount: 1 });
    const session = await ClaudeCodeSession.attachToExisting(record, path.resolve(import.meta.dirname, 'mock-claude.mjs'), `ws://127.0.0.1:${daemon.port}`) as unknown as {
      _transport: unknown; _active: boolean; _processStatus: string; handleStreamLine(line: string, v?: number): void;
    };
    session._transport = {
      isRemote: false, hasPipe: true, processName: 'claude', pid: 4242, outputFile: '/tmp/nonexistent.jsonl', host: null,
      fileSize: 0, imageCache: new Map(), lastEventAt: 0, tailOffset: 0,
      stopTail() {}, startTail() {}, detach() {}, deletePipe() {}, flushTail() {},
    };
    session._active = true;
    session._processStatus = 'idle';
    const seen: Array<{ name: string; data: Record<string, unknown> }> = [];
    const names: string[] = [EventNames.SESSION_TEXT_DELTA, EventNames.SESSION_TOOL_STARTING, EventNames.SESSION_TOOL_USE];
    bus.subscribe('main-ai', (e: BusEvent) => { if (names.includes(e.name)) seen.push({ name: e.name, data: e.data as Record<string, unknown> }); });

    let v = 10;
    const put = (o: Record<string, unknown>) => session.handleStreamLine(JSON.stringify({ session_id: SID, ...o }), v++);
    const ev = (event: Record<string, unknown>, parent?: string) => put({ type: 'stream_event', event, ...(parent ? { parent_tool_use_id: parent } : {}) });
    put({ type: 'system', subtype: 'session_state_changed', state: 'running' });
    ev({ type: 'message_start', message: { id: 'm1', model: 'claude-sonnet-5-6', usage: { input_tokens: 10, output_tokens: 1 } } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } });
    ev({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
    ev({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'I will read the log.' } });
    ev({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 't1', name: 'Bash', input: {} } });
    ev({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'sub', name: 'Bash', input: {} } }, 'toolu_parent');
    put({ type: 'assistant', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-5-6', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } });

    await vi.waitFor(() => expect(seen.map((e) => e.name)).toEqual(names));
    expect(seen[1].data).toMatchObject({ sessionId: SID, taskId: 'task-ts', msgId: 'm1' });
  });
});
