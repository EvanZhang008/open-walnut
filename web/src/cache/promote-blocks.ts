/**
 * Evidence-based turn promotion.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHY THIS EXISTS
 * ═══════════════════════════════════════════════════════════════════════════
 * At a turn boundary the same content lives in two places:
 *   1. streaming blocks[] — what the user watched generate live (WS deltas)
 *   2. the freshly-arrived delta of persisted history messages[]
 * We must remove the streaming copies so they don't render twice — but ONLY the
 * ones the archive has actually caught up on. The old code cleared by POSITION
 * (`blocks.slice(completedLen)`), which trusted a bookkeeping counter. When that
 * counter was wrong (batch-completed racing session:result, a stale snapshot),
 * it silently deleted live content → the "messages vanish" bug.
 *
 * This module deletes by EVIDENCE instead: a streaming block is removed only if
 * a twin is found in the delta that just arrived. No twin → keep it (it will be
 * promoted on a later delta, or garbage-collected as a pure-UI block). The worst
 * case is a block shown twice for a moment, never a block that disappears.
 *
 * Matching keys (cheap, in priority order):
 *   · tool_call    → toolUseId (both sides carry Claude's `toolu_…`; exact)
 *   · text/thinking→ msgId (ACP dialect: both sides carry the API `msg_…` id —
 *                    the persisted message with that id SUPERSEDES every
 *                    streaming block stamped with it, regardless of content
 *                    divergence from truncation / '\n'-joins / path rewriting)
 *   · text/thinking→ verbatim content equality — fallback for id-less blocks
 *                    (legacy events, snapshots taken before id threading), and
 *                    only against a row not older than the block's first delta
 *                    (ROW_CLOCK_SLACK_MS): a turn written hours ago with the
 *                    same words is not its twin
 *   · system       → the CLI line's uuid (a notice announcing a real JSONL line —
 *                    compact_boundary, api_error — carries it, and the parser
 *                    writes the same uuid as the history row's msgId). Its own
 *                    id namespace, so a text row sharing the id can't claim it.
 * Pure-UI blocks that never appear in JSONL (permission cards, id-less notices)
 * have no possible twin — they are collected separately, and only for turns whose
 * matchable content fully matched (so we never GC a UI block of a live turn).
 * A PENDING permission card is exempt altogether: it is an open request, not
 * leftover UI, and nothing in history can ever stand in for it.
 *
 * TWO EVIDENCE SCOPES (inc-1783612454903: "last message is not the last one"):
 * the `delta` covers only the NEWEST history increment, so a block whose twin
 * persisted in an OLDER turn can never match it — in long sessions those
 * leftovers accumulated (309 blocks, 226 unmatched) and rendered below the real
 * last message forever. Callers therefore also pass the FULL history as a
 * second, ID-ONLY evidence source: msgId/toolUseId presence anywhere in history
 * promotes a block (ids are globally unique — no cross-turn coincidence risk),
 * while verbatim-content fallback stays delta-scoped (identical short texts DO
 * recur across turns; matching them against all of history would wrongly claim
 * an old twin for a new block).
 *
 * SUBAGENT LANE (inc-1783612454903 bg, inc-1783746028392 sync — the bulk of
 * the 226): blocks with parentToolUseId stream from an Agent whose transcript
 * persists to a SEPARATE subagents/agent-<id>.jsonl — their twins never appear
 * in THIS session's history, so twin-evidence is structurally impossible.
 * Their archival proof is the parser-stamped bgTaskFinished on the parent
 * Agent/Task tool (from a <task-notification> line for background agents, or
 * from a persisted tool_result for sync run_in_background:false agents — see
 * session-history.ts). A lane block whose parent is finished is promoted (its
 * content stays viewable via the Agent box, which lazy-loads the subagent
 * transcript); a lane block whose parent is still running is kept SILENTLY
 * (live agent — not a divergence bug, so it is neither logged as unmatched
 * nor allowed to block pure-UI GC).
 */

import { bornAtOf, isPendingPermissionBlock, type StreamingBlock } from '@/stream/stream-reducer';
import type { SessionHistoryMessage } from '@/types/session';
import { sendUuidsOfRow } from '@/utils/send-uuids';

/** Build the set of evidence keys present in a batch of persisted messages. */
export interface DeltaEvidence {
  toolUseIds: Set<string>;
  /** Multiset of text/thinking contents: for each content, the `timestamp` of every row still
   *  claimable, in row order (one string; a list only when several rows have the same words). A
   *  block claims one by its own birth (claimText); a time is parsed only then. */
  texts: Map<string, string | string[]>;
  /** The live turn's rows the page read below its watermark (turnRowsBelow), and which of them
   *  this pass has claimed: only a block with a birth may claim one, and only by that birth. */
  turn?: { pool: TurnPool; used?: Map<string, Set<number>> };
  /** msgIds of delta messages carrying text. A SET, not a multiset: one message
   *  id may claim MANY streaming blocks (text split across tool calls streams as
   *  several blocks of the same msgId; history collapses them into one message). */
  textMsgIds: Set<string>;
  /** msgIds of delta messages carrying thinking. Separate from textMsgIds so a
   *  thinking block is only id-removed when history actually PRESERVED thinking
   *  (it is frequently redacted) — otherwise id-removal would vanish the
   *  streamed reasoning with no persisted replacement to render. */
  thinkingMsgIds: Set<string>;
  /** msgIds of persisted SYSTEM rows. For system lines the parser writes the
   *  CLI's own line uuid as msgId, and the emitter stamps the same uuid on the
   *  streamed notice — so a notice absorbs on exact id like any other block.
   *  Kept in its OWN namespace: a text/tool row carrying the same id must never
   *  claim a notice, or one event could hide another. */
  systemMsgIds: Set<string>;
  /** toolUseIds of Agent/Task tools whose subagent run is PROVEN over. The
   *  parser stamps bgTaskFinished from a <task-notification> line (background
   *  agents) or from a persisted tool_result on an explicit
   *  run_in_background:false call (sync agents block their turn, so a result
   *  can only exist post-run — and they never get a notification;
   *  inc-1783746028392). A subagent-lane block whose parentToolUseId is here
   *  is archived-elsewhere → promotable. */
  finishedBgParents: Set<string>;
  /** Ids a persisted USER row is known by (its msgId, and the uuid a mid-turn
   *  `queue-…` row was sent under): the twin of a taken-line marker. */
  userLineIds: Set<string>;
}

/** Tool names that anchor a subagent lane in the STREAMING view (kept in sync
 *  with stream/group-blocks.ts GROUPABLE_STREAM_TOOLS and the parser's
 *  GROUPABLE_TOOL_NAMES — all three must agree on what "lane parent" means). */
const GROUPABLE_STREAM_PARENTS = new Set(['Task', 'Agent']);

export function buildDeltaEvidence(delta: SessionHistoryMessage[], withTexts = true): DeltaEvidence {
  const toolUseIds = new Set<string>();
  const texts = new Map<string, string | string[]>();
  const textMsgIds = new Set<string>();
  const thinkingMsgIds = new Set<string>();
  const systemMsgIds = new Set<string>();
  const finishedBgParents = new Set<string>();
  const userLineIds = new Set<string>();
  const bump = (s: string, at: string) => {
    const held = texts.get(s);
    if (held === undefined) texts.set(s, at);
    else if (typeof held === 'string') texts.set(s, [held, at]);
    else held.push(at);
  };
  // Recurses into tools[].childMessages: history grouping (groupInlineChildren)
  // moves inline-subagent messages OUT of the flat list and under their parent
  // Agent/Task tool. Without walking them, streamed subagent blocks never find
  // a twin and are kept forever ("98 completed block(s) had no delta twin").
  const walk = (msgs: SessionHistoryMessage[]) => {
    for (const m of msgs) {
      // A system row is a notice, never a twin for text/tool content — but it
      // IS the twin of the streamed notice that announced the same CLI line.
      if (m.role === 'system') {
        if (m.msgId) systemMsgIds.add(m.msgId);
        continue;
      }
      for (const u of sendUuidsOfRow(m)) userLineIds.add(u);
      if (withTexts) {
        // A row read from an old cache may lack its time: '' (undated, claimable by any block).
        const at = m.timestamp ?? '';
        if (m.text) bump(m.text, at);
        if (m.thinking) bump(m.thinking, at);
      }
      if (m.msgId && m.text) textMsgIds.add(m.msgId);
      if (m.msgId && m.thinking) thinkingMsgIds.add(m.msgId);
      if (m.tools) {
        for (const t of m.tools) {
          if (t.toolUseId) toolUseIds.add(t.toolUseId);
          if (t.toolUseId && t.bgTaskFinished) finishedBgParents.add(t.toolUseId);
          if (t.childMessages?.length) walk(t.childMessages);
        }
      }
    }
  };
  walk(delta);
  return { toolUseIds, texts, textMsgIds, thinkingMsgIds, systemMsgIds, finishedBgParents, userLineIds };
}

/** ID-ONLY evidence over the FULL history (terminal-state cleanup). Content
 *  multiset deliberately left EMPTY: identical short texts recur across turns,
 *  so content-matching against all of history could claim an old twin for a
 *  new block. Ids are globally unique — safe at any scope. */
export function buildIdOnlyEvidence(messages: SessionHistoryMessage[]): DeltaEvidence {
  return buildDeltaEvidence(messages, false);
}

/**
 * How much older than a block's birth a row with its words may be and still be its twin by content.
 *
 * The two times come from different machines. A row's `timestamp` is written by the host the
 * session runs on (Claude Code's own clock, a remote host for a remote session). A block's birth is
 * the Walnut server's clock: its own, exact, for a block that came in the server's snapshot
 * (src/web/session-stream-buffer.ts StreamSnapshot.births); as this tab estimates it for a block
 * the tab opened from a delta (utils/server-clock.ts: the browser's clock corrected by the skew the
 * host status frames measure; the browser's own clock until the first frame, so a browser clock
 * far ahead of the server's before then stamps births late). The row is written after the block's
 * first delta streamed, so on equal clocks it is never older; the slack covers the clocks'
 * difference. Same reasoning and value as components/sessions/optimistic-dedup.ts
 * BUBBLE_CLOCK_SLACK_MS (a sent bubble and its row).
 *
 * Kept small: a row with the same words written before the block by more than this (a turn written
 * while the laptop slept, read back by the reread after the wake; an "ok" from two minutes ago) is
 * not its twin and does not hide it. The cost: a session host whose clock is behind by more than
 * this loses the content claim, and its id-less block shows beside its row (twice, never hidden);
 * a block with a msgId is still absorbed by its id when its row lands.
 */
export const ROW_CLOCK_SLACK_MS = 10_000;

/** Try to claim a text/thinking block's content from the multiset (consumes one row). A block that
 *  knows its birth only takes a row not older than it by more than ROW_CLOCK_SLACK_MS (or a row with
 *  no time); a block with no birth (an older server's snapshot, a copy made outside the reducer)
 *  takes the first row, as before. Only a block with a birth may take one of the turn's rows below
 *  the watermark (turnTexts). */
function claimText(ev: DeltaEvidence, content: string, bornAt: number | undefined): boolean {
  const floor = bornAt === undefined ? undefined : bornAt - ROW_CLOCK_SLACK_MS;
  // The turn's rows below the watermark first: they were written before the ones past it, and a
  // block takes the oldest row it may (as within one pool).
  if (floor !== undefined && ev.turn !== undefined && claimFromTurn(ev.turn, content, floor)) return true;
  return claimFrom(ev.texts, content, floor);
}

/** claimFrom over the turn's pool, which is shared by every pass over the same history (memoized):
 *  a claim is noted in this pass's `used`, never taken out of the pool. */
function claimFromTurn(turn: NonNullable<DeltaEvidence['turn']>, content: string, floor: number): boolean {
  const times = turn.pool.texts.get(content);
  if (times === undefined) return false;
  const used = turn.used?.get(content);
  for (let k = 0; k < times.length; k++) {
    if (used?.has(k) || !rowNotOlder(times[k], floor)) continue;
    if (used) used.add(k);
    else (turn.used ??= new Map()).set(content, new Set([k]));
    return true;
  }
  return false;
}

function claimFrom(texts: Map<string, string | string[]>, content: string, floor: number | undefined): boolean {
  const held = texts.get(content);
  if (held === undefined) return false;
  if (typeof held === 'string') {
    if (!rowNotOlder(held, floor)) return false;
    texts.delete(content);
    return true;
  }
  for (let k = 0; k < held.length; k++) {
    if (!rowNotOlder(held[k], floor)) continue;
    held.splice(k, 1);
    if (held.length === 0) texts.delete(content);
    return true;
  }
  return false;
}

/** The live turn's rows below the watermark, as content evidence (turnRowsBelow). Read only. */
export interface TurnPool {
  texts: Map<string, string[]>;
  lengths: Set<number>;
}

/** One pool per history array (a new array per fetch), for the watermark and floor it was read for. */
const turnPools = new WeakMap<readonly SessionHistoryMessage[], { end: number; floor: number; pool: TurnPool | undefined }>();

/**
 * The live turn's rows that sit below the watermark: a page that did not see the turn begin (it
 * was reloaded, or opened, mid-turn) set its watermark at the history it first read, so the rows
 * the turn wrote before then are below it, and their blocks (from the server's snapshot) showed
 * beside them. With a birth, a row is the turn's when it is not older than the turn's first block's
 * birth minus the slack. Read back from the watermark, stopping at the first row that is older,
 * undated, or the person's own (the turn begins at an ask; below the watermark the rows are in the
 * order they were written), so the previous turn's last words and the ask itself never enter it.
 * Undefined when there are none. Every page asks; on one that saw the turn begin, the row below
 * the watermark is the ask or older, and nothing is read. Memoized per history array.
 */
export function turnRowsBelow(
  messages: readonly SessionHistoryMessage[], watermark: number, blocks: readonly StreamingBlock[], completedLen: number,
): TurnPool | undefined {
  if (watermark <= 0) return undefined;
  // The turn's first words: its first text or thinking block (no birth there, no pool).
  let birth: number | undefined;
  for (let i = Math.max(0, completedLen); i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'text' || b.type === 'thinking') { birth = bornAtOf(b); break; }
  }
  if (birth === undefined) return undefined;
  const floor = birth - ROW_CLOCK_SLACK_MS;
  const end = Math.min(watermark, messages.length);
  const held = turnPools.get(messages);
  if (held && held.end === end && held.floor === floor) return held.pool;
  let i = end;
  while (i > 0 && messages[i - 1].role !== 'user' && rowTime(messages[i - 1].timestamp ?? '') >= floor) i--;
  let pool: TurnPool | undefined;
  if (i < end) {
    const texts = buildDeltaEvidence(messages.slice(i, end) as SessionHistoryMessage[]).texts;
    const lists = new Map<string, string[]>();
    const lengths = new Set<number>();
    for (const [text, at] of texts) {
      lists.set(text, typeof at === 'string' ? [at] : at);
      lengths.add(text.length);
    }
    pool = { texts: lists, lengths };
  }
  turnPools.set(messages, { end, floor, pool });
  return pool;
}

/** A row's time is not before the floor (no floor, or a row with no readable time: it is). */
function rowNotOlder(timestamp: string, floor: number | undefined): boolean {
  if (floor === undefined) return true;
  return !(rowTime(timestamp) < floor);
}

/** Row times, each parsed once: the render filter runs on every render while a turn streams, over
 *  the same rows each time, and a Date.parse per claim made it 10% slower on a 3000-row chat
 *  (measured 2026-12-19). Emptied whole when it reaches its bound. */
const rowTimes = new Map<string, number>();
function rowTime(timestamp: string): number {
  let at = rowTimes.get(timestamp);
  if (at === undefined) {
    if (rowTimes.size >= 4_096) rowTimes.clear();
    at = Date.parse(timestamp);
    rowTimes.set(timestamp, at);
  }
  return at;
}

/** The lengths of the evidence texts still claimable: a join-run can only
 *  claim a text of its own length. */
function textLengthsOf(ev: DeltaEvidence): Set<number> {
  const lengths = new Set<number>();
  for (const text of ev.texts.keys()) lengths.add(text.length);
  if (ev.turn) for (const n of ev.turn.pool.lengths) lengths.add(n);
  return lengths;
}

export interface AbsorbedResult {
  /** Indices of blocks proven absorbed by persisted history (safe to hide/remove). */
  absorbed: Set<number>;
  /** Diagnostics: content-divergence or missing twins that were NOT absorbed (bugs to surface). */
  unmatched: Array<{ index: number; kind: string; reason: string }>;
}

/**
 * Core matching pass: which streaming blocks have a persisted twin?
 *
 * Returns INDICES rather than a filtered array so callers choose the policy:
 *  · promoteCompletedBlocks (below) — destructive removal at turn boundaries
 *  · stream/render-filter.ts — NON-destructive render-time hiding (blocks stay
 *    in state; the same proof just stops rendering them)
 *
 * @param blocks       current streaming blocks
 * @param delta        persisted messages that just arrived (content + id evidence)
 * @param boundary     blocks[boundary..] are a live turn — content matching never
 *                     reaches past it. Pass blocks.length to inspect everything
 *                     (id matches stay safe at any scope; ids are unique).
 * @param fullEvidence optional ID-ONLY evidence over the FULL history
 *                     (buildIdOnlyEvidence) — catches twins persisted before the
 *                     delta window + finished-background-agent lanes.
 * @param finishedAgentIds server-transported orphan finished-agent toolUseIds
 *                     (inc-1786496042099): NESTED agents' tool_use lines never
 *                     reach the canonical JSONL, so no history row can carry
 *                     their id — but the canonical <task-notification> proof
 *                     does. The parser ships those ids OUTSIDE the messages
 *                     array; here they count as finished-parent evidence
 *                     exactly like bgTaskFinished.
 */
export function computeAbsorbedIndices(
  blocks: readonly StreamingBlock[],
  delta: SessionHistoryMessage[],
  boundary: number,
  fullEvidence?: DeltaEvidence,
  finishedAgentIds?: ReadonlySet<string>,
  turnPool?: TurnPool,
): AbsorbedResult {
  const absorbed = new Set<number>();
  const unmatched: AbsorbedResult['unmatched'] = [];
  if (blocks.length === 0) return { absorbed, unmatched };
  const ev = buildDeltaEvidence(delta);
  if (turnPool) ev.turn = { pool: turnPool };
  const full = fullEvidence;
  // Only blocks before the boundary are eligible; a live turn's blocks
  // (index >= boundary) are structurally excluded so a delta can never reach
  // into the current turn.
  const bound = Math.min(Math.max(boundary, 0), blocks.length);

  // Track whether every matchable block in the eligible window found a twin —
  // pure-UI blocks are only GC'd when their turn's real content fully promoted.
  let allMatchableMatched = true;
  const pureUiIndices: number[] = [];
  let textLengths: Set<number> | undefined;

  // NESTED lanes (a subagent spawned its own Agent — inc-1786138083302): a
  // grandchild block's parentToolUseId is the nested Agent's tool_use id, but
  // archival proof (bgTaskFinished) only ever lands on the TOP-LEVEL parent —
  // the whole nested run persists into that one subagents/agent-<id>.jsonl.
  // Map each nested groupable tool_call to its own parent so lane checks can
  // walk any block's ancestry chain toward its top-level root (cycle-guarded).
  const laneParentOf = new Map<string, string>();
  for (const b of blocks) {
    if (b.type === 'tool_call' && b.parentToolUseId && GROUPABLE_STREAM_PARENTS.has(b.name)) {
      laneParentOf.set(b.toolUseId, b.parentToolUseId);
    }
  }
  // Finished-parent proof for a single id: bgTaskFinished on a history row
  // (delta or full scope), or a server-transported orphan finished-agent id
  // (nested agents have NO history row to stamp — see finishedAgentIds).
  const idFinished = (id: string): boolean =>
    ev.finishedBgParents.has(id) || full?.finishedBgParents.has(id) === true
    || finishedAgentIds?.has(id) === true;
  // A lane chain is finished when ANY id along it (starting pid → … → root) is
  // provably finished, not only the final root: when intermediate Agent
  // tool_call blocks are gone (streamed before page load / prior reset),
  // laneParentOf can't walk to the true top-level root — the chain stops at an
  // id no history row carries. A provably-finished INTERMEDIATE is sufficient:
  // its whole nested run archives into the top-level agent's transcript.
  const laneRootFinished = (pid: string): boolean => {
    let cur = pid;
    const seen = new Set<string>();
    while (true) {
      if (idFinished(cur)) return true;
      if (!laneParentOf.has(cur) || seen.has(cur)) return false;
      seen.add(cur);
      cur = laneParentOf.get(cur)!;
    }
  };

  for (let i = 0; i < bound; i++) {
    const b = blocks[i];
    if (absorbed.has(i)) continue; // claimed via a join-run

    // Subagent-lane marker. Twin matching still runs FIRST (sync inline agents
    // persist children into THIS session's history via tools[].childMessages —
    // those twins must keep matching). Only on a twin MISS does lane logic
    // apply: finished background parent → promotable without a twin (content
    // stays viewable via the Agent box, which lazy-loads the subagent
    // transcript); running parent → keep SILENTLY (expected state, not a
    // divergence — no unmatched log, no pure-UI GC veto).
    const laneParent = (b.type === 'text' || b.type === 'thinking' || b.type === 'tool_call')
      ? b.parentToolUseId : undefined;
    const laneFinished = laneParent != null && laneRootFinished(laneParent);

    if (b.type === 'tool_call') {
      // A GROUPABLE PARENT (Task/Agent, main lane) absorbs on its bare
      // toolUseId twin like any other tool_call, even while its lane children
      // are still live: the persisted Agent row IS the anchor from then on
      // (it renders at the spawn position and lazy-loads the subagent
      // transcript), and children of a hidden anchor are consumed by the
      // grouping layer, never re-boxed (stream/group-blocks.ts). The previous
      // design deferred the parent until its run was proven over so the live
      // children kept a labeled box — which put the SAME agent on screen
      // twice for the whole run (✓ history card + live box at the tail).
      if (b.toolUseId && (ev.toolUseIds.has(b.toolUseId) || full?.toolUseIds.has(b.toolUseId))) { absorbed.add(i); continue; }
      if (laneParent) {
        // Chain check starts at laneParent, NOT at this block's own id: a
        // nested Agent tool_call is one block of its top-level parent's run
        // and archives with it, so it is proven over exactly when the chain
        // above it is (inc-1785965937858). Its own children DO absorb on it
        // (their pid is this id).
        if (laneFinished) absorbed.add(i);
        continue;
      }
      if (b.toolUseId) { allMatchableMatched = false; unmatched.push({ index: i, kind: 'tool_call', reason: 'no toolUseId twin in delta' }); }
      continue;
    }
    if (b.type === 'text') {
      // Id match first (ACP dialect): the persisted message with this msgId has
      // landed — it supersedes every streaming block stamped with the same id.
      // Content equality is irrelevant here; divergence (truncation, '\n'-joins,
      // image-path rewriting) is exactly what the id was introduced to bypass.
      if (b.msgId && (ev.textMsgIds.has(b.msgId) || full?.textMsgIds.has(b.msgId))) { absorbed.add(i); continue; }
      if (claimText(ev, b.content, bornAtOf(b))) { absorbed.add(i); continue; }
      if (laneParent) {
        // Lane text never participates in a main-lane join-run (a subagent's
        // text joined with main text would never match history anyway).
        if (laneFinished) absorbed.add(i);
        continue;
      }
      // Join-run fallback: the history producer (session-history.ts) collapses a
      // message's multiple text parts into ONE string joined by '\n' — even when
      // tool_use blocks sat between them. Streaming kept them as separate blocks,
      // so the exact claim above fails for every multi-text-block message. Try
      // claiming the '\n'-join of this block with the FOLLOWING text blocks in
      // the window (skipping non-text blocks, which match by their own keys —
      // and lane text, which belongs to a different conversation entirely).
      // The join is built only when some persisted text has its exact length:
      // this pass runs on every render of a streaming column, and joining every
      // unmatched block with up to 7 followers each time was the page's largest
      // allocation while a turn streamed (about 30% of all bytes, measured
      // 2026-11-11), all of it garbage.
      const lengths = (textLengths ??= textLengthsOf(ev));
      const run = [b.content];
      const runIdx = [i];
      let runLen = b.content.length;
      let joined = false;
      for (let j = i + 1; j < bound && run.length < 8; j++) {
        const nb = blocks[j];
        if (nb.type !== 'text' || nb.parentToolUseId) continue;
        run.push(nb.content);
        runIdx.push(j);
        runLen += 1 + nb.content.length;
        // The run is one row, written after its first block began: that block's birth is the floor.
        if (lengths.has(runLen) && claimText(ev, run.join('\n'), bornAtOf(b))) {
          joined = true;
          break;
        }
      }
      if (joined) {
        for (const idx of runIdx) absorbed.add(idx);
        continue;
      }
      allMatchableMatched = false;
      unmatched.push({ index: i, kind: 'text', reason: 'content diverged from delta' });
      continue;
    }
    if (b.type === 'thinking') {
      // Id match only against messages whose persisted form KEPT thinking —
      // an id in textMsgIds alone means the thinking was redacted, and removing
      // the streamed copy would vanish it with nothing to replace it.
      if (b.msgId && (ev.thinkingMsgIds.has(b.msgId) || full?.thinkingMsgIds.has(b.msgId))) { absorbed.add(i); continue; }
      if (claimText(ev, b.content, bornAtOf(b))) { absorbed.add(i); continue; }
      if (laneFinished) { absorbed.add(i); continue; }
      // Thinking is frequently absent from persisted history (redacted); don't
      // flag as a bug, but keep it rather than blind-delete.
      continue;
    }
    // An UNANSWERED permission / AskUserQuestion card is not stale UI: the CLI
    // is blocked on the human, and history can never supersede it (the
    // tool_use row it sits next to persisted BEFORE the ask). GC'ing it with
    // the rest of a fully-matched window hid the question the moment a user
    // opened a session that had been waiting >5 min: the server's stale-
    // running rule reported isStreaming=false, the live-tail guard dropped
    // away, and the card vanished until the 60s re-emit re-added it
    // (2026-09-16). Only a settled card is a pure-UI GC candidate.
    if (isPendingPermissionBlock(b)) continue;
    // A notice carrying the CLI line's uuid has REAL evidence, so it absorbs on
    // its own id instead of waiting for the whole window to match. Compaction is
    // why this matters: it REWRITES history, so the blocks streamed before the
    // boundary permanently lose their twins, allMatchableMatched never goes true
    // again, and the pure-UI path could never collect the compaction notice — it
    // sat on screen beside its own persisted twin for the rest of the session
    // (2026-09-21: "Context compacted" rendered twice around the summary row).
    // A taken-line marker draws nothing: its twin is the user row of that line.
    if (b.type === 'user_line') {
      if (ev.userLineIds.has(b.uuid) || full?.userLineIds.has(b.uuid)) absorbed.add(i);
      else pureUiIndices.push(i);
      continue;
    }
    if (b.type === 'system' && b.uuid
      && (ev.systemMsgIds.has(b.uuid) || full?.systemMsgIds.has(b.uuid))) {
      absorbed.add(i);
      continue;
    }
    // Pure-UI block (settled permission/system): no possible twin; GC below
    // iff its whole window matched.
    pureUiIndices.push(i);
  }

  // Second pass: GC pure-UI blocks in the eligible window IFF all matchable content
  // in that window promoted (turn is fully archived, the UI block is truly stale).
  // `absorbed.size > 0` is a vacuous-truth guard, not an optimization: with an
  // empty delta and no id hits, allMatchableMatched stays true having proven
  // NOTHING — without positive evidence that the archive advanced, pure-UI
  // blocks must survive (blind GC on empty evidence was a vanish root cause).
  if (allMatchableMatched && absorbed.size > 0) {
    for (const i of pureUiIndices) absorbed.add(i);
  }

  return { absorbed, unmatched };
}

export interface PromoteResult {
  /** Blocks to keep (live turn + anything without a twin). Same-reference when unchanged. */
  kept: StreamingBlock[];
  /** How many blocks were removed (session-cache GC shifts its completedLen
   *  merge boundary down by this much). */
  removed: number;
  /** Diagnostics: content-divergence or missing twins that were NOT deleted (bugs to surface). */
  unmatched: Array<{ index: number; kind: string; reason: string }>;
}

/**
 * Promote (remove) streaming blocks that now have a persisted twin in `delta`.
 * Destructive wrapper over computeAbsorbedIndices — see its doc for parameters.
 */
export function promoteCompletedBlocks(
  blocks: StreamingBlock[],
  delta: SessionHistoryMessage[],
  completedLen: number,
  fullEvidence?: DeltaEvidence,
  finishedAgentIds?: ReadonlySet<string>,
): PromoteResult {
  const { absorbed, unmatched } = computeAbsorbedIndices(blocks, delta, completedLen, fullEvidence, finishedAgentIds);
  const archivedRetries = new Set<string>();
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if (absorbed.has(i) && block.type === 'system' && block.variant === 'error'
      && block.replacesMsgId && block.detail && block.uuid
      && (fullEvidence?.systemMsgIds.has(block.uuid) || delta.some(row => row.role === 'system' && row.msgId === block.uuid))) {
      archivedRetries.add(block.replacesMsgId);
    }
  }
  // Retire the notice and its raw copies together, only after the detail is archived.
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    if ((block.type === 'text' || block.type === 'thinking') && !block.parentToolUseId
      && block.msgId && archivedRetries.has(block.msgId)) absorbed.add(i);
  }
  if (absorbed.size === 0) return { kept: blocks, removed: 0, unmatched };
  const kept = blocks.filter((_, i) => !absorbed.has(i));
  return { kept, removed: absorbed.size, unmatched: unmatched.filter(row => !absorbed.has(row.index)) };
}
