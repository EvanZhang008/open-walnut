/**
 * StreamingBlockView — one streaming block as a chat row, plus the live-turn
 * WorkingIndicator. Shared by the main conversation (SessionChatHistory) and a
 * subagent's lane (LaneTimeline), so a subagent's transcript reads with exactly
 * the rows the main chat draws: the same tool cards (a running one inside its
 * closed run), the same "Thinking ›" row and the same working indicator.
 *
 * Permission cards live here too (they are a block type): one shared store per
 * request id, see web/src/stores/permission-request-store.ts.
 */

import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback, memo, type ReactNode } from 'react';
import type { SessionHistoryMessage } from '@/types/session';
import { stripQuestionTag } from '@/utils/question-tag';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { memoByText } from '../../../../src/lib/bounded-cache';
import type { StreamingBlock } from '@/hooks/useSessionStream';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useSessionTextRender } from '@/hooks/useAgentFileOpener';
import { disclosureIds } from './row-disclosure';
import { SessionThinking, PlanCard, CollapsedPlanWrite, GenericToolCall, SystemLineCollapsible, ReplyImageStrip } from './SessionMessage';
import { CLI_ERROR_VARIANT } from './fold-steps';
import { PermissionRequestCard } from './PromptCards';
import { MessageMetaRow } from './MessageMetaRow';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { findImagePaths } from '@/utils/markdown';
import { SuggestSegments, useSuggestSegments } from '@/components/chat/SuggestSegments';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import { useSelectionFrozen } from '@/utils/selection-guard';
import { subscribeWorkingSecond } from '@/utils/working-clock';

/** Memoized text block that caches renderMarkdownWithRefs output */
function StreamingTextBlock({ content, msgId, sessionCwd, sessionHost, sessionId, onSessionClick, onFileOpen }: { content: string; msgId?: string; sessionCwd?: string; sessionHost?: string; sessionId?: string; onSessionClick?: (sessionId: string) => void; onFileOpen?: (path: string, line?: number) => void }) {
  // Freeze the rendered content while the user is selecting inside this block —
  // each delta otherwise swaps innerHTML and destroys the selection's anchor
  // nodes (the "selection disappears while generating" bug). Catches up the
  // moment the selection clears.
  const { value: displayContent, hostRef } = useSelectionFrozen(content);
  // `<suggest>` cards, re-parsed on every delta: the parser HIDES a card whose
  // `</suggest>` has not landed, so a growing block shows its prose and no card
  // until the closer arrives — never half a card. Scoped by `msgId` (the same id
  // the persisted history row carries), so a receipt recorded mid-turn is still
  // the same key after a reload. Split on the FROZEN value so the selection
  // freeze covers the card too.
  const { segments, useSegments } = useSuggestSegments(displayContent, msgId);
  const imagePaths = useMemo(() => findImagePaths(displayContent), [displayContent]);
  const handleClick = useEntityClickHandler(onSessionClick, onFileOpen, sessionHost, sessionId);
  // Same render source as the persisted row, so the handover draws the same pictures.
  const { host: imageHost, images: imagesKnown } = useSessionTextRender({ sessionId, sessionHost, sessionCwd });
  return (
    <>
      {/* Distinct keys, so the mid-stream flip from "plain html" to "segments"
          REMOUNTS the host instead of asking React to turn a
          dangerouslySetInnerHTML node into a children node in place. */}
      {useSegments ? (
        <div key="segments" ref={hostRef}>
          <SuggestSegments segments={segments} cwd={sessionCwd} host={imageHost} inlineImages={imagesKnown} scope={msgId} onClick={handleClick} />
        </div>
      ) : (
        <RichMarkdown
          key="html"
          hostRef={hostRef}
          text={displayContent}
          cwd={sessionCwd}
          host={imageHost}
          inlineImages={imagesKnown}
          scope={msgId}
          onClick={handleClick}
        />
      )}
      <ReplyImageStrip paths={imagePaths} cwd={sessionCwd} host={imageHost} sessionId={sessionId} inlineImages={imagesKnown} onClick={handleClick} />
    </>
  );
}

/** A streaming text block's prose: the reply tag (`[Q<n>]`, question-tag.ts)
 *  files the turn and is not prose, and neither is the turn-end marker,
 *  half-written or whole (turn-end-marker.ts). */
export function streamReplyText(content: string): string {
  return replyTextOf(content);
}

// Remembered by text: a chat asks it of every live block on every frame of a stream, about
// three seconds a minute of a busy Org page on the user's Mac (2026-12-10); only the block
// that grew is a new text. Small: each frame of a growing block leaves its last text behind,
// read never again, and the least recently read go first.
const replyTextOf = memoByText((content) => stripTurnMarker(stripQuestionTag(content), true), 400, 400_000);

/**
 * A streaming reply as the history message its persisted twin will be, so a
 * surface can draw it with SessionMessage under the twin's key (its msgId) and
 * the twin takes over the very same element: nothing is built again at the
 * handover (a script block's iframe keeps running, an image stays decoded).
 * One message per block object (the reducer replaces a block whenever it
 * grows); its time is when the reply first showed, until the twin's own.
 */
export function useStreamReplyRows(): (block: Extract<StreamingBlock, { type: 'text' }>, msgId: string) => SessionHistoryMessage {
  const rows = useRef(new WeakMap<StreamingBlock, SessionHistoryMessage>());
  const seenAt = useRef(new Map<string, string>());
  return useCallback((block, msgId) => {
    let row = rows.current.get(block);
    if (!row) {
      let seen = seenAt.current.get(msgId);
      if (!seen) {
        seen = new Date().toISOString();
        seenAt.current.set(msgId, seen);
        if (seenAt.current.size > 200) seenAt.current.delete(seenAt.current.keys().next().value!);
      }
      const text = streamReplyText(block.content);
      // What the view takes out stays beside the words, for a chat that draws it in place (written-replies.tsx).
      row = { role: 'assistant', text, msgId, timestamp: seen, rawText: block.content };
      rows.current.set(block, row);
    }
    return row;
  }, []);
}

/**
 * The strip a persisted reply carries under its text (copy, pin, time), worn by
 * the reply while it streams too. Without it the reply grew by the strip's
 * height the moment its persisted row replaced it, and a column following the
 * bottom moved the whole reply up (2026-11-01: "no flash, no change of format").
 * The CSS keeps it invisible until hover, as on a persisted row; the last reply
 * shows it once its turn is over (`alwaysVisible`, the persisted row's
 * showCopyActions). A phone draws its message button out of the flow, so it
 * reserves nothing and gets nothing here.
 */
export function StreamingReplyMeta({ block, alwaysVisible }: { block: Extract<StreamingBlock, { type: 'text' }>; alwaysVisible: boolean }) {
  const phone = usePhoneLayout();
  // The persisted row shows its own timestamp; a reply arriving now reads the
  // same age ("just now") from the moment it first rendered.
  const [seenAt] = useState(() => new Date().toISOString());
  const text = streamReplyText(block.content);
  if (phone || !text.trim()) return null;
  return <MessageMetaRow msgId={block.msgId} role="assistant" text={text} timestamp={seenAt} alwaysVisible={alwaysVisible} />;
}

// The prompt cards (permission, AskUserQuestion) live in PromptCards.tsx.

/** Render a single streaming block */
export const StreamingBlockView = memo(function StreamingBlockView({ block, sessionId, sessionCwd, sessionHost, live, onSessionClick, onFileOpen }: { block: StreamingBlock; sessionId: string; sessionCwd?: string; sessionHost?: string; live?: boolean; onSessionClick?: (sessionId: string) => void; onFileOpen?: (path: string, line?: number) => void }) {
  if (block.type === 'text') {
    const content = streamReplyText(block.content);
    if (!content.trim()) return null;
    return <StreamingTextBlock content={content} msgId={block.msgId} sessionCwd={sessionCwd} sessionHost={sessionHost} sessionId={sessionId} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />;
  }

  if (block.type === 'system') {
    return (
      <SystemLineCollapsible
        variant={block.cliError ? CLI_ERROR_VARIANT : block.variant}
        message={block.message}
        detail={block.detail}
        noticeId={block.uuid ?? block.replacesMsgId}
      />
    );
  }

  if (block.type === 'permission') {
    return (
      <PermissionRequestCard
        // One card per request: a pick (or a typed note's state) never carries over to the next ask.
        key={block.requestId}
        sessionId={sessionId}
        requestId={block.requestId}
        toolName={block.toolName}
        input={block.input}
        reason={block.reason}
        initialStatus={block.status}
        acpOptions={block.acpOptions}
        toolUseId={block.toolUseId}
      />
    );
  }

  if (block.type === 'thinking') {
    // Defensive: never render an empty/whitespace-only thinking block as an
    // expandable-but-blank row (signature-only or whitespace-delta artifacts).
    if (!block.content.trim()) return null;
    // Unified muted "Thinking ›" row (same language as merged tool runs).
    // Collapsed by default; `live` shows a pulsing dot while tokens stream.
    return <SessionThinking text={block.content} live={live} disclosureId={disclosureIds.thinking(block.msgId)} />;
  }

  // A taken-line marker is a place, not content (stream/chat-order.ts).
  if (block.type === 'user_line') return null;

  // Below: block.type === 'tool_call'
  // ExitPlanMode with plan content → PlanCard (check planContent field, then input.plan)
  if (block.name === 'ExitPlanMode') {
    const content = block.planContent
      ?? (typeof block.input?.plan === 'string' && block.input.plan ? block.input.plan : null);
    if (content) {
      return <PlanCard content={content} disclosureId={disclosureIds.plan(block.toolUseId)} sessionId={sessionId} sessionCwd={sessionCwd} sessionHost={sessionHost} onSessionClick={onSessionClick} onFileOpen={onFileOpen} />;
    }
  }

  // Write to plans → collapsed row
  if (block.name === 'Write' && typeof block.input?.file_path === 'string'
    && block.input.file_path.includes('.claude/plans/')) {
    return <CollapsedPlanWrite filePath={block.input.file_path} />;
  }

  // Suppress empty placeholder tool_call blocks from old stream buffers
  // (leftover from when content_block_start early-emitted with empty input —
  // see session a9f24f9a). A `calling` block with no input keys and no result
  // is a ghost; the real block with populated input arrives from the final
  // assistant JSONL line and replaces it.
  const inputKeys = block.input ? Object.keys(block.input).length : 0;
  if (block.status === 'calling' && inputKeys === 0 && !block.result) {
    return null;
  }

  // Tool call block — reuse GenericToolCall for full expand/collapse support
  const toolObj = { name: block.name ?? 'unknown', input: block.input ?? {}, toolUseId: block.toolUseId };
  const status = block.status === 'error' ? 'error' : block.status === 'done' ? 'done' : 'calling';
  return (
    <GenericToolCall
      tool={toolObj}
      status={status}
      result={block.result}
      sessionCwd={sessionCwd}
      sessionHost={sessionHost}
      sessionId={sessionId}
      onSessionClick={onSessionClick}
      onFileOpen={onFileOpen}
    />
  );
});

/**
 * Rough size of everything streamed so far (chars), for the working
 * indicator's token figure (chars/4 ≈ tokens — a progress signal, not an
 * exact usage number). MUST include tool calls: agentic turns are mostly
 * tool activity (and thinking is often not streamed), so a text-only count
 * sits frozen while the turn visibly works — the "token count never goes
 * up" bug. Tool input/result sizes are cached per block object (the reducer
 * replaces a block object whenever it changes), so growth costs O(new
 * blocks), not a JSON.stringify sweep per render frame.
 */
const toolCharCache = new WeakMap<object, number>();
export function countStreamChars(blocks: StreamingBlock[], hidden?: Set<number>): number {
  let n = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (hidden?.has(i)) continue; // absorbed by history — not this turn's live output
    const b = blocks[i];
    if (b.type === 'text' || b.type === 'thinking') {
      n += b.content.length;
    } else if (b.type === 'tool_call') {
      let c = toolCharCache.get(b);
      if (c === undefined) {
        c = b.result?.length ?? 0;
        try { c += JSON.stringify(b.input ?? {}).length; } catch { /* non-serializable input */ }
        toolCharCache.set(b, c);
      }
      n += c;
    }
  }
  return n;
}

/** "168" / "1.2k" — compact token figure for the working indicator. */
function formatTokenCount(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}

/**
 * Claude-app-style live-turn indicator: "<label> is working…" with a scanning
 * underline + elapsed seconds · streamed-token estimate. It mounts when the turn starts
 * (the indicator timeline item only exists while isStreaming, and React keys
 * it stably), so elapsed time is simply time-since-mount — no cross-component
 * turn clock to maintain.
 */
export interface WorkingIndicatorProps {
  label: string;
  tokens: number;
  /** The whole line instead of "<label> is working…" (Walnut's idle compaction says what it does). */
  text?: string;
  /** A prompt card is open: the agent is stopped on the person, not working. */
  waiting?: boolean;
  /** Epoch ms the work began, when the caller knows it (a subagent's ledger
   *  start): elapsed counts from there instead of from mount, so a reader opened
   *  mid-run shows the run's age, not the reader's. */
  startedAt?: number;
  /** What else runs (a subagent, a background command), drawn before the clock and the
   *  token count: "Claude Code is working… · 1 subagent running › · 12s · 1.2k tokens"
   *  (2026-11-14, the user: "这个 subagent 再跑 可以放在 那个token数量的前面吗"). */
  note?: ReactNode;
}

/** Whole seconds from `start` to `now` (epoch ms): what a working line's clock shows. */
const secondsBetween = (start: number, now: number): number => Math.max(0, Math.floor((now - start) / 1000));

/** The text node that holds a working line's seconds: the first text of its meta span (the
 *  separator before it, when a note is drawn, is an element). */
function secondsNode(meta: HTMLElement | null): Text | null {
  for (let node = meta?.firstChild ?? null; node; node = node.nextSibling) if (node.nodeType === 3) return node as Text;
  return null;
}

/** Writes the second it is now into a working line's seconds, where they show another. */
function writeSecond(meta: HTMLElement | null, start: number): void {
  const node = secondsNode(meta);
  const second = String(secondsBetween(start, Date.now()));
  if (node && node.nodeValue !== second) node.nodeValue = second;
}

export function WorkingIndicator({ label, tokens, startedAt, text, waiting, note }: WorkingIndicatorProps) {
  const startRef = useRef(startedAt ?? Date.now());
  const meta = useRef<HTMLSpanElement>(null);
  // After every commit of the line, before its frame: the second it is then. A draw reads the clock
  // as it renders and React writes that reading when it commits; a render that yields (a page
  // switch's) may commit a second or more later, over a newer second the clock wrote meanwhile, and
  // that older one then stood until the clock's next turn. No deps on purpose: any commit may be late.
  useLayoutEffect(() => {
    if (!waiting) writeSecond(meta.current, startRef.current);
  });
  useEffect(() => {
    // No clock while it waits (below), so no turn of the clock either; back to work, the right second at once.
    if (waiting) return;
    // The one clock of every working line: told as this line's own second turns, in a frame no other
    // line changes in (working-clock.ts); asleep in hidden tabs, one catch-up on return.
    // The second is written into the line's own text node there, not set as state: React commits
    // nothing for it. Committed at once as state (flushSync), each second started again whatever
    // render React had under way, a page switch among them (2026-12-21, the lab's heavy page with
    // its four chats working, Home to Org: every switch rendered again had such a commit in it).
    // The node is the one React drew the seconds into.
    // First the second it is as the line joins: the clock tells from the line's next second on, and
    // this effect runs after the commit's write above, in a later task unless the commit was a sync
    // one. A second that turned in between would else stand unshown until the one after it.
    writeSecond(meta.current, startRef.current);
    return subscribeWorkingSecond(startRef.current, () => writeSecond(meta.current, startRef.current));
  }, [waiting]);
  return (
    <div className="session-working-indicator">
      <span className="session-working-label">{text ?? (waiting ? `${label} is waiting for your answer` : `${label} is working…`)}</span>
      {note}
      {/* No clock while it waits: this one counts from when the page drew it, not from the ask. */}
      {!waiting && (
        <span className="session-working-meta" ref={meta}>
          {note && <span className="session-working-meta-sep" aria-hidden="true">· </span>}
          {/* The second as this draw read it; the clock, and each commit, write the one it is then into this text. */}
          {secondsBetween(startRef.current, Date.now())}s{tokens > 0 ? ` · ${formatTokenCount(tokens)} tokens` : ''}
        </span>
      )}
    </div>
  );
}
