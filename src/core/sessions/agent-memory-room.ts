/**
 * How much a task's own MEMORY.md (agent-memory.ts) holds: the one rule every place that decides or
 * says it uses. The Mac's writes (agent-memory.ts fitAgentMemory), a host's offline copy while the Mac
 * is away (offline-host-core.ts memoryTooLong, through deps.memoryRoom) and the web panel
 * (@open-walnut/agent-memory-room) all decide by `fits` and say it with these words, so a host never
 * answers "saved" for an entry the Mac refuses, nor refuses one the Mac takes (2026-12-11 review: the
 * host compared the raw size to the limit, so a file over only by the lines Walnut keeps was refused
 * there and taken at the Mac).
 *
 * The rule: a file has the writer's own text (`own`) and the lines Walnut keeps (`kept`: another
 * writer's entries, the user's words, agent-memory-keep.ts). Walnut's own pointer lines count in neither. Kept
 * lines hold at most half the limit in the file; past it they move, word for word, to FROM_THE_USER_FILE.
 * So the writer's own text has the limit less what the kept lines hold, and a write lands when its own
 * text fits that room. A replace that leaves the file shorter than it was lands too (agent-memory.ts).
 *
 * Pure, self-contained: daemon-standalone.ts imports createAgentMemoryRoom (the factory body references
 * nothing at module scope), agent-memory-limits.ts takes its numbers and sentences from it.
 */

export type AgentMemoryRoom = ReturnType<typeof createAgentMemoryRoom>

export function createAgentMemoryRoom() {
  /** Past this every turn-end ask asks for a shorter rewrite: three quarters of the limit (agent-memory-limits.ts). */
  const SOFT = 4_500
  /** A write past this is refused whole: the length a compaction reads back (agent-memory-limits.ts). */
  const MAX = 6_000
  /** The most the kept lines hold in the file; past it they move out. */
  const KEPT_ROOM = 3_000
  const IS = 'the overview of your work now (its parts, who owns each and where it stands, key facts and numbers), not a log'
  const ELSEWHERE = 'the steps done go in your task note, a learning with its proof in ORG memory and a rule the user gave in ORG rules (org_rule_write)'
  const FILE = 'from-the-user.md'

  /** What the kept lines hold in the file: all of them, or half the limit when they are more (the rest move out). */
  const keptHeld = (kept: number): number => Math.min(Math.max(0, kept), KEPT_ROOM)
  /** The room the writer's own text has. */
  const ownRoom = (kept: number): number => MAX - keptHeld(kept)
  /** Whether a file of `own` characters of the writer's text and `kept` of kept lines can be written. */
  const fits = (own: number, kept: number): boolean => own <= ownRoom(kept)
  /** The size of such a file once its kept lines past their room moved out. */
  const sizeAfter = (own: number, kept: number): number => own + keptHeld(kept)
  /** Characters an append adds, as the Mac adds it (agent-memory.ts agentMemoryEntry, without a writer's tag), with its line break. */
  const entryChars = (content: string, first: boolean): number => (first ? 0 : 1) + '- YYYY-MM-DD: '.length + content.trim().replace(/^-\s*/, '').length

  /** The sizes in words: what the writer's own text has, what the kept lines take, and the room. */
  function sizeWords(own: number, kept: number): string {
    const k = keptHeld(kept)
    return 'your own text has ' + own + ' characters' + (k ? ', the lines Walnut keeps (another\'s, the user\'s words) take ' + k : '')
      + '; keep your own under ' + ownRoom(kept)
  }

  /** The refusal, the Mac's and a host's alike. `before`: the file's size now (an older Walnut's file can be over). */
  function tooLong(own: number, kept: number, before = 0): string {
    const older = before > MAX
    return 'This MEMORY.md would be ' + sizeAfter(own, kept) + ' characters, over its ' + MAX + '-character limit' + (older ? ' (an older Walnut allowed more)' : '')
      + ': ' + sizeWords(own, kept) + '. Nothing was written: rewrite the whole file with mode replace as ' + IS + '; ' + ELSEWHERE + '.'
      + (older ? ' A replace that leaves it shorter than now always lands.' : '')
  }

  /**
   * The one line people and agents read where a file over the limit shows its size (the ops, the web
   * panel), picked by the writer's own size: a file over only by the kept lines still takes entries.
   */
  function overShort(own: number, kept: number): string {
    return fits(own, kept)
      ? 'Over the limit only by the lines Walnut keeps: new entries still land, and those it has no room for move to ' + FILE + '.'
      : 'Over the limit: new entries are refused until it is rewritten shorter.'
  }

  return { SOFT, MAX, KEPT_ROOM, IS, ELSEWHERE, FILE, keptHeld, ownRoom, fits, sizeAfter, entryChars, sizeWords, tooLong, overShort }
}
