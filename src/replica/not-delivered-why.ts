/**
 * Why this host's own Walnut server did not deliver a message or an answer of its sessions while the
 * leader is away, as a code for its log (away-sends.ts hold, away-replies.ts notHere). While the cloud
 * companion leads, the hold is refused and the call goes on to it, so the companion's own reason
 * (core/leader/not-taken-why.ts) was all any log had: 2026-12-26, one of three answers held 17 minutes
 * could not be explained, its asker running on this very host.
 *
 * A closed list (tests/replica/not-delivered-why.test.ts). A code says the kind of cause, never the
 * message, a title or a target's name. Only for people reading logs: nothing decides by it.
 */
export const NOT_DELIVERED_WHY = {
  request_not_held: 'the request answered is in no record of this host: not its own, not the copy, not one its sessions opened',
  request_settled: 'the copy holds the request as answered or withdrawn: another answer to it is the leader\'s to judge',
  asker_not_running: 'the asking session is listed on this host, does not run, and was not started',
  asker_not_taking: 'the asking session runs on this host and nothing was written into it: a turn that takes no words, a paused budget, or its person stopped it',
  asker_elsewhere: 'the asking session is not one of this host\'s, and the answer could not be relayed to its host',
  target_elsewhere: 'no session of the target runs on this host',
  target_acp: 'the target runs on an engine only the leader reaches',
  target_not_started: 'the target on this host was given nothing: stopped and not started with the message, or running and taking none now (a turn that takes no words, a paused budget)',
  target_kept_local: 'the target is a task the leader keeps to itself',
  answer_for_user: 'an answer given for the user is recorded by the leader',
} as const

export type NotDeliveredWhy = keyof typeof NOT_DELIVERED_WHY
