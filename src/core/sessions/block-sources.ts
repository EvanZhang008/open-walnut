/**
 * Whether this server can tell that a versioned block of the default instructions is gone.
 *
 * A block is built from a source the server reads: the user's profile from USER.md, the Reply
 * language from the config, a task's Threads rules from the task_threads switch. Before the server
 * read that source, or where it holds no copy of it (a host replica has no USER.md and no Reply
 * language), the block is missing from its default instructions without the user having removed
 * anything. Read as gone, that told 39 sessions in one night that the user's whole profile (never
 * make sound, reply in Chinese, ...) "is gone; none of its lines apply any more", and 42 that their
 * Threads rules were, while neither had changed (2026-11-24: the host replica on the dev box told
 * them, and the Mac in the seconds after a restart).
 *
 * So a block is told gone only where its source was read and is this server's to read. Every kind
 * of versioned block names its source here (tests/core/sessions/block-sources.test.ts).
 */
import { isFollower } from '../server-role.js'
import { threadsForEveryTaskRead } from '../org/keeps-threads.js'
import { pureLeaderRead } from '../org/pure-leader-switch.js'
import { userProfileRead } from './user-profile-context.js'
import { languagesCopied, replyLanguageRead } from './reply-language-context.js'

/** By block kind (instruction-diff.ts BLOCK_KIND_IDS): true when its absence here means it is gone. */
export const BLOCK_SOURCE_READ: Record<string, () => boolean> = {
  // USER.md lives on the leader; a follower's copy (a companion's) may lag or be missing.
  'user-profile': () => !isFollower() && userProfileRead(),
  // A replica's config has the Reply language only in the leader's user_languages row
  // (config-allowlist.ts): without the row its absence says nothing (an older leader).
  'reply-language': () => (!isFollower() || languagesCopied()) && replyLanguageRead(),
  // The language of words for other people, read with the Reply language from the same row
  // (2026-11-25: the dev box's host replica, with no such row, told two sessions it was gone).
  'outward-language': () => (!isFollower() || languagesCopied()) && replyLanguageRead(),
  // The task_threads switch is read by the leader's status sync; a follower's copy of it may lag.
  'task-threads': () => !isFollower() && threadsForEveryTaskRead(),
  // The pure_leader switch is read by prompt-inputs.ts and the status sync; a follower's copy of it may lag.
  'pure-leader': () => !isFollower() && pureLeaderRead(),
  // A role's own instructions ride the task itself (Task.org_instructions), which every server holds.
  'core-instructions': () => true,
}

/**
 * Whether a block missing from this server's default instructions is gone. A kind not named here
 * is never: its source is unknown, so its absence says nothing (2026-11-25: a new block, "Language
 * for other people", had no kind yet and was told gone from a replica that holds no copy of it).
 */
export function goneKnownHere(id: string): boolean {
  const read = BLOCK_SOURCE_READ[id]
  return read ? read() : false
}

/** What goneKnownHere answers for every kind, as one string: a memo of a notice due is good while it stands. */
export function goneKnownKey(): string {
  return Object.values(BLOCK_SOURCE_READ).map((read) => (read() ? 1 : 0)).join('')
}
