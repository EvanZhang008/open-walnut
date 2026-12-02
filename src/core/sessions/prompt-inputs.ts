/**
 * The inputs of a session's default instructions that live outside the task (session-context.ts
 * defaultInstructions): the user's profile (USER.md), the Reply language and the other settings
 * read with it, and the experiment switches the prompt reads synchronously: task_threads (every
 * task keeps Threads), threads_modes (Threads only), threads_kept_by_walnut, threads_reply_tag, threads_reply_is_card, threads_each_question, ask_threads,
 * threads_close_settled and brief_off (the wording of the Threads and Brief rules). Every switch the prompt builder reads
 * synchronously is set here (tests/core/sessions/prompt-switches-guard.test.ts). Each is a cached copy; whoever builds a prompt, compares one against the current
 * instructions or restates them reads them all first, through this one call.
 *
 * The switches are read here because elsewhere only the leader's status sync and a session start
 * set them: in the seconds after a restart a task's Threads rules looked off, and a session was told
 * they were gone (2026-11-24); a host replica runs no status sync at all.
 */
import { refreshUserProfile } from './user-profile-context.js'
import { refreshReplyLanguage } from './reply-language-context.js'
import { setThreadsForEveryTask, setThreadsModes } from '../org/keeps-threads.js'
import { setThreadsKept } from '../org/threads-kept.js'
import { setReplyTag } from '../org/reply-card-switch.js'
import { setReplyIsCard } from '../org/reply-is-card-switch.js'
import { setBriefOff } from '../org/brief-off.js'
import { setEachQuestion } from '../org/thread-question.js'
import { setCardCheck, setOneMatter } from '../org/thread-one-matter.js'
import { setAskThreadsSwitch } from '../org/ask-threads.js'
import { setSettle } from '../org/thread-settle.js'
import { setAtWorkSwitch } from '../org/thread-at-work-switch.js'
import { setThreadsLayers } from '../org/thread-layers-switch.js'

/** The switches, from one read of the config. A fallback config (the file unreadable) is no reading of them. */
async function readSwitches(): Promise<void> {
  try {
    const [{ getConfig, isFallbackConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')])
    const config = await getConfig()
    if (isFallbackConfig(config)) return
    const flags = config.experimental
    setThreadsForEveryTask(experimentalEnabled(flags, 'task_threads'))
    setThreadsModes(experimentalEnabled(flags, 'threads_modes'))
    setThreadsKept(experimentalEnabled(flags, 'threads_kept_by_walnut'))
    setReplyTag(experimentalEnabled(flags, 'threads_reply_tag'))
    setReplyIsCard(experimentalEnabled(flags, 'threads_reply_is_card'))
    setBriefOff(experimentalEnabled(flags, 'brief_off'))
    setEachQuestion(experimentalEnabled(flags, 'threads_each_question'))
    setOneMatter(experimentalEnabled(flags, 'threads_one_matter'))
    setCardCheck(experimentalEnabled(flags, 'threads_card_check'))
    setAskThreadsSwitch(experimentalEnabled(flags, 'ask_threads'))
    // The wording of answered and done (2026-12-01: only the status sync set it, so each restart
    // and every replica told sessions the Threads rules had changed, and back, 21 times in a night).
    setSettle(experimentalEnabled(flags, 'threads_close_settled'))
    setAtWorkSwitch(experimentalEnabled(flags, 'threads_working_by_task'))
    // Threads under a parent: its one sentence (thread-rules.ts THREADS_BRANCH_RULE).
    setThreadsLayers(experimentalEnabled(flags, 'threads_layers'))
  } catch { /* unread: its block is not told gone (block-sources.ts) */ }
}

/** Read every input of the default instructions as it is now. Never throws. */
export async function refreshPromptInputs(): Promise<void> {
  await Promise.all([
    refreshUserProfile().catch(() => null),
    refreshReplyLanguage().catch(() => null),
    readSwitches(),
  ])
}
