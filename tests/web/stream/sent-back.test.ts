/**
 * A reply the turn-end reply-language check sent back (src/core/sessions/reply-sent-back.ts) is
 * never drawn again in the live chat: `session:reply-sent-back` names its message ids
 * (web/src/stream/sent-back.ts) and the render filter hides its main-lane text, live tail
 * included, as absorbed. Nothing else changes: other blocks, lanes and sessions stay as they are.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { computeRenderFilter, allBlocksAbsorbed, withNeverRead } from '@/stream/render-filter';
import { noteSentBack, sentBackMsgIdsOf, resetSentBack, sentBackBlockIndices, withoutSentBackRows, heldReplies, withHeldTailId } from '@/stream/sent-back';
import type { StreamingBlock } from '@/stream/stream-reducer';
import { resetStepTranslationsForTest, stepLinesToAsk, withTranslatedSteps } from '@/stream/step-translate';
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

  it('withNeverRead adds them to a hidden set frozen under a selection', () => {
    const frozen = new Set<number>([0]);
    const out = withNeverRead(frozen, blocks, { sentBackMsgIds: new Set(['msg_held']) });
    expect([...out].sort()).toEqual([0, 2]);
    expect(withNeverRead(out, blocks, { sentBackMsgIds: new Set(['msg_held']) })).toBe(out);
    expect(withNeverRead(frozen, blocks, { sentBackMsgIds: new Set() })).toBe(frozen);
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

// 2026-12-02, Walnut's lead agent for the user: a reply the check may send back is not drawn while it streams
// (src/lib/reply-language-live.ts), so he never reads it even for the seconds before the hold.
describe('the streaming reply held for its language', () => {
  const EN = 'The deploy went out and every check passed on production today.';
  // "Deployed, every check passed." twice, in the user's script.
  const ZH = '\u5df2\u7ecf\u4e0a\u7ebf\uff0c\u6bcf\u9879\u68c0\u67e5\u90fd\u901a\u8fc7\u4e86\u3002'.repeat(2);
  const tool = { type: 'tool_call', toolUseId: 't1', name: 'Bash', input: {}, status: 'done', result: 'ok' } as unknown as StreamingBlock;
  const line = { type: 'user_line', text: 'one more thing' } as unknown as StreamingBlock;
  const thinking = { type: 'thinking', content: 'Translate it.' } as unknown as StreamingBlock;

  it('holds the last main-lane text while the turn streams and it is not known to read in his language', () => {
    expect(heldReplies([text(EN, 'm1')], true, 'han')).toEqual([{ index: 0, msgId: 'm1' }]);
    // A subagent's words or a line the person sent after it change nothing.
    expect(heldReplies([text(EN, 'm2'), text('sub words', 's1', 'tu-1'), line], true, 'han')).toEqual([{ index: 0, msgId: 'm2' }]);
    // Too few words to tell yet: held too.
    expect(heldReplies([text('The deploy', 'm3')], true, 'han')).toEqual([{ index: 0, msgId: 'm3' }]);
  });

  it('draws it once it reads in his language, a tool follows it, the turn ends, or no script is set', () => {
    expect(heldReplies([text(ZH, 'm4')], true, 'han')).toEqual([]);
    expect(heldReplies([text(ZH, 'm5'), tool], true, 'han')).toEqual([]);
    expect(heldReplies([text('Checking now.', 'm5b'), tool], true, 'han')).toEqual([]);
    expect(heldReplies([text(EN, 'm6')], false, 'han')).toEqual([]);
    expect(heldReplies([text(EN, 'm7')], true, null)).toEqual([]);
  });

  // 2026-12-02: 97 English progress lines in one night; his setting names the progress lines too.
  it('a progress line in another language (a tool call follows it) is never drawn, live or in history', () => {
    for (const streaming of [true, false]) {
      expect(heldReplies([text(EN, 'm20'), thinking, tool, text(ZH, 'm21')], streaming, 'han')).toEqual([{ index: 0, msgId: 'm20' }]);
    }
    expect(heldReplies([text('Running the tests now.', 'm22'), tool], false, 'han')).toEqual([{ index: 0, msgId: 'm22' }]);
    expect(heldReplies([text(EN, 'm23'), tool], false, null)).toEqual([]);
    // A line the person sent mid-turn between the words and their tool changes nothing.
    expect(heldReplies([text(EN, 'm27'), line, tool], false, 'han')).toEqual([{ index: 0, msgId: 'm27' }]);
    const rows = [
      user('Q'),
      { role: 'assistant', text: EN, msgId: 'm24', tools: [{ name: 'Bash' }], timestamp: '' },
      { role: 'assistant', text: ZH, msgId: 'm25', tools: [{ name: 'Bash' }], timestamp: '' },
      { role: 'assistant', text: EN, msgId: 'm26', timestamp: '' },
    ] as unknown as SessionHistoryMessage[];
    // Its words go, its steps stay; his language and a reply with no tools are left as they are.
    expect(withoutSentBackRows(rows, new Set(), 'han').map((r) => r.text)).toEqual(['Q', '', ZH, EN]);
    expect(withoutSentBackRows(rows, new Set(), null)).toBe(rows);
    // Once its translation is here (stream/step-translate.ts) it is drawn translated, live and in history.
    resetStepTranslationsForTest({ [EN]: ZH });
    expect(withoutSentBackRows(rows, new Set(), 'han').map((r) => r.text)).toEqual(['Q', ZH, ZH, EN]);
    const live = [text(EN, 'm30'), tool, text(EN, 'm31')];
    const shown = withTranslatedSteps(live, 'han');
    expect(shown.map((b) => (b as { content?: string }).content ?? '')).toEqual([ZH, '', EN]);
    expect(heldReplies(shown, false, 'han')).toEqual([]);
    expect(withTranslatedSteps(live, null)).toBe(live);
    // What a view asks for: the lines of its stream and rows with no translation here (read in an effect).
    expect(stepLinesToAsk([text('Checking the deploy log on the host now.', 'm32'), tool], rows, 'han')).toEqual(['Checking the deploy log on the host now.']);
    resetStepTranslationsForTest();
    expect(stepLinesToAsk(live, rows, 'han')).toEqual([EN]);
    expect(stepLinesToAsk(live, rows, null)).toEqual([]);
  });

  it('a reply judged missing that another message follows with no tool between stays hidden, even when the turn ended', () => {
    for (const streaming of [true, false]) {
      expect(heldReplies([text(EN, 'm8'), thinking, text(ZH, 'm9')], streaming, 'han')).toEqual([{ index: 0, msgId: 'm8' }]);
    }
    // A line of the person's between: the next message answers him, the reply stays.
    expect(heldReplies([text(EN, 'm10'), line, text(ZH, 'm11')], false, 'han')).toEqual([]);
    // Too short to judge: it stays.
    expect(heldReplies([text('Checking now.', 'm12'), text(ZH, 'm13')], false, 'han')).toEqual([]);
  });

  it('hides its block and its history row while held', () => {
    const held = heldReplies([text(EN, 'm14')], true, 'han');
    expect(withNeverRead(new Set(), [text(EN, 'm14')], { held })).toEqual(new Set([0]));
    expect(withNeverRead(new Set([3]), [text(EN, 'm14')], { held: [] })).toEqual(new Set([3]));
    const ids = withHeldTailId(new Set(['old']), held);
    expect([...ids].sort()).toEqual(['m14', 'old']);
    const rows = [user('How did it go?'), { role: 'assistant', text: EN, msgId: 'm14', timestamp: '' } as SessionHistoryMessage];
    expect(withoutSentBackRows(rows, ids).map((r) => r.role)).toEqual(['user']);
    expect(withHeldTailId(ids, [])).toBe(ids);
  });
});
