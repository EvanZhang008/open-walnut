/**
 * What a session holds of the default instructions, and what it should still be told
 * (instruction-notice.ts): the told records of its row, the diff of its spawn prompt against the
 * current instructions for one record of what was told, and the clock of the gap between notices.
 */
import { dueChanges, hash, lineHashesOf, mergeBlockViews, answeredGone, type BlockView, type Due, type Parsed } from './instruction-diff.js';
import { HOOK_BOUNDARY_MS, heldStatement, hookStatementVoid } from './hook-statement.js';
import { isHostReplicaProgram, leaderAnswers } from '../server-role.js';
import { instructionsToldCopies } from './told-copies.js';
import { orgInstructionsAuthor } from '../org/instructions-author.js';
import type { WordingMark } from './instruction-changes.js';
import type { SessionInstructionsNoted, SessionRecord } from '../types.js';

export type NoticeRecord = Pick<SessionRecord, 'appliedAppendSystemPrompt' | 'engine' | 'lastCompactUuid' | 'lastCompactAt' | 'taskRoutingNoted'>
  & Partial<Pick<SessionRecord, 'taskRoutingNotedByLeader' | 'judge'>>
  /** Set where the prompt here is the running CLI's launch prompt, not the row's (running-prompt.ts): the hash of the row's, which its told records name. */
  & { toldOnHash?: string };
export type Noted = Omit<SessionInstructionsNoted, 'prior'>;

/**
 * At most one notice a day of Walnut's own changes: once a session was told on its current prompt and
 * boundary, the next notice waits this long after that one and carries everything that changed since
 * (2026-11-20: with the user's profile, the Threads rules and a role's instructions let through at once,
 * sessions got a second one 0.4 to 2.7 hours after the first, 65 in a night; 2026-12-24: at 3 hours, 97
 * sessions still got 156 in 12). What a session may do without the user's yes never waits
 * (at-once-rules.ts), nor does what a compaction dropped: it starts a new boundary.
 */
export const NOTICE_GAP_MS = 24 * 60 * 60_000;

/**
 * The user's own words (his profile, his Reply language, his language for other people) wait only
 * this long after the last notice: a rule he just gave holds in every running session within
 * minutes, not a day (2026-12-10: a standing rule saved at 22:21 was due at a lead at 00:21, and at a
 * worker that another notice reached 38 s after the save, at 01:21). Saves of these are few (0 to 2
 * USER.md saves a day by every writer, agents included, in the server's log of 12-07 to 12-10), and a
 * burst of them still goes as one notice. Walnut's own wording (the Threads rules, the charter, a role's
 * default) and what an agent writes for a role keep NOTICE_GAP_MS; a deploy that rewords one of these
 * blocks' own templates is told on the short gap once. A role's instructions go by their author: the
 * user's own words there (org/instructions-author.ts `usersWords`) wait the short gap too.
 */
export const USER_WORDS_GAP_MS = 10 * 60_000;

/**
 * By block kind (instruction-diff.ts BLOCK_KIND_IDS): whether it holds the user's own words, so a
 * change of it waits USER_WORDS_GAP_MS. Every kind is named here (tests/core/instruction-notice-few.test.ts).
 */
export const BLOCK_HOLDS_USER_WORDS: Record<string, boolean> = {
  'user-profile': true,
  'reply-language': true,
  'outward-language': true,
  // His switch is told at once already (instruction-notice.ts planFor); its wording is Walnut's.
  'task-threads': false,
  // A role's instructions are written by Main or a lead as often as by him: noticeGapFor asks who wrote them.
  'core-instructions': false,
  // His Pure leader switch for a task: on or off is his word (its flip is not told at once otherwise).
  'pure-leader': true,
};

/** The gap a notice of `ids` (the blocks it changes or tells gone) waits after the last one. `role`: the role's own instructions, none when it follows Walnut's default. */
export function noticeGapFor(ids: readonly string[], role?: Parameters<typeof orgInstructionsAuthor>[0]): number {
  const usersRole = !!role && orgInstructionsAuthor(role).usersWords;
  return ids.map((id) => id.split('#')[0]!).some((kind) => BLOCK_HOLDS_USER_WORDS[kind] === true || (kind === 'core-instructions' && usersRole))
    ? USER_WORDS_GAP_MS : NOTICE_GAP_MS;
}

/** Same prompt and same compaction boundary as when the lines were told; never a fork's hook statement (hook-statement.ts). */
export function sameBase(noted: Noted | undefined, record: NoticeRecord): noted is Noted {
  return !!noted && noted.promptHash === (record.toldOnHash ?? hash(record.appliedAppendSystemPrompt ?? ''))
    && (noted.compactUuid ?? '') === (record.lastCompactUuid ?? '')
    && !hookStatementVoid(noted.byHookAt, record);
}

const toldTime = (n: Noted) => Date.parse(n.toldAt ?? n.byHookAt ?? '') || 0;
/** The row's told records `ok` accepts, newest first (told-copies.ts: the host's own and the leader's copy). */
function toldNewestFirst(record: NoticeRecord, ok: (n: Noted) => boolean): Noted[] {
  return instructionsToldCopies(record).map((c) => heldStatement(c, record)).filter((n): n is Noted => !!n && ok(n))
    .sort((a, b) => toldTime(b) - toldTime(a));
}

/**
 * What was told that counts for this conversation: a fork's hook statement gives way to what it
 * replaced. Both servers of a host's row tell it, each into its own record, and either may not have
 * seen the other's yet: what either told on this prompt and boundary counts, the newer one's block
 * versions and full wordings first.
 */
export function heldNoted(record: NoticeRecord): Noted | undefined {
  const [top, ...rest] = toldNewestFirst(record, (n) => sameBase(n, record));
  if (!top || !rest.length) return top;
  const lines = [...new Set([...(top.lines ?? []), ...rest.flatMap((n) => n.lines ?? [])])];
  // A told-gone mark stands against a newer copy's view that did not answer it (instruction-diff.ts mergeBlockViews).
  const blocks = [...rest.reverse(), top].reduce<NonNullable<Noted['blocks']>>((acc, n) => mergeBlockViews(acc, n.blocks ?? {}), {});
  // The wordings held in full stay the newer one's: an older copy may still hold one it replaced.
  const notes = [...new Set([...(top.notes ?? []), ...rest.flatMap((n) => n.notes ?? [])])];
  return { ...top, lines, blocks, ...(notes.length ? { notes } : {}) };
}

/** What the session holds beyond its prompt: told plain lines and block versions (none when `ignoreTold`). */
function heldBeyondPrompt(record: NoticeRecord, current: Parsed, prompt: Parsed, ignoreTold?: boolean) {
  const noted = heldNoted(record);
  if (ignoreTold || !noted) {
    // A restatement still says a part it was told is gone is there after all (instruction-diff.ts
    // dueChanges `restored`): the summary may carry "gone" on, and the prompt's copy reads as held.
    const toldGone = ignoreTold && noted?.blocks
      ? Object.fromEntries(Object.entries(noted.blocks).filter(([id, v]) => !v.words.length && !answeredGone(noted.blocks!, v)
        && (current.blocks.has(id) || [...current.blocks.values()].some((b) => b.version === v.version)))) : {};
    return { told: new Set<string>(), views: toldGone as Record<string, BlockView>, texts: [] as string[] };
  }
  const told = new Set(noted.lines ?? []);
  const views: Record<string, BlockView> = { ...(noted.blocks ?? {}) };
  const texts = noted.texts ?? [];
  if (noted.blocks) return { told, views, texts };
  // A record from before blocks were kept: it was told every tagged line of a version as plain
  // lines. The current version, when all of it was told; else, when it was told lines of some
  // version in between (neither current nor in the prompt), what it holds is unknown and the
  // block is told whole once, so no rule of that version is left standing unsaid.
  // A told line was tagged then: the current blocks' lines count as known in that form too.
  const known = new Set([...current.all, ...prompt.all, ...[...current.blocks.values()].flatMap((b) => b.tagged)].map(hash));
  const between = [...told].some((h) => !known.has(h));
  for (const block of current.blocks.values()) {
    if (block.tagged.length && block.tagged.every((l) => told.has(hash(l)))) {
      views[block.id] = { version: block.version, words: block.words, form: block.form };
    } else if (between && prompt.blocks.get(block.id)?.version !== block.version) {
      views[block.id] = { version: 'unknown', words: [] };
    }
  }
  return { told, views, texts };
}

/** `notes`: the migration notes due with it (migration-notes.ts ids), told ahead of its rules. */
export type Found = { due: Due; views: Record<string, BlockView>; texts: string[]; notes?: readonly string[] };

type HeldAndDue = { views: Record<string, BlockView>; texts: string[]; found: Due | null };
/**
 * heldBeyondPrompt and dueChanges for one prompt, one set of current instructions and one record
 * of what the session was told, worked out once (`saved`: the marks kept with the user's own text). Both are pure in those inputs, and the host slice
 * asks for every active session at every push (2026-11-24: the diff was a fifth of the server's
 * CPU in a memory burst after a restart). Keyed by the parsed texts (parseInstructions hands back
 * the same object per text) and the record fields heldNoted reads.
 */
const dueMemo = new WeakMap<Parsed, WeakMap<Parsed, Map<string, HeldAndDue>>>();
const DUE_MEMO_PER_PAIR = 8;
/** Diffs worked out (memo misses), for tests: a build of an unchanged slice computes none. */
let dueComputed = 0;
export function _dueComputedForTesting(): number { return dueComputed; }
/**
 * Every record field heldNoted reads (told-copies.ts counts the leader's copy only while a host judges
 * the row; sameBase reads the boundary; hook-statement.ts reads lastCompactAt). The prompt itself is
 * the memo's other key (its parse). tests/core/sessions/instruction-held-key.test.ts moves each one.
 */
export const HELD_FIELDS = ['taskRoutingNoted', 'taskRoutingNotedByLeader', 'judge', 'lastCompactUuid', 'lastCompactAt', 'toldOnHash'] as const satisfies readonly (keyof NoticeRecord)[];

/** Every field of a record the notice reads (what a memo of a plan checks has not been edited in place, current-instructions.ts stampOf). */
export const NOTICE_RECORD_FIELDS = ['appliedAppendSystemPrompt', 'engine', 'judge', 'taskRoutingNoted', 'taskRoutingNotedByLeader', 'lastCompactUuid', 'lastCompactAt', 'toldOnHash'] as const satisfies readonly (keyof NoticeRecord)[];

export function heldAndDue(record: NoticeRecord, current: Parsed, prompt: Parsed, ignoreTold: boolean | undefined, cut: readonly string[] | undefined, saved: readonly WordingMark[] = []): HeldAndDue {
  const key = JSON.stringify([...HELD_FIELDS.map((f) => record[f] ?? null), !!ignoreTold, cut ?? null, saved]);
  let byPrompt = dueMemo.get(current);
  if (!byPrompt) dueMemo.set(current, byPrompt = new WeakMap());
  let byKey = byPrompt.get(prompt);
  if (!byKey) byPrompt.set(prompt, byKey = new Map());
  const hit = byKey.get(key);
  if (hit) return hit;
  dueComputed += 1;
  const { told, views, texts } = heldBeyondPrompt(record, current, prompt, ignoreTold);
  const found = dueChanges(current, prompt, told, views, cut?.length ? { 'user-profile': new Set(cut) } : {}, texts, saved);
  const out = { views, texts, found };
  if (byKey.size >= DUE_MEMO_PER_PAIR) byKey.delete(byKey.keys().next().value!);
  byKey.set(key, out);
  return out;
}

/**
 * When the last notice reached this session, for the gap: one on its current prompt and boundary,
 * or one on an older prompt when the current one holds every line it told (a resume or a respawn
 * rebuilt it on the current instructions, so its gap goes on: 2026-11-21, sessions resumed on a
 * rebuilt prompt at 08:00 got their next notice 49 minutes and 2 hours later). Nothing after a
 * compaction on the prompt it was told on: that dropped what it said, and what it dropped is told at
 * once; nothing either when the prompt lacks a line or block version it told that is still current
 * (a record backfilled with an older prompt).
 */
export function gapClock(record: NoticeRecord, current: Parsed, prompt: Parsed): string | undefined {
  const held = heldNoted(record);
  if (held) return held.toldAt;
  const [noted] = toldNewestFirst(record, () => true);
  if (!noted?.toldAt || noted.promptHash === hash(record.appliedAppendSystemPrompt ?? '')) return undefined;
  // What it was told that the instructions still say (a wording reworded or a rule dropped since is
  // in no rebuilt prompt), and the block versions it was told that are still current.
  const live = lineHashesOf(current);
  const holds = lineHashesOf(prompt);
  const lines = (noted.lines ?? []).filter((h) => live.has(h)).every((h) => holds.has(h));
  const blocks = Object.entries(noted.blocks ?? {}).every(([id, view]) => current.blocks.get(id)?.version !== view.version
    || prompt.blocks.get(id)?.version === view.version);
  return lines && blocks ? noted.toldAt : undefined;
}


/**
 * A host replica, right after it read a compaction of a session it runs, holds no told record for
 * the new boundary yet: the leader answered the compaction hook (open-items.ts) and stated the
 * changed instructions in its own copy, which reaches this replica later (the sessions copy). Until
 * one is here, the replica adds no notice of its own to a line (instruction-notice.ts
 * instructionNoticeForSession); the leader judges the lines it sends with its copy (2026-12-10: two
 * host replicas told again the 13 KB the hook had stated, byte for byte, 34 s and 4 min after it).
 * Only the replica program (a plain host server never gets the leader's copy), while the leader
 * answers, and for HOOK_BOUNDARY_MS after the boundary was read: the window in which the leader
 * carries a hook statement onto it (told-copies.ts leaderToldAtBoundary).
 */
export function awaitsLeaderStatement(record: NoticeRecord, now = Date.now()): boolean {
  if (!isHostReplicaProgram() || !leaderAnswers() || record.judge !== 'host' || !record.lastCompactUuid) return false;
  const readAt = Date.parse(record.lastCompactAt ?? '');
  if (!Number.isFinite(readAt) || now - readAt >= HOOK_BOUNDARY_MS) return false;
  return !heldNoted(record);
}
