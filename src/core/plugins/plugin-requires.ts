/**
 * What a plugin's backend needs from the machine it runs on, declared in its manifest
 * (`"requires": ["macos"]`), in the words a machine's capabilities use (core/hosts/capabilities.ts:
 * macos, linux, ios, always-on, docker, mcp:<server>, and the tags a person declares on a machine).
 * A plugin that reads the Mac's calendars says `macos`; Walnut places its backend only on a machine
 * that has every word (plugin-placement.ts). Nothing here grants anything: it only narrows where.
 *
 * Lenient like the other manifest blocks: a word that is not a tag is dropped with a warning, never
 * the plugin's load. The plugin CLI's `validate` names the same drops as errors.
 */
import { normalizeTag } from '../hosts/capabilities.js'

/** At most this many words: a plugin that needs more is describing a machine, not a need. */
export const MAX_REQUIRES = 8

export function parseManifestRequires(raw: unknown): { requires?: string[]; dropped: string[] } {
  if (raw === undefined) return { dropped: [] }
  if (!Array.isArray(raw)) return { dropped: ['requires must be a list of capability words, like ["macos"]'] }
  const dropped: string[] = []
  const out: string[] = []
  for (const w of raw) {
    const t = normalizeTag(w)
    if (!t) { dropped.push(`requires: ${JSON.stringify(w)} is not a capability word`); continue }
    if (!out.includes(t)) out.push(t)
  }
  if (out.length > MAX_REQUIRES) {
    dropped.push(`requires: at most ${MAX_REQUIRES} words (${out.length - MAX_REQUIRES} dropped)`)
    out.length = MAX_REQUIRES
  }
  return { ...(out.length ? { requires: out } : {}), dropped }
}

/** The words of `requires` a machine with these `tags` lacks (empty: it has them all). */
export function missingRequires(requires: readonly string[] | undefined, tags: readonly string[]): string[] {
  const have = new Set(tags)
  return (requires ?? []).filter((w) => !have.has(w))
}
