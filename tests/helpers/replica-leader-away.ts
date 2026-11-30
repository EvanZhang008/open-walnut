/**
 * A host replica that sends through its leader, for tests of what a plugin's real code does while that
 * leader is away and when it comes back (src/replica/leader-sends.ts): a fake link whose leader answers
 * every begin and report once it is back, and refuses (LeaderAway) while it is not. Fake data only.
 */
import path from 'node:path'
import { holdAccountDoorsUntilLeader } from '../../src/core/leader/switch/doors.js'
import { LeaderAway, type BackendLeaderClient } from '../../src/replica/backend-leader-client.js'
import { installReplicaLeaderSends } from '../../src/replica/leader-sends.js'
import { openSendJournal } from '../../src/replica/send-journal.js'

export function replicaWithLeader(root: string, o: { away?: boolean } = {}) {
  const state = { away: o.away ?? true, began: [] as string[] }
  let back: (() => void) | null = null
  const client: BackendLeaderClient = {
    async call(route, body) {
      if (state.away) throw new LeaderAway('the link is down', false)
      if (route === 'send/begin') { state.began.push(String(body.opId)); return { status: 200, json: { ok: true } } }
      if (route === 'send/status') return { status: 200, json: { state: 'free' } }
      return { status: 200, json: { ok: true } }
    },
  }
  const sends = installReplicaLeaderSends(client, {
    retryMs: [0],
    journal: openSendJournal(path.join(root, 'send-journal.json')),
    leaderAnswers: () => !state.away,
    onLeaderBack: (cb) => { back = cb; return () => { back = null } },
  })
  return {
    state,
    /** The leader answers again: its presence says so, and the doors a closed door held work behind open. */
    leaderBack() { state.away = false; back?.() },
    /** Takes the sender out and the hold it leaves behind (a removed path fails closed). */
    uninstall() { sends.uninstall(); holdAccountDoorsUntilLeader(null) },
  }
}
