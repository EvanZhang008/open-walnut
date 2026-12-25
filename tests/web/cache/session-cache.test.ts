/**
 * Tests for web/src/cache/session-cache.ts
 *
 * The session cache is the core of instant session switching. It:
 *   - Maintains an LRU history cache for completed turns
 *   - Maintains a streaming state cache for in-progress turns
 *   - Registers global WS listeners that accumulate events for all tracked sessions
 *   - Handles batch-completed (turn finish) by clearing stream + bg-updating history
 *   - Handles WS reconnect by refreshing all tracked sessions
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ── Mocks (vi.hoisted ensures these exist before vi.mock factories run) ─────

const { wsListeners, mockOnEvent, mockSendRpc, mockFetchHistory } = vi.hoisted(() => {
  const wsListeners = new Map<string, Set<(data: unknown) => void>>();
  const mockOnEvent = vi.fn((name: string, cb: (data: unknown) => void) => {
    let set = wsListeners.get(name);
    if (!set) { set = new Set(); wsListeners.set(name, set); }
    set.add(cb);
  });
  const mockSendRpc = vi.fn();
  const mockFetchHistory = vi.fn();
  return { wsListeners, mockOnEvent, mockSendRpc, mockFetchHistory };
});

vi.mock('@/api/ws', () => ({
  wsClient: { onEvent: mockOnEvent, sendRpc: mockSendRpc },
}));

vi.mock('@/api/sessions', () => ({
  fetchSessionHistory: mockFetchHistory,
  HISTORY_TAIL_LIMIT: 400,
}));

// '@/api/chat' is the real one: a live tool result's status follows its one rule
// (toolResultFailed), which the tool-result tests below exercise.

vi.mock('@/utils/log', () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ── Import SUT after mocks are set up ───────────────────────────────────────

import {
  trackSession,
  getHistoryCache,
  setHistoryCache,
  getStreamState,
  clearStreamState,
  initStreamState,
  __resetForTesting,
  historyCacheMessageCount,
  MAX_CACHED_MESSAGES,
  type CachedHistory,
} from '@/cache/session-cache';
import { BASH_PERSISTED, MCP_MANY_LINES, MCP_NO_LINE_COUNT, MCP_NO_PREFIX, MCP_ONE_LINE, READ_TOO_BIG } from '../fixtures/too-long-answers';

// ── Helpers ─────────────────────────────────────────────────────────────────

/** Fire a WS event by name, simulating the server broadcast. */
function fireEvent(name: string, data: unknown): void {
  const cbs = wsListeners.get(name);
  if (cbs) for (const cb of cbs) cb(data);
}

function makeSid(n: number): string {
  return `sid-${String(n).padStart(4, '0')}-0000-0000-000000000000`;
}

function makeHistory(msgCount: number): CachedHistory {
  return {
    messages: Array.from({ length: msgCount }, (_, i) => ({
      role: i % 2 === 0 ? 'human' : 'assistant',
      content: `message-${i}`,
      timestamp: new Date(2026, 0, 1, 0, 0, i).toISOString(),
    })),
    msgCount,
  };
}

// ── Setup / Teardown ────────────────────────────────────────────────────────

beforeEach(() => {
  __resetForTesting();
  vi.clearAllMocks();
  // Default: sendRpc resolves with null (no snapshot)
  mockSendRpc.mockResolvedValue(null);
  mockFetchHistory.mockResolvedValue({ messages: [], forkBoundaryIndex: undefined });
});

afterEach(() => {
  __resetForTesting();
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 1: Global WS Listener Registration
// ═══════════════════════════════════════════════════════════════════════════

describe('global WS listener registration', () => {
  it('registers listeners for all required events', () => {
    const expected = [
      'session:text-delta',
      'session:tool-use',
      'session:tool-result',
      'session:system-event',
      'session:permission-request',
      'session:permission-resolved',
      'session:result',
      'session:error',
      'session:batch-completed',
      '_ws:reconnected',
    ];
    for (const name of expected) {
      expect(wsListeners.has(name), `listener for "${name}" should be registered`).toBe(true);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 2: History Cache (LRU)
// ═══════════════════════════════════════════════════════════════════════════

describe('history cache', () => {
  it('returns undefined for unknown session', () => {
    expect(getHistoryCache('unknown-sid')).toBeUndefined();
  });

  it('roundtrip: set then get', () => {
    const data = makeHistory(5);
    setHistoryCache('sid-a', data);
    const cached = getHistoryCache('sid-a');
    expect(cached).toBeDefined();
    expect(cached!.messages).toHaveLength(5);
    expect(cached!.msgCount).toBe(5);
  });

  it('overwrites existing entry', () => {
    setHistoryCache('sid-a', makeHistory(3));
    setHistoryCache('sid-a', makeHistory(7));
    expect(getHistoryCache('sid-a')!.msgCount).toBe(7);
  });

  it('preserves forkBoundaryIndex', () => {
    setHistoryCache('sid-a', { ...makeHistory(5), forkBoundaryIndex: 2 });
    expect(getHistoryCache('sid-a')!.forkBoundaryIndex).toBe(2);
  });

  it('evicts oldest entry when exceeding MAX_CACHED (20)', () => {
    // Fill 20 entries
    for (let i = 0; i < 20; i++) {
      setHistoryCache(makeSid(i), makeHistory(i + 1));
    }
    // All 20 should be present
    for (let i = 0; i < 20; i++) {
      expect(getHistoryCache(makeSid(i)), `sid ${i} should exist`).toBeDefined();
    }
    // Add 21st — should evict the oldest (sid-0)
    setHistoryCache(makeSid(20), makeHistory(21));
    expect(getHistoryCache(makeSid(0))).toBeUndefined();
    expect(getHistoryCache(makeSid(20))).toBeDefined();
    // sid-1 through sid-20 still exist
    for (let i = 1; i <= 20; i++) {
      expect(getHistoryCache(makeSid(i)), `sid ${i} should survive`).toBeDefined();
    }
  });

  it('re-insert moves entry to end (LRU refresh)', () => {
    setHistoryCache(makeSid(0), makeHistory(1));
    setHistoryCache(makeSid(1), makeHistory(2));
    setHistoryCache(makeSid(2), makeHistory(3));
    // Re-insert sid-0 → moves it to the end
    setHistoryCache(makeSid(0), makeHistory(10));
    // Now the order is: sid-1, sid-2, sid-0
    // Fill up to 20 more to cause eviction
    for (let i = 3; i < 20; i++) {
      setHistoryCache(makeSid(i), makeHistory(i));
    }
    // 20 entries: sid-1, sid-2, sid-0, sid-3..sid-19
    // Add one more — should evict sid-1 (oldest)
    setHistoryCache(makeSid(100), makeHistory(100));
    expect(getHistoryCache(makeSid(1))).toBeUndefined();
    // sid-0 should survive (was re-inserted later)
    expect(getHistoryCache(makeSid(0))).toBeDefined();
    expect(getHistoryCache(makeSid(0))!.msgCount).toBe(10);
  });

  it('holds at most MAX_CACHED_MESSAGES across sessions, least recently used out first', () => {
    // Three whale histories of 3,000 messages: the third pushes the first out.
    setHistoryCache(makeSid(0), makeHistory(3_000));
    setHistoryCache(makeSid(1), makeHistory(3_000));
    expect(historyCacheMessageCount()).toBe(6_000);
    setHistoryCache(makeSid(2), makeHistory(3_000));
    expect(getHistoryCache(makeSid(0))).toBeUndefined();
    expect(getHistoryCache(makeSid(1))).toBeDefined();
    expect(getHistoryCache(makeSid(2))).toBeDefined();
    expect(historyCacheMessageCount()).toBeLessThanOrEqual(MAX_CACHED_MESSAGES);
  });

  it('keeps the session just written even when it alone is over the budget', () => {
    setHistoryCache(makeSid(0), makeHistory(10));
    setHistoryCache(makeSid(1), makeHistory(MAX_CACHED_MESSAGES + 500));
    expect(getHistoryCache(makeSid(1))).toBeDefined();
    expect(getHistoryCache(makeSid(0))).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 3: Stream State Cache
// ═══════════════════════════════════════════════════════════════════════════

describe('stream state', () => {
  it('returns undefined for unknown session', () => {
    expect(getStreamState('unknown')).toBeUndefined();
  });

  it('initStreamState seeds from server snapshot', () => {
    const blocks = [
      { type: 'text' as const, content: 'hello world' },
      { type: 'tool_call' as const, toolUseId: 'tu-1', name: 'Read', status: 'done' as const },
    ];
    initStreamState('sid-x', blocks, true);
    const state = getStreamState('sid-x');
    expect(state).toBeDefined();
    expect(state!.blocks).toHaveLength(2);
    expect(state!.isStreaming).toBe(true);
    // textBuffer should be the content of the last text block
    expect(state!.textBuffer).toBe('hello world');
  });

  it('INCIDENT inc-1786678797966: a FINISHED-turn snapshot must not seed the accumulator', () => {
    // The exact server shape logged during the incident: send → markStreaming →
    // resubscribe returns the PREVIOUS turn's blocks with isStreaming=true and
    // completedLen = blocks.length (server says "all of these are finished").
    trackSession('sid-dup');
    const finishedTurn = [
      { type: 'tool_call' as const, toolUseId: 'tu-old', name: 'Read', status: 'done' as const },
      { type: 'text' as const, content: 'PREVIOUS ANSWER IN FULL', msgId: 'msg-old' },
    ];
    initStreamState('sid-dup', finishedTurn, true, 2);
    // Buffer must be EMPTY — nothing in that snapshot belongs to the live turn.
    expect(getStreamState('sid-dup')!.textBuffer).toBe('');

    // Next turn's first delta must open a NEW block with only its own text,
    // not "PREVIOUS ANSWER IN FULL" + new text concatenated.
    fireEvent('session:text-delta', { sessionId: 'sid-dup', delta: 'new answer', msgId: 'msg-new' });
    const state = getStreamState('sid-dup')!;
    expect(state.textBuffer).toBe('new answer');
    const texts = state.blocks.filter(b => b.type === 'text') as Array<{ content: string }>;
    expect(texts.map(t => t.content)).toEqual(['PREVIOUS ANSWER IN FULL', 'new answer']);
  });

  it('a LIVE-turn snapshot still seeds the accumulator (continuity preserved)', () => {
    trackSession('sid-live');
    // completedLen=0 → the text block belongs to the turn currently streaming.
    initStreamState('sid-live', [{ type: 'text' as const, content: 'partial', msgId: 'm1' }], true, 0);
    expect(getStreamState('sid-live')!.textBuffer).toBe('partial');
    fireEvent('session:text-delta', { sessionId: 'sid-live', delta: ' continued', msgId: 'm1' });
    const state = getStreamState('sid-live')!;
    expect(state.textBuffer).toBe('partial continued');
    expect(state.blocks).toHaveLength(1);
  });

  it('initStreamState with no text blocks → empty textBuffer', () => {
    initStreamState('sid-x', [{ type: 'tool_call' as const, toolUseId: 'tu-1', name: 'Read', status: 'done' as const }], false);
    expect(getStreamState('sid-x')!.textBuffer).toBe('');
  });

  it('initStreamState deep-copies blocks', () => {
    const original = [{ type: 'text' as const, content: 'original' }];
    initStreamState('sid-x', original, false);
    // Mutate original — should not affect cache
    original[0] = { type: 'text', content: 'mutated' };
    expect(getStreamState('sid-x')!.blocks[0]).toEqual({ type: 'text', content: 'original' });
  });

  it('clearStreamState removes state', () => {
    initStreamState('sid-x', [], true);
    expect(getStreamState('sid-x')).toBeDefined();
    clearStreamState('sid-x');
    expect(getStreamState('sid-x')).toBeUndefined();
  });

  it('clearStreamState on nonexistent session is no-op', () => {
    expect(() => clearStreamState('nonexistent')).not.toThrow();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 4: trackSession
// ═══════════════════════════════════════════════════════════════════════════

describe('trackSession', () => {
  it('tracked session receives WS events, untracked does not', () => {
    trackSession('tracked');
    // Do NOT track 'untracked'
    fireEvent('session:text-delta', { sessionId: 'tracked', delta: 'hello' });
    fireEvent('session:text-delta', { sessionId: 'untracked', delta: 'world' });
    expect(getStreamState('tracked')).toBeDefined();
    expect(getStreamState('untracked')).toBeUndefined();
  });

  it('evicts oldest tracked session when exceeding MAX_CACHED', () => {
    // Track 20 sessions
    for (let i = 0; i < 20; i++) {
      trackSession(makeSid(i));
      setHistoryCache(makeSid(i), makeHistory(1));
      initStreamState(makeSid(i), [], false);
    }
    // Track 21st — should evict sid-0
    trackSession(makeSid(20));
    // sid-0's data should be cleaned up
    expect(getHistoryCache(makeSid(0))).toBeUndefined();
    expect(getStreamState(makeSid(0))).toBeUndefined();
    // sid-1 and sid-20 should exist
    expect(getHistoryCache(makeSid(1))).toBeDefined();
    expect(getStreamState(makeSid(20))).toBeUndefined(); // not initialized, but tracked
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 5: WS Event Handlers — text-delta
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:text-delta', () => {
  it('accumulates text into a text block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'Hello' });
    fireEvent('session:text-delta', { sessionId: 'sid', delta: ' World' });

    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(true);
    expect(state.textBuffer).toBe('Hello World');
    expect(state.blocks).toHaveLength(1);
    expect(state.blocks[0]).toEqual({ type: 'text', content: 'Hello World' });
  });

  it('ignores events for untracked sessions', () => {
    fireEvent('session:text-delta', { sessionId: 'unknown', delta: 'test' });
    expect(getStreamState('unknown')).toBeUndefined();
  });

  it('ignores events with no sessionId', () => {
    fireEvent('session:text-delta', { delta: 'test' });
    // Should not throw or create phantom entries
  });

  it('creates state on first event (ensureState)', () => {
    trackSession('new-sid');
    expect(getStreamState('new-sid')).toBeUndefined();
    fireEvent('session:text-delta', { sessionId: 'new-sid', delta: 'hi' });
    expect(getStreamState('new-sid')).toBeDefined();
    expect(getStreamState('new-sid')!.blocks).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 6: WS Event Handlers — tool-use
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:tool-use', () => {
  it('flushes text and adds tool_call block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'thinking...' });
    fireEvent('session:tool-use', {
      sessionId: 'sid', toolName: 'Read', toolUseId: 'tu-1',
      input: { file_path: '/foo' },
    });

    const state = getStreamState('sid')!;
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[0]).toEqual({ type: 'text', content: 'thinking...' });
    expect(state.blocks[1]).toMatchObject({
      type: 'tool_call', toolUseId: 'tu-1', name: 'Read', status: 'calling',
    });
    // textBuffer should be reset after tool-use
    expect(state.textBuffer).toBe('');
  });

  it('includes planContent and parentToolUseId when present', () => {
    trackSession('sid');
    fireEvent('session:tool-use', {
      sessionId: 'sid', toolName: 'EnterPlanMode', toolUseId: 'tu-2',
      planContent: '## Plan\n...', parentToolUseId: 'tu-parent',
    });

    const block = getStreamState('sid')!.blocks[0] as any;
    expect(block.planContent).toBe('## Plan\n...');
    expect(block.parentToolUseId).toBe('tu-parent');
  });

  it('omits planContent and parentToolUseId when absent', () => {
    trackSession('sid');
    fireEvent('session:tool-use', {
      sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu-3',
    });

    const block = getStreamState('sid')!.blocks[0] as any;
    expect(block.planContent).toBeUndefined();
    expect(block.parentToolUseId).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 7: WS Event Handlers — tool-result
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:tool-result', () => {
  it('updates tool_call status to done', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Read', toolUseId: 'tu-1' });
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-1', result: 'file contents here' });

    const block = getStreamState('sid')!.blocks[0] as any;
    expect(block.status).toBe('done');
    expect(block.result).toBe('file contents here');
  });

  it('updates tool_call status to error when result starts with Error:', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu-2' });
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-2', result: 'Error: command failed' });

    const block = getStreamState('sid')!.blocks[0] as any;
    expect(block.status).toBe('error');
  });

  // A reload reads only the transcript's is_error, so the live status follows the
  // event's flag when it carries one, and the text rule only when it does not.
  it('the event\'s own error flag wins over the text', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu-a' });
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu-b' });
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-a', result: 'Error: printed by the command', isError: false });
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-b', result: 'Exit code 1', isError: true });

    const blocks = getStreamState('sid')!.blocks as any[];
    expect(blocks[0].status).toBe('done');
    expect(blocks[1].status).toBe('error');
  });

  it('an answer saved to a file for being too long is done, the Read tool refusing a big file is not', () => {
    trackSession('sid');
    const texts = [MCP_ONE_LINE, MCP_MANY_LINES, MCP_NO_LINE_COUNT, MCP_NO_PREFIX, BASH_PERSISTED, READ_TOO_BIG];
    texts.forEach((_, i) => fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'mcp__walnut__host_list', toolUseId: `tu-${i}` }));
    texts.forEach((result, i) => fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: `tu-${i}`, result }));

    const statuses = (getStreamState('sid')!.blocks as any[]).map((b) => b.status);
    expect(statuses).toEqual(['done', 'done', 'done', 'done', 'done', 'error']);
  });

  it('finds the correct block when multiple tool calls exist', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Read', toolUseId: 'tu-1' });
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu-2' });
    // Complete tu-2 first (out of order)
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-2', result: 'ok' });

    const blocks = getStreamState('sid')!.blocks;
    expect((blocks[0] as any).status).toBe('calling'); // tu-1 still calling
    expect((blocks[1] as any).status).toBe('done');    // tu-2 done
  });

  it('no-op when toolUseId not found', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Read', toolUseId: 'tu-1' });
    // Wrong ID — should not throw or modify anything
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-nonexistent', result: 'ok' });

    expect((getStreamState('sid')!.blocks[0] as any).status).toBe('calling');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 8: WS Event Handlers — system-event
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:system-event', () => {
  it('flushes text and adds system block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'partial text' });
    fireEvent('session:system-event', {
      sessionId: 'sid', variant: 'compact', message: 'Context compacted', detail: '50% reduction',
    });

    const state = getStreamState('sid')!;
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[0]).toEqual({ type: 'text', content: 'partial text' });
    expect(state.blocks[1]).toEqual({
      type: 'system', variant: 'compact', message: 'Context compacted', detail: '50% reduction',
    });
    expect(state.textBuffer).toBe('');
  });

  it('adds error variant system block', () => {
    trackSession('sid');
    fireEvent('session:system-event', {
      sessionId: 'sid', variant: 'error', message: 'API error',
    });
    expect((getStreamState('sid')!.blocks[0] as any).variant).toBe('error');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 9: WS Event Handlers — permission request/resolved
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:permission-request and permission-resolved', () => {
  it('caches a pending question and deduplicates periodic re-emits', () => {
    trackSession('sid');
    const event = {
      sessionId: 'sid',
      requestId: 'req-question',
      toolName: 'AskUserQuestion',
      input: {
        questions: [{
          question: 'Which deployment?',
          options: [{ label: 'Staging', description: 'Deploy to staging' }],
        }],
      },
      reason: 'Need a target',
    };

    fireEvent('session:permission-request', event);
    fireEvent('session:permission-request', event);

    const state = getStreamState('sid')!;
    expect(state.blocks).toHaveLength(1);
    expect(state.blocks[0]).toMatchObject({
      type: 'permission',
      requestId: 'req-question',
      toolName: 'AskUserQuestion',
      input: event.input,
      reason: 'Need a target',
    });
  });

  it('marks the cached question resolved', () => {
    trackSession('sid');
    fireEvent('session:permission-request', {
      sessionId: 'sid',
      requestId: 'req-question',
      toolName: 'AskUserQuestion',
    });
    fireEvent('session:permission-resolved', {
      sessionId: 'sid',
      requestId: 'req-question',
      allowed: true,
    });

    expect(getStreamState('sid')!.blocks[0]).toMatchObject({
      type: 'permission',
      requestId: 'req-question',
      status: 'allowed',
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 10: WS Event Handlers — result (streaming done)
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:result', () => {
  it('marks isStreaming false and clears textBuffer', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'response text' });
    expect(getStreamState('sid')!.isStreaming).toBe(true);

    fireEvent('session:result', { sessionId: 'sid' });
    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(false);
    expect(state.textBuffer).toBe('');
    // Blocks are preserved (not cleared — that happens on batch-completed)
    expect(state.blocks).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 10: WS Event Handlers — error
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:error', () => {
  it('marks isStreaming false and adds error system block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'partial' });
    fireEvent('session:error', { sessionId: 'sid', error: 'Connection timeout' });

    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(false);
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[1]).toEqual({
      type: 'system', variant: 'error', message: 'Session error', detail: 'Connection timeout',
    });
  });

  it('adds no error row when the parked message says it with Retry (saidOnMessage: Claude Code not installed)', () => {
    trackSession('sid');
    fireEvent('session:error', { sessionId: 'sid', error: 'Claude Code is not installed on this computer.', parked: true, saidOnMessage: true });
    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(false);
    expect(state.blocks).toHaveLength(0);
  });

  it('ends the turn with no error row for the exit of a CLI a person\'s Stop ended (endedByPerson)', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'partial' });
    fireEvent('session:error', { sessionId: 'sid', error: 'Session process exited with code 1', endedByPerson: true });
    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(false);
    expect(state.blocks).toHaveLength(1);
    expect(state.blocks.some((b) => b.type === 'system')).toBe(false);
    expect(state.completedLen).toBe(1);
  });

  it('the session panel\'s own stream (useSessionStream) adds its error row on the same rule', () => {
    const hook = fs.readFileSync(path.resolve(import.meta.dirname, '../../../web/src/hooks/useSessionStream.ts'), 'utf8');
    expect(hook).toContain('if (error && !isFolderGoneReason(error) && !saidOnMessage && sessionErrorTellsPerson(data)) {');
  });

  it('truncates long error messages to 500 chars', () => {
    trackSession('sid');
    const longError = 'x'.repeat(600);
    fireEvent('session:error', { sessionId: 'sid', error: longError });

    const block = getStreamState('sid')!.blocks[0] as any;
    expect(block.detail.length).toBe(501); // 500 + '…'
    expect(block.detail).toMatch(/\u2026$/);
  });

  it('no error block when error is undefined', () => {
    trackSession('sid');
    fireEvent('session:error', { sessionId: 'sid' });
    // Still marks streaming false, but no system block
    expect(getStreamState('sid')!.isStreaming).toBe(false);
    expect(getStreamState('sid')!.blocks).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 11: WS Event Handlers — batch-completed
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: session:batch-completed', () => {
  it('clears stream state after the turn ended, once the delta PROVES the block (evidence)', async () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'text' });
    fireEvent('session:result', { sessionId: 'sid' });
    expect(getStreamState('sid')).toBeDefined();

    // Delta carries a twin for the streamed block → evidence-based promotion removes it.
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'assistant', text: 'text', timestamp: '' }], delta: true, cursor: 1,
    });
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(getStreamState('sid')).toBeUndefined());
  });

  it('archive lagging (empty delta) → does NOT delete the completed block (kept, retried)', async () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'text' });
    fireEvent('session:result', { sessionId: 'sid' });

    // Delta empty (turn not flushed to JSONL yet) → nothing proven → nothing removed.
    mockFetchHistory.mockResolvedValue({ messages: [], delta: true, cursor: 0 });
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(mockFetchHistory).toHaveBeenCalled());
    // Block survives — the failure mode is "shown until proven", never "vanishes".
    const state = getStreamState('sid');
    expect(state).toBeDefined();
    expect(state!.blocks).toHaveLength(1);
  });

  it('preserves blocks of a NEXT turn that started streaming before batch-completed', async () => {
    // Turn N: text → result (turn boundary recorded)
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'turn N answer' });
    fireEvent('session:result', { sessionId: 'sid' });
    // Turn N+1 starts streaming BEFORE batch-completed/history-refresh lands
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'turn N+1 in progress' });

    // Delta only proves turn N's block; the live turn's block has no twin.
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'assistant', text: 'turn N answer', timestamp: '' }], delta: true, cursor: 1,
    });
    fireEvent('session:batch-completed', { sessionId: 'sid' });

    // Completed turn's block is gone; live turn's block survives
    await vi.waitFor(() => {
      const state = getStreamState('sid');
      expect(state).toBeDefined();
      expect(state!.blocks).toHaveLength(1);
      expect(state!.blocks[0]).toEqual({ type: 'text', content: 'turn N+1 in progress' });
      expect(state!.isStreaming).toBe(true);
    });
  });

  it('batch-completed BEFORE result (race): live tail is never GC\'d mid-turn; the next evidence pass after result collects it', async () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'still streaming' });
    // batch-completed arrives ~50ms before session:result (observed in prod).
    // Delta happens to carry a twin of the ACCUMULATING block's partial
    // content — the live-tail guard must not let that GC a mid-turn block.
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'assistant', text: 'still streaming', timestamp: '' }], delta: true, cursor: 1,
    });
    fireEvent('session:batch-completed', { sessionId: 'sid' });

    await vi.waitFor(() => expect(mockFetchHistory).toHaveBeenCalled());
    let state = getStreamState('sid');
    expect(state).toBeDefined();
    expect(state!.blocks).toHaveLength(1);

    // result lands → single-timeline model: nothing is deleted at the turn
    // boundary (the render filter hides absorbed blocks). The block stays in
    // the cache with the boundary stamped.
    fireEvent('session:result', { sessionId: 'sid' });
    state = getStreamState('sid');
    expect(state).toBeDefined();
    expect(state!.isStreaming).toBe(false);
    expect(state!.blocks).toHaveLength(1);

    // The next evidence pass (another batch-completed → same delta) GCs the
    // now-finished block; the state empties and is dropped. Yield a tick first
    // so the first fetch's .finally releases the inflight guard.
    await new Promise((r) => setTimeout(r, 0));
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(getStreamState('sid')).toBeUndefined());
  });

  it('next-turn text-delta after result starts a NEW block (never merges into completed text)', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'turn N answer' });
    fireEvent('session:result', { sessionId: 'sid' });
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'turn N+1' });

    const state = getStreamState('sid')!;
    expect(state.blocks).toHaveLength(2);
    expect(state.blocks[0]).toEqual({ type: 'text', content: 'turn N answer' });
    expect(state.blocks[1]).toEqual({ type: 'text', content: 'turn N+1' });
  });

  it('triggers a background DELTA history fetch (since = cached cursor)', async () => {
    trackSession('sid');
    // No cache yet → since = 0, server returns a full payload (delta:false).
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'human', content: 'hi' }, { role: 'assistant', content: 'hello' }],
      forkBoundaryIndex: undefined, delta: false, cursor: 2,
    });

    fireEvent('session:batch-completed', { sessionId: 'sid' });
    expect(mockFetchHistory).toHaveBeenCalledWith('sid', expect.objectContaining({ since: 0 }));

    // Wait for async fetch to complete
    await vi.waitFor(() => {
      const cached = getHistoryCache('sid');
      expect(cached).toBeDefined();
      expect(cached!.msgCount).toBe(2);
    });
  });

  it('background fetch APPENDS a delta onto cached history (since = prior msgCount)', async () => {
    trackSession('sid');
    setHistoryCache('sid', {
      messages: [{ role: 'human', content: 'q1' }, { role: 'assistant', content: 'a1' }],
      msgCount: 2,
    });
    // Delta = one new turn (2 msgs) since cursor 2.
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'human', content: 'q2' }, { role: 'assistant', content: 'a2' }],
      delta: true, cursor: 4,
    });

    fireEvent('session:batch-completed', { sessionId: 'sid' });
    expect(mockFetchHistory).toHaveBeenCalledWith('sid', expect.objectContaining({ since: 2 }));

    await vi.waitFor(() => {
      const cached = getHistoryCache('sid');
      expect(cached!.msgCount).toBe(4);
      expect(cached!.messages).toHaveLength(4); // appended, not replaced
    });
  });

  it('delta length mismatch (compaction rewrote history) → REBUILDS via full fetch, no duplication', async () => {
    // Repro of the "compact still shows old messages below" bug on the client side:
    // cached prefix diverged from the server's current parse, so `since` no longer lines
    // up with the same boundary. The delta's cursor (5) disagrees with cached(2)+delta(1)=3.
    // Blindly appending would render the overlap twice; the guard must rebuild instead.
    trackSession('sid');
    setHistoryCache('sid', {
      messages: [{ role: 'human', content: 'q1' }, { role: 'assistant', content: 'a1' }],
      msgCount: 2,
    });
    mockFetchHistory
      // 1st call: the delta — cursor says 5 but only 1 msg returned → merged=3 ≠ 5 (mismatch).
      .mockResolvedValueOnce({
        messages: [{ role: 'assistant', content: 'a2' }], delta: true, cursor: 5,
      })
      // 2nd call: the rebuild full fetch (no `since`) — authoritative 5-message history.
      .mockResolvedValueOnce({
        messages: [
          { role: 'human', content: 'q1' }, { role: 'assistant', content: 'a1' },
          { role: 'human', content: 'q2' }, { role: 'assistant', content: 'a2' },
          { role: 'assistant', content: 'a3' },
        ], delta: false, cursor: 5,
      });

    fireEvent('session:batch-completed', { sessionId: 'sid' });
    expect(mockFetchHistory).toHaveBeenNthCalledWith(1, 'sid', expect.objectContaining({ since: 2 }));

    await vi.waitFor(() => {
      // Rebuilt from the full fetch (5 msgs), NOT the blind append (which would be 3 with a dup).
      const cached = getHistoryCache('sid');
      expect(cached!.msgCount).toBe(5);
      expect(cached!.messages).toHaveLength(5);
    });
    // The 2nd (rebuild) fetch was issued with no `since` — but tail-bounded:
    // an UNBOUNDED rebuild on a whale session is the multi-MB fetch that
    // saturated the browser pool (2026-08-11 STT-timeout cascade).
    expect(mockFetchHistory).toHaveBeenNthCalledWith(2, 'sid', expect.objectContaining({ tail: 400 }));
    expect((mockFetchHistory.mock.calls[1][1] as { since?: number }).since).toBeUndefined();
  });

  // 2026-12-24: a delta that said so while a place for the fork was kept made this refresh read the whole
  // list again. A page that had read the fork's start in kept such a place for good: a whole read at every
  // turn's end. The longer list goes at the next full answer instead (foldFullPayload).
  it('a fork whose list the server now begins at the fork: a delta is taken as it is, and a full answer replaces the longer kept list', async () => {
    const row = (msgId: string) => ({ role: 'assistant', text: msgId, msgId, timestamp: '' });
    trackSession('sid');
    // Kept from before 2026-12-24: a row the source wrote after the fork, above the fork.
    setHistoryCache('sid', { messages: [row('source-later'), row('f-1')], forkBoundaryIndex: 1, msgCount: 2 });
    mockFetchHistory.mockResolvedValueOnce({ messages: [row('f-2')], delta: true, cursor: 3, total: 2, earlierInSource: true });
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(getHistoryCache('sid')!.messages).toHaveLength(3));
    expect(mockFetchHistory, 'no whole read behind the delta').toHaveBeenCalledTimes(1);
    expect(getHistoryCache('sid')!.earlierInSource).toBe(true);

    // The server answers whole (it could not place the delta): its list is the fork's own rows.
    mockFetchHistory.mockResolvedValueOnce({ messages: [row('f-1'), row('f-2'), row('f-3')], delta: false, cursor: 3, total: 3, earlierInSource: true });
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(getHistoryCache('sid')!.messages.map((m) => m.msgId)).toEqual(['f-1', 'f-2', 'f-3']));
    expect(getHistoryCache('sid')!.forkBoundaryIndex).toBeUndefined();
    expect(getHistoryCache('sid')!.earlierInSource).toBe(true);

    // A delta that says nothing of the fork's start leaves it.
    mockFetchHistory.mockResolvedValueOnce({ messages: [row('f-4')], delta: true, cursor: 4, total: 4 });
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(getHistoryCache('sid')!.messages).toHaveLength(4));
    expect(getHistoryCache('sid')!.earlierInSource).toBe(true);
  });

  // 2026-12-24: a full answer that could not read a fork's sources (their host away) is the fork's own
  // rows alone, and it replaced the kept copy: the next open showed the fork with nothing it inherited.
  // The first rule against that left the copy as it was, so the fork's new turns were in no copy.
  it('a full answer that could not read a fork\'s sources adds the fork\'s new rows to a kept copy that holds what the fork inherited', async () => {
    const row = (msgId: string) => ({ role: 'assistant', text: msgId, msgId, timestamp: '' });
    const ids = (sid = 'sid') => getHistoryCache(sid)!.messages.map((m) => m.msgId);
    const unread = (...rows: string[]) => ({ messages: rows.map(row), delta: false, cursor: rows.length, total: rows.length, initialUserText: '', earlierNotReadable: 'Reconnecting to devbox' });
    /** A turn ends, and the cache asks: again until the ask before it is over. */
    const turnEnds = async (asks: number) => {
      await vi.waitFor(() => {
        fireEvent('session:batch-completed', { sessionId: 'sid' });
        expect(mockFetchHistory).toHaveBeenCalledTimes(asks);
      });
    };
    trackSession('sid');
    setHistoryCache('sid', { messages: [row('p-1'), row('p-2'), row('f-1')], forkBoundaryIndex: 2, msgCount: 3, initialUserText: 'p-1' });
    mockFetchHistory
      // The delta cannot be placed (its cursor disagrees), so the whole list is read again...
      .mockResolvedValueOnce({ messages: [row('f-2')], delta: true, cursor: 9 })
      // ...and that read could not reach the sources: the fork's own rows, one of them new.
      .mockResolvedValueOnce(unread('f-1', 'f-2'));
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    await vi.waitFor(() => expect(ids()).toEqual(['p-1', 'p-2', 'f-1', 'f-2']));
    expect(mockFetchHistory).toHaveBeenCalledTimes(2);
    expect(getHistoryCache('sid')).toMatchObject({ forkBoundaryIndex: 2, msgCount: 4, initialUserText: 'p-1' });

    // Such an answer in place of a delta: its new row joins too, and nothing held goes.
    mockFetchHistory.mockResolvedValueOnce(unread('f-1', 'f-2', 'f-3'));
    await turnEnds(3);
    await vi.waitFor(() => expect(ids()).toEqual(['p-1', 'p-2', 'f-1', 'f-2', 'f-3']));
    expect(getHistoryCache('sid')).toMatchObject({ forkBoundaryIndex: 2, msgCount: 5, initialUserText: 'p-1' });

    // The sources can be read again: the next delta is asked from the cursor kept, and placed.
    mockFetchHistory.mockResolvedValueOnce({ messages: [row('f-4')], delta: true, cursor: 6, total: 6, forkBoundaryIndex: 2 });
    await turnEnds(4);
    expect(mockFetchHistory).toHaveBeenLastCalledWith('sid', expect.objectContaining({ since: 5 }));
    await vi.waitFor(() => expect(ids()).toEqual(['p-1', 'p-2', 'f-1', 'f-2', 'f-3', 'f-4']));
    expect(getHistoryCache('sid')!.forkBoundaryIndex).toBe(2);

    // A copy that holds only the fork's own rows is replaced by such an answer, as by any other.
    setHistoryCache('own', { messages: [row('f-1')], msgCount: 1, initialUserText: '' });
    trackSession('own');
    mockFetchHistory.mockResolvedValueOnce(unread('f-1', 'f-2'));
    fireEvent('session:batch-completed', { sessionId: 'own' });
    await vi.waitFor(() => expect(ids('own')).toEqual(['f-1', 'f-2']));
  });

  // 2026-12-24: for a fork that had not run, such an answer holds no row. It shared none with the kept
  // copy and stood as it was: the copy was emptied, and the next open showed nothing the fork inherited.
  it('such an answer with no row, of a fork that ran no turn, leaves a kept copy what the fork inherited; one a copy cannot place leaves that copy as it is', async () => {
    const row = (msgId: string) => ({ role: 'assistant', text: msgId, msgId, timestamp: '' });
    const ids = (sid: string) => getHistoryCache(sid)!.messages.map((m) => m.msgId);
    const unread = (...rows: string[]) => ({ messages: rows.map(row), delta: false, cursor: rows.length, total: rows.length, initialUserText: '', earlierNotReadable: 'Reconnecting to devbox' });
    /** A turn of `sid` ends, and the cache asks: again until the ask before it is over. */
    const turnEnds = async (sid: string, asks: number) => {
      await vi.waitFor(() => {
        fireEvent('session:batch-completed', { sessionId: sid });
        expect(mockFetchHistory).toHaveBeenCalledTimes(asks);
      });
    };
    trackSession('sid');
    setHistoryCache('sid', { messages: [row('p-1'), row('p-2')], forkBoundaryIndex: 2, msgCount: 2, initialUserText: 'p-1' });
    const first = getHistoryCache('sid');
    mockFetchHistory.mockResolvedValueOnce(unread());
    fireEvent('session:batch-completed', { sessionId: 'sid' });
    // The answer is folded in (the copy is written anew), and nothing it held went.
    await vi.waitFor(() => expect(getHistoryCache('sid')).not.toBe(first));
    expect(ids('sid')).toEqual(['p-1', 'p-2']);
    expect(getHistoryCache('sid')).toMatchObject({ forkBoundaryIndex: 2, msgCount: 2, initialUserText: 'p-1' });

    // Its first turn, the sources still away: the turn joins below what it inherited.
    mockFetchHistory.mockResolvedValueOnce(unread('f-1', 'f-2'));
    await turnEnds('sid', 2);
    await vi.waitFor(() => expect(ids('sid')).toEqual(['p-1', 'p-2', 'f-1', 'f-2']));
    expect(getHistoryCache('sid')).toMatchObject({ forkBoundaryIndex: 2, msgCount: 4, initialUserText: 'p-1' });

    // A copy of a later stretch of the fork alone holds no place where the fork begins. An answer that
    // shares no row with it cannot be placed: a read that failed, and the copy stays as it is.
    trackSession('tail');
    setHistoryCache('tail', { messages: [row('f-8'), row('f-9')], msgCount: 40, baseOffset: 38, initialUserText: 'p-1' });
    mockFetchHistory.mockResolvedValueOnce(unread('f-20'));
    fireEvent('session:batch-completed', { sessionId: 'tail' });
    await vi.waitFor(() => expect(mockFetchHistory).toHaveBeenCalledTimes(3));
    // The next ask starts only once that one is over: it brings nothing new.
    mockFetchHistory.mockResolvedValueOnce({ messages: [], delta: true, cursor: 40, total: 40 });
    await turnEnds('tail', 4);
    expect(mockFetchHistory).toHaveBeenLastCalledWith('tail', expect.objectContaining({ since: 40 }));
    expect(ids('tail')).toEqual(['f-8', 'f-9']);
    expect(getHistoryCache('tail')).toMatchObject({ msgCount: 40, initialUserText: 'p-1' });
  });

  it('ignores untracked sessions', () => {
    fireEvent('session:batch-completed', { sessionId: 'untracked' });
    expect(mockFetchHistory).not.toHaveBeenCalled();
  });

  it('deduplicates concurrent fetches for same session', () => {
    trackSession('sid');
    // Make fetch hang (never resolves)
    mockFetchHistory.mockReturnValue(new Promise(() => {}));

    fireEvent('session:batch-completed', { sessionId: 'sid' });
    fireEvent('session:batch-completed', { sessionId: 'sid' });

    // Only one fetch should be made
    expect(mockFetchHistory).toHaveBeenCalledTimes(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 12: WS Event Handlers — _ws:reconnected
// ═══════════════════════════════════════════════════════════════════════════

describe('WS: _ws:reconnected', () => {
  // The reconnect sweep is debounced 1s (WS flap coalescing — starvation fix
  // 2026-07-15) — fire, then advance past the debounce window.
  const fireReconnectAndSettle = async () => {
    vi.useFakeTimers();
    fireEvent('_ws:reconnected', {});
    await vi.advanceTimersByTimeAsync(1_100);
    vi.useRealTimers();
  };

  it('re-subscribes all tracked sessions via sendRpc', async () => {
    trackSession('sid-a');
    trackSession('sid-b');

    await fireReconnectAndSettle();

    expect(mockSendRpc).toHaveBeenCalledWith('session:stream-subscribe', { sessionId: 'sid-a' });
    expect(mockSendRpc).toHaveBeenCalledWith('session:stream-subscribe', { sessionId: 'sid-b' });
  });

  it('fetches history for all tracked sessions (delta, not full)', async () => {
    trackSession('sid-a');
    trackSession('sid-b');
    setHistoryCache('sid-a', makeHistory(5));

    await fireReconnectAndSettle();

    // Delta fetch: since = cached msgCount (5 for sid-a, 0 for uncached sid-b).
    // Full parallel fetches on reconnect were a measured 40-60s freeze.
    expect(mockFetchHistory).toHaveBeenCalledWith('sid-a', expect.objectContaining({ since: 5 }));
    expect(mockFetchHistory).toHaveBeenCalledWith('sid-b', expect.objectContaining({ since: 0 }));
  });

  it('coalesces rapid reconnect flaps into one sweep', async () => {
    trackSession('sid-a');
    vi.useFakeTimers();
    fireEvent('_ws:reconnected', {});
    await vi.advanceTimersByTimeAsync(500);
    fireEvent('_ws:reconnected', {}); // flap within the window resets the timer
    await vi.advanceTimersByTimeAsync(1_100);
    vi.useRealTimers();

    const subscribeCalls = mockSendRpc.mock.calls.filter(c => c[0] === 'session:stream-subscribe');
    expect(subscribeCalls).toHaveLength(1);
  });

  it('updates stream state from server snapshot', async () => {
    trackSession('sid-a');
    const snapshot = {
      blocks: [{ type: 'text' as const, content: 'recovered text' }],
      isStreaming: true,
    };
    mockSendRpc.mockResolvedValue(snapshot);

    await fireReconnectAndSettle();

    await vi.waitFor(() => {
      const state = getStreamState('sid-a');
      expect(state).toBeDefined();
      expect(state!.blocks[0]).toEqual({ type: 'text', content: 'recovered text' });
      expect(state!.isStreaming).toBe(true);
    });
  });

  it('no-op when no sessions are tracked', async () => {
    await fireReconnectAndSettle();
    expect(mockSendRpc).not.toHaveBeenCalled();
    expect(mockFetchHistory).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 13: Full Streaming Turn — Integration Scenario
// ═══════════════════════════════════════════════════════════════════════════

describe('full streaming turn integration', () => {
  it('text → tool-use → tool-result → text → result → batch-completed', async () => {
    const sid = 'session-full-turn';
    trackSession(sid);
    // Delta proves every streamed block: the text ('Let me read the file.' +
    // 'I found the bug.') and the tool (tu-abc). Evidence-based clear removes them all.
    mockFetchHistory.mockResolvedValue({
      messages: [
        { role: 'assistant', text: 'Let me read the file.', timestamp: '' },
        { role: 'assistant', text: '', timestamp: '', tools: [{ name: 'Read', input: {}, toolUseId: 'tu-abc' }] },
        { role: 'assistant', text: 'I found the bug.', timestamp: '' },
      ],
      delta: true, cursor: 3,
    });

    // Step 1: Text delta
    fireEvent('session:text-delta', { sessionId: sid, delta: 'Let me ' });
    fireEvent('session:text-delta', { sessionId: sid, delta: 'read the file.' });
    let state = getStreamState(sid)!;
    expect(state.isStreaming).toBe(true);
    expect(state.blocks).toHaveLength(1);
    expect(state.blocks[0]).toEqual({ type: 'text', content: 'Let me read the file.' });

    // Step 2: Tool use
    fireEvent('session:tool-use', {
      sessionId: sid, toolName: 'Read', toolUseId: 'tu-abc',
      input: { file_path: '/src/bug.ts' },
    });
    state = getStreamState(sid)!;
    expect(state.blocks).toHaveLength(2);
    expect((state.blocks[1] as any).name).toBe('Read');
    expect((state.blocks[1] as any).status).toBe('calling');

    // Step 3: Tool result
    fireEvent('session:tool-result', { sessionId: sid, toolUseId: 'tu-abc', result: 'const x = 1;' });
    state = getStreamState(sid)!;
    expect((state.blocks[1] as any).status).toBe('done');
    expect((state.blocks[1] as any).result).toBe('const x = 1;');

    // Step 4: More text
    fireEvent('session:text-delta', { sessionId: sid, delta: 'I found the bug.' });
    state = getStreamState(sid)!;
    expect(state.blocks).toHaveLength(3);
    expect(state.blocks[2]).toEqual({ type: 'text', content: 'I found the bug.' });

    // Step 5: Result (streaming done)
    fireEvent('session:result', { sessionId: sid });
    state = getStreamState(sid)!;
    expect(state.isStreaming).toBe(false);
    expect(state.blocks).toHaveLength(3); // blocks preserved until proven by delta

    // Step 6: Batch completed → delta fetch proves all 3 blocks → cleared
    fireEvent('session:batch-completed', { sessionId: sid });
    await vi.waitFor(() => expect(getStreamState(sid)).toBeUndefined());

    // History cache updated with the delta
    const cached = getHistoryCache(sid);
    expect(cached).toBeDefined();
    expect(cached!.msgCount).toBe(3);
  });

  it('multiple turns in sequence (each delta proves its own turn)', async () => {
    const sid = 'session-multi-turn';
    trackSession(sid);
    // Seed a cache so the first delta has a cursor to advance from.
    setHistoryCache(sid, { messages: [], msgCount: 0 });

    let turnCount = 0;
    mockFetchHistory.mockImplementation(() => {
      turnCount++;
      // Each turn's delta is exactly one assistant message proving that turn's block.
      return Promise.resolve({
        messages: [{ role: 'assistant', text: `turn ${turnCount}`, timestamp: '' }],
        delta: true, cursor: turnCount,
      });
    });

    // Turn 1
    fireEvent('session:text-delta', { sessionId: sid, delta: 'turn 1' });
    fireEvent('session:result', { sessionId: sid });
    fireEvent('session:batch-completed', { sessionId: sid });

    await vi.waitFor(() => {
      expect(getHistoryCache(sid)?.msgCount).toBe(1);
      expect(getStreamState(sid)).toBeUndefined(); // turn 1 block proven+cleared
    });

    // Turn 2 — fresh stream state
    fireEvent('session:text-delta', { sessionId: sid, delta: 'turn 2' });
    expect(getStreamState(sid)!.blocks[0]).toEqual({ type: 'text', content: 'turn 2' });

    fireEvent('session:result', { sessionId: sid });
    fireEvent('session:batch-completed', { sessionId: sid });

    await vi.waitFor(() => {
      expect(getHistoryCache(sid)?.msgCount).toBe(2); // cursor advanced by the 2nd delta
      expect(getHistoryCache(sid)?.messages).toHaveLength(2); // appended
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 14: Multiple Sessions — Isolation
// ═══════════════════════════════════════════════════════════════════════════

describe('multiple session isolation', () => {
  it('events for different sessions accumulate independently', () => {
    trackSession('sid-a');
    trackSession('sid-b');

    fireEvent('session:text-delta', { sessionId: 'sid-a', delta: 'hello from A' });
    fireEvent('session:text-delta', { sessionId: 'sid-b', delta: 'hello from B' });
    fireEvent('session:tool-use', { sessionId: 'sid-a', toolName: 'Read', toolUseId: 'a-tu' });

    const stateA = getStreamState('sid-a')!;
    const stateB = getStreamState('sid-b')!;

    expect(stateA.blocks).toHaveLength(2); // text + tool
    expect(stateB.blocks).toHaveLength(1); // text only
    expect(stateA.blocks[0]).toEqual({ type: 'text', content: 'hello from A' });
    expect(stateB.blocks[0]).toEqual({ type: 'text', content: 'hello from B' });
  });

  it('batch-completed for one session does not affect another', async () => {
    trackSession('sid-a');
    trackSession('sid-b');

    fireEvent('session:text-delta', { sessionId: 'sid-a', delta: 'A streaming' });
    fireEvent('session:text-delta', { sessionId: 'sid-b', delta: 'B streaming' });

    // Delta proves A's block only.
    mockFetchHistory.mockResolvedValue({
      messages: [{ role: 'assistant', text: 'A streaming', timestamp: '' }], delta: true, cursor: 1,
    });

    // Only A completes (result marks the turn boundary, then batch-completed)
    fireEvent('session:result', { sessionId: 'sid-a' });
    fireEvent('session:batch-completed', { sessionId: 'sid-a' });

    await vi.waitFor(() => expect(getStreamState('sid-a')).toBeUndefined()); // cleared
    expect(getStreamState('sid-b')).toBeDefined();    // untouched
    expect(getStreamState('sid-b')!.blocks[0]).toEqual({ type: 'text', content: 'B streaming' });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// SECTION 15: Edge Cases
// ═══════════════════════════════════════════════════════════════════════════

describe('edge cases', () => {
  it('text-delta after tool-use starts new text block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'before' });
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Bash', toolUseId: 'tu' });
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'after' });

    const blocks = getStreamState('sid')!.blocks;
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({ type: 'text', content: 'before' });
    expect((blocks[1] as any).type).toBe('tool_call');
    expect(blocks[2]).toEqual({ type: 'text', content: 'after' });
  });

  it('text-delta after system-event starts new text block', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'before' });
    fireEvent('session:system-event', { sessionId: 'sid', variant: 'info', message: 'note' });
    fireEvent('session:text-delta', { sessionId: 'sid', delta: 'after' });

    const blocks = getStreamState('sid')!.blocks;
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toEqual({ type: 'text', content: 'before' });
    expect((blocks[1] as any).type).toBe('system');
    expect(blocks[2]).toEqual({ type: 'text', content: 'after' });
  });

  it('empty delta string is handled', () => {
    trackSession('sid');
    fireEvent('session:text-delta', { sessionId: 'sid', delta: '' });
    // Empty delta — should create state but textBuffer is empty
    const state = getStreamState('sid')!;
    expect(state.textBuffer).toBe('');
  });

  it('result without any prior events is handled', () => {
    trackSession('sid');
    fireEvent('session:result', { sessionId: 'sid' });
    const state = getStreamState('sid')!;
    expect(state.isStreaming).toBe(false);
    expect(state.blocks).toHaveLength(0);
  });

  it('batch-completed without prior streaming is handled', async () => {
    trackSession('sid');
    mockFetchHistory.mockResolvedValue({ messages: [], forkBoundaryIndex: undefined, delta: false, cursor: 0 });

    fireEvent('session:batch-completed', { sessionId: 'sid' });
    // No stream state to clear — just fires the delta fetch (since=0, no cache).
    expect(mockFetchHistory).toHaveBeenCalledWith('sid', expect.objectContaining({ since: 0 }));
  });

  it('rapid tool-use back-to-back (concurrent tools)', () => {
    trackSession('sid');
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Read', toolUseId: 'tu-1' });
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Grep', toolUseId: 'tu-2' });
    fireEvent('session:tool-use', { sessionId: 'sid', toolName: 'Glob', toolUseId: 'tu-3' });

    let state = getStreamState('sid')!;
    expect(state.blocks).toHaveLength(3);
    expect(state.blocks.map((b: any) => b.name)).toEqual(['Read', 'Grep', 'Glob']);
    expect(state.blocks.every((b: any) => b.status === 'calling')).toBe(true);

    // Complete out of order
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-3', result: 'ok' });
    fireEvent('session:tool-result', { sessionId: 'sid', toolUseId: 'tu-1', result: 'ok' });

    // tool-result creates new block objects via spread, so re-read from cache
    state = getStreamState('sid')!;
    expect((state.blocks[0] as any).status).toBe('done');   // tu-1 completed
    expect((state.blocks[1] as any).status).toBe('calling'); // tu-2 still pending
    expect((state.blocks[2] as any).status).toBe('done');   // tu-3 completed
  });
});
