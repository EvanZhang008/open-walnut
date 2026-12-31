/**
 * The inputs of a session's default instructions that live outside the task (session-context.ts
 * defaultInstructions): the user's profile (USER.md), the Reply language and the other settings
 * read with it, and the experiment switches the prompt reads synchronously: task_threads (every
 * task keeps Threads), threads_modes (Threads only), threads_card_stream, ask_threads,
 * brief_off (the wording of the Brief rules), and which tasks
 * have an open subtask (org/leads-others.ts: who reads the charter's bullets for a leader). Every switch the prompt builder reads
 * synchronously is set here (tests/core/sessions/prompt-switches-guard.test.ts). Each is a cached copy; whoever builds a prompt, compares one against the current
 * instructions or restates them reads them all first, through this one call.
 *
 * The switches are read here because elsewhere only the leader's status sync and a session start
 * set them: in the seconds after a restart a task's Threads rules looked off, and a session was told
 * they were gone (2026-11-24); a host replica runs no status sync at all.
 */
import { currentApprovalsAsk, currentOutwardLanguage, currentRealUseWatch, currentReplyLanguage, refreshReplyLanguage } from './reply-language-context.js'
import { currentUserProfile, refreshUserProfile, type UserProfile } from './user-profile-context.js'
import { askThreadsNow, setThreadsForEveryTask, setThreadsModes, setThreadsOn, threadsForEveryTask, threadsModesOn, threadsOnNow } from '../org/keeps-threads.js'
import { setCardStream } from '../org/card-stream-switch.js'
import { briefOffNow, setBriefOff } from '../org/brief-off.js'
import { setAskThreadsSwitch } from '../org/ask-threads.js'
import { setAtWorkSwitch } from '../org/thread-at-work-switch.js'
import { setFeedStableSwitch } from '../org/thread-feed-switch.js'
import { setConversationStatus } from '../org/conversation-status-switch.js'
import { requestResponseNow, setRequestResponse } from '../org/request-response-switch.js'
import { messageReactionsNow, setMessageReactions } from '../org/message-reactions-switch.js'
import { setHeldNotesVisible } from './held-notes-switch.js'
import { setOneMatterOpen } from '../org/thread-one-object-switch.js'
import { setFollowUpJoins, setThreadsLayers } from '../org/thread-layers-switch.js'
import { setApartOwnCard } from '../org/reply-card-apart-switch.js'
import { nodeClosesNow, setNodeCloses } from '../org/thread-node-close.js'
import { pureLeaderNow, setPureLeaderSwitch } from '../org/pure-leader-switch.js'
import { openParentsGeneration, refreshOpenParents } from '../org/leads-others.js'
import { ownReadbackEnabled } from './own-readback-mark.js'
import { promptRollback } from './prompt-blocks.js'
import { isFollower } from '../server-role.js'

/**
 * The switches, from one read of the config. A fallback config (the file unreadable) is no reading of them.
 * A host's own read of its threads copy asks it too (web/routes/threads-copy-read.ts): no status sync runs there.
 */
export async function readSwitches(o: { ofLeader?: true } = {}): Promise<void> {
  try {
    const [{ getConfig, isFallbackConfig, readsSwitches }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    const own = await getConfig({ view: true })
    // The switches the user set are the leader's: a follower's own config need not have them (as replica-takeover.ts
    // leaderExperimentOn). Asked only for a read of its threads copy: its own sessions' prompts follow its own config.
    const set = o.ofLeader && isFollower() ? await (await import('../replication/kinds/config.js')).readConfigCopy() : null
    const config = set ? { ...own, experimental: set.experimental } as typeof own : own
    const flags = config.experimental
    // Threads as a whole (keeps-threads.ts): an install with no config.yaml yet reads it too, at its default.
    if (readsSwitches(config)) setThreadsOn(experimentalEnabled(flags, 'threads'))
    if (isFallbackConfig(config)) return
    setThreadsForEveryTask(experimentalEnabled(flags, 'task_threads'))
    setThreadsModes(experimentalEnabled(flags, 'threads_modes'))
    setCardStream(experimentalEnabled(flags, 'threads_card_stream'))
    setBriefOff(experimentalEnabled(flags, 'brief_off'))
    setAskThreadsSwitch(experimentalEnabled(flags, 'ask_threads'))
    setAtWorkSwitch(experimentalEnabled(flags, 'threads_working_by_task'))
    setFeedStableSwitch(experimentalEnabled(flags, 'threads_feed_stable'))
    // Each thread's five-status on every threads answer (org/thread-status5-served.ts): read by the threads routes' answer shaper.
    setConversationStatus(experimentalEnabled(flags, 'threads_conversation_status'))
    // His messages the agent says are one question (org/same-question.ts): read by the line reader and every reading of a thread's requests.
    setRequestResponse(experimentalEnabled(flags, 'threads_request_response'))
    setMessageReactions(experimentalEnabled(flags, 'message_reactions'))
    // The chat's held-notes line (held-notices-store.ts heldChanged): off, no change is scanned or sent.
    setHeldNotesVisible(experimentalEnabled(flags, 'held_notes_visible'))
    setOneMatterOpen(experimentalEnabled(flags, 'threads_one_matter_open'))
    // Threads under a parent (org/thread-layers.ts): the per-turn hints and the thread check name them.
    setThreadsLayers(experimentalEnabled(flags, 'threads_layers'))
    // His follow-ups join the card they are about: org/thread-followup-joins.ts.
    setFollowUpJoins(experimentalEnabled(flags, 'threads_followup_joins'))
    // Its way back out: a line kept apart moves his message to its own card (org/reply-card-apart.ts).
    setApartOwnCard(experimentalEnabled(flags, 'threads_apart_own_card'))
    // A node closes its own finished thread with its reason: one sentence of its rules (org/thread-node-close.ts withNodeCloses).
    setNodeCloses(experimentalEnabled(flags, 'threads_node_closes_finished'))
    // A task's Pure leader switch (org/pure-leader.ts): its block and its hand-on hint.
    setPureLeaderSwitch(experimentalEnabled(flags, 'pure_leader'))
  } catch { /* unread: its block is not told gone (block-sources.ts) */ }
}

/** Read every input of the default instructions as it is now. Never throws. */
export async function refreshPromptInputs(): Promise<void> {
  await Promise.all([
    refreshUserProfile().catch(() => null),
    refreshReplyLanguage().catch(() => null),
    readSwitches(),
    // Which tasks lead others (org/leads-others.ts): the charter's bullets for a leader follow it.
    refreshOpenParents(),
  ])
}

/** A number for each profile object read, so the key names a profile without holding its words. */
const profileIds = new WeakMap<UserProfile, number>()
let profileSeq = 0

/**
 * Every input of the default instructions that is not on the task row, as one short string: the
 * same string while none changed, a different one the moment any did. The string is built from the
 * sync readers the prompt builder itself calls (session-context.ts composeInstructions), so it is
 * right whoever set a switch (this file, the status sync, a test) and whenever. A memo of a prompt
 * built for one task row (instruction-notice.ts) is good while the row and this string both stand.
 * A new reader in the prompt builder is added here: tests/core/sessions/prompt-inputs-key.test.ts
 * fails until it is.
 */
export function promptInputsKey(): string {
  const profile = currentUserProfile()
  let id = profileIds.get(profile)
  if (id === undefined) profileIds.set(profile, id = ++profileSeq)
  const flags = [
    threadsOnNow(), threadsForEveryTask(), threadsModesOn(), askThreadsNow(), briefOffNow(),
    currentApprovalsAsk(), currentRealUseWatch(),
    promptRollback(), ownReadbackEnabled(), requestResponseNow(), messageReactionsNow(), nodeClosesNow(), pureLeaderNow(),
  ].map((on) => (on ? 1 : 0)).join('')
  return `${flags}|${id}|${openParentsGeneration()}|${currentReplyLanguage() ?? ''}|${JSON.stringify(currentOutwardLanguage())}`
}
