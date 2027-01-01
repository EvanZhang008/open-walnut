/**
 * Which search docs a follower's copy may hold: the ONE answer, for the rounds that send the docs
 * (search-replica.ts) and for a doc's passages sent to be embedded (search-embed-leader.ts). What a
 * follower keeps is the user's choice (search-replica-keep.ts); a shared host never holds a
 * kept-local task's docs (host-private.ts).
 */
import type { ReplicaTarget } from './replica-targets.js'
import { localCopyBegins } from '../hosts/local-held.js'
import { hostPrivacyNow, leavesOutPrivate, privacyForTarget, searchKeyKeptFromHosts, type HostPrivacy } from './host-private.js'
import { keepsAllSearch, searchKeyKept, type SearchKeep } from './search-replica-keep.js'

export interface SearchCopyFilterDeps {
  /** What a follower keeps (its notes, memory and skills choices); null or absent: everything. */
  keep?: (target: ReplicaTarget) => Promise<SearchKeep | null>
  /** Where note keys start, for the notes a follower leaves out (search-replica-keep.ts). */
  notePrefix?: string | null
  /** What a host never holds (host-private.ts): the docs of a task kept local. Absent: hostPrivacyNow. */
  privacy?: () => Promise<HostPrivacy>
}

export interface SearchCopyFilter {
  /** Whether the follower's copy may hold the doc of this key (search/replica-refs.ts). */
  mayHold(key: string): boolean
}

export async function searchCopyFilterFor(deps: SearchCopyFilterDeps, target: ReplicaTarget): Promise<SearchCopyFilter> {
  const keep = deps.keep ? await deps.keep(target) : null
  const filter = keepsAllSearch(keep) ? null : keep
  const notePrefix = deps.notePrefix ?? null
  const privacy = leavesOutPrivate(target) ? await privacyForTarget(await (deps.privacy ?? (() => hostPrivacyNow()))(), target) : null
  return {
    mayHold: (key) => searchKeyKept(key, filter, notePrefix) && !(privacy && searchKeyKeptFromHosts(key, privacy)),
  }
}

/** Asked before the filter of a round that sends docs: what to call once the host took it whole (hosts/local-held.ts); null for the companion. */
export async function searchCopyBegins(deps: SearchCopyFilterDeps, target: ReplicaTarget): Promise<(() => Promise<void>) | null> {
  return leavesOutPrivate(target) ? localCopyBegins(target.id, 'search', deps.privacy ?? (() => hostPrivacyNow())) : null
}
