/**
 * Tests for web/src/stream/render-filter.ts — the non-destructive absorption
 * core of the single-timeline model.
 *
 * Semantics carried over from the destructive promote-blocks era (its tests
 * pin the matching rules; these pin the FILTER policy on top):
 *  · absorbed = hidden, never deleted — late history means brief double-render
 *  · live tail (last main-lane block while streaming) is never hidden — except
 *    an Agent/Task call, whose exact-id twin is the card we want, words
 *    history already holds in full under the same msgId, and a call that has
 *    returned whose saved twin holds its result
 *  · watermark bounds content matching; ids match at any scope
 *  · reset only when EVERYTHING is absorbed and no turn is live
 */
import { describe, it, expect } from 'vitest';
import { computeHiddenBlocks, allBlocksAbsorbed } from '@/stream/render-filter';
import type { StreamingBlock } from '@/stream/stream-reducer';
import type { SessionHistoryMessage } from '@/types/session';

const text = (content: string, msgId?: string, parentToolUseId?: string): StreamingBlock => ({
  type: 'text', content, ...(msgId ? { msgId } : {}), ...(parentToolUseId ? { parentToolUseId } : {}),
});
const toolCall = (toolUseId: string, opts?: { parentToolUseId?: string }): StreamingBlock => ({
  type: 'tool_call', toolUseId, name: 'Bash', status: 'done',
  ...(opts?.parentToolUseId ? { parentToolUseId: opts.parentToolUseId } : {}),
});
const msg = (over: Partial<SessionHistoryMessage>): SessionHistoryMessage =>
  ({ role: 'assistant', text: '', timestamp: '', ...over }) as SessionHistoryMessage;

describe('computeHiddenBlocks — absorption proof', () => {
  it('hides a text block whose msgId exists in history (any scope — id is watermark-immune)', () => {
    const blocks = [text('answer', 'msg-1')];
    const messages = [msg({ text: 'answer (rewritten)', msgId: 'msg-1' })];
    // watermark PAST the message: id evidence must still match
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 5, isStreaming: false });
    expect(hidden.has(0)).toBe(true);
  });

  it('hides an id-less text block only via content within the watermark window', () => {
    const blocks = [text('same text')];
    const oldOnly = [msg({ text: 'same text' })];
    // Twin sits BEFORE the watermark → old history must not claim a new block
    expect(computeHiddenBlocks({ blocks, messages: oldOnly, watermark: 1, isStreaming: false }).size).toBe(0);
    // Twin inside the window → hidden
    expect(computeHiddenBlocks({ blocks, messages: oldOnly, watermark: 0, isStreaming: false }).has(0)).toBe(true);
  });

  it('hides tool calls by toolUseId including tools moved into childMessages', () => {
    const blocks = [toolCall('tu-1'), toolCall('tu-sub', { parentToolUseId: 'tu-1' })];
    const messages = [msg({
      tools: [{ name: 'Agent', toolUseId: 'tu-1', input: {}, childMessages: [
        msg({ tools: [{ name: 'Bash', toolUseId: 'tu-sub', input: {} }] }),
      ] }],
    } as Partial<SessionHistoryMessage>)];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: false });
    expect(hidden.has(0)).toBe(true);
    expect(hidden.has(1)).toBe(true);
  });

  it('INCIDENT inc-1786664172811: resubscribe-after-send snapshot — live-tail guard must not protect a FINISHED turn\'s final block', () => {
    // Send → markStreaming → resubscribe adopts the server snapshot BEFORE the
    // new turn's first delta: blocks = previous turn's retained pair,
    // isStreaming = true (next turn armed), completedLen = 2 (server stamped
    // them finished). History holds their twins. Without the completedLen
    // floor, the last text was excluded as "still accumulating" and rendered
    // as a duplicate below the user's new bubble for ~14s.
    const blocks = [toolCall('tu-old'), text('Old end message 1', 'msg-old')];
    const messages = [
      msg({ tools: [{ name: 'Bash', toolUseId: 'tu-old', input: {} }] } as Partial<SessionHistoryMessage>),
      msg({ text: 'Old end message 1', msgId: 'msg-old' }),
    ];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true, completedLen: 2 });
    expect(hidden.has(0)).toBe(true);
    expect(hidden.has(1)).toBe(true); // the old final text absorbs despite isStreaming
  });

  it('live-tail guard still protects the CURRENT turn\'s accumulating block (index >= completedLen)', () => {
    // Same shape but the last block belongs to the LIVE turn (completedLen=1):
    // its early-known msgId must NOT hide it mid-accumulation.
    const blocks = [text('finished turn text', 'msg-done'), text('partial live', 'msg-live')];
    const messages = [
      msg({ text: 'finished turn text', msgId: 'msg-done' }),
      msg({ text: 'partial live and then some', msgId: 'msg-live' }),
    ];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true, completedLen: 1 });
    expect(hidden.has(0)).toBe(true);  // finished block absorbs
    expect(hidden.has(1)).toBe(false); // live tail stays protected
  });

  it('LIVE TAIL: history reading a picture the stream named as its local copy is still the same words', () => {
    // The stream leaves `plots/chart.png` as the agent wrote it; history reads it as the copy
    // fetched from the session's host once the file came. Read as different words, the reply
    // showed twice (its saved row and its live copy) until the next block.
    const slot = '/tmp/open-walnut/images/remote/5d61a450-aaaa/0123456789abcdef-chart.png';
    const live = [text('Saved the plot as plots/chart.png, see `chart.png` (and shot.jpg).', 'm1')];
    const saved = [msg({ text: `Saved the plot as ${slot}, see \`${slot}\` (and shot.jpg).`, msgId: 'm1' })];
    const hidden = (blocks: StreamingBlock[], messages: SessionHistoryMessage[]) =>
      computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true, completedLen: 0 }).has(0);
    expect(hidden(live, saved)).toBe(true);
    // Other words are other words: a different picture, or more text than history holds.
    expect(hidden([text('Saved the plot as plots/other.png, see `chart.png` (and shot.jpg).', 'm1')], saved)).toBe(false);
    expect(hidden([text('Saved the plot as plots/chart.png, see `chart.png` (and shot.jpg). And more', 'm1')], saved)).toBe(false);
    // With no local copy in history, nothing is read down to a name: the strict test stands.
    expect(hidden([text('see plots/chart.png', 'm1')], [msg({ text: 'see chart.png', msgId: 'm1' })])).toBe(false);
    // A long unbroken token (a pasted blob has slashes too) costs one pass. One pass per slash
    // (a pattern that looks for a path inside the token) would be 200,000 passes over 400 KB:
    // minutes, which this test's own time limit does not give it.
    const blob = 'A/'.repeat(200_000);
    expect(hidden([text(`${blob} chart.png`, 'm1')], [msg({ text: `${blob} ${slot}`, msgId: 'm1' })])).toBe(true);
  });

  it('LIVE TAIL: a returned call whose saved twin has its result is absorbed; a running one or a result-less twin is not', () => {
    // 2026-11-02: the last call of a stretch showed twice (saved run above a
    // message sent mid-turn, its live copy below) until the next block.
    const done: StreamingBlock = { type: 'tool_call', toolUseId: 'tu-e', name: 'Edit', status: 'done', result: 'ok', input: { file_path: '/a' } };
    const saved = [msg({ msgId: 'm1', tools: [{ name: 'Edit', toolUseId: 'tu-e', input: { file_path: '/a' }, result: 'ok' }] })];
    expect(computeHiddenBlocks({ blocks: [done], messages: saved, watermark: 0, isStreaming: true, completedLen: 0 }).has(0)).toBe(true);
    // Still running: it may still change, so it stays.
    const running: StreamingBlock = { ...done, status: 'calling', result: undefined } as StreamingBlock;
    expect(computeHiddenBlocks({ blocks: [running], messages: saved, watermark: 0, isStreaming: true, completedLen: 0 }).has(0)).toBe(false);
    // Saved before it returned: the saved row would read as finished with no output.
    const noResult = [msg({ msgId: 'm1', tools: [{ name: 'Edit', toolUseId: 'tu-e', input: { file_path: '/a' } }] })];
    expect(computeHiddenBlocks({ blocks: [done], messages: noResult, watermark: 0, isStreaming: true, completedLen: 0 }).has(0)).toBe(false);
  });

  it('keeps everything when history has not caught up (empty) — never vanishes', () => {
    const blocks = [text('a', 'msg-1'), toolCall('tu-1'), text('b', 'msg-2')];
    const hidden = computeHiddenBlocks({ blocks, messages: [], watermark: 0, isStreaming: false });
    expect(hidden.size).toBe(0);
  });

  it('LIVE TAIL: the accumulating main-lane block is not hidden on its early msgId alone', () => {
    // msgId known from message_start, history holds an earlier, shorter form:
    // the block is still growing past it, so it must stay on screen.
    const blocks = [text('finished turn', 'msg-1'), text('partial acc and more', 'msg-2')];
    const messages = [
      msg({ text: 'finished turn', msgId: 'msg-1' }),
      msg({ text: 'partial acc', msgId: 'msg-2' }),
    ];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true });
    expect(hidden.has(0)).toBe(true);   // finished block absorbs normally
    expect(hidden.has(1)).toBe(false);  // live tail protected
    // Turn over → same evidence now hides it
    const after = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: false });
    expect(after.has(1)).toBe(true);
  });

  it('LIVE TAIL: words history already holds in full show once while the turn runs on', () => {
    // 2026-10-26, a lead's live turn: it wrote its words, then a long command
    // ran in the background; the mid-turn refetch put the words in history and
    // the streamed copy sat under them, twice on screen, for 20 s and more.
    const words = 'Two things this round:\n\n- **Deploy:** prod is live.\n- **Inbox:** moved back to waiting.';
    const blocks = [toolCall('tu-1'), text(words, 'msg-w')];
    const messages = [
      msg({ msgId: 'msg-t', tools: [{ name: 'Bash', toolUseId: 'tu-1', input: {} }] } as Partial<SessionHistoryMessage>),
      msg({ text: words, thinking: 'reasoning', msgId: 'msg-w' }),
    ];
    expect(computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true }).has(1)).toBe(true);
    // Whitespace the parser normalised still counts as the same words.
    const reflowed = [messages[0], msg({ text: words.replace(/\n\n/g, '\n') + '\n', msgId: 'msg-w' })];
    expect(computeHiddenBlocks({ blocks, messages: reflowed, watermark: 0, isStreaming: true }).has(1)).toBe(true);
    // More words arrive under the same msgId: the block shows again (a brief
    // double, never a loss) until history catches up.
    const grown = [toolCall('tu-1'), text(words + ' And one more line.', 'msg-w')];
    expect(computeHiddenBlocks({ blocks: grown, messages, watermark: 0, isStreaming: true }).has(1)).toBe(false);
    // Reasoning follows the same rule; a redacted persisted thinking never matches.
    const think: StreamingBlock = { type: 'thinking', content: 'weighing the deploy', msgId: 'msg-th' };
    expect(computeHiddenBlocks({ blocks: [think], messages: [msg({ thinking: 'weighing the deploy', msgId: 'msg-th' })], watermark: 0, isStreaming: true }).has(0)).toBe(true);
    expect(computeHiddenBlocks({ blocks: [think], messages: [msg({ thinking: '', msgId: 'msg-th' })], watermark: 0, isStreaming: true }).has(0)).toBe(false);
    // A later part of a message: history joins its parts with '\n'.
    const parts = [msg({ text: 'Checked the build.\nDeploying now.', msgId: 'msg-p' })];
    expect(computeHiddenBlocks({ blocks: [toolCall('tu-1'), text('Deploying now.', 'msg-p')], messages: parts, watermark: 0, isStreaming: true }).has(1)).toBe(true);
    // A later part still arriving, or the end of a word, is not the persisted text.
    expect(computeHiddenBlocks({ blocks: [toolCall('tu-1'), text('Deploy', 'msg-p')], messages: parts, watermark: 0, isStreaming: true }).has(1)).toBe(false);
    expect(computeHiddenBlocks({ blocks: [toolCall('tu-1'), text('now.', 'msg-p')], messages: parts, watermark: 0, isStreaming: true }).has(1)).toBe(true);
    expect(computeHiddenBlocks({ blocks: [toolCall('tu-1'), text('ow.', 'msg-p')], messages: parts, watermark: 0, isStreaming: true }).has(1)).toBe(false);
    // Another message's words never count, nor do words with no msgId.
    expect(computeHiddenBlocks({ blocks: [text(words, 'msg-x')], messages, watermark: 0, isStreaming: true }).has(0)).toBe(false);
    expect(computeHiddenBlocks({ blocks: [toolCall('tu-1'), text(words)], messages, watermark: 0, isStreaming: true }).has(1)).toBe(false);
  });

  it('live-tail protection anchors to the last MAIN-lane block, not blocks[len-1]', () => {
    // Trailing lane block (background subagent) after the live main text:
    // main text is still the live tail; lane block follows its own lane rule.
    const blocks = [text('main acc and growing', 'msg-1'), text('sub line', 'msg-s', 'parent-1')];
    const messages = [msg({ text: 'main acc', msgId: 'msg-1' })];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true });
    expect(hidden.has(0)).toBe(false); // live main tail protected
    expect(hidden.has(1)).toBe(false); // running lane parent → kept silently
  });

  it('an Agent tool_call at the live tail IS hidden on its id twin (the persisted card is the anchor)', () => {
    // Sync subagent: the Agent call blocks the turn, so it is the last
    // main-lane block for the whole run, still 'calling'. The turn-start
    // refetch lands its persisted row (complete tool_use line) → one card.
    const agent: StreamingBlock = { type: 'tool_call', toolUseId: 'tu-agent', name: 'Agent', status: 'calling', input: { description: 'dig' } };
    const blocks = [text('Launching.', 'msg-1'), agent, text('sub line', 'msg-s', 'tu-agent')];
    const messages = [msg({ text: 'Launching.', msgId: 'msg-1', tools: [{ name: 'Agent', toolUseId: 'tu-agent', input: {} }] } as Partial<SessionHistoryMessage>)];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true });
    expect(hidden.has(0)).toBe(true);
    expect(hidden.has(1)).toBe(true);  // Agent tail absorbed
    expect(hidden.has(2)).toBe(false); // running lane → kept silently (ledger reads it)
  });

  it('a plain tool_call at the live tail is still protected (its twin is result-less until it returns)', () => {
    const bash: StreamingBlock = { type: 'tool_call', toolUseId: 'tu-bash', name: 'Bash', status: 'calling', input: { command: 'sleep 30' } };
    const blocks = [text('Running it.', 'msg-1'), bash];
    const messages = [msg({ text: 'Running it.', msgId: 'msg-1', tools: [{ name: 'Bash', toolUseId: 'tu-bash', input: {} }] } as Partial<SessionHistoryMessage>)];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: true });
    expect(hidden.has(0)).toBe(true);
    expect(hidden.has(1)).toBe(false); // live Bash card stays until the turn moves on
    expect(computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: false }).has(1)).toBe(true);
  });

  it('hides lane blocks once the parent Agent is bgTaskFinished', () => {
    const blocks = [text('bg output', 'msg-s', 'tu-agent')];
    const messages = [msg({
      tools: [{ name: 'Agent', toolUseId: 'tu-agent', input: {}, bgTaskFinished: true }],
    } as Partial<SessionHistoryMessage>)];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: false });
    expect(hidden.has(0)).toBe(true);
  });

  it('/compact shrink: watermark past array end → empty content window, ids still match, nothing crashes', () => {
    const blocks = [text('id-less'), text('with id', 'msg-1')];
    const messages = [msg({ text: 'with id', msgId: 'msg-1' })]; // rewritten short history
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 400, isStreaming: false });
    expect(hidden.has(0)).toBe(false); // content matching paused (window empty)
    expect(hidden.has(1)).toBe(true);  // id immune to the watermark
  });

  it('hides nested-agent lane blocks via transported finishedAgentIds (no history row exists)', () => {
    // inc-1786496042099: the nested Agent's tool_use never reaches the
    // canonical JSONL — history is EMPTY of both the id and any bgTaskFinished
    // row. The server-transported id is the only possible proof.
    const blocks = [text('grandchild output', 'msg-gc', 'tu-nested')];
    const withIds = computeHiddenBlocks({
      blocks, messages: [], watermark: 0, isStreaming: false,
      finishedAgentIds: new Set(['tu-nested']),
    });
    expect(withIds.has(0)).toBe(true);
    // Without the transported proof: kept (still-running nested agent).
    const without = computeHiddenBlocks({ blocks, messages: [], watermark: 0, isStreaming: false });
    expect(without.has(0)).toBe(false);
  });
});

describe('allBlocksAbsorbed — reset gate', () => {
  const blocks = [text('a', 'msg-1'), text('b', 'msg-2')];
  it('true only when every block is hidden AND not streaming', () => {
    expect(allBlocksAbsorbed(blocks, new Set([0, 1]), false)).toBe(true);
    expect(allBlocksAbsorbed(blocks, new Set([0]), false)).toBe(false);
    expect(allBlocksAbsorbed(blocks, new Set([0, 1]), true)).toBe(false);
    expect(allBlocksAbsorbed([], new Set(), false)).toBe(false); // nothing to reset
  });
});

describe('pending permission card is never absorbed (2026-09-16 AskUserQuestion hidden on open)', () => {
  // The CLI persists the AskUserQuestion tool_use row BEFORE the control_request
  // reaches walnut, so history always holds the twin of every block around the
  // card. Opening the session >5 min later, the server's stale-running rule
  // answered isStreaming=false, the live-tail guard fell away, and the fully
  // matched window took the card down with it.
  const askCall = (): StreamingBlock => ({
    type: 'tool_call', toolUseId: 'tu-ask', name: 'AskUserQuestion', status: 'calling',
    input: { questions: [{ question: 'Which one?', options: [] }] },
  });
  const pendingCard = (status?: 'pending'): StreamingBlock => ({
    type: 'permission', requestId: 'req-ask', toolName: 'AskUserQuestion',
    ...(status ? { status } : {}),
  });
  const history = [
    msg({ text: 'Let me ask you.', msgId: 'msg-ask' }),
    msg({ tools: [{ name: 'AskUserQuestion', toolUseId: 'tu-ask', input: {} }] }),
  ];

  it('stays visible when the turn around it is fully absorbed and no turn is live (the incident)', () => {
    for (const status of [undefined, 'pending'] as const) {
      const blocks = [text('Let me ask you.', 'msg-ask'), askCall(), pendingCard(status)];
      const hidden = computeHiddenBlocks({ blocks, messages: history, watermark: 0, isStreaming: false });
      expect(hidden.has(0)).toBe(true);
      expect(hidden.has(1)).toBe(true);
      expect(hidden.has(2)).toBe(false);
      // …and the array is not reclaimed underneath the open question.
      expect(allBlocksAbsorbed(blocks, hidden, false)).toBe(false);
    }
  });

  it('stays visible while streaming too (the <5 min case — live tail)', () => {
    const blocks = [text('Let me ask you.', 'msg-ask'), askCall(), pendingCard('pending')];
    const hidden = computeHiddenBlocks({ blocks, messages: history, watermark: 0, isStreaming: true });
    expect(hidden.has(2)).toBe(false);
  });

  it('a SETTLED card is still reclaimed with its fully matched window (memory GC unchanged)', () => {
    for (const status of ['allowed', 'denied'] as const) {
      const blocks: StreamingBlock[] = [
        text('Let me ask you.', 'msg-ask'), askCall(),
        { type: 'permission', requestId: 'req-ask', toolName: 'AskUserQuestion', status },
      ];
      const hidden = computeHiddenBlocks({ blocks, messages: history, watermark: 0, isStreaming: false });
      expect(hidden.has(2)).toBe(true);
      expect(allBlocksAbsorbed(blocks, hidden, false)).toBe(true);
    }
  });

  it('a pending card does not shield a settled sibling or a system notice from GC', () => {
    const blocks: StreamingBlock[] = [
      text('Let me ask you.', 'msg-ask'), askCall(),
      { type: 'system', variant: 'info', message: 'hook ran' },
      { type: 'permission', requestId: 'req-old', toolName: 'Bash', status: 'allowed' },
      pendingCard('pending'),
    ];
    const hidden = computeHiddenBlocks({ blocks, messages: history, watermark: 0, isStreaming: false });
    expect(hidden.has(2)).toBe(true);
    expect(hidden.has(3)).toBe(true);
    expect(hidden.has(4)).toBe(false);
  });
});

describe('the compaction row absorbs on its own id (2026-09-21: "Context compacted" shown twice)', () => {
  // Reported with a screenshot of three rows where one event happened:
  //   Context compacted (493K → 44K tokens) · auto  11:55 AM   ← history row
  //   Continuation summary ›                                   ← the CLI's summary
  //   Context compacted  493K → 44K tokens · auto              ← streaming row
  //
  // A system notice has no msgId/toolUseId, so it used to be absorbed ONLY as a
  // "pure-UI" block, which requires every matchable block in the window to have
  // found a twin. Compaction is precisely the event that makes that impossible:
  // it REWRITES history, so the text blocks streamed before the boundary lose
  // the messages they would have matched, `allMatchableMatched` goes false, and
  // the compaction row is pinned on screen next to its own persisted twin for
  // the rest of the session.
  //
  // The fix gives the row real id evidence: the CLI's `compact_boundary` line
  // uuid, which the parser already exposes as the history row's msgId.
  const compactBlock = (uuid?: string): StreamingBlock => ({
    type: 'system', variant: 'compact', message: 'Context compacted',
    detail: '493K → 44K tokens · auto', ...(uuid ? { uuid } : {}),
  });
  const compactRow = (uuid: string) => msg({
    role: 'system', systemVariant: 'compact', msgId: uuid,
    text: 'Context compacted (493K → 44K tokens) · auto',
  });

  it('hides the streaming row once its own compact_boundary uuid is in history', () => {
    const blocks = [compactBlock('boundary-uuid-1')];
    const hidden = computeHiddenBlocks({
      blocks, messages: [compactRow('boundary-uuid-1')], watermark: 0, isStreaming: false,
    });
    expect(hidden.has(0)).toBe(true);
  });

  it('THE REPORTED STATE: absorbs even though compaction wiped the surrounding evidence', () => {
    // Pre-boundary text that history no longer holds — the post-compaction
    // transcript starts from the summary. This is what kept the old pure-UI GC
    // from ever firing.
    const blocks = [text('a long pre-compaction answer', 'msg-gone'), compactBlock('boundary-uuid-1')];
    const messages = [compactRow('boundary-uuid-1')];
    const hidden = computeHiddenBlocks({ blocks, messages, watermark: 0, isStreaming: false });
    expect(hidden.has(1)).toBe(true);
    // The orphaned text block is still KEPT (append-only: never vanish content
    // just because its twin was compacted away).
    expect(hidden.has(0)).toBe(false);
  });

  it('does NOT hide a compaction row whose boundary has not persisted yet', () => {
    // Mid-compaction, and the boundary line of a DIFFERENT compaction: neither
    // may claim this row, or the live notice would disappear while it is the
    // only thing telling the user why the session went quiet.
    const blocks = [compactBlock('boundary-uuid-2')];
    expect(computeHiddenBlocks({ blocks, messages: [], watermark: 0, isStreaming: true }).size).toBe(0);
    expect(computeHiddenBlocks({
      blocks, messages: [compactRow('boundary-uuid-1')], watermark: 0, isStreaming: false,
    }).has(0)).toBe(false);
  });

  it('an id-less notice keeps the old pure-UI behaviour (older daemons send no uuid)', () => {
    // Absorbed only with a fully-matched window, exactly as before.
    const blocks = [text('answer', 'msg-1'), compactBlock()];
    const matched = [msg({ text: 'answer', msgId: 'msg-1' })];
    expect(computeHiddenBlocks({ blocks, messages: matched, watermark: 0, isStreaming: false }).has(1)).toBe(true);
    expect(computeHiddenBlocks({ blocks, messages: [], watermark: 0, isStreaming: false }).has(1)).toBe(false);
  });

  it('a system uuid never claims a text or tool block, and vice versa', () => {
    // Separate evidence namespace: a text message carrying the same id must not
    // absorb the notice (and the reverse), or one event could hide another.
    const blocks = [compactBlock('shared-id')];
    const asText = [msg({ role: 'assistant', text: 'unrelated', msgId: 'shared-id' })];
    expect(computeHiddenBlocks({ blocks, messages: asText, watermark: 0, isStreaming: false }).size).toBe(0);
    const textBlocks = [text('unrelated', 'shared-id')];
    const asSystem = [compactRow('shared-id')];
    expect(computeHiddenBlocks({ blocks: textBlocks, messages: asSystem, watermark: 0, isStreaming: false }).size).toBe(0);
  });
});
