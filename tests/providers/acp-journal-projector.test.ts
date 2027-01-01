import { describe, expect, it } from 'vitest'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import {
  AcpJournalProjector,
  projectAcpJournalHistory,
} from '../../src/providers/acp-journal-projector.js'
import { AcpStreamNormalizer } from '../../src/providers/acp-stream-normalizer.js'
import { acpEventDestinations } from '../../src/providers/acp-session.js'
import type { JournalRecord } from '../../src/providers/acp-worker/protocol.js'

const meta = (ts: number, event: JournalRecord & never): JournalRecord =>
  ({ kind: 'meta', ts, event } as unknown as JournalRecord)

const frame = (
  ts: number,
  update: Record<string, unknown>,
  source: 'live' | 'provider-replay' | 'control' = 'live',
): JournalRecord => ({
  kind: 'acp',
  ts,
  source,
  frame: { method: 'session/update', params: { sessionId: 'provider-1', update } },
})

describe('ACP journal projector', () => {
  // 2026-10-30: a failed load after an interrupt replaced a Codex thread with an
  // empty one, and the only notice went live to a session id the panel had left.
  // Every engine journals session-created / session-loaded, so the fold says it.
  it('says in the transcript when the provider thread changes, and when the earlier one is back', () => {
    const history = projectAcpJournalHistory('runtime-thread', [
      meta(1, { type: 'session-created', providerSessionId: 'thread-a' } as never),
      meta(2, { type: 'prompt-accepted', commandId: 'turn-1', walnutMessageId: 'm1', text: 'first' } as never),
      meta(3, { type: 'turn-ended', commandId: 'turn-1', stopReason: 'end_turn' } as never),
      // A cold start that loads the same thread is not a change.
      meta(4, { type: 'session-loaded', providerSessionId: 'thread-a' } as never),
      meta(5, { type: 'session-created', providerSessionId: 'thread-b' } as never),
      meta(6, { type: 'session-loaded', providerSessionId: 'thread-a' } as never),
    ])
    const notices = history.filter((m) => m.role === 'system')
    expect(notices.map((m) => [m.systemVariant, m.text])).toEqual([
      ['error', 'Could not resume the earlier conversation, so a new provider thread was started. The model does not see the messages above.'],
      ['info', 'Resumed the earlier conversation in its own provider thread.'],
    ])
    // The first thread of a runtime is no change at all.
    expect(projectAcpJournalHistory('runtime-thread', [
      meta(1, { type: 'session-created', providerSessionId: 'thread-a' } as never),
    ]).filter((m) => m.role === 'system')).toEqual([])
  })

  it('names why the resume failed when the worker said so, once', () => {
    const notices = projectAcpJournalHistory('runtime-thread', [
      meta(1, { type: 'session-created', providerSessionId: 'thread-a' } as never),
      meta(1, { type: 'prompt-accepted', commandId: 'turn-1', walnutMessageId: 'm1', text: 'first' } as never),
      meta(2, { type: 'resume-failed', providerSessionId: 'thread-a', reason: 'Codex has no saved copy of it on this host (no rollout found for thread id thread-a).' } as never),
      meta(3, { type: 'session-created', providerSessionId: 'thread-b' } as never),
      meta(4, { type: 'session-created', providerSessionId: 'thread-c' } as never),
    ]).filter((m) => m.role === 'system').map((m) => m.text)
    expect(notices).toEqual([
      'Could not resume the earlier conversation: Codex has no saved copy of it on this host (no rollout found for thread id thread-a). A new provider thread was started, and the model does not see the messages above.',
      'Could not resume the earlier conversation, so a new provider thread was started. The model does not see the messages above.',
    ])
  })

  it('says nothing of a thread nobody had written to: no conversation was lost with it', () => {
    const journal = [
      meta(1, { type: 'session-created', providerSessionId: 'thread-a' } as never),
      meta(2, { type: 'resume-failed', providerSessionId: 'thread-a', reason: 'no saved copy' } as never),
      meta(3, { type: 'session-created', providerSessionId: 'thread-b' } as never),
      meta(4, { type: 'prompt-accepted', commandId: 'turn-1', walnutMessageId: 'm1', text: 'first' } as never),
    ]
    expect(projectAcpJournalHistory('runtime-thread', journal).filter((m) => m.role === 'system')).toEqual([])
    // Once somebody wrote, a new thread is a loss, and the reason is this failure's alone.
    expect(projectAcpJournalHistory('runtime-thread', [...journal, meta(5, { type: 'session-created', providerSessionId: 'thread-c' } as never)])
      .filter((m) => m.role === 'system').map((m) => m.text)).toEqual([expect.stringMatching(/^Could not resume the earlier conversation, so/)])
  })

  it('gives every thread change its own id, a thread that comes back twice included', () => {
    const notices = projectAcpJournalHistory('runtime-thread', [
      meta(1, { type: 'session-created', providerSessionId: 'thread-a' } as never),
      meta(1, { type: 'prompt-accepted', commandId: 'turn-1', walnutMessageId: 'm1', text: 'first' } as never),
      meta(2, { type: 'session-created', providerSessionId: 'thread-b' } as never),
      meta(3, { type: 'session-loaded', providerSessionId: 'thread-a' } as never),
      meta(4, { type: 'session-created', providerSessionId: 'thread-c' } as never),
      meta(5, { type: 'session-loaded', providerSessionId: 'thread-a' } as never),
    ]).filter((m) => m.role === 'system')
    expect(notices).toHaveLength(4)
    expect(new Set(notices.map((m) => m.msgId)).size).toBe(4)
  })

  it('streams the thread change live through the same fold', () => {
    const normalizer = new AcpStreamNormalizer(new AcpJournalProjector('runtime-live'))
    normalizer.normalize(meta(1, { type: 'session-loaded', providerSessionId: 'thread-a' } as never))
    normalizer.normalize(meta(1, { type: 'prompt-accepted', commandId: 'turn-1', walnutMessageId: 'm1', text: 'first' } as never))
    const events = normalizer.normalize(meta(2, { type: 'session-created', providerSessionId: 'thread-b' } as never))
    expect(events).toEqual([expect.objectContaining({ name: 'session:system-event', payload: expect.objectContaining({ variant: 'error' }) })])
  })

  it.each(['prompt-accepted', 'steer-accepted'])('strips display-only wrappers from %s without rewriting the journal', (type) => {
    // A message hint block (the current form) and the reference cards.
    const text = composeHinted('Keep this message.\n\n---walnut-refs---\nInternal reference card.\n---/walnut-refs---',
      { before: [], after: [renderHintBlock('rich-output', 'Internal presentation instruction.')] })
    const record = meta(Date.now(), { type, commandId: 'turn-1', walnutMessageId: 'message-1', text } as never)
    expect(projectAcpJournalHistory('runtime-1', [record])[0].text).toBe('Keep this message.')
    expect(record).toMatchObject({ event: { text } })
    // An old row (dated before the hint registry) still loses its bracket line.
    const legacy = 'Keep this message.\n\n[Rich output mode: ON] Internal presentation instruction.\n\n---walnut-refs---\nInternal reference card.\n---/walnut-refs---'
    const old = meta(1, { type, commandId: 'turn-1', walnutMessageId: 'message-1', text: legacy } as never)
    expect(projectAcpJournalHistory('runtime-1', [old])[0].text).toBe('Keep this message.')
  })

  it('resolves minimal permission details from the current tool without changing raw frames', () => {
    const projector = new AcpJournalProjector('permissions')
    const request: JournalRecord = { kind: 'acp', ts: 3, frame: {
      method: 'session/request_permission', providerRequestId: 'permission-1',
      params: { toolCall: { toolCallId: 'call-1' }, options: [] },
    } }
    projector.project(meta(1, { type: 'turn-started', commandId: 'turn-1' } as never))
    projector.project(frame(2, { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'bash', rawInput: { command: 'printf hello' } }))
    expect(projector.project(request)).toEqual([{ type: 'permission-request', ts: 3, requestId: 'permission-1', toolName: 'bash', input: { command: 'printf hello' }, options: [] }])
    projector.project(meta(4, { type: 'turn-ended', commandId: 'turn-1', stopReason: 'end_turn' } as never))
    projector.project(meta(5, { type: 'turn-started', commandId: 'turn-2' } as never))
    expect(projector.project(request)[0]).toMatchObject({ toolName: 'tool', input: undefined })
    expect((request.frame as { params: { toolCall: unknown } }).params.toolCall).toEqual({ toolCallId: 'call-1' })
  })

  it('routes display and permissions only through main-ai, with terminal events also reaching session-runner', () => {
    for (const name of [
      'session:text-delta',
      'session:thinking-delta',
      'session:tool-use',
      'session:tool-result',
      'session:permission-request',
      'session:permission-resolved',
    ]) {
      expect(acpEventDestinations(name)).toEqual(['main-ai'])
    }
    expect(acpEventDestinations('session:result')).toEqual(['main-ai', 'session-runner'])
    expect(acpEventDestinations('session:error')).toEqual(['main-ai', 'session-runner'])
  })

  it('preserves text/tool/text order with deterministic turn-scoped identities', () => {
    const records: JournalRecord[] = [
      meta(1, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-1',
        walnutMessageId: 'qm-1',
        text: 'do it exactly',
      } as never),
      meta(2, { type: 'turn-started', commandId: 'acp-prompt:qm-1' } as never),
      frame(3, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'provider-msg-1',
        content: { type: 'text', text: 'before' },
      }),
      frame(4, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        title: 'Run',
        rawInput: { command: 'true' },
      }),
      frame(5, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        rawOutput: 'ok',
      }),
      frame(6, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'provider-msg-2',
        content: { type: 'text', text: 'after' },
      }),
      meta(7, {
        type: 'turn-ended',
        commandId: 'acp-prompt:qm-1',
        stopReason: 'end_turn',
      } as never),
    ]

    const first = projectAcpJournalHistory('runtime-1', records)
    const second = projectAcpJournalHistory('runtime-1', records)
    expect(second).toEqual(first)
    expect(first.map((m) => [m.role, m.text, m.tools?.[0]?.result])).toEqual([
      ['user', 'do it exactly', undefined],
      ['assistant', 'before', undefined],
      ['assistant', '', 'ok'],
      ['assistant', 'after', undefined],
    ])
    expect(first[0]).toMatchObject({ walnutMessageId: 'qm-1' })
    expect(first.slice(1).map((m) => m.msgId)).toEqual([
      'acp:runtime-1:acp-prompt:qm-1:segment:0',
      'acp:runtime-1:acp-prompt:qm-1:segment:1',
      'acp:runtime-1:acp-prompt:qm-1:segment:2',
    ])
    expect(first[2].tools?.[0].toolUseId).toBe(
      'acp:runtime-1:acp-prompt:qm-1:tool:1:tool-1',
    )
  })

  it('renders a mid-turn steer as a user message inside the SAME turn, splitting the reply bubble', () => {
    const records: JournalRecord[] = [
      meta(1, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-a',
        walnutMessageId: 'qm-a',
        text: 'long task',
      } as never),
      meta(2, { type: 'turn-started', commandId: 'acp-prompt:qm-a' } as never),
      frame(3, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'working on it ' },
      }),
      meta(4, {
        type: 'steer-accepted',
        commandId: 'acp-steer:qm-b',
        walnutMessageId: 'qm-b',
        text: 'also do X',
      } as never),
      frame(5, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'ok, adding X' },
      }),
      meta(6, { type: 'turn-ended', commandId: 'acp-prompt:qm-a', stopReason: 'end_turn' } as never),
    ]

    const first = projectAcpJournalHistory('runtime-steer', records)
    const second = projectAcpJournalHistory('runtime-steer', records)
    expect(second).toEqual(first)
    // Order: user prompt → partial reply → steered user message → post-steer reply.
    expect(first.map((m) => [m.role, m.text])).toEqual([
      ['user', 'long task'],
      ['assistant', 'working on it '],
      ['user', 'also do X'],
      ['assistant', 'ok, adding X'],
    ])
    expect(first[2]).toMatchObject({ walnutMessageId: 'qm-b' })
    // Both replies stay under the ORIGINAL turn's identity (no new turn).
    expect(first[1].msgId).toBe('acp:runtime-steer:acp-prompt:qm-a:segment:0')
    expect(first[3].msgId).toBe('acp:runtime-steer:acp-prompt:qm-a:segment:1')
  })

  it('keeps recycled toolCallIds as distinct tool instances within one turn', () => {
    // Codex reuses short toolCallIds (call_2 here) for DIFFERENT tools in a turn.
    // Each call instance must get its own toolUseId (its own panel) and its result
    // must pair to the right instance — no collision, no dedup/drop.
    const records: JournalRecord[] = [
      meta(1, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-recycle',
        walnutMessageId: 'qm-recycle',
        text: 'run both',
      } as never),
      meta(2, { type: 'turn-started', commandId: 'acp-prompt:qm-recycle' } as never),
      frame(3, { sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'Tool A', rawInput: { a: 1 } }),
      frame(4, { sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed', rawOutput: 'result A' }),
      frame(5, { sessionUpdate: 'tool_call', toolCallId: 'call_2', title: 'Tool B', rawInput: { b: 2 } }),
      frame(6, { sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: 'completed', rawOutput: 'result B' }),
      meta(7, { type: 'turn-ended', commandId: 'acp-prompt:qm-recycle', stopReason: 'end_turn' } as never),
    ]

    const first = projectAcpJournalHistory('runtime-recycle', records)
    const second = projectAcpJournalHistory('runtime-recycle', records)
    expect(second).toEqual(first)

    const tools = first.filter((m) => m.tools?.length).flatMap((m) => m.tools ?? [])
    expect(tools.map((t) => [t.name, t.result])).toEqual([
      ['Tool A', 'result A'],
      ['Tool B', 'result B'],
    ])
    const ids = tools.map((t) => t.toolUseId)
    expect(new Set(ids).size).toBe(2)
    expect(ids).toEqual([
      'acp:runtime-recycle:acp-prompt:qm-recycle:tool:0:call_2',
      'acp:runtime-recycle:acp-prompt:qm-recycle:tool:1:call_2',
    ])
  })

  it('keeps terminal deltas isolated across interleaved and recycled tool ids', () => {
    const records: JournalRecord[] = [
      frame(1, { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'A' }),
      frame(2, { sessionUpdate: 'tool_call', toolCallId: 'b', title: 'B' }),
      frame(3, { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'in_progress', _meta: { terminal_output: { data: 'first\n' } } }),
      frame(4, { sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'in_progress', _meta: { terminal_output: { data: 'other' } } }),
      frame(5, { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', _meta: { terminal_output: { data: 'last' }, terminal_exit: { exit_code: 0 } } }),
      frame(6, { sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'failed', _meta: { terminal_exit: { exit_code: 2 } } }),
      frame(7, { sessionUpdate: 'tool_call', toolCallId: 'a', title: 'C' }),
      frame(8, { sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', _meta: { terminal_exit: { exit_code: 0 } } }),
    ]
    const history = projectAcpJournalHistory('terminal-test', records)
    expect(history.flatMap((message) => message.tools ?? []).map((tool) => [tool.name, tool.result, !!tool.isError])).toEqual([
      ['A', 'first\nlast\nExit code: 0', false], ['B', 'other\nExit code: 2', true], ['C', 'Exit code: 0', false],
    ])
    const live = new AcpJournalProjector('terminal-test')
    expect(records.flatMap((record) => live.project(record)).filter((event) => event.type === 'tool-result').map((event) => event.result))
      .toEqual(['first\nlast\nExit code: 0', 'other\nExit code: 2', 'Exit code: 0'])
  })

  it('reads standard ACP nested content and file diffs without replacing them with status', () => {
    const records = [
      frame(1, { sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read' }),
      frame(2, { sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'File not found: sample.txt' } }] }),
      frame(3, { sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Edit' }),
      frame(4, { sessionUpdate: 'tool_call_update', toolCallId: 'edit', status: 'completed', content: [{ type: 'diff', path: 'sample.txt', oldText: 'before', newText: 'after' }] }),
    ]
    const tools = projectAcpJournalHistory('nested', records).flatMap((message) => message.tools ?? [])
    expect(tools[0]).toMatchObject({ result: 'File not found: sample.txt', isError: true })
    expect(JSON.parse(tools[1].result!)).toEqual({ path: 'sample.txt', oldText: 'before', newText: 'after' })
  })

  it('folds later chunks into the exact same assistant frame', () => {
    const records: JournalRecord[] = [
      meta(1, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-slow',
        walnutMessageId: 'qm-slow',
        text: 'slow reply',
      } as never),
      frame(2, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'thinking...' },
      }),
      frame(3, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'still working...' },
      }),
      frame(4, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'done: slow reply' },
      }),
      meta(5, {
        type: 'turn-ended',
        commandId: 'acp-prompt:qm-slow',
        stopReason: 'end_turn',
      } as never),
    ]

    expect(projectAcpJournalHistory('runtime-slow', records)).toEqual([
      expect.objectContaining({
        role: 'user',
        text: 'slow reply',
        msgId: 'acp:runtime-slow:acp-prompt:qm-slow:user',
      }),
      expect.objectContaining({
        role: 'assistant',
        text: 'thinking...still working...done: slow reply',
        msgId: 'acp:runtime-slow:acp-prompt:qm-slow:segment:0',
      }),
    ])
  })

  it('excludes provider-load replay from both live normalization and history', () => {
    const records: JournalRecord[] = [
      frame(1, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'old provider replay' },
      }, 'provider-replay'),
      meta(2, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-live',
        walnutMessageId: 'qm-live',
        text: 'new prompt',
      } as never),
      frame(3, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'new live reply' },
      }),
    ]
    const projector = new AcpJournalProjector('runtime-2')
    const normalizer = new AcpStreamNormalizer(projector)
    const live = records.flatMap((record) => normalizer.normalize(record))

    expect(live.filter((event) => event.name === 'session:text-delta')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ delta: 'new live reply' }) }),
    ])
    expect(projectAcpJournalHistory('runtime-2', records).map((m) => m.text)).toEqual([
      'new prompt',
      'new live reply',
    ])
  })

  it('excludes self-report control facts and frames from live normalization and history', () => {
    const records: JournalRecord[] = [
      meta(1, {
        type: 'control-prompt-accepted',
        commandId: 'acp-self-report:one',
        purpose: 'self-report',
      } as never),
      frame(2, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'private report' },
      }, 'control'),
      meta(3, {
        type: 'control-ended',
        commandId: 'acp-self-report:one',
        stopReason: 'end_turn',
      } as never),
    ]
    const normalizer = new AcpStreamNormalizer(new AcpJournalProjector('runtime-control'))
    expect(records.flatMap((record) => normalizer.normalize(record))).toEqual([])
    expect(projectAcpJournalHistory('runtime-control', records)).toEqual([])
  })

  it('keeps legacy assistant history without inventing user text', () => {
    const records: JournalRecord[] = [
      meta(1, { type: 'turn-started', commandId: 'legacy-command' } as never),
      frame(2, {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'legacy reply' },
      }),
    ]
    expect(projectAcpJournalHistory('runtime-legacy', records)).toEqual([
      expect.objectContaining({ role: 'assistant', text: 'legacy reply' }),
    ])
  })

  it('recovers legacy user turns from the session/load replay burst', () => {
    // Legacy schema: per-turn fact is `command-accepted {op:'prompt'}` with NO
    // text; the prompt text survives only in the provider replay burst. Modeled
    // on real prod journal acp-31a287e01e3c3e4e (0 user msgs before this fix).
    const records: JournalRecord[] = [
      meta(1, { type: 'session-created', providerSessionId: 'p-1' } as never),
      meta(2, { type: 'command-accepted', op: 'prompt', commandId: 'qc-aaa' } as never),
      meta(3, { type: 'turn-started', commandId: 'qc-aaa' } as never),
      frame(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply one' } }),
      meta(5, { type: 'turn-ended', commandId: 'qc-aaa', stopReason: 'end_turn' } as never),
      meta(6, { type: 'command-accepted', op: 'prompt', commandId: 'qc-bbb' } as never),
      meta(7, { type: 'turn-started', commandId: 'qc-bbb' } as never),
      frame(8, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply two' } }),
      meta(9, { type: 'turn-ended', commandId: 'qc-bbb', stopReason: 'end_turn' } as never),
      // A later session/load replays the full conversation as one burst.
      meta(10, { type: 'session-loaded', providerSessionId: 'p-1' } as never),
      frame(11, { sessionUpdate: 'user_message_chunk', messageId: 'item-1', content: { type: 'text', text: 'first prompt' } }, 'provider-replay'),
      frame(12, { sessionUpdate: 'agent_message_chunk', messageId: 'item-2', content: { type: 'text', text: 'reply one' } }, 'provider-replay'),
      frame(13, { sessionUpdate: 'user_message_chunk', messageId: 'item-3', content: { type: 'text', text: 'second prompt' } }, 'provider-replay'),
      frame(14, { sessionUpdate: 'agent_message_chunk', messageId: 'item-4', content: { type: 'text', text: 'reply two' } }, 'provider-replay'),
    ]

    const history = projectAcpJournalHistory('runtime-legacy-load', records)
    expect(history.filter((m) => m.role === 'user').map((m) => [m.text, m.walnutMessageId])).toEqual([
      ['first prompt', 'qc-aaa'],
      ['second prompt', 'qc-bbb'],
    ])
    // Recovered user turns are positioned before their live assistant reply,
    // preserving conversation order; replay assistant frames stay excluded.
    expect(history.map((m) => [m.role, m.text])).toEqual([
      ['user', 'first prompt'],
      ['assistant', 'reply one'],
      ['user', 'second prompt'],
      ['assistant', 'reply two'],
    ])
  })

  it('excludes leaked self-report control prompts from legacy recovery', () => {
    // The provider sometimes retained the hidden turn-complete self-report as a
    // user turn in its history (seen in prod acp-31a287e01e3c3e4e). It must not
    // become a recovered user message nor shift the positional pairing.
    const records: JournalRecord[] = [
      meta(1, { type: 'session-created', providerSessionId: 'p-2' } as never),
      meta(2, { type: 'command-accepted', op: 'prompt', commandId: 'qc-one' } as never),
      meta(3, { type: 'turn-started', commandId: 'qc-one' } as never),
      frame(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ack' } }),
      meta(5, { type: 'turn-ended', commandId: 'qc-one', stopReason: 'end_turn' } as never),
      meta(6, { type: 'session-loaded', providerSessionId: 'p-2' } as never),
      frame(7, { sessionUpdate: 'user_message_chunk', messageId: 'item-1', content: { type: 'text', text: 'real question' } }, 'provider-replay'),
      frame(8, { sessionUpdate: 'agent_message_chunk', messageId: 'item-2', content: { type: 'text', text: 'ack' } }, 'provider-replay'),
      frame(9, {
        sessionUpdate: 'user_message_chunk',
        messageId: 'item-3',
        content: { type: 'text', text: "You just finished a turn. Update this task's NOTE — the single living document..." },
      }, 'provider-replay'),
    ]

    const users = projectAcpJournalHistory('runtime-selfreport', records).filter((m) => m.role === 'user')
    expect(users.map((m) => m.text)).toEqual(['real question'])
  })

  it('does not duplicate user turns when a modern journal carries both record kinds', () => {
    // Dedup guard: a command that already has a real prompt-accepted is skipped
    // even if a command-accepted {op:'prompt'} exists for it, so the single-turn
    // user message is emitted exactly once (never doubled).
    const records: JournalRecord[] = [
      meta(1, { type: 'command-accepted', op: 'prompt', commandId: 'acp-prompt:qm-dup' } as never),
      meta(2, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-dup',
        walnutMessageId: 'qm-dup',
        text: 'only once',
      } as never),
      meta(3, { type: 'turn-started', commandId: 'acp-prompt:qm-dup' } as never),
      frame(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'reply' } }),
      meta(5, { type: 'turn-ended', commandId: 'acp-prompt:qm-dup', stopReason: 'end_turn' } as never),
      // Even a replay burst present alongside must not add a second user turn.
      meta(6, { type: 'session-loaded', providerSessionId: 'p-3' } as never),
      frame(7, { sessionUpdate: 'user_message_chunk', messageId: 'item-1', content: { type: 'text', text: 'only once' } }, 'provider-replay'),
      frame(8, { sessionUpdate: 'agent_message_chunk', messageId: 'item-2', content: { type: 'text', text: 'reply' } }, 'provider-replay'),
    ]

    const users = projectAcpJournalHistory('runtime-dup', records).filter((m) => m.role === 'user')
    expect(users.map((m) => [m.text, m.walnutMessageId])).toEqual([['only once', 'qm-dup']])
  })

  it('leaves a modern-only journal (prompt-accepted, no legacy command) untouched', () => {
    const records: JournalRecord[] = [
      meta(1, {
        type: 'prompt-accepted',
        commandId: 'acp-prompt:qm-modern',
        walnutMessageId: 'qm-modern',
        text: 'modern prompt',
      } as never),
      meta(2, { type: 'turn-started', commandId: 'acp-prompt:qm-modern' } as never),
      frame(3, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'modern reply' } }),
      meta(4, { type: 'turn-ended', commandId: 'acp-prompt:qm-modern', stopReason: 'end_turn' } as never),
    ]
    expect(projectAcpJournalHistory('runtime-modern', records).map((m) => [m.role, m.text])).toEqual([
      ['user', 'modern prompt'],
      ['assistant', 'modern reply'],
    ])
  })

  it('emits one system boundary when a protocol error is followed by interruption', () => {
    const records: JournalRecord[] = [
      meta(1, { type: 'turn-started', commandId: 'broken' } as never),
      meta(2, { type: 'error', errorKind: 'protocol', message: 'provider failed' } as never),
      meta(3, { type: 'turn-interrupted', reason: 'worker-crash', commandId: 'broken' } as never),
    ]
    const history = projectAcpJournalHistory('runtime-error', records)
    expect(history.filter((m) => m.role === 'system')).toEqual([
      expect.objectContaining({ text: 'protocol: provider failed', systemVariant: 'error' }),
    ])
  })

  it('a usage-limit stop adds no failure line (the provider\'s words and the banner say it)', () => {
    const records: JournalRecord[] = [
      meta(1, { type: 'turn-started', commandId: 'limited' } as never),
      meta(2, { type: 'error', errorKind: 'usage_limit', message: 'Usage limit reached' } as never),
      meta(3, { type: 'turn-interrupted', reason: 'worker-crash', commandId: 'limited' } as never),
    ]
    const system = projectAcpJournalHistory('runtime-limit', records).filter((m) => m.role === 'system')
    expect(system).toEqual([])
  })

  // A turn the provider answered but failed in words (worker.ts journalTurnTextFailure): its
  // error, then turn-ended. It ends on the error, as a rejected prompt does: a result after it
  // read as a clean turn and closed the usage-limit wait at once.
  it.each(['usage_limit', 'auth_required'])('an error naming the turn, then its turn-ended, ends it on the %s error with no result', (kind) => {
    const records: JournalRecord[] = [
      meta(1, { type: 'prompt-accepted', commandId: 'failed', walnutMessageId: 'm1', text: 'work' } as never),
      meta(2, { type: 'turn-started', commandId: 'failed' } as never),
      frame(3, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'provider error line' } }),
      meta(4, { type: 'error', errorKind: kind, message: 'Usage limit reached', commandId: 'failed' } as never),
      meta(5, { type: 'turn-ended', commandId: 'failed', stopReason: 'end_turn' } as never),
      // The next turn ends clean again.
      meta(6, { type: 'prompt-accepted', commandId: 'next', walnutMessageId: 'm2', text: 'again' } as never),
      meta(7, { type: 'turn-started', commandId: 'next' } as never),
      meta(8, { type: 'turn-ended', commandId: 'next', stopReason: 'end_turn' } as never),
    ]
    const normalizer = new AcpStreamNormalizer(new AcpJournalProjector('runtime-text-failure'))
    const live = records.flatMap((r) => normalizer.normalize(r))
    expect(live.filter((e) => e.name === 'session:error')).toHaveLength(1)
    expect(live.filter((e) => e.name === 'session:result').map((e) => e.payload.commandId)).toEqual(['next'])
  })

  it('an error naming no turn (a failed control op) still lets the turn end with its result', () => {
    const records: JournalRecord[] = [
      meta(1, { type: 'turn-started', commandId: 'live' } as never),
      meta(2, { type: 'error', errorKind: 'protocol', message: 'ACP provider protocol operation failed' } as never),
      meta(3, { type: 'turn-ended', commandId: 'live', stopReason: 'end_turn' } as never),
    ]
    const normalizer = new AcpStreamNormalizer(new AcpJournalProjector('runtime-op-error'))
    const live = records.flatMap((r) => normalizer.normalize(r))
    expect(live.filter((e) => e.name === 'session:result')).toHaveLength(1)
  })

  // 2026-11-09: an older worker journals a refused steer or prompt as an `error`;
  // read as the live turn's failure, each drove the queue to steer again.
  it.each(['steer_race', 'no_turn', 'steer_unsupported', 'turn_active'])('a journaled %s refusal is no turn error, live or in history', (kind) => {
    const records: JournalRecord[] = [
      meta(1, { type: 'prompt-accepted', commandId: 'live', walnutMessageId: 'm1', text: 'work' } as never),
      meta(2, { type: 'turn-started', commandId: 'live' } as never),
      meta(3, { type: 'error', errorKind: kind, message: 'refused' } as never),
      meta(4, { type: 'turn-ended', commandId: 'live', stopReason: 'end_turn' } as never),
    ]
    const normalizer = new AcpStreamNormalizer(new AcpJournalProjector('runtime-refusal'))
    const live = records.flatMap((r) => normalizer.normalize(r))
    expect(live.filter((e) => e.name === 'session:error')).toEqual([])
    expect(live.filter((e) => e.name === 'session:result')).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ stopReason: 'end_turn' }) }),
    ])
    expect(projectAcpJournalHistory('runtime-refusal', records).filter((m) => m.role === 'system')).toEqual([])
  })

  it('surfaces indeterminate prompt delivery as an explicit retry warning', () => {
    const projector = new AcpJournalProjector('runtime-uncertain')
    const events = [
      ...projector.project(meta(1, {
        type: 'prompt-accepted',
        commandId: 'cmd-uncertain',
        walnutMessageId: 'qm-uncertain',
        text: 'possibly delivered',
      })),
      ...projector.project(meta(2, {
        type: 'turn-interrupted',
        commandId: 'cmd-uncertain',
        reason: 'dispatch-indeterminate',
      })),
    ]

    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'system',
        commandId: 'cmd-uncertain',
        message: expect.stringMatching(/delivery is uncertain.*before retrying/i),
      }),
      expect.objectContaining({
        type: 'result',
        commandId: 'cmd-uncertain',
        stopReason: 'interrupted',
      }),
    ]))
  })

  it('a stop that had to end the agent\'s process says so, not only "interrupted by user"', () => {
    const projector = new AcpJournalProjector('runtime-forced')
    const events = [
      ...projector.project(meta(1, { type: 'prompt-accepted', commandId: 'cmd-forced', walnutMessageId: 'qm-forced', text: 'long work' })),
      ...projector.project(meta(2, { type: 'turn-interrupted', commandId: 'cmd-forced', reason: 'user-cancelled', forced: true })),
    ]
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'system', commandId: 'cmd-forced', message: expect.stringMatching(/did not stop in time.*ended its process.*next message starts it again/) }),
    ]))
  })
})
