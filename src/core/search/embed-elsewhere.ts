/**
 * Who embeds for this server's search index besides its own workers: the leader's followers
 * (core/replication/search-embed-leader.ts registers itself when the copy rounds start). A leaf of
 * its own: the index's wiring reads it at every use, and the replication side, which the wiring must
 * not import, sets it. Nothing set (a follower, no rounds yet): everything is embedded here.
 */
import type { EmbedElsewhere } from '../../lib/hybrid-search/embed-elsewhere.js'

let current: EmbedElsewhere | null = null

export function searchEmbedElsewhere(): EmbedElsewhere | null {
  return current
}

/** Returns the undo. */
export function setSearchEmbedElsewhere(value: EmbedElsewhere): () => void {
  current = value
  return () => { if (current === value) current = null }
}
