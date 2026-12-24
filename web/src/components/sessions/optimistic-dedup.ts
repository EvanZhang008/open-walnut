/**
 * Optimistic-message dedup against persisted history — extracted pure so the
 * window rules are unit-testable (same pattern as cache/snapshot-adoption.ts).
 *
 * Normal turn: scan only NEWLY APPEARED persisted messages
 * [prevMsgLen, messages.length) — scanning all history falsely matched a new
 * "hi" against an old "hi" (the original Pattern A bug).
 *
 * Shrink (messages.length < prevMsgLen): /compact (or file rotation) rewrote
 * history — 4792 messages became 438. The old window start points past the end
 * of the array, so the window is EMPTY FOREVER and delivered optimistic
 * bubbles can never match their persisted twins: they stay pinned at the
 * bottom, below newer content, in the wrong chronological order
 * (inc-1783472776601 "my message stuck at the bottom even after new input").
 * On shrink the whole rewritten array IS the new truth — scan all of it.
 * (An identical-text row from an older turn cannot consume the bubble when both
 * are dated: a row more than BUBBLE_CLOCK_SLACK_MS older than the bubble's
 * enqueue is never its twin. Only undated rows, or a bubble with no time, still
 * match by index alone; consumption is sticky, so such a match hides the bubble
 * for good, its Failed state too.)
 */

import { typedUserText } from '@open-walnut/history-injected-banner';
import { sendUuidsOfRow } from '@/utils/send-uuids';
import { isUnloadedAt, unloadedSpans, type GapSpan } from '@/utils/unloaded-rows';

/** Minimal shapes — structural, so the component's richer types just fit. */
interface PersistedLike {
  role: string;
  text: string;
  /** When the CLI wrote the row (its own clock). The time coordinate survives
   *  everything the index does not: a window swap, a shrink, a front insertion. */
  timestamp?: string;
  /** Server echo-claim binding (Phase 1, ACP dialect): the walnut `qm-…` id
   *  stamped onto the canonical user-echo line by bindEchoClaims(). When it
   *  matches an optimistic bubble's queueId, that bubble is consumed by EXACT
   *  id — immune to the text-window pitfalls below. */
  walnutMessageId?: string;
  /** Skill dumps / image metadata the CLI writes next to a prompt: never a prompt. */
  injected?: boolean;
  /** The transcript uuid of the user line, and (a line sent while a turn ran) the
   *  uuid it was sent under: either one equals a bubble's pre-assigned userUuid. */
  msgId?: string;
  sourceUuid?: string;
  /** The other sends Claude Code drained into this one line (its `mergedSendUuids`). */
  mergedUuids?: readonly string[];
}

interface OptimisticLike {
  text: string;
  status: string;
  /** When the send was enqueued: the server's `enqueuedAt` once known, else the
   *  client clock at send time. The bubble's row can only ever be AT OR AFTER
   *  this instant (minus clock slack), whatever index it lands at. */
  timestamp?: string;
  /** The session's launch prompt (see launchRowIndex). */
  launch?: boolean;
  /** With `launch`: the session is a fork (see forkLaunchRowIndex). */
  fork?: boolean;
  /** qm-… once the send RPC resolved; client tempId before that. */
  queueId?: string;
  /** Text the server actually enqueued, when it differs from `text` (image refs
   *  prepended). Persisted history echoes THIS, so it is the correct dedup key —
   *  see `dedupKeyOf`. */
  dedupText?: string;
  /** The uuid the CLI persists the line under (pre-assigned at send): exact proof
   *  once a history row carries it (`historyUuidsOf`). */
  userUuid?: string;
  /** The server reported the row undelivered (parked, batch failed): see `uuidProves`. */
  serverUndelivered?: boolean;
  parked?: boolean;
}

/**
 * Whether a history row carrying this bubble's uuid proves it delivered. Only
 * when the doubt is the CLIENT's (a send whose acknowledgement was lost, a
 * bubble still waiting for its delivery event). A row the SERVER reported
 * undelivered (parked: "Not answered ... Retry sends it again", or its batch
 * failed) can have its line in history (Claude Code read it, then its process
 * ended): its uuid there proves nothing, and settling it would hide the Retry.
 * Once the server's own delivery event marks such a bubble delivered (a Retry
 * went out), its line in history is that bubble's again.
 */
export function uuidProves(m: OptimisticLike): boolean {
  if (!m.userUuid || m.launch || m.parked) return false;
  return !m.serverUndelivered || m.status === 'delivered';
}

/**
 * The uuids history's user rows carry (sendUuidsOfRow: the line's own uuid, the
 * uuid a line taken mid-turn was sent under, and the sends merged into it). A
 * bubble whose userUuid is among them reached the CLI, whatever its send RPC
 * said: a send whose acknowledgement was lost shows "Send failed" while its line
 * and the answer are in history (2026-11-10).
 */
export function historyUuidsOf(messages: readonly PersistedLike[]): Map<string, number> {
  const at = new Map<string, number>();
  for (let i = 0; i < messages.length; i++) {
    for (const u of sendUuidsOfRow(messages[i])) if (!at.has(u)) at.set(u, i);
  }
  return at;
}

/**
 * The bubbles history proves delivered by their uuid, as delivered: a failed one
 * loses its error and Retry (a Retry would only ask for it again), a pending or
 * received one moves on. Returns the same array when nothing changes.
 */
export function settleShownByUuid<T extends OptimisticLike & { failedError?: string }>(
  optimistic: readonly T[],
  messages: readonly PersistedLike[],
): readonly T[] {
  if (!optimistic.some((m) => uuidProves(m) && m.status !== 'delivered')) return optimistic;
  const shown = historyUuidsOf(messages);
  let changed = false;
  const next = optimistic.map((m) => {
    if (!uuidProves(m) || m.status === 'delivered' || !shown.has(m.userUuid!)) return m;
    changed = true;
    const { failedError: _error, parked: _parked, ...rest } = m;
    return { ...rest, status: 'delivered' } as T;
  });
  return changed ? next : optimistic;
}

/**
 * Backward clock slack between a bubble's enqueue time and its row's timestamp:
 * a dated row more than this older than the bubble's enqueue is never its twin,
 * wherever it sits (below the turn watermark or past it).
 *
 * The two times come from different machines. The bubble's: the browser's clock
 * at send until the send RPC answers, then the Walnut server's `enqueuedAt`
 * (send-acceptance.ts acceptedBubble; a queue read and another tab's send carry
 * the server's too). The row's: the machine the session runs on. Claude Code
 * writes each JSONL line with its own host's clock (history-parse.ts reads it;
 * a line without one gets the parse time, which is later, never earlier); an ACP
 * engine's rows carry the time its worker journaled them, on that host
 * (acp-worker/journal.ts `ts: Date.now()`). Delivery puts the row AFTER the
 * enqueue (measured 0.3 to 0.5 s later on a remote host), so only the drift
 * between those machines can make it look earlier, and NTP keeps that under a
 * second.
 *
 * Kept SMALL on purpose: every second of slack is a second in which a row with the
 * same words that someone else wrote before the send (another device, the agent,
 * a turn written in the minutes before a wake) is taken for it and hides it. A
 * row that already stood for an earlier bubble never can, whatever the slack
 * (`claimed`). The text path is the fallback: nearly every send carries a
 * userUuid the CLI writes on its row, and an ACP row carries its walnutMessageId,
 * so the clock decides only for a send with neither (another tab's send, an ACP
 * send after a server restart dropped its echo claim). The cost, stated plainly:
 * a host clock more than this behind loses the text path for such a send, and
 * its bubble stays "Delivered" beside its own row (twice, never hidden) until a
 * later read brings a uuid or echo claim, or the panel reloads. Nothing else
 * removes it: session:batch-completed only rereads history.
 */
export const BUBBLE_CLOCK_SLACK_MS = 10_000;

/**
 * The key a row is remembered by once it stood for a bubble (`claimed`): its own
 * id and words, else its time and words. The words too, so a rewritten transcript
 * that reuses an id for another line (a lab's counter, an id scheme that restarts)
 * never keeps that line out: a collision would show its message twice for good.
 * Undated rows without an id have no stable key and are never remembered.
 */
export function dedupRowKey(row: { role: string; text: string; msgId?: string; timestamp?: string }): string | undefined {
  if (row.msgId) return `id:${row.msgId}:${row.text}`;
  if (row.timestamp) return `ts:${row.timestamp}:${row.text}`;
  return undefined;
}

function tsMs(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? undefined : ms;
}

/** The text to match against persisted history. Prefers the server-reported
 *  enqueued text (`dedupText`) over the user-visible `text`: with attachments the
 *  server prepends `[Images attached …]` + paths before handing the message to
 *  the CLI, so history's echo never equals what the user typed. Without this the
 *  bubble is unmatchable and stays pinned below newer content until a manual
 *  refresh (inc-1785091339102). */
function dedupKeyOf(m: OptimisticLike): string {
  return m.dedupText ?? m.text;
}
interface QueuedOptimisticLike extends OptimisticLike {
  queueId: string;
  /** A failed bubble's error, and whether the server parked its row. */
  failedError?: string;
  parked?: boolean;
}

/**
 * Where history holds a launch prompt: its first typed user row.
 *
 * A launch bubble cannot be matched by text or by window. Its text is the
 * human's words while the row may carry what Walnut wrapped around them (an
 * image preamble, a repair briefing, a spill pointer), and it can arrive after
 * the watermark has already moved past its row (a panel opened once the line had
 * landed). Position is exact instead: the CLI writes a session's launch prompt
 * before any other user line, so the first one IS it. -1 while none has landed.
 */
export function launchRowIndex(messages: readonly PersistedLike[]): number {
  return messages.findIndex((m) => m.role === 'user' && !m.injected && typedUserText(m.text).trim().length > 0);
}

/**
 * Where a FORK's history holds its launch prompt. The rows it inherited come first, so its row is
 * the first typed one of the fork's own part (`forkBoundaryIndex`, where the server joined the two).
 * A window of the fork's own transcript has no boundary (the copy the CLI made of the parent is in
 * it, its rows with the times they were first written): there it is the first typed row written after
 * the launch, else one within the clock slack before it that says the launch's words whole (a host's
 * clock a few seconds behind). Never any row within the slack: the parent may just have been asked.
 */
export function forkLaunchRowIndex(messages: readonly PersistedLike[], launch: { text: string; timestamp?: string }, forkBoundaryIndex?: number): number {
  const typed = (m: PersistedLike) => (m.role === 'user' && !m.injected ? typedUserText(m.text).trim() : '');
  // A boundary past the last row was not counted in these rows: it says nothing.
  if (forkBoundaryIndex !== undefined && forkBoundaryIndex <= messages.length) {
    return messages.findIndex((m, i) => i >= forkBoundaryIndex && typed(m).length > 0);
  }
  const floor = tsMs(launch.timestamp);
  if (floor === undefined) return -1;
  const since = (m: PersistedLike, ms: number) => (tsMs(m.timestamp) ?? -Infinity) >= ms;
  const after = messages.findIndex((m) => since(m, floor) && typed(m).length > 0);
  if (after >= 0) return after;
  const words = launch.text.trim();
  // Whole: alone, or below what Walnut put above it ("continue" is not "please continue").
  return messages.findIndex((m) => since(m, floor - BUBBLE_CLOCK_SLACK_MS) && (typed(m) === words || typed(m).endsWith(`\n${words}`)));
}

/** Window start for the dedup scan. Exported for direct edge-case tests. */
export function dedupScanStart(prevMsgLen: number, messagesLen: number): number {
  if (messagesLen < prevMsgLen) return 0; // shrink: rewritten history, scan all
  return Math.max(0, prevMsgLen);
}

/**
 * Filter out optimistic messages whose persisted twin appears in the scan
 * window. Multiset semantics: two optimistic "hi" consume two persisted "hi".
 * Failed messages are never consumed (the backend never got them).
 *
 * Evidence passes, strongest first — a bubble is hidden only when one of them
 * PROVES history absorbed it:
 *   1. id-exact: the bubble's pre-assigned uuid on a row, or the echo-claim
 *      `walnutMessageId` (any scope, can't false-match)
 *   2. per-bubble text multiset (by time and index, below)
 *   3. id-anchored merged run: the id-bound line's OWN text reconstructed as the
 *      join of that bubble + the following unproven ones (the production shape —
 *      bindEchoClaims stamps qmIds[0] only, so 2..N have no id of their own)
 *   4. text-only merged run: the join of a contiguous run of unproven bubbles
 *      against the windowed multiset (works even with no id evidence at all)
 *   5. in a stretch that is not loaded (utils/unloaded-rows.ts): a delivered
 *      bubble enqueued before the first loaded row, or inside a gap (by more than
 *      the clock slack), whose row therefore sits where nothing is loaded
 * Passes 2–4 reach a row by TIME for a bubble that knows its enqueue: a row not
 * older than it (minus BUBBLE_CLOCK_SLACK_MS), below the watermark or past it.
 * By INDEX alone only past the watermark, for an undated row or a bubble with no
 * time. The index window alone stranded a bubble whenever its row landed under a
 * watermark that had already moved, or the array was swapped for a tail window,
 * and it hid a new send behind an hours-old row with its words that a read after
 * a wake appended past the watermark.
 * A row stands for one bubble only, also across calls: one that proved a bubble
 * (any pass) is retired from the multisets, and with `claimed` it stays out after
 * that bubble left the list (sticky consumption), so a second send of the same
 * words waits for its own row.
 * No pass removes a bubble history does not account for: the failure direction
 * is a duplicate (a clock past the slack with no id evidence), never a vanished
 * or permanently pinned bubble, except where the evidence is ambiguous: an
 * undated row past the watermark, or a row with the same words someone else
 * (another device, the agent) wrote after the send, or up to the slack before it,
 * while its own row is still on the way.
 */
export function dedupeOptimisticMessages<T extends OptimisticLike>(
  optimistic: readonly T[],
  messages: readonly PersistedLike[],
  prevMsgLen: number,
  /** false when `messages` is a tail window with older rows unloaded: the
   *  launch row then sits before it (see launchRowIndex). `gaps`: stretches
   *  of the transcript missing from INSIDE `messages` (history-gap.ts). */
  { historyFromStart = true, gaps, claimed, forkBoundaryIndex }: {
    historyFromStart?: boolean;
    gaps?: readonly GapSpan[];
    /** Rows (dedupRowKey) that stood for a bubble an earlier call hid: never anyone's
     *  twin again. The keys of the rows this call takes are added. The caller keeps it
     *  as long as its sticky consumption (SessionChatHistory: per session view). */
    claimed?: Set<string>;
    /** Where a fork's own part begins in `messages`, when the server said so. */
    forkBoundaryIndex?: number;
  } = {},
): T[] {
  // This runs on every render of the timeline; with nothing to absorb there is
  // nothing to index, and that is the state a whale session sits in most of the time.
  if (optimistic.length === 0) return [];

  // Id-first evidence: persisted user lines stamped with walnutMessageId are the
  // server-confirmed echoes of EXACTLY those bubbles. Exact ids can't
  // false-positive, so scan ALL messages (no window needed) — this also makes
  // the consume immune to the shrink/window edge cases below.
  // The line's TEXT is kept too, not just the id: for a merged batch that text is
  // the whole run's join, and it is the ONLY evidence bubbles 2..N will ever get.
  const persistedIdText = new Map<string, string>();
  const persistedIdRow = new Map<string, number>();
  for (const [i, msg] of messages.entries()) {
    if (msg.role !== 'user' || !msg.walnutMessageId) continue;
    if (!persistedIdText.has(msg.walnutMessageId)) {
      persistedIdText.set(msg.walnutMessageId, msg.text);
      persistedIdRow.set(msg.walnutMessageId, i);
    }
  }

  // Uuid-first evidence: a bubble whose pre-assigned uuid a user row carries IS
  // that row, whatever its status (a send whose ack was lost too: its line reached
  // the CLI), unless the server reported it undelivered (`uuidProves`).
  // Exact, so no window; the row is retired from the text multisets below so it
  // can never account for a second bubble with the same words.
  // One uuid proves one bubble, but one row can prove several: a line Claude Code
  // merged from several queued sends carries each of their uuids (`mergedUuids`).
  // `uuidRowOf` keeps the row's index so pass 3 can extend a merged line to the
  // bubbles around it whose uuid the line does not list (inc-1794638780357).
  const uuidRows = historyUuidsOf(messages);
  const uuidProven = new Set<number>();
  const uuidClaimed = new Set<number>();
  const uuidTaken = new Set<string>();
  const uuidRowOf = new Map<number, number>();
  for (const [i, m] of optimistic.entries()) {
    const row = uuidProves(m) ? uuidRows.get(m.userUuid!) : undefined;
    if (row === undefined || uuidTaken.has(m.userUuid!)) continue;
    uuidProven.add(i);
    uuidClaimed.add(row);
    uuidTaken.add(m.userUuid!);
    uuidRowOf.set(i, row);
  }

  const scanStart = dedupScanStart(prevMsgLen, messages.length);
  // The oldest instant any bubble on screen could have a row at. Rows below the
  // watermark that are older than this can prove nothing, so they are never
  // indexed: in a whale session that is nearly all of them.
  let minFloorMs: number | undefined;
  for (const m of optimistic) {
    const ms = tsMs(m.timestamp);
    if (ms !== undefined && (minFloorMs === undefined || ms < minFloorMs)) minFloorMs = ms;
  }
  const datedCutoffMs = minFloorMs === undefined ? undefined : minFloorMs - BUBBLE_CLOCK_SLACK_MS;
  // Walnut PREPENDS machine banners to some sends ("[Conversation context]…",
  // lane-turn.ts), so the persisted echo is banner + typed text while the bubble
  // holds only what the human typed — no text pass can ever match it. The id path
  // above covers the normal delivery, but it is the ONLY thing that does, and the
  // registry is in-memory: a server restart drops the claim and this used to leave
  // the user looking at two copies of their own message.
  //
  // So each banner-carrying row is ALSO indexed by its peeled text, as an ALIAS of
  // the key it already lives under — never as a second entry. Consuming through the
  // alias decrements the row's own count, so one persisted row still accounts for
  // exactly one bubble, which is the multiset invariant every pass below rests on.
  // For a row with no banner the peel is identical to the text, `peeledToRaw` stays
  // empty, and dedup behaves byte-for-byte as it did before.
  //
  // Two multisets, one per coordinate. `windowed` holds the rows at or past the
  // index watermark (the turn's own rows). `dated` holds the rows BEFORE it, each
  // with its timestamp, for bubbles that know when they were enqueued: a row that
  // landed below the watermark is still that bubble's twin when it is not older
  // than the enqueue. The watermark moves on a turn start and is re-seeded on a
  // window swap, and both have stranded rows under it while their bubbles stayed
  // "Delivered" at the bottom of the timeline (inc-1790922678361: a server restart
  // mid-turn swapped the array for a tail window). A row can only be consumed once
  // whichever multiset it sits in.
  // The same clock rule holds past the watermark: the read after a wake appends the
  // turns written while the laptop slept there (the watermark was seeded at the
  // first, shorter read), hours old, and a message sent with the words of one of
  // them was taken for it and hidden (2026-12-16). Only an undated row past the
  // watermark still matches by index alone.
  // Each entry keeps its row index, so the row a bubble took can be remembered
  // (`claimed`) and the launch and id-bound rows can be retired by index.
  type RowAt = { i: number; ms: number | undefined };
  const windowedRows = new Map<string, RowAt[]>();
  const datedRows = new Map<string, RowAt[]>();
  const peeledToRaw = new Map<string, string[]>();
  const push = (rows: Map<string, RowAt[]>, t: string, entry: RowAt) => {
    const list = rows.get(t);
    if (list) list.push(entry);
    else rows.set(t, [entry]);
  };
  const wasClaimed = (i: number): boolean => {
    if (!claimed?.size) return false;
    const key = dedupRowKey(messages[i]);
    return key !== undefined && claimed.has(key);
  };
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role !== 'user' || uuidClaimed.has(i)) continue;
    const t = messages[i].text;
    const ms = tsMs(messages[i].timestamp);
    if (i >= scanStart) {
      if (wasClaimed(i)) continue;
      push(windowedRows, t, { i, ms });
    } else {
      if (datedCutoffMs === undefined) continue; // no bubble carries a clock: index only
      if (ms === undefined || ms < datedCutoffMs) continue; // undated or too old to be anyone's twin
      if (wasClaimed(i)) continue;
      push(datedRows, t, { i, ms });
    }
    const peeled = typedUserText(t);
    // A banner-ONLY row peels to '' — it holds nothing a human typed, so it must
    // never be able to account for a bubble.
    if (peeled && peeled !== t) {
      const raws = peeledToRaw.get(peeled);
      if (raws) { if (!raws.includes(t)) raws.push(t); }
      else peeledToRaw.set(peeled, [t]);
    }
  }

  /** Whether a row of this time can be the twin of a bubble enqueued at `floorMs`. */
  const notOlder = (ms: number | undefined, floorMs: number) => ms !== undefined && ms >= floorMs - BUBBLE_CLOCK_SLACK_MS;
  /**
   * Take one row of exactly this raw text from the windowed multiset: for a bubble
   * with a time, a row not older than it (BUBBLE_CLOCK_SLACK_MS) or an undated one;
   * for a bubble without, any. Returns the row's index, or -1.
   */
  const takeWindowed = (raw: string, floorMs?: number): number => {
    const list = windowedRows.get(raw);
    if (!list) return -1;
    const k = floorMs === undefined ? (list.length > 0 ? 0 : -1)
      : list.findIndex((r) => r.ms === undefined || notOlder(r.ms, floorMs));
    return k < 0 ? -1 : list.splice(k, 1)[0]!.i;
  };
  /** Take one row of this raw text below the watermark, not older than `floorMs` (minus slack). */
  const takeDated = (raw: string, floorMs: number): number => {
    const list = datedRows.get(raw);
    if (!list) return -1;
    const k = list.findIndex((r) => notOlder(r.ms, floorMs));
    return k < 0 ? -1 : list.splice(k, 1)[0]!.i;
  };
  /** Retire this very row from whichever multiset holds it (the launch row, an id-bound row). */
  const retireRow = (i: number) => {
    const rows = i >= scanStart ? windowedRows : datedRows;
    const list = rows.get(messages[i].text);
    const k = list?.findIndex((r) => r.i === i) ?? -1;
    if (list && k >= 0) list.splice(k, 1);
  };

  /**
   * Take one persisted row matching `key`, by its own text or via a banner peel.
   * A bubble with a time takes only a row not older than it (minus the clock
   * slack), below the watermark or past it; past it an undated row qualifies too,
   * by index. A bubble without a time takes any row past the watermark.
   * The rows below the watermark are tried first: taking one leaves the window for
   * a later bubble whose own row may only be there. Returns the row's index, or -1
   * when none can account for it: the caller must then leave the bubble on screen.
   */
  const takeText = (key: string, floorMs?: number): number => {
    const raws = [key, ...(peeledToRaw.get(key) ?? [])];
    if (floorMs !== undefined) {
      for (const raw of raws) { const i = takeDated(raw, floorMs); if (i >= 0) return i; }
    }
    for (const raw of raws) { const i = takeWindowed(raw, floorMs); if (i >= 0) return i; }
    return -1;
  };

  // Pass 1 — per-bubble evidence. `state[i]` records WHICH evidence proved bubble
  // i, so the merged-run passes below know what is still open and what an
  // id-bound line can anchor. 'open' = nothing proved it yet (⇒ stays rendered).
  type Evidence = 'failed' | 'uuid' | 'id' | 'text' | 'window' | 'open';
  const state: Evidence[] = [];
  const idLine: Array<string | undefined> = [];
  /** The rows that proved a bubble here, and which bubble: remembered in `claimed` at the end. */
  const tookRows: Array<{ row: number; by?: number }> = [];
  const floorOf = (m: OptimisticLike): number | undefined => tsMs(m.timestamp);
  for (const [by, row] of uuidRowOf) tookRows.push({ row, by });

  // Launch prompt: absorbed by position (launchRowIndex), and that row is retired
  // from the multisets FIRST, so a later send with the same words cannot be
  // hidden by the launch's row while its own is still on the way. A tail
  // window's first user row is some later message: the launch row is above the
  // window, and the panel's Initial Prompt row stands for it.
  const launchAt = optimistic.findIndex((m) => m.launch && m.status !== 'failed');
  // A fork's message is looked for below what it inherited, in a window too: the rows above the
  // window are its parent's, so a window that does not hold its row proves nothing (only one that
  // begins after the launch does, pass 5).
  const launch = launchAt >= 0 ? optimistic[launchAt] : undefined;
  const launchFound = !launch ? -1
    : launch.fork ? forkLaunchRowIndex(messages, launch, forkBoundaryIndex)
      : historyFromStart ? launchRowIndex(messages) : -1;
  // A row a bubble's uuid already claimed is that bubble's, never the launch's.
  const launchRow = uuidClaimed.has(launchFound) ? -1 : launchFound;
  if (launchRow >= 0) { retireRow(launchRow); tookRows.push({ row: launchRow, by: launchAt }); }
  const launchAbsorbed = (!historyFromStart && !launch?.fork) || launchRow >= 0;

  // The exact evidence first, for every bubble, so the rows it names are out of the
  // multisets before any text match runs.
  const byText: number[] = [];
  for (const [i, m] of optimistic.entries()) {
    idLine.push(undefined);
    if (uuidProven.has(i)) { state.push('uuid'); continue; }
    const line = m.queueId ? persistedIdText.get(m.queueId) : undefined;
    // The row its echo claim names is this bubble's: out of the multisets, as a
    // uuid-proven row is, so it cannot stand for a later bubble with its words.
    // A failed bubble's too (parked: the CLI journaled the line, then its process
    // ended): it stays on screen with its Retry, and its row is not anyone else's.
    const idRow = line !== undefined ? persistedIdRow.get(m.queueId!)! : -1;
    if (idRow >= 0) retireRow(idRow);
    if (m.status === 'failed') { state.push('failed'); continue; }
    if (m.launch) { state.push(i === launchAt && launchAbsorbed ? 'text' : 'open'); continue; }
    if (line !== undefined) {
      // For a merged line it is the whole batch's, proved below (pass 3).
      tookRows.push({ row: idRow, by: i });
      state.push('id');
      idLine[i] = line;
      continue;
    }
    state.push('open');
    byText.push(i);
  }
  // Then the text, in the order the sends were enqueued: the CLI takes the queue first
  // come first served, so the earliest send is the one a row with its words is from.
  // A Retry re-enqueues a send (its bubble takes the new enqueuedAt) behind the ones
  // sent since, and taking the list's order instead gave the retried bubble a later
  // send's row and hid it until its own came. A bubble without a time goes last: it
  // can take any row past the watermark, so it takes what the dated ones leave.
  const floors = byText.map((i) => floorOf(optimistic[i]) ?? Number.POSITIVE_INFINITY);
  const order = byText.map((_, k) => k).sort((x, y) => floors[x]! - floors[y]! || x - y);
  for (const k of order) {
    const i = byText[k]!;
    const row = takeText(dedupKeyOf(optimistic[i]), floorOf(optimistic[i]));
    if (row >= 0) { tookRows.push({ row, by: i }); state[i] = 'text'; }
  }

  // ── Merged-batch passes (inc-1785888617044) ──
  // Several sends queued during one turn are drained by the CLI into a SINGLE
  // prompt, so history holds ONE user line = the messages joined together. No
  // individual bubble's text equals that line, and only qmIds[0] gets a
  // walnutMessageId — so pass 1 proves NOTHING for the rest and they stayed
  // pinned at the bottom forever (3 stuck bubbles, exactly reproduced).
  // Separators: '\n' is the CLI's own queue-drain form (the observed one); '\n\n'
  // is walnut's delivery form — accept both, cheapest possible over-coverage.
  // Run cap and the '\n' rule mirror the block-side join-run in promote-blocks.ts.
  const SEPARATORS = ['\n', '\n\n'];
  const MAX_RUN = 8;

  // Pass 3 — anchored run. The bound line IS the merged prompt, so reconstructing
  // it exactly from a contiguous run of open bubbles next to the anchor is
  // server-grade proof for the whole run. Two anchors, each extended only the way
  // its line is written:
  //  - the echo-claim id: bindEchoClaims stamps qmIds[0], so the run FOLLOWS it;
  //  - the line's uuid: Claude Code writes a merged line under its LAST send's uuid
  //    (`mergedSendUuids` lists the others), so the run PRECEDES it. A row that
  //    lists them proved every member by uuid already and is never extended; one
  //    that does not (a parse or host daemon older than `mergedUuids`) proves the
  //    bubbles before it by the join, never one after it: a send typed after the
  //    line with the same words ("ok" after "ok\nok") is live and must stay.
  // inc-1794638780357: the uuid proved the last bubble and retired the line, and
  // the first stayed "Delivered ✓" under five later messages. Without this the
  // batch's other bubbles are orphaned forever.
  //
  // The id-bound line is out of the multisets already (pass 1 retired that very
  // row), so pass 4 cannot match the SAME persisted line again for a second,
  // identical batch whose messages are NOT in history yet. Verified: with 1 merged
  // line and 2 identical 3-message batches on screen, all 6 bubbles disappeared
  // instead of 3 while the line stayed in. One persisted line accounts for exactly
  // one batch. (A uuid-claimed row is out of the multisets too.)
  const joinsTo = (a: number, b: number, line: string): boolean => {
    const texts = optimistic.slice(a, b + 1).map(dedupKeyOf);
    return SEPARATORS.some(sep => texts.join(sep).trim() === line);
  };
  for (let i = 0; i < optimistic.length; i++) {
    if (state[i] === 'id') {
      const raw = idLine[i];
      const line = raw?.trim();
      if (!line || !line.includes('\n')) continue; // single-message echo — nothing to extend
      for (let j = i + 1; j < optimistic.length && j - i < MAX_RUN; j++) {
        if (state[j] !== 'open') break; // contiguity: a proven bubble ends the run
        if (!joinsTo(i, j, line)) continue;
        for (let k = i + 1; k <= j; k++) state[k] = 'id';
        break;
      }
      continue;
    }
    const rowAt = state[i] === 'uuid' ? uuidRowOf.get(i) : undefined;
    if (rowAt === undefined) continue;
    const row = messages[rowAt];
    if (row.mergedUuids?.length) continue; // every member named itself
    const line = row.text.trim();
    if (!line.includes('\n')) continue;
    // Members were all enqueued before the CLI wrote the line.
    const rowMs = tsMs(row.timestamp);
    for (let a = i - 1; a >= 0 && i - a < MAX_RUN; a--) {
      if (state[a] !== 'open') break;
      const ms = floorOf(optimistic[a]);
      if (rowMs !== undefined && ms !== undefined && ms > rowMs + BUBBLE_CLOCK_SLACK_MS) break;
      if (!joinsTo(a, i, line)) continue;
      for (let k = a; k < i; k++) state[k] = 'uuid';
      break;
    }
  }

  // Pass 4 — text-only run: no id survived (registry lost on restart, or the
  // claim never bound), so prove the batch from the multisets alone. The run's
  // floor is its FIRST bubble's enqueue: the merged line is written when the
  // batch is drained, after every member was enqueued.
  for (let i = 0; i < optimistic.length; i++) {
    if (state[i] !== 'open') continue;
    const texts = [dedupKeyOf(optimistic[i])];
    for (let j = i + 1; j < optimistic.length && texts.length < MAX_RUN; j++) {
      if (state[j] !== 'open') break;
      texts.push(dedupKeyOf(optimistic[j]));
      let hit = false;
      for (const sep of SEPARATORS) {
        // takeText, so a merged batch delivered behind a banner is provable too:
        // the row peels to the same join the bubbles reconstruct.
        const row = takeText(texts.join(sep), floorOf(optimistic[i]));
        if (row >= 0) { tookRows.push({ row, by: i }); hit = true; break; }
      }
      if (hit) {
        for (let k = i; k <= j; k++) state[k] = 'text';
        i = j; // resume scanning after this run
        break;
      }
    }
  }

  // Pass 5 — in a stretch that is not loaded (utils/unloaded-rows.ts): above the
  // window's first row, or in a gap inside it. The client often holds a tail
  // window (a cold read after a server restart is byte-bounded, and later deltas
  // only append), so no text pass can ever see such a row, and the bubble stayed
  // pinned under every later turn until a reload (which drops it, because the
  // server removed the queue row at delivery). The CLI writes the row within
  // moments of delivery, so a delivered bubble enqueued well before the stretch
  // ends is accounted for the way the launch bubble is, by position. Nothing else
  // qualifies: pending/received never reached the CLI and may have no row at all,
  // and among the loaded rows a missing one is a real mismatch that must stay visible.
  const spans = unloadedSpans(messages, historyFromStart, gaps);
  for (let i = 0; spans.length > 0 && i < optimistic.length; i++) {
    if (state[i] !== 'open' || optimistic[i].status !== 'delivered' || (optimistic[i].launch && !optimistic[i].fork)) continue;
    const ms = floorOf(optimistic[i]);
    if (ms !== undefined && isUnloadedAt(ms + BUBBLE_CLOCK_SLACK_MS, spans)) state[i] = 'window';
  }

  if (claimed) {
    for (const { row, by } of tookRows) {
      // A bubble hidden while it still had its client id (`temp-`, queue-reconcile.ts
      // isClientId) comes back under its qm- id once its send RPC answers, if that
      // lands before the caller's sticky set dropped it: its row must still be free
      // to hide it again.
      if (by !== undefined && optimistic[by].queueId?.startsWith('temp-')) continue;
      const key = dedupRowKey(messages[row]);
      if (key !== undefined) claimed.add(key);
    }
  }
  return optimistic.filter((_, i) => state[i] === 'failed' || state[i] === 'open');
}

// ── Phase 1 (ACP dialect): id-first batch consumption ────────────────────────
// SESSION_BATCH_COMPLETED / SESSION_MESSAGES_DELIVERED now carry the batch's
// `qm-…` messageIds. These pure helpers implement "exactly these bubbles" with
// the historical count semantics as fallback — extracted from useSessionSend so
// the window/no-loss rules stay unit-testable.

/**
 * Remove the bubbles a completed batch consumed.
 * Id path: remove exactly the id-matched bubbles, regardless of status — the id
 * is server proof of consumption even if the 'delivered' transition was missed.
 * Fallback (no ids, or none matched because bubbles still carry client tempIds):
 * remove the first `count` DELIVERED bubbles only (no-loss guard — a spurious
 * count can never delete a message the CLI never received).
 */
export function removeBatchMessages<T extends QueuedOptimisticLike>(
  optimistic: readonly T[],
  count: number,
  messageIds?: readonly string[],
): T[] {
  const idSet = new Set(messageIds ?? []);
  if (idSet.size > 0 && optimistic.some(m => idSet.has(m.queueId))) {
    return optimistic.filter(m => !idSet.has(m.queueId));
  }
  let remaining = count;
  return optimistic.filter(m => {
    if (m.status !== 'delivered') return true;
    if (remaining > 0) {
      remaining--;
      return false;
    }
    return true;
  });
}

/**
 * Mark the bubbles a delivery consumed as 'delivered'.
 *
 * With ids, exactly the bubbles they name, and nothing else: a FAILED one too
 * (a send the server could not confirm, which the CLI later reported taking),
 * losing its error and Retry, since a Retry would run it twice. An id no bubble
 * carries yet (its send RPC has not answered) is never guessed at by count: the
 * caller keeps it, and the bubble starts 'delivered' when it learns the id
 * (statusOnAdopt). Without ids (an older server), the first `count`
 * pending/received bubbles, as before.
 */
export function markDeliveredMessages<T extends QueuedOptimisticLike>(
  optimistic: readonly T[],
  count: number,
  messageIds?: readonly string[],
): T[] {
  const idSet = new Set(messageIds ?? []);
  if (idSet.size > 0) {
    return optimistic.map(m => {
      if (!idSet.has(m.queueId) || m.status === 'delivered') return m;
      if (m.status === 'failed') {
        const { failedError: _error, parked: _parked, ...rest } = m;
        return { ...rest, status: 'delivered' } as T;
      }
      return m.status === 'pending' || m.status === 'received' ? { ...m, status: 'delivered' } : m;
    });
  }
  let remaining = count;
  return optimistic.map(m => {
    if (remaining > 0 && (m.status === 'pending' || m.status === 'received')) {
      remaining--;
      return { ...m, status: 'delivered' };
    }
    return m;
  });
}

/** Ids a delivery named that no bubble carries yet (their send RPC is still out). */
export function unmatchedDeliveredIds(
  optimistic: readonly QueuedOptimisticLike[],
  messageIds?: readonly string[],
): string[] {
  if (!messageIds?.length) return [];
  const have = new Set(optimistic.map(m => m.queueId));
  return messageIds.filter(id => !have.has(id));
}

/** The status a bubble takes when its send RPC answers with `messageId`. */
export function statusOnAdopt(messageId: string, deliveredEarly: Set<string>): 'received' | 'delivered' {
  return deliveredEarly.delete(messageId) ? 'delivered' : 'received';
}

/**
 * Refused sends a new send from the same composer box replaces: their words went
 * back into that box, so sending from it is the user's answer to the refusal, and
 * the old row's Retry would deliver them twice (2026-11-08, a thread card: the
 * refused row stayed, below the answer, with Retry still live).
 */
export function failedFromSameBox<T extends { queueId: string; status?: string; draftOrigin?: { key: string } }>(
  optimistic: readonly T[],
  boxKey: string | undefined,
): T[] {
  if (!boxKey) return [];
  return optimistic.filter(m => m.status === 'failed' && m.draftOrigin?.key === boxKey);
}
