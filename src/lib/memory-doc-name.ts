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

export interface MemoryTexts { user?: string; global?: string }

/**
 * Ends a text built from the documents (both, or lines of them): it is no document, and memory_write
 * refuses text that carries it (ops/answer.ts CUT_TEXT; tests/ops/memory-read-any.test.ts), or the
 * next write of "what I read" would replace a whole file with it.
 */
export const MEMORY_PART_NOTE = '[Walnut: this is part of a longer document: put together from the memory files for this read. '
  + 'To change a file, use memory_write with its doc and edits; never write this text back.]'

/** The lines of `text` that hold every word of `q`, any case. */
export function memoryLines(text: string, q: string): string[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return words.length ? text.split('\n').filter((line) => { const l = line.toLowerCase(); return words.every((w) => l.includes(w)) }) : []
}

/**
 * The documents given as one text, each under a line naming its file (no Markdown heading: `section`
 * reads the documents' own), or with `q` only the lines that hold its words. `lines`: how many.
 */
export function memoryAcrossText(docs: MemoryTexts, q?: string): { content: string; lines: number } {
  let lines = 0
  const parts: string[] = []
  for (const [name, text] of [['memory/USER.md', docs.user], ['memory/MEMORY.md', docs.global]] as const) {
    if (typeof text !== 'string') continue
    const hits = q === undefined ? undefined : memoryLines(text, q)
    if (hits) lines += hits.length
    if (hits && !hits.length) continue
    parts.push(`[${name}]\n\n${(hits ? hits.join('\n') : text).trim()}\n`)
  }
  // No line found carries the note too: an empty text written back would empty the file.
  return { content: `${parts.length ? `${parts.join('\n')}\n` : ''}${MEMORY_PART_NOTE}\n`, lines }
}
