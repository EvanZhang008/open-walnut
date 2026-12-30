/**
 * The WP4 copy kinds (docs/plan/walnut-replica-servers-impl.md, section 4):
 * sessions, requests, boards, inbox (index and bodies), the WP5 ones:
 * routines, conversations, prefs, config, the conversations' messages
 * (stage 3e of the companion plan), the hosts' model catalogs, the speech
 * vocabulary and the notification feed (stage 4d), the phones' push rows
 * (the companion only). One list for the leader's
 * scheduler (copy-kind.ts) and one registration for the follower route
 * (web/routes/bridge-replica.ts builtinKinds).
 */

import { keepsCopies } from './gate.js'
import { registerFollowerKind, type FollowerKindHandler } from '../kind-follower.js'
import { startCopyKindsSync, type CopyKind, type CopyKindsDeps } from './copy-kind.js'
import { BOARDS_KIND, boardsFollower } from './boards.js'
import { INBOX_BODIES_KIND, INBOX_KIND, inboxBodiesFollower, inboxFollower } from './inbox.js'
import { REQUESTS_KIND, requestsFollower } from './requests.js'
import { SESSIONS_KIND, sessionsFollower } from './sessions.js'
// WP5: routines, conversations, prefs and favorites, the allowlisted config.
import { ROUTINES_KIND } from './routines.js'
import { routinesFollower } from './routines-follower.js'
import { CONVERSATIONS_KIND } from './conversations.js'
import { conversationsFollower } from './conversations-follower.js'
import { PREFS_KIND, prefsFollower } from './prefs.js'
import { CONFIG_KIND, configFollower } from './config.js'
// WP12: the Ask personas, so a new ask starts on the host while the Mac is away.
import { PERSONAS_KIND, personasFollower } from './personas.js'
// Stage 3e of the companion plan: each recent conversation's messages, for the companion.
import { CONVERSATION_BODIES_KIND } from './conversation-bodies.js'
import { conversationBodiesFollower } from './conversation-bodies-follower.js'
// Stage 2c of the companion plan: the hosts' model catalogs, for the session model picker.
import { MODEL_CATALOGS_KIND, modelCatalogsFollower } from './model-catalogs.js'
// Stage 4d of the companion plan: the speech vocabulary, for the box's own transcriber.
import { STT_VOCAB_KIND, sttVocabFollower } from './stt-vocab.js'
// Stage 4d: the Mac's notification feed, for the box's feeds while the Mac is away.
import { NOTIFICATIONS_KIND, notificationsFollower } from './notifications.js'
// The phones' push rows, companion only (gate.ts COMPANION_ONLY_KINDS): it rings for the asks it keeps.
import { PUSH_TARGETS_KIND, pushTargetsFollower } from './push-targets.js'
// The leader's asks that wait for the person, companion only: he reads them there while it is away.
import { OPEN_ASKS_KIND, openAsksFollower } from './open-asks.js'
// What hosts never hold (host-private.ts): the ids of the tasks kept local, for the host's own answers.
import { LOCAL_TASKS_KIND, localTasksFollower } from './local-tasks.js'
// The Threads of the tasks that live on a host, on that host only.
import { THREADS_KIND } from './threads.js'
import { threadsFollower } from './threads-follower.js'

/**
 * The leader's copy kinds, in the order a round serves them. The phones' push rows and the waiting
 * asks come before the settings: the companion reads its copy of each as stale once the settings copy is heard well after
 * it (push-targets.ts copyInUse), so a round cut short between the two must leave the settings the
 * older one, never the rows.
 */
export function copyKinds(): CopyKind<any>[] {
  return [SESSIONS_KIND, REQUESTS_KIND, BOARDS_KIND, INBOX_KIND, INBOX_BODIES_KIND,
    ROUTINES_KIND, CONVERSATIONS_KIND, PREFS_KIND, PUSH_TARGETS_KIND, OPEN_ASKS_KIND, CONFIG_KIND, PERSONAS_KIND, CONVERSATION_BODIES_KIND, MODEL_CATALOGS_KIND,
    STT_VOCAB_KIND, NOTIFICATIONS_KIND, LOCAL_TASKS_KIND, THREADS_KIND]
}

/**
 * Only a server that keeps the kind's copy takes its steps (gate.ts keepsCopies:
 * the replica program on a host, every kind; the companion, its kinds).
 * Anywhere else (the leader, the plain host server that never opted in, the
 * companion for a kind it does not keep) a step answers exactly what an
 * unregistered kind did before WP4, whatever its op or schema version:
 * `404 unknown_kind`, which rests that kind for this target on the Mac.
 */
export function copyKeepersOnly(h: FollowerKindHandler): FollowerKindHandler {
  return {
    kind: h.kind,
    // followerStep checks the version before the step: never `schema_newer` where the kind is not kept.
    get schemaVersion() { return keepsCopies(h.kind) ? h.schemaVersion : Number.MAX_SAFE_INTEGER },
    step: (op, body) => (keepsCopies(h.kind) ? h.step(op, body) : { ok: false, status: 404, error: 'unknown_kind' }),
  }
}

/** The follower side of every copy kind, for POST /bridge/replica. Returns the unregister. */
export function registerCopyFollowerKinds(): () => void {
  const off = [sessionsFollower(), requestsFollower(), boardsFollower(), inboxFollower(), inboxBodiesFollower(),
    routinesFollower(), conversationsFollower(), prefsFollower(), configFollower(), personasFollower(),
    conversationBodiesFollower(), modelCatalogsFollower(), sttVocabFollower(), notificationsFollower(), pushTargetsFollower(), openAsksFollower(), localTasksFollower(), threadsFollower()].map((h) => registerFollowerKind(copyKeepersOnly(h)))
  return () => { for (const u of off) u() }
}

/**
 * Leader only (a follower starts nothing): the copy kinds' rounds to every target that keeps them. A kind
 * that goes last (wire-turns.ts) has rounds of its own: no other kind waits for one of them to end.
 */
export function startCopyKinds(deps?: CopyKindsDeps): { stop: () => void } {
  const all = copyKinds()
  const runs = [all.filter((k) => !k.goesLast), all.filter((k) => k.goesLast)].map((kinds) => startCopyKindsSync(kinds, deps))
  return { stop: () => { for (const r of runs) r.stop() } }
}
