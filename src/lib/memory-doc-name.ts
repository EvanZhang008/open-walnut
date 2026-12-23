/**
 * The memory document a reader names by its file. Walnut's own words call the two documents
 * `memory/USER.md` and `memory/MEMORY.md` (the heading over the profile in every session), so
 * memory_read takes those names beside "user" and "global". Pure, no import: a host's Walnut
 * server reads its own copy of the documents with it (host-replica-core.ts).
 *
 * Only Walnut's own two files, relative to its home or under a person's own `.open-walnut/`. A bare
 * `MEMORY.md` is refused: an agent's own memory has that name too (agent_memory_read), as has
 * Claude Code's. Never used for memory_write, where the wrong file would be replaced whole.
 */
export function memoryDocName(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const m = /^(?:\.\/|(?:~|\/(?:Users|home)\/[^/]+)\/\.open-walnut\/)?(?:memory\/(MEMORY|USER)|(USER))\.md$/i.exec(value.trim())
  return m ? ((m[1] ?? m[2])!.toLowerCase() === 'user' ? 'user' : 'global') : value
}
