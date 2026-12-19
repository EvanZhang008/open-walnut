/**
 * Tests for web/src/cache/promote-blocks.ts — the evidence-based turn promotion core.
 *
 * The invariant under test (the whole point of the rewrite): a streaming block is
 * removed ONLY when a twin is proven present in the just-arrived delta. Missing twin
 * → keep. This guarantees the failure mode is "shown twice briefly", never "vanishes".
 */
import { describe, it, expect, vi } from 'vitest';
import {
  promoteCompletedBlocks,
  buildDeltaEvidence,
  buildIdOnlyEvidence,
} from '@/cache/promote-blocks';
import type { StreamingBlock } from '@/stream/stream-reducer';
import type { SessionHistoryMessage } from '@/types/session';

// ── Builders ────────────────────────────────────────────────────────────────

const text = (content: string): StreamingBlock => ({ type: 'text', content });
const thinking = (content: string): StreamingBlock => ({ type: 'thinking', content });
const tool = (toolUseId: string, name = 'Bash'): StreamingBlock => ({
  type: 'tool_call', toolUseId, name, status: 'done',
});
/** A SETTLED card, the only kind pure-UI GC may reclaim. Absent status
 *  means pending (see stream-reducer isPendingPermissionBlock). */
const perm = (requestId: string, status: 'allowed' | 'denied' = 'allowed'): StreamingBlock => ({
  type: 'permission', requestId, toolName: 'Bash', status,
});
const pendingPerm = (requestId: string, status?: 'pending'): StreamingBlock => ({
  type: 'permission', requestId, toolName: 'AskUserQuestion', ...(status ? { status } : {}),
});
const sys = (message: string): StreamingBlock => ({
  type: 'system', variant: 'info', message,
});

const asstText = (t: string): SessionHistoryMessage => ({ role: 'assistant', text: t, timestamp: '' });
const asstTool = (toolUseId: string, name = 'Bash'): SessionHistoryMessage => ({
  role: 'assistant', text: '', timestamp: '', tools: [{ name, input: {}, toolUseId }],
});
const asstThinking = (t: string): SessionHistoryMessage => ({ role: 'assistant', text: '', timestamp: '', thinking: t });

// ═══════════════════════════════════════════════════════════════════════════
// buildDeltaEvidence
// ═══════════════════════════════════════════════════════════════════════════

describe('buildDeltaEvidence', () => {
  it('collects toolUseIds and text/thinking multiset', () => {
    const ev = buildDeltaEvidence([
      asstText('hello'),
      asstTool('toolu_1'),
      asstThinking('pondering'),
      asstText('hello'), // duplicate → count 2
    ]);
    expect(ev.toolUseIds.has('toolu_1')).toBe(true);
    expect(ev.texts.get('hello')).toHaveLength(2);
    expect(ev.texts.get('pondering')).toBe('');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Happy path: full turn promoted
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — full turn archived', () => {
  it('removes text + tool blocks that all have twins', () => {
    const blocks = [text('Let me look'), tool('toolu_a'), text('Found it')];
    const delta = [asstText('Let me look'), asstTool('toolu_a'), asstText('Found it')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(3);
    expect(r.kept).toHaveLength(0);
    expect(r.unmatched).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE CORE INVARIANT: no twin → never deleted
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — evidence gates deletion', () => {
  it('keeps a block whose content diverged from delta (archive bug) + flags it', () => {
    const blocks = [text('streamed version'), tool('toolu_a')];
    // Delta has the tool but the text differs (simulated divergence / partial flush)
    const delta = [asstText('DIFFERENT persisted text'), asstTool('toolu_a')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // tool promoted, text kept
    expect(r.removed).toBe(1);
    expect(r.kept).toEqual([text('streamed version')]);
    expect(r.unmatched.some(u => u.kind === 'text')).toBe(true);
  });

  it('archive lagging (empty delta) → deletes NOTHING', () => {
    const blocks = [text('a'), tool('toolu_a'), text('b')];
    const r = promoteCompletedBlocks(blocks, [], blocks.length);
    expect(r.removed).toBe(0);
    expect(r.kept).toBe(blocks); // same reference — untouched
  });

  it('partial delta → promotes only the matched prefix, keeps the rest', () => {
    const blocks = [text('one'), tool('toolu_a'), text('two')];
    const delta = [asstText('one'), asstTool('toolu_a')]; // 'two' not flushed yet
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
    expect(r.kept).toEqual([text('two')]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Live-turn protection (the vanish bug)
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — live turn is untouchable', () => {
  it('never inspects/removes blocks past completedLen even if delta matches them', () => {
    // Turn N: [text A, tool a]. Turn N+1 already streaming: [text B].
    const blocks = [text('A'), tool('toolu_a'), text('B_live')];
    // Delta (turn N) — but suppose it ALSO somehow contained B's content:
    const delta = [asstText('A'), asstTool('toolu_a'), asstText('B_live')];
    const completedLen = 2; // only first two blocks are completed
    const r = promoteCompletedBlocks(blocks, delta, completedLen);
    expect(r.removed).toBe(2);
    expect(r.kept).toEqual([text('B_live')]); // live turn survives
  });

  it('completedLen=0 while streaming → deletes nothing (defer scenario)', () => {
    const blocks = [text('live')];
    const delta = [asstText('live')];
    const r = promoteCompletedBlocks(blocks, delta, 0);
    expect(r.removed).toBe(0);
    expect(r.kept).toBe(blocks);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Pure-UI blocks (permission / system) — GC only when turn fully matched
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — pure-UI blocks', () => {
  it('GCs a resolved permission card once its turn fully promoted', () => {
    const blocks = [text('run this?'), perm('req_1'), tool('toolu_a')];
    const delta = [asstText('run this?'), asstTool('toolu_a')]; // perm never in JSONL
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // text + tool matched, so the permission card in the same completed window is GC'd
    expect(r.kept).toHaveLength(0);
    expect(r.removed).toBe(3);
  });

  it('keeps permission card if the turn did NOT fully match (safety)', () => {
    const blocks = [text('run this?'), perm('req_1'), tool('toolu_a')];
    const delta = [asstText('run this?')]; // tool NOT flushed
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // text matched, tool unmatched → turn incomplete → perm survives, tool survives
    expect(r.kept).toEqual([perm('req_1'), tool('toolu_a')]);
    expect(r.removed).toBe(1);
  });

  it('NEVER GCs a PENDING permission card, even when its whole window matched', () => {
    // The AskUserQuestion tool_use row persists before the ask reaches walnut,
    // so the window around an open question is always fully matchable. Both
    // spellings of "pending" (absent status from the REST fallback, explicit
    // 'pending' from the server snapshot) must survive.
    for (const status of [undefined, 'pending'] as const) {
      const blocks = [text('which one?'), tool('toolu_ask', 'AskUserQuestion'), pendingPerm('req_ask', status)];
      const delta = [asstText('which one?'), asstTool('toolu_ask', 'AskUserQuestion')];
      const r = promoteCompletedBlocks(blocks, delta, blocks.length);
      expect(r.kept).toEqual([pendingPerm('req_ask', status)]);
      expect(r.removed).toBe(2);
      expect(r.unmatched).toHaveLength(0); // an open question is expected, not a divergence
    }
  });

  it('GCs a denied card like an allowed one (both are settled)', () => {
    const blocks = [text('run this?'), perm('req_1', 'denied'), tool('toolu_a')];
    const delta = [asstText('run this?'), asstTool('toolu_a')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.kept).toHaveLength(0);
  });

  it('does not GC a system block belonging to a live turn', () => {
    const blocks = [text('done'), sys('compacted'), text('live')];
    const delta = [asstText('done')];
    const completedLen = 2;
    const r = promoteCompletedBlocks(blocks, delta, completedLen);
    // Only 'done' matched; 'compacted' sys is completed-window but turn not fully
    // matched (no — actually 'done' is the only matchable and it matched).
    // sys GC requires allMatchableMatched — 'done' matched, so sys is GC'd.
    expect(r.kept).toEqual([text('live')]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Multiset correctness (duplicate content)
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — duplicate content multiset', () => {
  it('two identical texts, delta has both → both removed', () => {
    const blocks = [text('continue'), text('continue')];
    const delta = [asstText('continue'), asstText('continue')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
  });

  it('two identical texts, delta has ONE → only one removed', () => {
    const blocks = [text('continue'), text('continue')];
    const delta = [asstText('continue')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(1);
    expect(r.kept).toEqual([text('continue')]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// thinking blocks (often redacted from persisted history)
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — thinking', () => {
  it('promotes thinking when delta carries it', () => {
    const blocks = [thinking('deep thought'), text('answer')];
    const delta = [asstThinking('deep thought'), asstText('answer')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
  });

  it('keeps thinking without a twin but does NOT flag it as a bug', () => {
    const blocks = [thinking('redacted'), text('answer')];
    const delta = [asstText('answer')]; // thinking absent (redacted in JSONL)
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // thinking kept, text matched. allMatchableMatched stays true (thinking miss
    // doesn't count as matchable-fail), so no unmatched entry for thinking.
    expect(r.kept).toEqual([thinking('redacted')]);
    expect(r.unmatched).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Edge cases
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — edge cases', () => {
  it('empty blocks → no-op', () => {
    const r = promoteCompletedBlocks([], [asstText('x')], 0);
    expect(r.removed).toBe(0);
    expect(r.kept).toHaveLength(0);
  });

  it('completedLen beyond blocks.length is clamped', () => {
    const blocks = [text('a')];
    const r = promoteCompletedBlocks(blocks, [asstText('a')], 999);
    expect(r.removed).toBe(1);
  });

  it('tool without toolUseId is kept (cannot prove a twin)', () => {
    const blocks: StreamingBlock[] = [{ type: 'tool_call', name: 'Bash', status: 'done', toolUseId: undefined as unknown as string }];
    const r = promoteCompletedBlocks(blocks, [asstTool('toolu_x')], blocks.length);
    expect(r.removed).toBe(0);
    expect(r.kept).toHaveLength(1);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Join-run matching — REGRESSION for the "kept forever" duplicates.
// The history producer (session-history.ts) collapses a message's multiple
// text parts into ONE '\n'-joined string (even across interleaved tool_use
// blocks), while streaming kept them as separate blocks. Verbatim matching
// alone left every multi-text-block message permanently duplicated (prod
// logged 35× "content diverged from delta" in two days).
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — join-run matching', () => {
  it('two adjacent text blocks match a single joined history text', () => {
    const blocks = [text('para one'), text('para two')];
    const delta = [asstText('para one\npara two')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
    expect(r.kept).toHaveLength(0);
    expect(r.unmatched).toHaveLength(0);
  });

  it('text blocks separated by a tool_use still join (history joins across tools)', () => {
    const blocks = [text('before tool'), tool('toolu_a'), text('after tool')];
    const delta = [asstText('before tool\nafter tool'), asstTool('toolu_a')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(3);
    expect(r.kept).toHaveLength(0);
  });

  it('join-run never reaches into the live turn past the boundary', () => {
    const blocks = [text('one'), text('two-live')];
    // Joined twin exists — but 'two-live' is past completedLen and untouchable.
    const delta = [asstText('one\ntwo-live')];
    const r = promoteCompletedBlocks(blocks, delta, 1);
    expect(r.removed).toBe(0);
    expect(r.kept).toEqual(blocks);
  });

  it('builds no joined string when no persisted text has the run\'s length', () => {
    // The render filter runs this pass on every render of a streaming column:
    // joining each unmatched block with its followers every time was the page's
    // largest allocation while a turn streamed (2026-11-11). A run is joined
    // only when some persisted text has exactly its length.
    const blocks = Array.from({ length: 40 }, (_, i) => text(`streamed paragraph ${i} `.repeat(20)));
    const delta = [asstText('something persisted earlier')];
    const join = vi.spyOn(Array.prototype, 'join');
    try {
      const r = promoteCompletedBlocks(blocks, delta, blocks.length);
      expect(r.removed).toBe(0);
      expect(join).not.toHaveBeenCalled();
    } finally {
      join.mockRestore();
    }
  });

  it('a join-run of non-ASCII text (lengths in UTF-16 units) still matches', () => {
    const a = '\u4e2d\u6587\u6bb5\u843d';
    const b = 'emoji \ud83c\udf30 end';
    const blocks = [text(a), tool('toolu_u'), text(b)];
    const delta = [asstText(`${a}\n${b}`), asstTool('toolu_u')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(3);
  });

  it('partial join (only prefix present) keeps unmatched blocks', () => {
    const blocks = [text('alpha'), text('beta'), text('gamma')];
    const delta = [asstText('alpha\nbeta')]; // gamma not flushed yet
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
    expect(r.kept).toEqual([text('gamma')]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Phase 1 (ACP dialect): msgId-first matching
// ═══════════════════════════════════════════════════════════════════════════

const textId = (content: string, msgId: string): StreamingBlock => ({ type: 'text', content, msgId });
const thinkingId = (content: string, msgId: string): StreamingBlock => ({ type: 'thinking', content, msgId });
const asstTextId = (t: string, msgId: string): SessionHistoryMessage => ({ role: 'assistant', text: t, timestamp: '', msgId });
const asstThinkingId = (t: string, msgId: string): SessionHistoryMessage => ({ role: 'assistant', text: '', timestamp: '', thinking: t, msgId });

describe('promoteCompletedBlocks — msgId-first matching', () => {
  it('removes a text block by msgId even when content DIVERGED', () => {
    // The exact scenario content-matching cannot solve: history rewrote the
    // text ('\n'-join, truncation, image-path rewrite) so verbatim match fails,
    // but the id proves the persisted message replaced this block.
    const blocks = [textId('streamed version of the text', 'msg_A')];
    const delta = [asstTextId('persisted DIFFERENT version', 'msg_A')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(1);
    expect(r.kept).toHaveLength(0);
    expect(r.unmatched).toHaveLength(0);
  });

  it('one persisted message id claims ALL streaming blocks of that message', () => {
    // Text split across a tool call streams as two blocks of the same msgId;
    // history collapses them into one message. Set semantics (not multiset)
    // must remove both.
    const blocks = [textId('part one', 'msg_A'), tool('toolu_x'), textId('part two', 'msg_A')];
    const delta = [asstTextId('part one\npart two', 'msg_A'), asstTool('toolu_x')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(3);
    expect(r.kept).toHaveLength(0);
  });

  it('does NOT remove a block whose msgId is absent from the delta', () => {
    const blocks = [textId('not yet archived', 'msg_B')];
    const delta = [asstTextId('some other message', 'msg_A')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(0);
    expect(r.kept).toEqual(blocks);
  });

  it('thinking block is id-removed ONLY when the persisted message kept thinking', () => {
    // msg_A persisted WITH thinking → id-removable. msg_B persisted with text
    // only (thinking redacted) → its streamed thinking must survive.
    const blocks = [thinkingId('reasoning A', 'msg_A'), thinkingId('reasoning B', 'msg_B')];
    const delta = [asstThinkingId('reasoning A REWRITTEN', 'msg_A'), asstTextId('answer B', 'msg_B')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(1);
    expect(r.kept).toEqual([thinkingId('reasoning B', 'msg_B')]);
  });

  it('id-less blocks still promote via content fallback alongside id blocks', () => {
    const blocks = [text('legacy block'), textId('modern block', 'msg_A')];
    const delta = [asstText('legacy block'), asstTextId('modern block', 'msg_A')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
    expect(r.kept).toHaveLength(0);
  });

  it('live-turn blocks stay untouchable even with a matching msgId in delta', () => {
    const blocks = [textId('done text', 'msg_A'), textId('live text', 'msg_B')];
    // msg_B evidence arrives (e.g. stale-cursor over-wide delta) but the block
    // is past the completedLen boundary — structurally excluded.
    const delta = [asstTextId('done text', 'msg_A'), asstTextId('live text', 'msg_B')];
    const r = promoteCompletedBlocks(blocks, delta, 1);
    expect(r.removed).toBe(1);
    expect(r.kept).toEqual([textId('live text', 'msg_B')]);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Inline-subagent children (groupInlineChildren moves them under tools[].childMessages)
// ═══════════════════════════════════════════════════════════════════════════

describe('buildDeltaEvidence — childMessages recursion', () => {
  it('collects evidence from tools[].childMessages (inline subagent conversation)', () => {
    const delta: SessionHistoryMessage[] = [{
      role: 'assistant', text: '', timestamp: '',
      tools: [{
        name: 'Agent', input: {}, toolUseId: 'toolu_parent',
        childMessages: [
          { role: 'assistant', text: 'subagent narration', timestamp: '', msgId: 'msg_sub' },
          { role: 'assistant', text: '', timestamp: '', tools: [{ name: 'Bash', input: {}, toolUseId: 'toolu_child' }] },
        ],
      }],
    }];
    const ev = buildDeltaEvidence(delta);
    expect(ev.toolUseIds.has('toolu_parent')).toBe(true);
    expect(ev.toolUseIds.has('toolu_child')).toBe(true);
    expect(ev.texts.has('subagent narration')).toBe(true);
    expect(ev.textMsgIds.has('msg_sub')).toBe(true);
  });

  it('streamed subagent blocks promote once their childMessages twins land', () => {
    const blocks: StreamingBlock[] = [
      { type: 'text', content: 'main answer', msgId: 'msg_main' },
      { type: 'tool_call', toolUseId: 'toolu_parent', name: 'Agent', status: 'done' },
      { type: 'text', content: 'subagent narration', msgId: 'msg_sub', parentToolUseId: 'toolu_parent' },
      { type: 'tool_call', toolUseId: 'toolu_child', name: 'Bash', status: 'done', parentToolUseId: 'toolu_parent' },
    ];
    const delta: SessionHistoryMessage[] = [
      { role: 'assistant', text: 'main answer', timestamp: '', msgId: 'msg_main' },
      {
        role: 'assistant', text: '', timestamp: '',
        tools: [{
          name: 'Agent', input: {}, toolUseId: 'toolu_parent',
          childMessages: [
            { role: 'assistant', text: 'subagent narration', timestamp: '', msgId: 'msg_sub' },
            { role: 'assistant', text: '', timestamp: '', tools: [{ name: 'Bash', input: {}, toolUseId: 'toolu_child' }] },
          ],
        }],
      },
    ];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(4);
    expect(r.kept).toHaveLength(0);
    expect(r.unmatched).toHaveLength(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Full-history ID-ONLY evidence + background-subagent lane (inc-1783612454903:
// "last message is not the last one" — blocks whose twin persisted in an OLDER
// turn, plus background-agent lane blocks with no possible twin, accumulated
// below the real last message until a hard refresh)
// ═══════════════════════════════════════════════════════════════════════════

describe('promoteCompletedBlocks — full-history evidence', () => {
  it('promotes a block whose twin persisted BEFORE the delta window (id match)', () => {
    // Twin landed turns ago — the delta doesn't contain it, only full history does.
    const blocks = [textId('old turn text', 'msg_old'), tool('toolu_old')];
    const delta = [asstTextId('brand new turn', 'msg_new')];
    const full = buildIdOnlyEvidence([
      asstTextId('old turn text', 'msg_old'),
      asstTool('toolu_old'),
      asstTextId('brand new turn', 'msg_new'),
    ]);
    const r = promoteCompletedBlocks(blocks, delta, blocks.length, full);
    expect(r.removed).toBe(2);
    expect(r.kept).toHaveLength(0);
  });

  it('does NOT content-match against full history (ids only)', () => {
    // Identical short text recurs across turns. An id-less block must NOT claim
    // an old twin from full history — content matching stays delta-scoped.
    const blocks = [text('continue')];
    const delta: SessionHistoryMessage[] = [];
    const full = buildIdOnlyEvidence([asstText('continue')]);
    const r = promoteCompletedBlocks(blocks, delta, blocks.length, full);
    expect(r.removed).toBe(0);
    expect(r.kept).toEqual(blocks);
  });

  it('thinking id in full history only removes when thinking was preserved', () => {
    const blocks = [thinkingId('reasoning', 'msg_t')];
    const fullRedacted = buildIdOnlyEvidence([asstTextId('answer only', 'msg_t')]);
    expect(promoteCompletedBlocks(blocks, [], blocks.length, fullRedacted).removed).toBe(0);
    const fullKept = buildIdOnlyEvidence([asstThinkingId('reasoning rewritten', 'msg_t')]);
    expect(promoteCompletedBlocks(blocks, [], blocks.length, fullKept).removed).toBe(1);
  });
});

describe('promoteCompletedBlocks — background-subagent lane', () => {
  const laneText = (content: string, parent: string): StreamingBlock =>
    ({ type: 'text', content, msgId: 'msg_lane', parentToolUseId: parent });
  const laneTool = (id: string, parent: string): StreamingBlock =>
    ({ type: 'tool_call', toolUseId: id, name: 'Bash', status: 'done', parentToolUseId: parent });
  const agentToolMsg = (toolUseId: string, finished: boolean): SessionHistoryMessage => ({
    role: 'assistant', text: '', timestamp: '',
    tools: [{ name: 'Agent', input: {}, toolUseId, ...(finished ? { bgTaskFinished: true } : {}) }],
  });

  it('keeps lane blocks of a RUNNING background agent, silently (no unmatched log)', () => {
    const blocks = [laneText('bg narration', 'toolu_bg'), laneTool('toolu_bgchild', 'toolu_bg')];
    const delta = [agentToolMsg('toolu_bg', false)];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // Lane blocks kept (agent still running), and NOT reported as divergence.
    expect(r.kept).toEqual(blocks);
    expect(r.unmatched).toHaveLength(0);
  });

  it('promotes lane blocks once the parent Agent is bgTaskFinished (delta evidence)', () => {
    const blocks = [laneText('bg narration', 'toolu_bg'), laneTool('toolu_bgchild', 'toolu_bg')];
    const delta = [agentToolMsg('toolu_bg', true)];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(2);
    expect(r.kept).toHaveLength(0);
  });

  it('promotes lane blocks via bgTaskFinished in FULL history (parent persisted turns ago)', () => {
    // The exact incident shape: parent Agent tool persisted long ago; the agent
    // finished later — the notification stamps bgTaskFinished on that OLD tool,
    // far outside any delta window.
    const blocks = [
      laneText('bg narration', 'toolu_bg'),
      laneTool('toolu_bgchild', 'toolu_bg'),
      { type: 'thinking', content: 'bg reasoning', msgId: 'msg_lane_t', parentToolUseId: 'toolu_bg' } as StreamingBlock,
    ];
    const full = buildIdOnlyEvidence([agentToolMsg('toolu_bg', true)]);
    const r = promoteCompletedBlocks(blocks, [], blocks.length, full);
    expect(r.removed).toBe(3);
    expect(r.kept).toHaveLength(0);
  });

  it('running lane blocks do NOT veto pure-UI GC of the finished main turn', () => {
    const blocks = [
      text('main answer'),
      perm('req_1'),
      laneText('bg still going', 'toolu_bg'),
    ];
    const delta = [asstText('main answer'), agentToolMsg('toolu_bg', false)];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    // Main text promoted, permission GC'd (turn fully matched), lane block kept.
    expect(r.kept).toEqual([laneText('bg still going', 'toolu_bg')]);
    expect(r.removed).toBe(2);
  });

  it('sync inline-subagent twins still match BEFORE lane logic (childMessages path)', () => {
    // Regression guard: a lane block whose twin DOES exist (sync agent, children
    // grouped under the parent tool) must promote by twin even when the parent
    // is not bgTaskFinished.
    const blocks = [laneText('inline child text', 'toolu_sync')];
    const delta: SessionHistoryMessage[] = [{
      role: 'assistant', text: '', timestamp: '',
      tools: [{
        name: 'Agent', input: {}, toolUseId: 'toolu_sync',
        childMessages: [{ role: 'assistant', text: 'whatever', timestamp: '', msgId: 'msg_lane' }],
      }],
    }];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.removed).toBe(1);
  });

  it('lane text does not participate in a main-lane join-run', () => {
    // main1 + main2 join to the persisted '\n'-joined message; the interleaved
    // lane text must not pollute the run.
    const blocks = [
      text('main part one'),
      laneText('bg interleaved', 'toolu_bg'),
      text('main part two'),
    ];
    const delta = [asstText('main part one\nmain part two')];
    const r = promoteCompletedBlocks(blocks, delta, blocks.length);
    expect(r.kept).toEqual([laneText('bg interleaved', 'toolu_bg')]);
    expect(r.removed).toBe(2);
  });

  // NESTED lanes (inc-1786138083302): a subagent spawns its own Agent — the
  // grandchild's parentToolUseId is the NESTED Agent's id, but bgTaskFinished
  // only ever lands on the TOP-LEVEL tool. Lane proof must resolve the chain.
  describe('nested subagent lanes', () => {
    const nestedAgent = (id: string, parent: string): StreamingBlock =>
      ({ type: 'tool_call', toolUseId: id, name: 'Agent', status: 'done', parentToolUseId: parent });

    it('promotes grandchild lane blocks when the TOP-LEVEL parent is bgTaskFinished', () => {
      const blocks = [
        laneText('child narration', 'toolu_top'),
        nestedAgent('toolu_mid', 'toolu_top'),
        laneText('grandchild narration', 'toolu_mid'),
        laneTool('toolu_gc_bash', 'toolu_mid'),
      ];
      const full = buildIdOnlyEvidence([agentToolMsg('toolu_top', true)]);
      const r = promoteCompletedBlocks(blocks, [], blocks.length, full);
      expect(r.removed).toBe(4);
      expect(r.kept).toHaveLength(0);
    });

    it('keeps grandchild lane blocks while the top-level agent is RUNNING (silently)', () => {
      const blocks = [
        nestedAgent('toolu_mid', 'toolu_top'),
        laneText('grandchild narration', 'toolu_mid'),
      ];
      const delta = [agentToolMsg('toolu_top', false)];
      const r = promoteCompletedBlocks(blocks, delta, blocks.length);
      expect(r.kept).toEqual(blocks);
      expect(r.unmatched).toHaveLength(0);
    });

    it('the top-level parent absorbs on its twin even while a grandchild is live (children kept, silently)', () => {
      // The persisted Agent row is the anchor from here on: the streamed
      // tool_call is a duplicate of it. Lane children of a hidden anchor are
      // consumed by the grouping layer (never re-boxed), so absorbing the
      // parent early costs nothing on screen and removes the live twin card.
      const blocks: StreamingBlock[] = [
        { type: 'tool_call', toolUseId: 'toolu_top', name: 'Agent', status: 'calling' },
        nestedAgent('toolu_mid', 'toolu_top'),
        laneText('grandchild live output', 'toolu_mid'),
      ];
      const delta = [agentToolMsg('toolu_top', false)];
      const r = promoteCompletedBlocks(blocks, delta, blocks.length);
      expect(r.removed).toBe(1);
      expect(r.kept).toEqual(blocks.slice(1)); // children kept until the run is proven over
      expect(r.unmatched).toHaveLength(0);
    });

    it('cyclic parent chain terminates and keeps blocks (degraded, never hangs)', () => {
      const blocks = [
        nestedAgent('toolu_a', 'toolu_b'),
        nestedAgent('toolu_b', 'toolu_a'),
        laneText('cyclic child', 'toolu_a'),
      ];
      const r = promoteCompletedBlocks(blocks, [], blocks.length);
      expect(r.kept).toEqual(blocks);
    });

    // Transported orphan finished-agent ids (inc-1786496042099): the nested
    // Agent's tool_use line exists ONLY in the daemon stream — its id appears
    // in NO history row, so neither twin- nor bgTaskFinished-evidence can ever
    // form. The server ships the canonical <task-notification> proof OUTSIDE
    // the messages array as finishedAgentIds.
    describe('transported finishedAgentIds (nested agents with no history row)', () => {
      it('absorbs lane blocks whose only proof is a transported intermediate id — even with the chain broken', () => {
        // The incident shape: intermediate Agent tool_call blocks are GONE
        // (streamed before page load / prior reset), so laneParentOf cannot
        // walk grandchildren to the top-level root — resolveLaneRoot stops at
        // toolu_nested, an id that appears in NO history row.
        const blocks = [
          laneText('grandchild narration', 'toolu_nested'),
          laneTool('toolu_gc_bash', 'toolu_nested'),
        ];
        const finishedAgentIds = new Set(['toolu_nested']);
        const r = promoteCompletedBlocks(blocks, [], blocks.length, undefined, finishedAgentIds);
        expect(r.removed).toBe(2);
        expect(r.kept).toHaveLength(0);
        expect(r.unmatched).toHaveLength(0);
      });

      it('WITHOUT the transported id the same blocks are kept — SILENTLY (no unmatched log)', () => {
        const blocks = [
          laneText('grandchild narration', 'toolu_nested'),
          laneTool('toolu_gc_bash', 'toolu_nested'),
        ];
        const r = promoteCompletedBlocks(blocks, [], blocks.length);
        expect(r.kept).toEqual(blocks); // still-running nested agent keeps its live tail
        expect(r.unmatched).toHaveLength(0); // silent — expected live state, not divergence
      });

      it('a provably-finished INTERMEDIATE absorbs the whole chain even when the root has no proof', () => {
        // Chain intact (nested Agent block present) but bgTaskFinished never
        // reaches the top-level row: the intermediate id in finishedAgentIds is
        // sufficient — its whole nested run archives into the top-level
        // agent's transcript.
        const blocks = [
          nestedAgent('toolu_mid', 'toolu_top'),
          laneText('grandchild narration', 'toolu_mid'),
          laneTool('toolu_gc_bash', 'toolu_mid'),
        ];
        const finishedAgentIds = new Set(['toolu_mid']);
        const r = promoteCompletedBlocks(blocks, [], blocks.length, undefined, finishedAgentIds);
        // Grandchildren absorbed via the finished intermediate; the nested
        // Agent block itself starts its chain walk at toolu_top (unproven) —
        // kept silently as the running-root anchor.
        expect(r.removed).toBe(2);
        expect(r.kept).toEqual([nestedAgent('toolu_mid', 'toolu_top')]);
        expect(r.unmatched).toHaveLength(0);
      });

      it('transported id is the completion proof for the LANE; the parent absorbs on its twin regardless', () => {
        // Top-level Agent has its toolUseId twin in history but bgTaskFinished
        // never landed (notification consumed as an enqueue only). The
        // transported id supplies the missing "run is over" proof for the
        // children; the parent itself is a plain twin match either way.
        const blocks: StreamingBlock[] = [
          { type: 'tool_call', toolUseId: 'toolu_top', name: 'Agent', status: 'done' },
          laneText('child output', 'toolu_top'),
        ];
        const delta = [agentToolMsg('toolu_top', false)]; // twin, NOT finished
        const withIds = promoteCompletedBlocks(blocks, delta, blocks.length, undefined, new Set(['toolu_top']));
        expect(withIds.removed).toBe(2);
        const withoutIds = promoteCompletedBlocks(blocks, delta, blocks.length);
        expect(withoutIds.removed).toBe(1);
        expect(withoutIds.kept).toEqual(blocks.slice(1));
      });

      it('does not absorb an UNRELATED lane (id must be on the chain)', () => {
        const blocks = [
          laneText('other agent output', 'toolu_other'),
        ];
        const r = promoteCompletedBlocks(blocks, [], blocks.length, undefined, new Set(['toolu_nested']));
        expect(r.kept).toEqual(blocks);
        expect(r.unmatched).toHaveLength(0);
      });
    });
  });
});

describe('buildIdOnlyEvidence', () => {
  it('strips the content multiset but keeps ids and bg flags', () => {
    const ev = buildIdOnlyEvidence([
      asstTextId('hello', 'msg_A'),
      asstTool('toolu_1'),
      { role: 'assistant', text: '', timestamp: '', tools: [{ name: 'Agent', input: {}, toolUseId: 'toolu_bg', bgTaskFinished: true }] },
    ]);
    expect(ev.texts.size).toBe(0);
    expect(ev.textMsgIds.has('msg_A')).toBe(true);
    expect(ev.toolUseIds.has('toolu_1')).toBe(true);
    expect(ev.finishedBgParents.has('toolu_bg')).toBe(true);
  });
});
