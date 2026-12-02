/**
 * A reply the turn-end reply-language check sent back (src/core/sessions/reply-sent-back.ts) is
 * never drawn again in the live chat: `session:reply-sent-back` names its message ids
 * (web/src/stream/sent-back.ts) and the render filter hides its main-lane text, live tail
 * included, as absorbed. Nothing else changes: other blocks, lanes and sessions stay as they are.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { computeRenderFilter, allBlocksAbsorbed } from '@/stream/render-filter';
import { noteSentBack, sentBackMsgIdsOf, resetSentBack, withSentBackHidden, sentBackBlockIndices, withoutSentBackRows } from '@/stream/sent-back';
import type { StreamingBlock } from '@/stream/stream-reducer';
import type { SessionHistoryMessage } from '@/types/session';

const text = (content: string, msgId?: string, parentToolUseId?: string): StreamingBlock => ({
  type: 'text', content, ...(msgId ? { msgId } : {}), ...(parentToolUseId ? { parentToolUseId } : {}),
});
const user = (t: string): SessionHistoryMessage => ({ role: 'user', text: t, timestamp: '' }) as SessionHistoryMessage;

describe('the sent-back store', () => {
  beforeEach(() => resetSentBack());

  it('remembers the ids per session and keeps the same Set until one is added', () => {
    noteSentBack({ sessionId: 's1', msgIds: ['msg_held'] });
    const first = sentBackMsgIdsOf('s1');
    expect([...first]).toEqual(['msg_held']);
    noteSentBack({ sessionId: 's1', msgIds: ['msg_held'] });
    expect(sentBackMsgIdsOf('s1')).toBe(first);
    expect(sentBackMsgIdsOf('s2').size).toBe(0);
  });

  it('ignores an event with no ids or no session', () => {
    noteSentBack({ sessionId: 's1', msgIds: [] });
    noteSentBack({ msgIds: ['x'] });
    noteSentBack(null);
    expect(sentBackMsgIdsOf('s1').size).toBe(0);
  });
});

describe('the render filter hides a sent-back reply', () => {
  const blocks: StreamingBlock[] = [
    text('Looking into it.', 'msg_1'),
    { type: 'tool_call', toolUseId: 'tu_1', name: 'Bash', status: 'done', result: 'ok' },
    text('The English reply that was held.', 'msg_held'),
    text('lane words', 'msg_held', 'tu_agent'),
  ];

  it('hides its main-lane text while it is the live tail, and nothing else', () => {
    const { hidden, unmatched } = computeRenderFilter({
      blocks, messages: [user('How did it go?')], watermark: 0, isStreaming: true, sentBackMsgIds: new Set(['msg_held']),
    });
    expect(hidden.has(2)).toBe(true);
    expect(hidden.has(0)).toBe(false);
    expect(hidden.has(3)).toBe(false);
    expect(unmatched.some((u) => u.index === 2)).toBe(false);
  });

  it('without the event the reply shows as before', () => {
    const { hidden } = computeRenderFilter({ blocks, messages: [user('How did it go?')], watermark: 0, isStreaming: true });
    expect(hidden.has(2)).toBe(false);
  });

  it('counts as absorbed, so the turn\'s blocks can be reset once history holds the rest', () => {
    const turn: StreamingBlock[] = [text('The English reply that was held.', 'msg_held'), text('The rewrite.', 'msg_rewrite')];
    const messages = [user('How did it go?'), { role: 'assistant', text: 'The rewrite.', msgId: 'msg_rewrite', timestamp: '' } as SessionHistoryMessage];
    const { hidden } = computeRenderFilter({ blocks: turn, messages, watermark: 0, isStreaming: false, sentBackMsgIds: new Set(['msg_held']) });
    expect(allBlocksAbsorbed(turn, hidden, false)).toBe(true);
  });

  it('withSentBackHidden adds them to a hidden set frozen under a selection', () => {
    const frozen = new Set<number>([0]);
    const out = withSentBackHidden(frozen, blocks, new Set(['msg_held']));
    expect([...out].sort()).toEqual([0, 2]);
    expect(withSentBackHidden(out, blocks, new Set(['msg_held']))).toBe(out);
    expect(withSentBackHidden(frozen, blocks, new Set())).toBe(frozen);
    expect([...sentBackBlockIndices(blocks, new Set(['msg_1']))]).toEqual([0]);
  });
});

// Review 2026-12-02: a history read between the CLI writing the reply and writing the note has the
// reply as a row: the chat must not draw it either.
describe('history rows of a sent-back reply', () => {
  it('drops its row, keeps the steps of a row that has them, and leaves other rows as they are', () => {
    const rows = [
      { role: 'user', text: 'Q', msgId: 'u1' },
      { role: 'assistant', text: 'Held English reply', msgId: 'msg_held' },
      { role: 'assistant', text: 'Steps then words', msgId: 'msg_steps', tools: [{ name: 'Bash' }] },
      { role: 'assistant', text: 'Other reply', msgId: 'msg_other' },
    ];
    expect(withoutSentBackRows(rows, new Set())).toBe(rows);
    expect(withoutSentBackRows(rows, new Set(['msg_none']))).toBe(rows);
    const out = withoutSentBackRows(rows, new Set(['msg_held', 'msg_steps']));
    expect(out.map((r) => [r.msgId, r.text])).toEqual([['u1', 'Q'], ['msg_steps', ''], ['msg_other', 'Other reply']]);
  });
});
