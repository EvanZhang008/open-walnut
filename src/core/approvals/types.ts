/**
 * Approvals: a script, hook, CI step or agent asks a person to say yes before it goes on
 * (`walnut approve "<what>"`), and blocks until a person answers on one of their devices.
 *
 * Any device the person is signed in on answers, with one tap: the web console, the Mac app, the
 * iPhone app. Being signed in is enough, so an answer never depends on having one particular device
 * at hand. No device key, no enrollment, no device an approval is
 * bound to. Only a person answers: a session caller is refused on the answer route
 * (tests/core/agent-parity-ratchet.test.ts lists that refusal with its reason). An answer names the
 * request's digest (digest.ts), is used once, and is recorded with the device that gave it.
 */
import type { AskerContext } from './asker-context.js'

/**
 * Every approval Walnut makes now is `tap`. `biometric` is only in records an older Walnut wrote (it
 * asked for a device key's signature then); such a record is answered with a tap like any other.
 */
export type ApprovalMode = 'tap' | 'biometric'
export type ApprovalDecision = 'approve' | 'deny'
export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'canceled'

/**
 * The session id a machine's guards read when Walnut asks them about a line from elsewhere
 * (providers/host-guards-core.ts), the task after it. No session has it: a guard that would ask the
 * person for a yes gets a no at once, since nobody may be rung for a line nobody waits on.
 */
export const GUARD_ASKER = 'walnut-host-exec-'
export const isGuardAsker = (sessionId: string | undefined): boolean => sessionId?.startsWith(GUARD_ASKER) === true
export const GUARD_ASKS_WORDS = 'not asked: this command was sent to this machine from elsewhere, and nobody can be asked for a yes from there. Run it in a session on this machine, which can ask.'

/** Who asked: what the asking process could tell about itself. */
export interface ApprovalRequester {
  /** The machine the asking process ran on (a host name, or this machine's). */
  host: string
  /** The Walnut task whose session asked, when one did. */
  taskId?: string
  taskTitle?: string
  sessionId?: string
  /** The asking process's working directory and command line, when given. */
  cwd?: string
  command?: string
  /**
   * Whether Walnut saw the asking process inside the session it named (caller-proof.ts):
   * verified, unverified (another process named it, or Walnut could not look), none (no session).
   */
  identity?: 'verified' | 'unverified' | 'none'
  /** Why unverified: Walnut looked and the asking process is outside that session, or it could not look. */
  check?: 'outside' | 'unchecked'
  /** It came from a terminal Walnut opened for the task, not from the task's agent. */
  via?: 'terminal'
  /** A process on this machine sent it claiming to be a host's relay; it is read as its own. */
  relayClaimed?: true
  /** For a request from no session: the process that ran `walnut approve`, and the account. */
  process?: string
  /** The command line that ran `walnut approve`, read from the process table (the person reads what really runs). */
  ranBy?: string
  user?: string
  /** It asked from the machine Walnut runs on (not through a host's gateway): shown as "this computer", never its host name. */
  local?: boolean
  /**
   * A led ask only (led-asks.ts): the box that made it held no record of the asking session (its
   * host started it while the Mac was away), so `sessionId` and `taskId` are the asking host's own
   * word, taken from its Walnut server's frame over that host's link, with the asking process seen
   * inside the session by that host (web/routes/approvals-led.ts ledAsker). Such an asker speaks
   * for that one session on that one host, never for the task (same-asker.ts). The web console's
   * card says it in a line under who asks (web/src/components/approvals/approval-marks.tsx; the
   * phone app's card does not yet: docs/reference/approvals.md, "The card says it"). Absent: the
   * box's own records place the session on that host under that task. An older Walnut and an older
   * app ignore it.
   */
  hostWord?: true
}

export interface ApprovalAnswer {
  decision: ApprovalDecision
  /** When this store recorded it: every limit on using the answer counts from here. */
  at: string
  /**
   * When he gave it, only where that is earlier: given on the cloud companion while the leader was
   * away, or to the earlier ask of the same step (mac-asks-away.ts). For his screens and the words
   * to the asker; nothing could use the answer before `at`, so no limit counts from here.
   */
  tappedAt?: string
  mode: ApprovalMode
  /** The device that answered, as its client named it (an older Walnut's records also carry a key id). */
  device: { id?: string; name: string; kind: ApprovalDeviceKind }
  /** Only in records an older Walnut wrote: the device key that signed that answer. */
  keyId?: string
  signature?: string
}

/** `setting`: nobody was asked, because the person turned approvals off (ask-me.ts). */
export type ApprovalDeviceKind = 'iphone' | 'mac-app' | 'web' | 'cli' | 'setting'

export interface ApprovalRecord {
  id: string
  what: string
  detail?: string
  /**
   * `summary`: the detail is the request said in words for the person (Walnut's own asks: a browser
   * step, a sign-in, a password), so every screen shows it whole, never in a fold; else it is
   * technical (a command's context, a diff) and waits in Details, because a summary must be readable
   * without a tap and only technical text belongs in the fold.
   */
  detailRole?: 'summary'
  /** What the person is asked: sha256 hex of canonicalText() (digest.ts); an answer names it. */
  digest: string
  mode: ApprovalMode
  requester: ApprovalRequester
  createdAt: string
  expiresAt: string
  status: ApprovalStatus
  answer?: ApprovalAnswer
  /** When the asker read the decision; an approval is used once. */
  consumedAt?: string
  /** The sha256 of the run that used it (its `reader`): only that run's re-read, its answer lost on the way, is told used again. */
  consumedBy?: string
  /** Why it asks, the task's goal and its last steps, read when it asked (asker-context.ts). */
  context?: AskerContext
  /** Asked with `walnut approve --request-only`: the session reruns with --approval <id>. */
  requestOnly?: boolean
  /** Wait reads the decision; consume spends it once, with no retry grace. */
  singleUse?: boolean
  /** Not asked: approvals were off, so the step went ahead and this records it (ask-me.ts: which gate). */
  unasked?: string
  /** An ask the Approvals switch never answers, so its card offers no "stop asking me". */
  outsideSwitch?: boolean
  /**
   * Approving it needs Passwords unlocked in the window that answers, so the master password was
   * typed there: an agent's ask to read or change a locked note (docs/reference/locked-notes.md).
   * A deny needs nothing. An older Walnut ignores it and takes a tap.
   */
  needsPasswords?: true
  /**
   * A task's or a session's ask that stays open until the person answers, while they are away too,
   * with no clock of its own (store.ts createApproval `untilBack`; expiresAt is only a keep limit,
   * store.ts OPEN_MS, so screens show no countdown). An older Walnut and an older app ignore it and
   * read expiresAt as ever.
   */
  untilBack?: true
  /** A single-use ask its own task replaced with a newer one (store.ts): not one he left unanswered. */
  supersededBy?: string
  /** Withdrawn because its task finished or was deleted (store.ts withdrawTaskAsks): not one he left unanswered either. */
  taskEnded?: true
  /** When the asker first read how it ended, whatever it was (an expiry too): it knows. */
  readAt?: string
  /** When Walnut told the asking session the decision (tell-asker.ts), at most once. */
  askerToldAt?: string
  /** sha256 of the asker's wait token: only it may read and use the decision. */
  waitTokenHash: string
  /**
   * The hash of the op id of the write that asked (ask-again.ts): the same write sent again, its
   * answer lost on the way, is answered with this ask and a new wait token of its own (kept in
   * moreWaitTokenHashes), never a second ask. An older Walnut keeps both, reads only the first
   * token (a copy's token is bad_token there, and the asker is told the answer all the same) and
   * shows the hashes in its views, which no route takes.
   */
  askKeyHash?: string
  moreWaitTokenHashes?: string[]
  /** Only in records an older Walnut wrote: its "Let … sign your approvals" ask for this device key. */
  enrollsKey?: string
  canceledReason?: string
  /** When it was withdrawn (absent on one an older Walnut canceled). */
  canceledAt?: string
  /**
   * The test run that asked (core/test-run.ts): such an approval is shown only to that test
   * run and never pushed, so a test or a demo on the user's own Walnut never reaches their
   * devices, and an automated browser never sees (or clicks) one of the user's real ones.
   */
  testRun?: string
  /**
   * Absent: the leader's own ask, as every record before led asks. `companion`: an ask a box that
   * led the asking host made in its own store (led-asks.ts); its id has that owner's shape
   * (approval-owner.ts) and only that store answers, waits on, spends or withdraws it. An older
   * Walnut and an older app ignore both fields.
   */
  owner?: 'companion'
  /** A led ask: the host whose link carried it (its bridge alias) and the lead's epoch it was asked under. */
  led?: { host: string; epoch: number }
  /**
   * The earlier ask this one was asked again for (supersedes.ts): its asking command waited on that
   * ask, the leader that keeps it went away, and the box that leads meanwhile said to ask again. Only
   * a claim until the store that made the earlier ask checks `supersedesProof` and withdraws it.
   */
  supersedes?: string
  /** The asker's proof that it held the earlier ask's wait token (cli-token.ts supersedesProofOf): in no view. */
  supersedesProof?: string
  /**
   * On an ask asked again for an earlier one (`supersedes`): when its store first saw a wait with
   * one of its wait tokens, so its command took it and waits on it. The leader withdraws the
   * earlier ask only on this (supersedes.ts): an ask its command never waited on withdraws nothing.
   */
  askerWaitedAt?: string
  /**
   * On the leader's own ask he approved while the same step, asked again on the cloud companion, is
   * the ask its command waits on: that ask's id, the one to answer (supersedes.ts).
   */
  askedAgainAs?: string
  /**
   * In a view only, never stored: on the cloud companion, an ask of the leader's he answered while it
   * is away. Nothing goes on by the answer until the leader is back (mac-asks-away.ts).
   */
  waitsForMac?: true
  /**
   * Withdrawn because the person denied the same step as the other ask of its command
   * (supersedes.ts; `supersededBy` names that ask): the leader's own ask, when he denied the ask
   * asked again for it, which nobody waited on; and that ask asked again, when he denied the
   * leader's (beside `earlierStands`). Every run that reads it ends "denied", never "withdrawn",
   * and never asks the step anew.
   */
  deniedElsewhere?: true
  /**
   * On an ask asked again for an earlier one, withdrawn on the leader's word because the earlier ask
   * stands and decides the step (its command waits there, or he denied it there; store.ts
   * withdrawAskedAgain, `supersededBy` names that ask): a command that waits on this one goes back
   * to the earlier ask and reads its answer (cli-ask-again.ts), never "withdrawn". With
   * `deniedElsewhere` too when he denied it there: his no is read from this record first.
   */
  earlierStands?: true
  /**
   * On the leader's own ask: the hashes of the asking writes it answered "this ask is kept here"
   * (409 ask_is_here, supersedes.ts noteAskIsHere), so an ask the cloud companion made from the
   * same write is known to have nobody waiting on it. In no view.
   */
  hereKeyHashes?: string[]
  /**
   * A led ask only: the count of its changes, set in the same locked write that makes each change
   * (led-state.ts stampLedRev), so it only grows for one ask, across restarts and clock steps. The
   * Mac's mirror keeps the state with the highest count. Absent on a record from before it was kept
   * here (its first change counts from 0) and on every ask of the leader's own.
   */
  stateRev?: number
}

/** What clients see: never the wait tokens' hashes, nor the asking writes', nor a led ask's count of its changes, nor the proof of an ask asked again. */
export type ApprovalView = Omit<ApprovalRecord, 'waitTokenHash' | 'askKeyHash' | 'moreWaitTokenHashes' | 'stateRev' | 'supersedesProof' | 'hereKeyHashes'>

export interface ApprovalsFile {
  version: 1
  approvals: ApprovalRecord[]
}

export const APPROVAL_WHAT_MAX = 300
export const APPROVAL_DETAIL_MAX = 32_000
export const APPROVAL_DEFAULT_TIMEOUT_MS = 10 * 60_000
export const APPROVAL_MAX_TIMEOUT_MS = 24 * 60 * 60_000
export const APPROVAL_MIN_TIMEOUT_MS = 10_000
/** Decided approvals are kept this long for the record. */
export const APPROVAL_KEEP_MS = 30 * 24 * 60 * 60_000
export const APPROVAL_KEEP_MAX = 500
/**
 * How long the person's answer to an ask open until they answer (untilBack) is taken after their
 * tap: a yes nobody took within it is not spent later, so a run of the same command weeks after
 * goes back to the person (the asking session is told the answer at once, and reruns then).
 */
export const ANSWER_TAKE_MS = 60 * 60_000

/** One wait call holds at most this long, so it passes every relay on the way. */
export const APPROVAL_WAIT_MAX_MS = 12_000

/** For the asking agent: where the person is asked. */
export const WHERE_ASKED = 'They are asked in Walnut, on any device they are signed in on (a notification wherever it is open)'

/** An ask's end as its asker keeps it: until when (epoch ms), and whether it waits for the person to be back. */
export interface AskEnd { until: number; untilBack?: boolean }

export function askEndOf(a: Pick<ApprovalView, 'expiresAt' | 'untilBack'>): AskEnd {
  return { until: Date.parse(a.expiresAt) || Date.now(), ...(a.untilBack ? { untilBack: true } : {}) }
}

/**
 * For the asking agent: how long its ask stays open, read from the approval. One that waits until
 * the person answers (store.ts `untilBack`) lets the agent end its turn and be told the answer, and
 * it never asks again on a clock: an ask with a short limit would expire, and be asked again, while
 * nobody is there to answer it.
 */
export function askOpenWords(e: AskEnd, now = Date.now()): string {
  if (e.untilBack) {
    return 'The ask stays open until they answer, while they are away too: it never expires on a clock. '
      + 'If they do not answer within a few holds, end your turn with one plain sentence on what you wait for, never the agent-ack line: Walnut tells this session the answer; then make the same call again to go on. '
      + 'Do not ask again meanwhile, and do not ask them about it in chat or anywhere else.'
  }
  return `The ask stays open ${Math.max(1, Math.round((e.until - now) / 60_000))} minutes.`
}

/** For the asking agent: its ask ran out with no answer. */
export function askExpiredWords(e: AskEnd | undefined): string {
  return e?.untilBack
    ? `Nobody answered by ${new Date(e.until).toISOString()}: the person did not come back to it in time. Nothing was done. Do not ask again by yourself; say in your report that the step waits for them.`
    : 'Nobody answered in time: nothing was done.'
}

export function isTerminal(status: ApprovalStatus): boolean {
  return status !== 'pending'
}
