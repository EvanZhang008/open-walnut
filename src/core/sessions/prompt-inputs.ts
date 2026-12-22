/**
 * The inputs of a session's default instructions that live outside the task (session-context.ts
 * defaultInstructions): the user's profile (USER.md), the Reply language and the other settings
 * read with it, and the experiment switches the prompt reads synchronously: task_threads (every
 * task keeps Threads), threads_modes (Threads only), threads_kept_by_walnut, threads_reply_tag, threads_reply_is_card, threads_card_stream, threads_each_question, ask_threads,
 * threads_close_settled, threads_card_full and brief_off (the wording of the Threads and Brief rules), and which tasks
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
import { setThreadsKept, threadsKeptNow } from '../org/threads-kept.js'
import { replyTagNow, setReplyTag } from '../org/reply-card-switch.js'
import { replyIsCardNow, setReplyIsCard } from '../org/reply-is-card-switch.js'
import { cardStreamNow, setCardStream } from '../org/card-stream-switch.js'
import { briefOffNow, setBriefOff } from '../org/brief-off.js'
import { eachQuestionNow, setEachQuestion } from '../org/thread-question.js'
import { oneMatterNow, setCardCheck, setOneMatter } from '../org/thread-one-matter.js'
import { setAskThreadsSwitch } from '../org/ask-threads.js'
import { setSettle, settleNow } from '../org/thread-settle.js'
import { setAtWorkSwitch } from '../org/thread-at-work-switch.js'
import { setFeedStableSwitch } from '../org/thread-feed-switch.js'
import { setThreadsRequests, threadsRequestsNow } from '../org/thread-requests-switch.js'
import { setConversationStatus } from '../org/conversation-status-switch.js'
import { replySaidNow, setReplySaid } from '../org/reply-said-switch.js'
import { setHeldNotesVisible } from './held-notes-switch.js'
import { setThreadsReadable } from '../org/thread-readable-switch.js'
import { setOneMatterOpen } from '../org/thread-one-object-switch.js'
import { followUpJoinsNow, setFollowUpJoins, setThreadsLayers, threadsLayersNow } from '../org/thread-layers-switch.js'
import { setMatterHome } from '../org/thread-matter-home-switch.js'
import { setApartOwnCard } from '../org/reply-card-apart-switch.js'
import { nodeClosesNow, setNodeCloses } from '../org/thread-node-close.js'
import { pureLeaderNow, setPureLeaderSwitch } from '../org/pure-leader-switch.js'
import { cardFullNow, setCardFull } from '../org/card-full-switch.js'
import { chatFirstNow, explicitOpenNow, setAgentFiles, setChatFirst, setExplicitOpen } from '../org/thread-agent-files-switch.js'
import { openParentsGeneration, refreshOpenParents } from '../org/leads-others.js'
import { ownReadbackEnabled } from './own-readback-mark.js'
import { promptRollback } from './prompt-blocks.js'

/** The switches, from one read of the config. A fallback config (the file unreadable) is no reading of them. */
async function readSwitches(): Promise<void> {
  try {
    const [{ getConfig, isFallbackConfig, readsSwitches }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    const config = await getConfig()
    const flags = config.experimental
    // Threads as a whole (keeps-threads.ts): an install with no config.yaml yet reads it too, at its default.
    if (readsSwitches(config)) setThreadsOn(experimentalEnabled(flags, 'threads'))
    if (isFallbackConfig(config)) return
    setThreadsForEveryTask(experimentalEnabled(flags, 'task_threads'))
    setThreadsModes(experimentalEnabled(flags, 'threads_modes'))
    setThreadsKept(experimentalEnabled(flags, 'threads_kept_by_walnut'))
    setReplyTag(experimentalEnabled(flags, 'threads_reply_tag'))
    setReplyIsCard(experimentalEnabled(flags, 'threads_reply_is_card'))
    setCardStream(experimentalEnabled(flags, 'threads_card_stream'))
    setBriefOff(experimentalEnabled(flags, 'brief_off'))
    setEachQuestion(experimentalEnabled(flags, 'threads_each_question'))
    setOneMatter(experimentalEnabled(flags, 'threads_one_matter'))
    setCardCheck(experimentalEnabled(flags, 'threads_card_check'))
    setAskThreadsSwitch(experimentalEnabled(flags, 'ask_threads'))
    // The wording of answered and done (2026-12-01: only the status sync set it, so each restart
    // and every replica told sessions the Threads rules had changed, and back, 21 times in a night).
    setSettle(experimentalEnabled(flags, 'threads_close_settled'))
    setAtWorkSwitch(experimentalEnabled(flags, 'threads_working_by_task'))
    setFeedStableSwitch(experimentalEnabled(flags, 'threads_feed_stable'))
    // Numbered requests and replies (org/thread-requests-write.ts): read by every threads write.
    setThreadsRequests(experimentalEnabled(flags, 'threads_requests'))
    // Each thread's five-status on every threads answer (org/thread-status5-served.ts): read by the threads routes' answer shaper.
    setConversationStatus(experimentalEnabled(flags, 'threads_conversation_status'))
    // The agent's own word on a reply's kind and request (org/reply-said.ts): read by the card line reader and every threads write.
    setReplySaid(experimentalEnabled(flags, 'threads_reply_said'))
    // The chat's held-notes line (held-notices-store.ts heldChanged): off, no change is scanned or sent.
    setHeldNotesVisible(experimentalEnabled(flags, 'held_notes_visible'))
    setThreadsReadable(experimentalEnabled(flags, 'threads_request_readable'))
    setOneMatterOpen(experimentalEnabled(flags, 'threads_one_matter_open'))
    // Threads under a parent: its one sentence (thread-rules.ts THREADS_BRANCH_RULE).
    setThreadsLayers(experimentalEnabled(flags, 'threads_layers'))
    // His follow-ups join the card they are about: the under= clause of its rule (org/thread-followup-joins.ts).
    setFollowUpJoins(experimentalEnabled(flags, 'threads_followup_joins'))
    // His chat message goes to the matter he is on (org/thread-matter-home.ts): read by the filing and every merge.
    setMatterHome(experimentalEnabled(flags, 'threads_matter_home'))
    // Its way back out: a line kept apart moves his message to its own card (org/reply-card-apart.ts).
    setApartOwnCard(experimentalEnabled(flags, 'threads_apart_own_card'))
    // A node closes its own finished thread with its reason: one sentence of its rules (org/thread-node-close.ts withNodeCloses).
    setNodeCloses(experimentalEnabled(flags, 'threads_node_closes_finished'))
    // A task's Pure leader switch (org/pure-leader.ts): its block and its hand-on hint.
    setPureLeaderSwitch(experimentalEnabled(flags, 'pure_leader'))
    // The card read (org/card-full.ts): while on, the card rules leave out what it catches (thread-rules.ts withCardRead).
    setCardFull(experimentalEnabled(flags, 'threads_card_full'))
    // His chat messages stay chat until the node tracks one (org/thread-chat-first.ts): its card rule (session-context.ts withAgentFiles).
    setAgentFiles(experimentalEnabled(flags, 'threads_agent_files'))
    setChatFirst(experimentalEnabled(flags, 'threads_chat_first'))
    setExplicitOpen(experimentalEnabled(flags, 'threads_explicit_open'))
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
    threadsOnNow(), threadsForEveryTask(), threadsModesOn(), askThreadsNow(), threadsKeptNow(), replyTagNow(), replyIsCardNow(), briefOffNow(),
    eachQuestionNow(), oneMatterNow(), settleNow(), threadsLayersNow(), currentApprovalsAsk(), currentRealUseWatch(),
    promptRollback(), ownReadbackEnabled(), cardStreamNow(), replySaidNow(), threadsRequestsNow(), nodeClosesNow(), pureLeaderNow(), followUpJoinsNow(), cardFullNow(), chatFirstNow(), explicitOpenNow(),
  ].map((on) => (on ? 1 : 0)).join('')
  return `${flags}|${id}|${openParentsGeneration()}|${currentReplyLanguage() ?? ''}|${JSON.stringify(currentOutwardLanguage())}`
}
