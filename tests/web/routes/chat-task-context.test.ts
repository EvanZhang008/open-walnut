/**
 * Tests for task context injection into chat messages.
 *
 * Verifies that when the frontend sends a chat message with a taskContext object,
 * the server prepends a [Task Context] prefix to the user message before the turn
 * runs, and that the prefixed message is persisted in the API history.
 *
 * Without the prefix in both the message and the API history, the agent cannot
 * tell which task is open in the UI.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { buildTaskContextPrefix, enrichTaskContext } from '../../../src/web/routes/chat.js';
import * as taskManager from '../../../src/core/task-manager.js';
import * as projectMemory from '../../../src/core/project-memory.js';

// ═══════════════════════════════════════════════════════════════════
//  Unit tests: buildTaskContextPrefix
// ═══════════════════════════════════════════════════════════════════

describe('buildTaskContextPrefix', () => {
  it('returns non-empty prefix for valid task context', () => {
    const prefix = buildTaskContextPrefix({
      id: 'abc-123',
      title: 'Label Shelves',
      project: 'Village Library',
      status: 'todo',
    });

    expect(prefix).toContain('[Task Context');
    expect(prefix).toContain('ID: abc-123');
    expect(prefix).toContain('Title: Label Shelves');
    expect(prefix).toContain('Status: todo');
    expect(prefix).toContain('Project: Village Library');
    expect(prefix).not.toContain('Category:');
    expect(prefix).toContain('[/Task Context]');
    expect(prefix).toMatch(/\n\n$/); // ends with double newline
  });

  it('returns empty string when ctx is null/undefined', () => {
    expect(buildTaskContextPrefix(null as never)).toBe('');
    expect(buildTaskContextPrefix(undefined as never)).toBe('');
  });

  it('returns empty string when ctx.id is not a string', () => {
    expect(buildTaskContextPrefix({ id: 123 as unknown as string, title: 'test' })).toBe('');
    expect(buildTaskContextPrefix({ id: undefined as unknown as string, title: 'test' })).toBe('');
  });

  it('renders Inbox for a projectless task (the line is always present)', () => {
    // Project is the ONLY grouping line, so it is always rendered — an empty
    // project reads as "Inbox" rather than vanishing.
    const prefix = buildTaskContextPrefix({ id: 'x', title: 'test', project: '' });
    expect(prefix).toContain('Project: Inbox');

    const noField = buildTaskContextPrefix({ id: 'x', title: 'test' });
    expect(noField).toContain('Project: Inbox');
  });

  it('includes note content (short notes rendered in full)', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      note: 'some note content',
    });

    expect(prefix).toContain('ID: x');
    expect(prefix).toContain('Title: test');
    expect(prefix).toContain('Note: some note content');
  });

  it('truncates long notes at 500 chars with [truncated] suffix', () => {
    const longNote = 'A'.repeat(600);
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      note: longNote,
    });

    expect(prefix).toContain('Note: ' + 'A'.repeat(500) + ' [truncated]');
    expect(prefix).not.toContain('A'.repeat(501));
  });

  it('includes phase, priority, source, due_date, created_at', () => {
    const prefix = buildTaskContextPrefix({
      id: 'abc-123',
      title: 'Big Feature',
      phase: 'IN_PROGRESS',
      status: 'in_progress',
      priority: 'immediate',
      source: 'plugin-a',
      due_date: '2026-03-01',
      created_at: '2026-01-15T08:00:00Z',
      project: 'MyProject',
    });

    expect(prefix).toContain('Phase: IN_PROGRESS');
    expect(prefix).toContain('Priority: immediate');
    expect(prefix).toContain('Source: plugin-a');
    expect(prefix).toContain('Due: 2026-03-01');
    expect(prefix).toContain('Created: 2026-01-15T08:00:00Z');
  });

  it('omits priority when "none"', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      priority: 'none',
    });
    expect(prefix).not.toContain('Priority:');
  });

  it('truncates long descriptions at 300 chars with [truncated] suffix', () => {
    const longDesc = 'D'.repeat(400);
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      description: longDesc,
    });

    expect(prefix).toContain('Description: ' + 'D'.repeat(300) + ' [truncated]');
    expect(prefix).not.toContain('D'.repeat(301));
  });

  it('truncates long summaries at 200 chars with [truncated] suffix', () => {
    const longSummary = 'S'.repeat(300);
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      summary: longSummary,
    });

    expect(prefix).toContain('Summary: ' + 'S'.repeat(200) + ' [truncated]');
    expect(prefix).not.toContain('S'.repeat(201));
  });

  it('includes session slot IDs with status and activity', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      plan_session_id: 'plan-abc',
      plan_session_status: { process_status: 'stopped' },
      exec_session_id: 'exec-def',
      exec_session_status: { process_status: 'running', activity: 'Implementing auth' },
    });

    expect(prefix).toContain('Plan session: plan-abc (stopped)');
    expect(prefix).toContain('Exec session: exec-def (running, Implementing auth)');
  });

  it('includes session IDs without status when status is absent', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      exec_session_id: 'exec-only',
    });

    expect(prefix).toContain('Exec session: exec-only');
    expect(prefix).not.toContain('Plan session:');
  });

  it('renders plan-only session (no exec session)', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      plan_session_id: 'plan-only',
      plan_session_status: { process_status: 'stopped' },
    });

    expect(prefix).toContain('Plan session: plan-only (stopped)');
    expect(prefix).not.toContain('Exec session:');
  });

  it('does not truncate text fields at exact boundary length', () => {
    const note500 = 'N'.repeat(500);
    const desc300 = 'D'.repeat(300);
    const summ200 = 'S'.repeat(200);
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      note: note500,
      description: desc300,
      summary: summ200,
    });

    // Exactly at limit — should NOT have [truncated]
    expect(prefix).toContain('Note: ' + note500);
    expect(prefix).not.toContain('[truncated]');
    expect(prefix).toContain('Description: ' + desc300);
    expect(prefix).toContain('Summary: ' + summ200);
  });

  it('omits empty string fields (description, summary, note)', () => {
    const prefix = buildTaskContextPrefix({
      id: 'x',
      title: 'test',
      description: '',
      summary: '',
      note: '',
    });

    expect(prefix).not.toContain('Description:');
    expect(prefix).not.toContain('Summary:');
    expect(prefix).not.toContain('Note:');
  });

  // Subtask test removed — embedded subtasks were removed from buildTaskContextPrefix.
  // Child tasks are the canonical subtask model (full Task objects with parent_task_id).

  it('handles minimal context (just id and title)', () => {
    const prefix = buildTaskContextPrefix({ id: 'min', title: 'Minimal' });

    expect(prefix).toContain('[Task Context');
    expect(prefix).toContain('ID: min');
    expect(prefix).toContain('Title: Minimal');
    expect(prefix).toContain('[/Task Context]');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Unit tests: enrichTaskContext
// ═══════════════════════════════════════════════════════════════════

describe('enrichTaskContext', () => {
  const makeTestTask = (overrides = {}) => ({
    id: 'task-001',
    title: 'Repaint Garden Shed',
    project: 'Garden',
    status: 'todo' as const,
    phase: 'IN_PROGRESS' as const,
    priority: 'medium' as const,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    note: '## Goal\nRepaint the garden shed',
    description: 'A detailed description of the shed repainting steps',
    summary: 'Garden shed needs repainting',
    conversation_log: '',
    source: 'local',
    tags: [],
    depends_on: [],
    ...overrides,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads full task content (not truncated)', async () => {
    const longNote = 'Important note content. '.repeat(100); // ~2400 chars
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({ note: longNote }) as any);
    vi.spyOn(projectMemory, 'getProjectMemory').mockReturnValue(null as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});

    const result = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    expect(result.prefix).toContain('[Task Context');
    expect(result.prefix).toContain('ID: task-001');
    expect(result.prefix).toContain('Title: Repaint Garden Shed');
    // Note should be much longer than the old 500-char limit
    expect(result.prefix).toContain('Important note content');
    expect(result.prefix).toContain('[/Task Context]');
  });

  it('includes project memory when available (ONE tier — no parent injection)', async () => {
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask() as any);
    vi.spyOn(projectMemory, 'getProjectMemory').mockImplementation((path: string) => {
      if (path === 'garden') return { content: '---\nname: Garden Project\n---\n## Memory entry\nGarden-specific memory content', contentHash: 'hash_gdn_001' };
      return null;
    });
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});

    const result = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    expect(result.prefix).toContain('[Project Memory: Garden]');
    expect(result.prefix).toContain('Garden-specific memory content');
    // The old parent (category) memory tier is gone entirely.
    expect(result.prefix).not.toContain('[Category Memory');
  });

  it('returns hashes keyed by content source path', async () => {
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask() as any);
    vi.spyOn(projectMemory, 'getProjectMemory').mockImplementation((path: string) => {
      if (path === 'garden') return { content: 'project memory content', contentHash: 'hash_pm_gdn' };
      return null;
    });
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});

    const result = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    // Should have hash keys for task-specific and path-based content
    expect(result.hashes).toHaveProperty('note:task-001');
    expect(result.hashes).toHaveProperty('desc:task-001');
    expect(result.hashes).toHaveProperty('summary:task-001');
    // Memory key is the lowercased PROJECT name — a single flat segment.
    expect(result.hashes).toHaveProperty('pm:garden');
    expect(Object.keys(result.hashes).filter((k) => k.startsWith('pm:'))).toEqual(['pm:garden']);
    // Hashes should be SHA256 hex strings (64 chars)
    expect(result.hashes['note:task-001']).toMatch(/^[a-f0-9]{64}$/);
  });

  it('marks unchanged fields when hashes match', async () => {
    const task = makeTestTask();
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(task as any);
    vi.spyOn(projectMemory, 'getProjectMemory').mockReturnValue(null as any);

    // First call — get the hashes
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});
    const first = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    // Second call — same hashes already injected
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue(first.hashes);
    const second = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    expect(second.prefix).toContain('Note: [unchanged since last injection]');
    expect(second.prefix).toContain('Description: [unchanged since last injection]');
    expect(second.prefix).toContain('Summary: [unchanged since last injection]');
  });

  it('injects changed fields when hash differs', async () => {
    vi.spyOn(projectMemory, 'getProjectMemory').mockReturnValue(null as any);

    // First call
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({ note: 'old note' }) as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});
    const first = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    // Second call — note changed
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({ note: 'new note content' }) as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue(first.hashes);
    const second = await enrichTaskContext({ id: 'task-001', title: 'Repaint Garden Shed' });

    // Note changed → full injection
    expect(second.prefix).toContain('new note content');
    expect(second.prefix).not.toContain('Note: [unchanged since last injection]');
    // Description unchanged → marked
    expect(second.prefix).toContain('Description: [unchanged since last injection]');
  });

  it('does not share memory across projects (each project is its own key)', async () => {
    vi.spyOn(projectMemory, 'getProjectMemory').mockImplementation((path: string) => {
      if (path === 'garden') return { content: 'garden memory', contentHash: 'hash_gdn_mem' };
      if (path === 'sport') return { content: 'sport memory', contentHash: 'hash_sport_m' };
      return null;
    });

    // Task 1: project Garden
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({
      id: 'task-garden', project: 'Garden',
    }) as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});
    const first = await enrichTaskContext({ id: 'task-garden', title: 'Garden Task' });
    expect(first.prefix).toContain('[Project Memory: Garden]');

    // Task 2: project Sport — a different key, so it is injected in full even
    // though Garden's hash is already in history (there is no shared parent tier).
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({
      id: 'task-sport', project: 'Sport',
      note: 'different note', description: 'different desc', summary: 'different summary',
    }) as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue(first.hashes);
    const second = await enrichTaskContext({ id: 'task-sport', title: 'Sport Task' });

    expect(second.prefix).toContain('[Project Memory: Sport]');
    expect(second.prefix).toContain('sport memory');
    expect(second.prefix).not.toContain('unchanged since last injection]\n');
  });

  it('re-marks the SAME project memory as unchanged on the second injection', async () => {
    vi.spyOn(projectMemory, 'getProjectMemory').mockImplementation((path: string) => (
      path === 'garden' ? { content: 'garden memory', contentHash: 'hash_gdn_mem' } : null
    ));
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({ project: 'Garden' }) as any);

    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});
    const first = await enrichTaskContext({ id: 'task-001', title: 'Garden Task' });

    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue(first.hashes);
    const second = await enrichTaskContext({ id: 'task-001', title: 'Garden Task' });

    expect(second.prefix).toContain('[Project Memory: Garden] [unchanged since last injection]');
  });

  it('renders Inbox for a projectless task', async () => {
    vi.spyOn(taskManager, 'getTask').mockResolvedValue(makeTestTask({ project: '' }) as any);
    vi.spyOn(projectMemory, 'getProjectMemory').mockReturnValue(null as any);
    vi.spyOn(chatHistory, 'getLastContextHashes').mockResolvedValue({});

    const result = await enrichTaskContext({ id: 'task-001', title: 'Test' });

    expect(result.prefix).toContain('Project: Inbox');
    expect(result.prefix).not.toContain('Category:');
    // No project → no memory tier to load at all.
    expect(result.prefix).not.toContain('[Project Memory');
  });
});

// ═══════════════════════════════════════════════════════════════════
//  Integration: chat RPC with taskContext → prefix in API messages
// ═══════════════════════════════════════════════════════════════════

import type { Server as HttpServer } from 'node:http';
import { WebSocket } from 'ws';
import { WALNUT_HOME } from '../../../src/constants.js';
import { startServer, stopServer } from '../../../src/web/server.js';
import * as chatHistory from '../../../src/core/chat-history.js';
import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js';
import type { SessionStartEvent } from '../../../src/core/event-types.js';
import { markProcessing, removeProcessed } from '../../../src/core/session-message-queue.js';

let server: HttpServer;
let port: number;

/**
 * Consume a session's queued messages the way a real delivery would. Tracked so
 * teardown can await it: a message left 'pending' when the server goes down is
 * what the local daemon's reconnect redelivery would cold-`--resume` into a REAL
 * `claude` spawn.
 */
const inFlightDrains = new Set<Promise<void>>();

function drainQueue(sessionId: string): void {
  const p = (async () => {
    try {
      const batch = await markProcessing(sessionId);
      if (batch.length > 0) await removeProcessed(sessionId, batch.map((m) => m.id));
    } catch { /* the store may be torn down between tests */ }
  })();
  inFlightDrains.add(p);
  void p.finally(() => inFlightDrains.delete(p));
}

/**
 * Fake session-runner standing in for the `claude` CLI: the chat RPC AWAITS the
 * lane turn, so a runner that never answers hangs the RPC to its timeout.
 * Replacing the subscriber by NAME displaces the real runner startServer added,
 * so nothing here can reach a real spawn.
 */
function installFakeRunner(): void {
  bus.subscribe('session-runner', (event: BusEvent) => {
    let sid: string | undefined;
    if (event.name === EventNames.SESSION_START) {
      sid = (event.data as SessionStartEvent).preassignedSessionId;
    } else if (event.name === EventNames.SESSION_SEND) {
      sid = (event.data as { sessionId: string }).sessionId;
    }
    if (!sid) return;
    drainQueue(sid);
    const sessionId = sid;
    setTimeout(() => {
      bus.emit(EventNames.SESSION_RESULT, { sessionId, result: 'lane answer', isError: false },
        ['main-ai', 'session-runner'], { source: 'session-runner' });
    }, 5);
  });
}

function connectWs(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws`);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

/**
 * Send a WS RPC and wait for all events to settle.
 * Collects all WS messages; resolves when the 'res' frame arrives.
 */
function sendChatRpc(
  ws: WebSocket,
  payload: { message: string; taskContext?: Record<string, unknown> },
): Promise<{ resFrame: Record<string, unknown>; events: Record<string, unknown>[] }> {
  return new Promise((resolve, reject) => {
    const id = `rpc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const events: Record<string, unknown>[] = [];
    const timer = setTimeout(() => reject(new Error('chat RPC timed out')), 15000);

    const handler = (raw: WebSocket.RawData) => {
      const frame = JSON.parse(raw.toString()) as Record<string, unknown>;
      events.push(frame);

      if (frame.type === 'res' && frame.id === id) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve({ resFrame: frame, events });
      }
    };

    ws.on('message', handler);
    ws.send(JSON.stringify({ type: 'req', id, method: 'chat', payload }));
  });
}

describe('Chat RPC task context integration', () => {
  // Chat (WS RPC) writes to the General agent's active conversation; read back there.
  let convId: string;

  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true });
    await fs.mkdir(WALNUT_HOME, { recursive: true });
    server = await startServer({ port: 0, dev: true });
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    installFakeRunner();
    const { getActiveConversationId } = await import('../../../src/core/conversations.js');
    convId = await getActiveConversationId('general');
  });

  afterEach(async () => {
    // Let every fake delivery finish draining BEFORE the server goes down.
    await Promise.allSettled([...inFlightDrains]);
    await stopServer();
    // Yield one IO turn instead of sleeping 100ms x 27 tests (2.7s of a 3.6s file).
    // stopServer() already awaits its own shutdown; the retrying rm below is what
    // actually tolerates a WAL checkpoint still finishing.
    await new Promise((r) => setImmediate(r));
    bus.clear();
    await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
  });

  it('prepends [Task Context] prefix to API message when taskContext is provided', async () => {
    const ws = await connectWs();

    try {
      await sendChatRpc(ws, {
        message: 'what is this task?',
        taskContext: {
          id: 'test-task-001',
          title: 'Label Shelves',
          project: 'Village Library',
          status: 'todo',
          note: '',
        },
      });

      // Read persisted API messages
      const apiMsgs = await chatHistory.getApiMessages('general', convId);
      expect(apiMsgs.length).toBeGreaterThanOrEqual(2); // user + assistant

      // The first message should be the user message with prefix
      const userMsg = apiMsgs[0];
      expect(userMsg.role).toBe('user');
      const content = userMsg.content as string;

      // Must contain the task context prefix
      expect(content).toContain('[Task Context');
      expect(content).toContain('ID: test-task-001');
      expect(content).toContain('Title: Label Shelves');
      expect(content).toContain('Project: Village Library');
      expect(content).not.toContain('Category:');
      expect(content).toContain('Status: todo');
      expect(content).toContain('[/Task Context]');

      // Must also contain the original message AFTER the prefix
      expect(content).toContain('what is this task?');
      expect(content.indexOf('[/Task Context]')).toBeLessThan(content.indexOf('what is this task?'));
    } finally {
      ws.close();
    }
  });

  it('does NOT include prefix when no taskContext is sent', async () => {
    const ws = await connectWs();

    try {
      await sendChatRpc(ws, { message: 'hello' });

      const apiMsgs = await chatHistory.getApiMessages('general', convId);
      const userMsg = apiMsgs[0];
      expect(userMsg.role).toBe('user');
      expect(userMsg.content).toBe('hello');
      expect((userMsg.content as string)).not.toContain('[Task Context');
    } finally {
      ws.close();
    }
  });

  it('display message does NOT contain the prefix (clean user text only)', async () => {
    const ws = await connectWs();

    try {
      await sendChatRpc(ws, {
        message: 'tell me about this',
        taskContext: { id: 'x', title: 'My Task', status: 'todo' },
      });

      // Fetch chat entries via HTTP (v2: unified ChatEntry[])
      const res = await fetch(`http://localhost:${port}/api/chat/history`);
      const body = await res.json() as { messages: Array<{ role: string; content: unknown; tag: string; displayText?: string }> };
      const userEntry = body.messages.find((m) => m.role === 'user' && m.tag === 'ai');

      expect(userEntry).toBeDefined();
      // The displayText field stores the clean user text (without context prefix)
      expect(userEntry!.displayText).toBe('tell me about this');
      // The raw content (sent to model) includes the prefix
      const rawContent = typeof userEntry!.content === 'string' ? userEntry!.content : '';
      expect(rawContent).toContain('[Task Context');
    } finally {
      ws.close();
    }
  });
});
