/**
 * Right after a compaction a session is told which Walnut MCP tools to load again, in one call
 * (src/core/sessions/loaded-tools.ts).
 *
 * 2026-12-02: 248 calls in three days of one host's transcripts were refused by Claude Code because
 * the tool's schema was not loaded; 232 came after a compaction, which drops every loaded schema.
 * The class this guards: a Walnut MCP tool a session used before a compaction. It fails when the
 * op executor stops marking a session's MCP calls or the server stops noting the mark, when the readback stops carrying the line, or when the
 * line could be cut off the hook's text.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-loaded-tools-readback'));
import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js';
import { changeNodeMemory } from '../../../src/core/artifacts/node-memory.js';
import { createSessionRecord, updateSessionRecord, getSessionByClaudeId } from '../../../src/core/session-tracker.js';
import { buildSessionContext } from '../../../src/core/sessions/session-context.js';
import { HOOK_CONTEXT_MAX, collectOpenItems } from '../../../src/core/sessions/open-items.js';
import { MCP_TOOL_HEADER, RELOAD_LATER_MAX, RELOAD_TOOLS_MAX, _resetLoadedToolsForTesting, mcpToolsCalledBy, noteMcpToolCall, noteMcpToolRequest, reloadToolsLine, startLoadedToolsStore, stopLoadedToolsStore, _rowWriteSettledForTesting, setRowWriter } from '../../../src/core/sessions/loaded-tools.js';
import { executeOp } from '../../../src/ops/index.js';
import { LOCAL_ORIGIN } from '../../../src/lib/caller-origin.js';
import { writeToolsOnRecord } from '../../../src/core/sessions/loaded-tools-record.js';
import { SESSION_FIELD_OWNER, mergeLeaderCopy } from '../../../src/core/sessions/session-row-owner.js';
import { resetCache } from '../../../src/core/session-message-queue.js';

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _resetLoadedToolsForTesting();
});

async function session(role?: 'lead') {
  const { task } = await addTask({ title: role ? 'Lead' : 'Worker', project: 'marina', ...(role ? { org_role: role } : {}) });
  const sid = randomUUID();
  await createSessionRecord(sid, task.id, task.project, WALNUT_HOME);
  await updateSessionRecord(sid, { appliedAppendSystemPrompt: (await buildSessionContext(task.id)).systemPrompt });
  return { sid, task };
}

describe('the tools a session called, read back after a compaction', () => {
  it('names the tools last called, the newest first, as one ToolSearch query', () => {
    noteMcpToolCall('s1', 'task_get', 1);
    noteMcpToolCall('s1', 'host_exec', 2);
    noteMcpToolCall('s1', 'task_get', 3);
    expect(mcpToolsCalledBy('s1')).toEqual(['task_get', 'host_exec']);
    expect(reloadToolsLine('s1')).toContain('ToolSearch "select:mcp__walnut__task_get,mcp__walnut__host_exec"');
    // A session the server noted no call of still reads that the schemas are gone, with the way to load one.
    expect(reloadToolsLine('another')).toContain('ToolSearch "select:mcp__walnut__<tool>"');
    expect(reloadToolsLine('s1')).toContain('any other one the same way');
  });

  it('loads the last RELOAD_TOOLS_MAX in one query and only names the older ones, within a small line', () => {
    for (let i = 0; i < 80; i++) noteMcpToolCall('s1', `a_rather_long_op_name_${i}`, i);
    expect(mcpToolsCalledBy('s1')).toHaveLength(RELOAD_TOOLS_MAX + RELOAD_LATER_MAX);
    expect(mcpToolsCalledBy('s1')[0]).toBe('a_rather_long_op_name_79');
    const line = reloadToolsLine('s1');
    const query = /ToolSearch "select:([^"]*)"/.exec(line)![1]!.split(',');
    expect(query).toHaveLength(RELOAD_TOOLS_MAX);
    // The cost, bounded: 60 names of 24 characters here. Measured 2026-12-08 on a real session's 60 tool
    // names: 579 characters before, 1,294 after (the hook's text has HOOK_CONTEXT_MAX, 9,500).
    expect(line.length).toBeLessThan(2_200);
  });

  // 2026-12-08, a lead's session after a compaction: 7 refused calls, 3 on tools it had used but that
  // ranked 17th, 30th and 45th by recency, beyond a 12-name line. The class: any tool the session
  // called must be named by the line, whatever its rank.
  it('names every tool a session called, down to the oldest the store keeps', () => {
    const used = Array.from({ length: RELOAD_TOOLS_MAX + RELOAD_LATER_MAX }, (_, i) => `tool_${i}`);
    used.forEach((op, i) => noteMcpToolCall('s1', op, i));
    const line = reloadToolsLine('s1');
    for (const op of used) expect(line).toMatch(new RegExp(`(:|,|\\s|mcp__walnut__)${op}[,."]`));
    // The older ones are named bare, never in the one query, so the post-compaction context stays small.
    const [, later] = line.split('Used earlier');
    expect(later).toContain('tool_0.');
    expect(later).not.toContain('mcp__walnut__tool_0');
    expect(line).toContain('ToolSearch "select:mcp__walnut__tool_59,');
  });

  it('a session that called few tools has no earlier list', () => {
    noteMcpToolCall('s1', 'task_get');
    expect(reloadToolsLine('s1')).not.toContain('Used earlier');
  });

  it('the compaction readback carries the line, named or not; a read outside a compaction does not', async () => {
    const { sid } = await session();
    // 2026-12-05: 9 refused calls followed a readback with no line at all.
    expect((await collectOpenItems(sid, Date.now(), { afterCompaction: true })).text).toContain('ToolSearch "select:mcp__walnut__<tool>"');
    noteMcpToolCall(sid, 'task_send');
    noteMcpToolCall(sid, 'thread_update');
    const hook = await collectOpenItems(sid, Date.now(), { afterCompaction: true });
    expect(hook.text).toContain('ToolSearch "select:mcp__walnut__thread_update,mcp__walnut__task_send"');
    expect((await collectOpenItems(sid, Date.now())).text).not.toContain('ToolSearch');
  });

  it('a lead whose restatement is cut still reads the line, right before its core instructions', async () => {
    const { sid, task } = await session('lead');
    await changeNodeMemory(task.id, () => ({ text: Array.from({ length: 300 }, (_, i) => `- line ${i}: a tracking note about one of the teams, long enough to matter.`).join('\n'), at: new Date().toISOString() }));
    noteMcpToolCall(sid, 'task_send');
    const hook = await collectOpenItems(sid, Date.now(), { afterCompaction: true });
    expect(hook.text.length).toBeLessThanOrEqual(HOOK_CONTEXT_MAX);
    // The line first (it is short), then the role's rules: a cut takes the end, never either.
    expect(hook.text.startsWith('Tools:')).toBe(true);
    expect(hook.text.indexOf('Restated after the compaction')).toBeGreaterThan(hook.text.indexOf('select:mcp__walnut__task_send'));
  });

  it('the line comes ahead of the goal\'s text and the role\'s rules, near the top of the hook', async () => {
    const { sid, task } = await session();
    await updateTaskRaw(task.id, { description: `Ship the marina report. ${'It has many parts. '.repeat(40)}` });
    noteMcpToolCall(sid, 'task_send');
    const text = (await collectOpenItems(sid, Date.now(), { afterCompaction: true })).text;
    // 2026-12-08: it stood 2.3 KB into the hook, behind the goal's text.
    const goal = text.indexOf('What this task was set to do');
    expect(goal).toBeGreaterThan(0);
    expect(text.indexOf('Tools:')).toBeGreaterThanOrEqual(0);
    expect(text.indexOf('Tools:')).toBeLessThan(goal);
  });

  it('a `full` read gets no line (an engine with no ToolSearch reads `full` too); a completed task\'s session, which may go on, gets it', async () => {
    const { sid, task } = await session();
    noteMcpToolCall(sid, 'task_send');
    expect((await collectOpenItems(sid, Date.now(), { afterCompaction: true, full: true })).text).not.toContain('ToolSearch');
    await updateTaskRaw(task.id, { phase: 'COMPLETE' });
    expect((await collectOpenItems(sid, Date.now(), { afterCompaction: true })).text).toContain('select:mcp__walnut__task_send');
  });

  it('the session prompt says a tool listed by name only is loaded before its first call', async () => {
    const { task } = await session();
    expect((await buildSessionContext(task.id)).systemPrompt).toContain('one listed by name only is loaded before its first call: ToolSearch "select:mcp__walnut__<op>"');
  });

  it('a request marked as a session\'s MCP tool call is noted; one with no session or no tool name is not', () => {
    noteMcpToolRequest({ [MCP_TOOL_HEADER]: 'task_get', 'x-walnut-caller-sid': 's1' });
    noteMcpToolRequest({ [MCP_TOOL_HEADER]: 'task_get' });
    noteMcpToolRequest({ 'x-walnut-caller-sid': 's2' });
    noteMcpToolRequest({ [MCP_TOOL_HEADER]: 'not a tool", then more', 'x-walnut-caller-sid': 's3' });
    expect(mcpToolsCalledBy('s1')).toEqual(['task_get']);
    expect(mcpToolsCalledBy('s2')).toEqual([]);
    expect(mcpToolsCalledBy('s3')).toEqual([]);
  });

  it('an MCP tool call through the op executor marks its request and is noted, whichever mount made it; a CLI call is not', async () => {
    const seen: Array<string | null> = [];
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      seen.push(new Headers(init?.headers).get(MCP_TOOL_HEADER));
      return new Response(JSON.stringify({ task: { id: 'x' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      await executeOp('task_get', { id: 'x' }, { apiBase: 'http://127.0.0.1:9', origin: LOCAL_ORIGIN, callerSid: 'mount-sid', forAgent: 'mcp' });
      await executeOp('task_get', { id: 'x' }, { apiBase: 'http://127.0.0.1:9', origin: LOCAL_ORIGIN, callerSid: 'cli-sid', forAgent: 'cli' });
    } finally { fetchMock.mockRestore(); }
    expect(seen.filter(Boolean)).toEqual(['task_get']);
    expect(mcpToolsCalledBy('mount-sid')).toEqual(['task_get']);
    expect(mcpToolsCalledBy('cli-sid')).toEqual([]);
  });

  it('a restart keeps what was noted: the next server reads the file the last one wrote', async () => {
    const file = `${WALNUT_HOME}/cache/loaded-tools.json`;
    await startLoadedToolsStore(file);
    noteMcpToolCall('s1', 'task_get', 1);
    noteMcpToolCall('s1', 'host_exec', 2);
    await stopLoadedToolsStore();
    _resetLoadedToolsForTesting();
    expect(mcpToolsCalledBy('s1')).toEqual([]);
    // A call noted before the file is read stays the newest.
    noteMcpToolCall('s1', 'task_send', 3);
    await startLoadedToolsStore(file);
    expect(mcpToolsCalledBy('s1')).toEqual(['task_send', 'host_exec', 'task_get']);
    await fs.writeFile(file, 'not json');
    _resetLoadedToolsForTesting();
    await startLoadedToolsStore(file);
    expect(mcpToolsCalledBy('s1')).toEqual([]);
  });

  // 2026-12-02 and 12-04: the leader was away for minutes, the host's own service answered the hook from
  // its copy, and its readback named no tool though the leader had noted the session's calls.
  it('the leader writes the names on the session record, and a server with no notes reads them there', async () => {
    const { sid } = await session();
    setRowWriter(writeToolsOnRecord);
    await startLoadedToolsStore(`${WALNUT_HOME}/cache/loaded-tools.json`);
    // The real writer: the field on the real record.
    noteMcpToolCall(sid, 'task_get');
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.mcpToolsCalled).toEqual(['task_get']));
    noteMcpToolCall(sid, 'host_exec');
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.mcpToolsCalled).toEqual(['host_exec', 'task_get']));
    // Another server (a host's own service): no notes of its own, the copy of the record only.
    await stopLoadedToolsStore();
    _resetLoadedToolsForTesting();
    const hook = await collectOpenItems(sid, Date.now(), { afterCompaction: true });
    expect(hook.text).toContain('ToolSearch "select:mcp__walnut__host_exec,mcp__walnut__task_get"');
    // A server that keeps no store writes no record.
    const writes: string[][] = [];
    setRowWriter((_s, names) => { writes.push(names); });
    noteMcpToolCall(sid, 'task_send');
    expect(writes).toEqual([]);
    // Its own notes lead, the record's follow, none twice; a value that is no list is read as none.
    expect(mcpToolsCalledBy(sid, ['host_exec', 'task_send', 'not a tool'])).toEqual(['task_send', 'host_exec']);
    expect(mcpToolsCalledBy(sid, 'task_get' as never)).toEqual(['task_send']);
  });

  it('a leader whose notes are gone never shortens the record, and a list that only changed its order is not written again', async () => {
    const { sid } = await session();
    await updateSessionRecord(sid, { mcpToolsCalled: ['host_exec', 'task_get', 'task_send'] });
    const before = (await getSessionByClaudeId(sid))!.lastActiveAt;
    setRowWriter(writeToolsOnRecord);
    await startLoadedToolsStore(`${WALNUT_HOME}/cache/loaded-tools.json`);
    // Its memory holds nothing of the session: one call of a tool the record already names.
    noteMcpToolCall(sid, 'task_get');
    await _rowWriteSettledForTesting();
    const same = (await getSessionByClaudeId(sid))!;
    expect(same.mcpToolsCalled).toEqual(['host_exec', 'task_get', 'task_send']);
    expect(same.lastActiveAt).toBe(before);
    // A tool new to the record joins it; what it held stays.
    noteMcpToolCall(sid, 'trigger_list');
    await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.mcpToolsCalled).toEqual(['trigger_list', 'task_get', 'host_exec', 'task_send']));
  });

  it('the copy a host takes of the leader\'s record carries the names', () => {
    const merged = mergeLeaderCopy({ claudeSessionId: 's', judge: 'host' } as never, { claudeSessionId: 's', mcpToolsCalled: ['task_get'] } as never);
    expect((merged as { mcpToolsCalled?: string[] }).mcpToolsCalled).toEqual(['task_get']);
  });

  it('after a restart the names of a session noted before reach its record on its next call', async () => {
    const file = `${WALNUT_HOME}/cache/loaded-tools.json`;
    const writes: Array<[string, string[]]> = [];
    setRowWriter((s, names) => { writes.push([s, names]); });
    await startLoadedToolsStore(file);
    noteMcpToolCall('s1', 'task_get');
    await stopLoadedToolsStore();
    _resetLoadedToolsForTesting();
    setRowWriter((s, names) => { writes.push([s, names]); });
    await startLoadedToolsStore(file);
    writes.length = 0;
    noteMcpToolCall('s1', 'task_get');
    noteMcpToolCall('s1', 'task_get');
    expect(writes).toEqual([['s1', ['task_get']]]);
  });

  it('mcpToolsCalled is the leader\'s field: a host never writes it on its own row', () => {
    expect(SESSION_FIELD_OWNER.mcpToolsCalled).toBe('leader');
  });

  it('the server notes the mark on every request, and both MCP mounts call the executor as an MCP surface', () => {
    const src = (f: string) => readFileSync(new URL(`../../../src/${f}`, import.meta.url), 'utf8');
    expect(src('core/usage-watch/runtime.ts')).toContain('startLoadedToolsStore(');
    expect(src('core/usage-watch/runtime.ts')).toContain('m.setRowWriter(rec.writeToolsOnRecord)');
    // The CLI's fast bundle takes loaded-tools.ts in: it never imports the session store.
    expect(src('core/sessions/loaded-tools.ts')).not.toMatch(/session-tracker|server-role/);
    expect(src('web/middleware/request-logger.ts')).toContain('if (req.headers[MCP_TOOL_HEADER]) noteMcpToolRequest(req.headers)');
    // The hub mount (Main, the VPs, the asks) and the gateway a host's mount calls through.
    expect(src('mcp/tools.ts')).toMatch(/executeOpRidingRestart\([^\n]*forAgent: 'mcp'/);
    expect(src('core/peers/capability-router.ts')).toMatch(/\.\.\.\(forAgent \? \{ forAgent \} : \{\}\)/);
  });
});
