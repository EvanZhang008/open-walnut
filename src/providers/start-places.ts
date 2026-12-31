/**
 * The places of this machine's live session limit: one count of the sessions whose process runs here,
 * the starts under way and the resumes under way, each session once. Every way a session starts holds
 * its place from its decision to the end of its start (host-start-core.ts begin, offline-host-core.ts
 * whileResuming, daemon-session-start.ts startSessionProcess), so two starts of one moment never take
 * one place, and a start a person asked for is counted though no limit stops it.
 */
export interface StartPlaces {
  /** Hold a place for `sid` until the returned release: the caller's own start is under way. */
  hold(sid: string): () => void
  /** Places taken now, without `sid`'s own (a start asks of the others). */
  taken(sid?: string): number
}

/** `live`: the sessions whose process runs on this machine now, whatever engine runs them. */
export function createStartPlaces(live: () => Iterable<string>): StartPlaces {
  const underWay = new Map<string, number>()
  return {
    hold(sid) {
      underWay.set(sid, (underWay.get(sid) ?? 0) + 1)
      let held = true
      return () => {
        if (!held) return
        held = false
        const left = (underWay.get(sid) ?? 1) - 1
        if (left > 0) underWay.set(sid, left)
        else underWay.delete(sid)
      }
    },
    taken(sid) {
      const all = new Set([...live(), ...underWay.keys()])
      if (sid) all.delete(sid)
      return all.size
    },
  }
}
