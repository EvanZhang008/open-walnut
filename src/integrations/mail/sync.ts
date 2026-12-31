/**
 * The poll loop: one interval, one budget, and a bounded amount of work per tick.
 *
 * Everything here exists to keep a mail sync from being able to hurt the rest of Walnut:
 *
 * - ONE timer for every account. A timer per account is how a poller with ten mailboxes turns
 *   into ten overlapping fetches at the same second every two minutes.
 * - A TICK BUDGET, checked between containers, with retention last. Under pressure the sweep
 *   is the first thing dropped, because a cache that is 200 rows too big is not a problem and
 *   a tick that never ends is.
 * - WHAT THE BUDGET DROPS ROTATES. Breaking out of the container loop on the deadline is right;
 *   restarting the next wide sweep at the same index is not, because an account with more folders
 *   than fit in one tick then abandons the same trailing folders forever. See `sweepOrder`.
 * - PUSH AND POLL SHARE ONE FETCH PATH. `provider.watch` hands back a hint; the hint flips a
 *   flag and kicks this loop. No provider callback ever does I/O, so no provider callback can
 *   block the event loop.
 * - ONE CONTAINER FAILING IS ONE CONTAINER FAILING. Any code but `auth` is logged, counted and
 *   stepped over; the sweep carries on and the account is only called down when EVERY container it
 *   reached failed. Without this rule, a label the server refuses to SELECT throws out of the
 *   container loop and ends the sweep, so the folders after it in order are never polled and each
 *   shows its true size (the mailbox LIST works) over an empty message list.
 * - PER ACCOUNT BACKOFF, and an `auth` failure STOPS that account. Retrying a wrong password
 *   every two minutes is how an account gets locked out; the account waits for the human, one
 *   recoverable notification says so, and the next good poll retires it.
 * - A FOLDER SOMEBODY IS LOOKING AT JUMPS THE QUEUE (`refreshMailbox`). The rotation is the right
 *   answer for a background loop and the wrong answer to a click: with 67 folders it is the better
 *   part of an hour before a given one comes around.
 * - It does not run on a replica at all. Two boxes polling one mailbox double every fetch and
 *   every write, and only the primary owns the outside account.
 */
import {
  BODY_PREFETCH_LIMIT,
  callProvider,
  DEFAULT_LIMITS,
  MailServiceError,
  providerErrorCode,
  reasonOf,
  withBudget,
  type MailIncomingCapture,
  type MailIncomingFinish,
  type MailSyncHost,
  type MailSyncLimits,
} from './contract.js'
import type { MailEvents, MailHeadline } from './events.js'
import type { MailRetention } from './retention.js'
import type { MailService } from './service.js'
import type { MailStore, MailboxRow } from './store.js'
import type { Disposable, MailProviderSpec, MailboxRole } from './types.js'

/** How long one tick may run before it hands the event loop back. */
export const TICK_BUDGET_MS = 20_000

/** The inbox is polled every tick; every other container on every Nth. */
export const NON_INBOX_EVERY = 5

/** At most one re-list per account this often on the evidence of a stale-looking count. */
export const STALE_COUNT_RELIST_MS = 5 * 60_000

/** Envelopes per poll request. */
export const PAGE_LIMIT = 50

/** Pages one container may take in one tick, so a first backfill spreads over several. */
export const MAX_PAGES_PER_TICK = 20

export const MIN_BACKOFF_MS = 60_000
export const MAX_BACKOFF_MS = 30 * 60_000

/**
 * How long ONE on-demand folder fetch may run.
 *
 * Under the tick budget on purpose: a human is holding a browser connection open waiting for this,
 * and the first page is what fills the screen. Whatever history is left behind it is the background
 * sweep's job, so this can afford to be short.
 */
export const MAILBOX_FETCH_BUDGET_MS = 9_000

export interface TickReport {
  polled: number
  added: number
  updated: number
  skipped: number
  /** True when the budget ran out before every account had its turn. */
  incomplete: boolean
}

/** What one on-demand fetch of a single folder did. `reason` is only set when it did nothing. */
export interface MailboxFetchReport {
  fetched: boolean
  added: number
  updated: number
  reason?: 'replica' | 'stopped' | 'unknown-mailbox' | 'failed'
  /** The provider's own words, for a `failed` fetch, so the console can say what went wrong. */
  detail?: string
}

interface AccountState {
  /** Per-account tick count, which is what the every-Nth rule counts. */
  polls: number
  failures: number
  /** Backoff gate: no timer-driven poll before this instant. */
  nextAt: number
  /** An `auth` failure parks the account until a human-driven refresh or a good poll. */
  paused: boolean
  /** Containers a watch hint marked, polled on the next tick whatever the Nth rule says. */
  dirty: Set<string>
  /** False until one sync of this account drained every container it looked at. */
  backfilled: boolean
  /** Whether this process asked yet if the account resumes a cache synced before (see syncAccount). */
  resumeChecked: boolean
  /**
   * While a resumed account's sweep has not drained: only mail that arrived after this instant (the
   * last sync before the restart, less a margin) is new. Older mail the sweep still lists (a first
   * backfill cut short by the restart) stays a backfill. Null otherwise.
   */
  resumeSince: number | null
  /**
   * Where the next WIDE sweep starts among the non-inbox containers, wrapping.
   *
   * In memory only, and it does not need to survive a restart: it is a fairness cursor, and a
   * process that starts again at 0 has simply not starved anything yet.
   */
  sweepFrom: number
  /**
   * Re-list this account's folders on the next chance rather than on the every-Nth rule.
   *
   * Set when an unread check cleared rows: the folder's own count has moved too, and waiting for the fifth
   * tick left the sidebar reading a number the list below it no longer agreed with for ten minutes.
   */
  relistDue: boolean
  /** When a check last asked for a re-list because the count looked stale. Bounds that ask; see below. */
  staleRelistAt: number
}

/** How far back a resumed account's news reaches before its last sync: a provider's arrival stamp can trail its listing. */
export const RESUME_MARGIN_MS = 2 * 60_000

/** The instant a resumed account's news starts from: its inbox's last sync before the restart, less the margin; null when it never synced. */
export function resumeSinceOf(mailboxes: readonly Pick<MailboxRow, 'role' | 'cursor' | 'last_sync_at'>[]): number | null {
  const synced = mailboxes.filter((row) => row.role === ('inbox' satisfies MailboxRole) && !!row.cursor && Number.isFinite(row.last_sync_at) && (row.last_sync_at ?? 0) > 0)
  if (synced.length === 0) return null
  return Math.min(...synced.map((row) => row.last_sync_at as number)) - RESUME_MARGIN_MS
}

function emptyState(): AccountState {
  return {
    polls: 0, failures: 0, nextAt: 0, paused: false, dirty: new Set(),
    backfilled: false, resumeChecked: false, resumeSince: null, sweepFrom: 0, relistDue: false, staleRelistAt: 0,
  }
}

/** Every folder's two counts, as one comparable string. */
function countsOf(rows: MailboxRow[]): string {
  return rows
    .map((row) => `${row.mailbox_id}\u0000${row.unread ?? 0}\u0000${row.total ?? 0}`)
    .sort()
    .join('\u0001')
}

/** Which folders there are and what each is for: moves only when a folder comes, goes or changes role. */
function rolesOf(rows: MailboxRow[]): string {
  return rows.map((row) => `${row.mailbox_id}\u0000${row.role ?? ''}`).sort().join('\u0001')
}

/**
 * The order one wide sweep visits its containers: every inbox first, then the rest from `from`.
 *
 * The rotation is the whole point. The container loop stops on the tick deadline, which is
 * correct, but a mailbox with more folders than fit in one tick used to abandon the SAME trailing
 * folders on every wide tick, permanently and silently: a real account measured 63 folders at up
 * to a second each against a 20 second budget, so everything past folder 20 was never synced once.
 * Starting each sweep further along means the set that gets dropped moves, and every folder is
 * reached within a few ticks.
 *
 * The inbox is never rotated away: it is the one container a human is watching, and it is polled
 * on every tick anyway, so spending a rotation slot on it would only cost the tail folders a turn.
 */
function sweepOrder(
  mailboxes: MailboxRow[],
  from: number,
): { containers: MailboxRow[]; rotated: number } {
  const inbox = (row: MailboxRow): boolean => row.role === ('inbox' satisfies MailboxRole)
  const rest = mailboxes.filter((row) => !inbox(row))
  if (rest.length === 0) return { containers: [...mailboxes], rotated: 0 }
  const at = ((from % rest.length) + rest.length) % rest.length
  return {
    containers: [...mailboxes.filter(inbox), ...rest.slice(at), ...rest.slice(0, at)],
    rotated: rest.length,
  }
}

/** How long one `categoryHints` call may take; a slow answer keeps the last hints. */
export const CATEGORY_HINTS_BUDGET_MS = 10_000

/** The slice of `MailSortEngine` the poll loop uses. */
export interface MailSyncSortHook {
  groupedOn(): boolean
  refreshIdentities(): Promise<void>
  applyCategoryHints(accountId: string, mailboxId: string, lists: { promotions: string[]; social: string[] }): Promise<number>
  /** A folder appeared, went, or changed role: the engine's inbox / sent sets are stale. */
  foldersChanged?(): void
}

export class MailSync {
  private readonly states = new Map<string, AccountState>()
  private readonly watches = new Map<string, Disposable>()
  private timer: Disposable | null = null
  private configWatch: Disposable | null = null
  private kickPending: Disposable | null = null
  private running: Promise<unknown> | null = null
  private rotation = 0
  private lastTickAt = 0
  private limits: MailSyncLimits = DEFAULT_LIMITS
  private ready: Promise<void> | null = null
  private stopped = false

  constructor(private readonly deps: {
    walnut: MailSyncHost
    store: MailStore
    service: MailService
    retention: MailRetention
    events: MailEvents
    /**
     * The send ledger's reaper. Optional so a test can drive a poll loop without the write path.
     *
     * It rides the tick because a row stuck in `sending` only happens when the process died
     * mid-attempt, so the thing that has to notice is whatever runs next, and the tick is the one
     * timer this plugin owns. It goes FIRST: it is a bounded batch against a handful of rows, and
     * a draft that is stuck showing "sending" is the most alarming thing a mail console can show.
     * Both of these run INSIDE the tick's deadline; before they did not, and between them they
     * could spend the whole budget on letter writes and starve the poll they share it with.
     */
    sends?: { reap(deadlineAt?: number): Promise<number> }
    /** The frozen-draft reconciler: crashes in the approval window, and lost answers. */
    approvals?: { reconcile(deadlineAt?: number): Promise<{ unfrozen: number; resumed: number }> }
    /**
     * The daily digest. Optional for the same reason the two above are: a test can drive the poll
     * loop without the letter path.
     *
     * It rides the tick because "is today's digest due" is a clock question, and this is the one
     * timer the plugin owns. It runs AFTER the poll and BEFORE retention: after, so the digest
     * describes the mail this tick just fetched rather than the previous tick's; before, because
     * retention is what the budget is allowed to eat and this is not.
     */
    digest?: { maybeSend(deadlineAt?: number): Promise<unknown> }
    /**
     * Inbox sorting. Optional: without it every received mail counts as Important, exactly as
     * before. With it, a tick refreshes the provider's own category hints (Gmail tabs) and, when
     * grouping is on, `messages-received` announces only the mail that landed in Important.
     */
    sort?: MailSyncSortHook
    /** The router intake for arrived mail; optional so a loop without routers runs as before. */
    captureIncoming?: MailIncomingCapture
    /**
     * Enters again what the intake could not enter yet (a failed intake, a mailbox no router reads):
     * once per tick for each account past its first backfill. Never throws into the poll.
     */
    retryIncoming?: (accountId: string) => Promise<void>
  }) {}

  get polling(): boolean {
    return this.timer !== null
  }

  /**
   * The provider's own category verdicts (Gmail tabs) for the inbox, once per tick, read-only.
   * Bounded: a slow or failing answer keeps the hints already stored, and never fails the poll.
   */
  private async refreshCategoryHints(accountId: string, spec: MailProviderSpec, mailboxId: string, first: boolean): Promise<void> {
    const sort = this.deps.sort
    if (!sort) return
    // Again after the pages: a Cc seen in this tick's mail changes how the account is matched.
    await sort.refreshIdentities().catch(() => undefined)
    if (!spec.categoryHints) return
    try {
      const lists = await withBudget(
        Promise.resolve().then(() => spec.categoryHints!(accountId, mailboxId)),
        CATEGORY_HINTS_BUDGET_MS,
      )
      if (!lists) return
      const moved = await sort.applyCategoryHints(accountId, mailboxId, lists)
      if (moved > 0 || first) {
        this.deps.walnut.log.debug?.('mail category hints applied', { accountId, mailboxId, moved })
      }
    } catch (error) {
      this.deps.walnut.log.warn('mail category hints failed; keeping the last ones', {
        accountId, error: reasonOf(error).slice(0, 200),
      })
    }
  }

  get lastTick(): number {
    return this.lastTickAt
  }

  /** Arms the interval, unless this box is a replica, in which case it arms nothing. */
  start(): void {
    if (this.stopped || this.timer) return
    if (this.deps.walnut.replica) {
      this.deps.walnut.log.info('mail polling stays off on a replica')
      return
    }
    this.ready = this.loadLimits()
    // Not awaited: activation registers and gets out of the way, and the first tick is a
    // whole interval away. `tick()` waits for this promise, so nothing can race it.
    void this.ready.then(() => {
      if (this.stopped || this.timer) return
      this.timer = this.arm()
    })
    this.configWatch = this.deps.walnut.config.onChange(() => {
      const before = this.limits.pollIntervalSeconds
      this.ready = this.loadLimits().then(() => {
        // The interval is baked into the armed timer, so a new value means a new timer. Without
        // this, changing the poll interval in Settings looked like it worked and changed nothing
        // until the next server restart.
        if (this.stopped || this.limits.pollIntervalSeconds === before) return
        this.timer?.dispose()
        this.timer = this.arm()
        this.deps.walnut.log.info('mail poll interval changed', {
          fromSeconds: before, toSeconds: this.limits.pollIntervalSeconds,
        })
      })
      return this.ready
    })
  }

  private arm(): Disposable {
    return this.deps.walnut.timers.interval(
      () => this.runTick({}).then(() => undefined),
      Math.max(5, this.limits.pollIntervalSeconds) * 1_000,
    )
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.timer?.dispose()
    this.timer = null
    this.configWatch?.dispose()
    this.configWatch = null
    this.kickPending?.dispose()
    this.kickPending = null
    for (const watch of this.watches.values()) {
      try { await watch.dispose() }
      catch { /* a provider that fails to unsubscribe is its own problem */ }
    }
    this.watches.clear()
    // Awaited so a dispose cannot leave a tick writing into a database that is closing.
    await this.running?.catch(() => undefined)
  }

  /**
   * Drop everything this loop remembers about an account.
   *
   * Called when the account is deleted. Without it a delete-then-re-add inherits the deleted
   * account's `paused` flag and its backoff, so a freshly added account with a correct password
   * sits parked waiting for a human who has already done the work.
   */
  async forget(accountId: string): Promise<void> {
    this.states.delete(accountId)
    const watch = this.watches.get(accountId)
    if (!watch) return
    this.watches.delete(accountId)
    try { await watch.dispose() }
    catch { /* a provider that fails to unsubscribe is its own problem */ }
  }

  /**
   * A watch hint arrived. NO I/O happens here, by construction: a Map write and a timer.
   *
   * The provider callback runs on whatever the provider's transport calls it from, so anything
   * awaited here would be a fetch on someone else's stack, in the middle of the event loop.
   */
  markDirty(accountId: string, mailboxId?: string): void {
    const state = this.stateFor(accountId)
    if (mailboxId) state.dirty.add(mailboxId)
    // A hint also clears the backoff gate: the server just told us there is something there.
    state.nextAt = 0
    this.kick()
  }

  /**
   * A human asked. Polls every container and ignores both gates, because `force` is checked
   * where the gates are.
   *
   * It deliberately does NOT clear `paused` first. Clicking refresh is not what fixes an
   * account; a poll that succeeds is, and `onGoodPoll` needs to still see the park to know it
   * has something to retire. Clearing it here made the recovery silent: the mirror stayed
   * `auth-required` with a working password behind it.
   */
  async refresh(accountId?: string): Promise<TickReport> {
    if (this.deps.walnut.replica) return { polled: 0, added: 0, updated: 0, skipped: 0, incomplete: false }
    return this.runTick({ force: true, ...(accountId ? { only: accountId } : {}) })
  }

  /**
   * Fetch ONE container now, because somebody is looking at it.
   *
   * The rotation gets every folder eventually, and "eventually" is the wrong answer to a click: a
   * real account with 67 folders needs several sweeps ten minutes apart to come around, so a folder
   * the human just opened would show its true size next to an empty list for the best part of an
   * hour. This is the one place that jumps the queue.
   *
   * Deliberately NOT `markDirty` plus a kick, which is the cheaper-looking version of this: a
   * narrow tick visits the INBOX first, and an inbox still walking its history backwards takes
   * twenty pages a tick, so the folder somebody is waiting for sits behind it. This polls the one
   * container and nothing else, and re-lists nothing (a mailbox list costs a STATUS round trip per
   * folder, which is the whole reason it only runs every fifth tick).
   *
   * Queued behind any tick already running, for the same reason ticks are queued behind each other:
   * two polls of one container race each other's cursor writes.
   */
  async refreshMailbox(accountId: string, mailboxId: string): Promise<MailboxFetchReport> {
    if (this.deps.walnut.replica) return { fetched: false, reason: 'replica', added: 0, updated: 0 }
    return this.queue(async () => {
      if (this.stopped) return { fetched: false, reason: 'stopped', added: 0, updated: 0 }
      if (this.ready) await this.ready.catch(() => undefined)
      const rows = await this.deps.store.listMailboxes(accountId)
      const row = rows.find((one) => one.mailbox_id === mailboxId)
      // Not an error the human can act on: a folder the server stopped listing is exactly what the
      // prune above removes, and the console's next mailbox read will drop the row from the screen.
      if (!row) return { fetched: false, reason: 'unknown-mailbox', added: 0, updated: 0 }
      const state = this.stateFor(accountId)
      const spec = this.deps.service.provider(accountId)
      try {
        // Asked before the fetch, which moves the folder's own last-sync time.
        const newsFrom = await this.newsFrom(accountId)
        const wasBackfilled = state.backfilled
        const outcome = await this.syncContainer(
          accountId,
          row,
          spec,
          Date.now() + MAILBOX_FETCH_BUDGET_MS,
        )
        state.dirty.delete(mailboxId)
        // The next poll never lists this mail as new again, so its router hears of it now or never.
        // A folder that reset during the fetch lists its old mail from the top: none of it just arrived.
        await this.routeArrivals(accountId, outcome.headlines, {
          inbox: row.role === ('inbox' satisfies MailboxRole), newsFrom: wasBackfilled && !state.backfilled ? null : newsFrom,
        })
        // A poll that succeeded is what retires a park, here as much as in the loop: this one went
        // through the same connection with the same credential.
        await this.onGoodPoll(accountId, state)
        // The server answered, and what it said was "there is no such folder". Reported as such
        // rather than as a fetch of nothing, or the console would go on to explain an empty list as
        // a folder whose mail is all older than the cache keeps.
        if (outcome.missing) return { fetched: false, reason: 'unknown-mailbox', added: 0, updated: 0 }
        return { fetched: true, added: outcome.added, updated: outcome.updated }
      } catch (error) {
        // Only `auth` is the ACCOUNT's problem. One folder refusing must not park an account whose
        // password is fine, which is the same rule the sweep follows.
        if (providerErrorCode(error) === 'auth') await this.onFailedPoll(accountId, state, error)
        this.deps.walnut.log.warn('mail on-demand folder fetch failed', {
          accountId,
          mailboxId,
          code: providerErrorCode(error) ?? 'unknown',
          error: reasonOf(error).slice(0, 200),
        })
        return {
          fetched: false,
          reason: 'failed',
          added: 0,
          updated: 0,
          detail: reasonOf(error).slice(0, 300),
        }
      }
    })
  }

  /** Run a cache wipe between ticks; each account it returns lists from the top again as a backfill. */
  resetAccountBackfill(work: () => Promise<readonly string[]>): Promise<void> {
    return this.queue(async () => {
      for (const accountId of await work()) this.stateFor(accountId).backfilled = false
    })
  }

  /** An unread check cleared rows of this account: its folder counts are due a re-list. */
  markRelistDue(accountId: string): void {
    this.stateFor(accountId).relistDue = true
  }

  /**
   * List one account's folders again now, in this loop's queue (never beside a tick): a filter that
   * just made its folder shows in the sidebar without waiting for the next poll. Errors stay here;
   * the next tick lists them anyway.
   */
  relistNow(accountId: string): Promise<void> {
    this.markRelistDue(accountId)
    return this.queue(async () => {
      const state = this.stateFor(accountId)
      if (!state.relistDue) return
      await this.refreshMailboxes(accountId, this.deps.service.provider(accountId), state, false)
    }).catch((error) => {
      this.deps.walnut.log.warn('mail folder relist failed', { accountId, error: String(error).slice(0, 200) })
    })
  }

  /**
   * One tick. Also the test seam: a test drives this directly rather than waiting on a timer.
   *
   * Serialized on `this.running`: two overlapping ticks would double every fetch and race
   * every cursor write, and the interval firing while a slow tick is still going is normal.
   */
  runTick(options: { force?: boolean; only?: string }): Promise<TickReport> {
    return this.queue(() => this.tick(options))
  }

  /**
   * Run `work` after whatever this loop is already doing, and never two at once.
   *
   * A previous job that REJECTED does not stop the next one: the chain is about ordering, and each
   * job owns its own failure handling.
   */
  private queue<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.running ?? Promise.resolve(null)
    const current = previous.catch(() => null).then(work)
    this.running = current
    void current.finally(() => { if (this.running === current) this.running = null }).catch(() => undefined)
    return current
  }

  private async tick(options: { force?: boolean; only?: string }): Promise<TickReport> {
    const report: TickReport = { polled: 0, added: 0, updated: 0, skipped: 0, incomplete: false }
    if (this.stopped || this.deps.walnut.replica) return report
    if (this.ready) await this.ready.catch(() => undefined)

    const startedAt = Date.now()
    this.lastTickAt = startedAt
    const deadlineAt = startedAt + TICK_BUDGET_MS

    if (this.deps.sends) {
      try {
        const reaped = await this.deps.sends.reap(deadlineAt)
        if (reaped > 0) this.deps.walnut.log.warn('mail sends reaped as unknown', { reaped })
      } catch (error) {
        this.deps.walnut.log.warn('mail send reaper failed', { error: reasonOf(error).slice(0, 200) })
      }
    }
    if (this.deps.approvals) {
      try {
        await this.deps.approvals.reconcile(deadlineAt)
      } catch (error) {
        this.deps.walnut.log.warn('mail approval reconciler failed', {
          error: reasonOf(error).slice(0, 200),
        })
      }
    }

    let accounts = (await this.deps.store.listAccounts()).filter((row) => row.state !== 'disabled')
    // Pruned against EVERY live account, before `only` narrows the list: a one-account refresh used
    // to dispose every other account's watch, so their new mail waited for the next full tick.
    this.pruneWatches(new Set(accounts.map((row) => row.account_id)))
    if (options.only) accounts = accounts.filter((row) => row.account_id === options.only)

    // Round robin from where the last tick stopped, so a slow first account cannot starve the
    // rest for as long as it stays slow.
    const offset = accounts.length > 0 ? this.rotation % accounts.length : 0
    const ordered = [...accounts.slice(offset), ...accounts.slice(0, offset)]
    let processed = 0

    for (const account of ordered) {
      if (Date.now() >= deadlineAt) { report.incomplete = true; break }
      processed += 1
      const state = this.stateFor(account.account_id)
      // Reads only the cache, so it runs for an account in backoff too.
      await this.retryIncoming(account.account_id, state)
      if (!options.force && (state.paused || Date.now() < state.nextAt)) {
        report.skipped += 1
        continue
      }
      const outcome = await this.syncAccount(account.account_id, state, deadlineAt, !!options.force)
      report.polled += 1
      report.added += outcome.added
      report.updated += outcome.updated
    }
    this.rotation = accounts.length > 0 ? (offset + processed) % accounts.length : 0

    // Never on a partial pass: `only` is one account's refresh and `force` is a human clicking it,
    // and a digest built from one account would report the others as having no unread mail at all.
    if (this.deps.digest && !options.only && Date.now() < deadlineAt) {
      try {
        await this.deps.digest.maybeSend(deadlineAt)
      } catch (error) {
        this.deps.walnut.log.warn('mail digest failed', { error: reasonOf(error).slice(0, 200) })
      }
    }

    // LAST, on whatever budget is left. A skipped sweep costs some disk; a sweep that eats the
    // tick costs every account its poll.
    if (Date.now() < deadlineAt) {
      try {
        const swept = await this.deps.retention.retain(this.limits, deadlineAt)
        if (swept.messagesDeleted || swept.bodiesDropped) {
          this.deps.walnut.log.debug('mail retention swept', { ...swept })
        }
      } catch (error) {
        this.deps.walnut.log.warn('mail retention failed', { error: reasonOf(error).slice(0, 200) })
      }
    } else {
      report.incomplete = true
    }
    return report
  }

  private async syncAccount(
    accountId: string,
    state: AccountState,
    deadlineAt: number,
    force: boolean,
  ): Promise<{ added: number; updated: number }> {
    let added = 0
    let updated = 0
    try {
      const spec = this.deps.service.provider(accountId)
      state.polls += 1
      this.ensureWatch(accountId, spec)
      // Who the account is, before any of its mail is sorted (a local read). Without it a new
      // account's first backfill was sorted knowing no address of its own, so nothing was "to me",
      // and all of it was sorted again once the end of the tick learned the address.
      await this.deps.sort?.refreshIdentities().catch(() => undefined)

      const mailboxes = await this.refreshMailboxes(accountId, spec, state, force)
      // A restart is not an account being added: an inbox this cache synced before keeps its cursor
      // across restarts and goes on from where it stopped, so what arrived while Walnut was down is
      // new mail and reaches the router. Only that: mail from before the last sync (a first backfill
      // the restart cut short) is not news. Asked once per process: a reset or wipe later is a real backfill.
      if (!state.resumeChecked) {
        state.resumeChecked = true
        const since = resumeSinceOf(mailboxes)
        if (!state.backfilled && since !== null) {
          state.backfilled = true
          state.resumeSince = since
        }
      }
      const wide = force || state.polls % NON_INBOX_EVERY === 1
      const sweep = wide ? sweepOrder(mailboxes, state.sweepFrom) : {
        containers: mailboxes.filter(
          (row) => row.role === ('inbox' satisfies MailboxRole) || state.dirty.has(row.mailbox_id),
        ),
        rotated: 0,
      }
      const containers = sweep.containers

      const headlines: MailHeadline[] = []
      // Arrivals outside the Inbox: never announced, routed only to a router that watches their folder.
      const otherHeadlines: MailHeadline[] = []
      let exhausted = true
      // Counted separately from `added`: a message appearing in Sent is one the user sent, and
      // announcing it as "received" is wrong in the one place a human reads the number.
      let received = 0
      let receivedImportant = 0
      const importantHeadlines: MailHeadline[] = []
      let visited = 0
      /** Non-inbox containers visited, which is what the rotation cursor counts. */
      let visitedRotated = 0
      /** The container loop stopped on the deadline, so some containers were never reached. */
      let ranOut = false
      /** Containers the sweep reached whose own poll failed. */
      let failed = 0
      let lastFailure: unknown = null
      /** The inbox answered this tick, which is what makes the unread check below worth a call. */
      let inboxPolled = false
      for (const mailbox of containers) {
        if (Date.now() >= deadlineAt) { exhausted = false; ranOut = true; break }
        let outcome
        try {
          outcome = await this.syncContainer(accountId, mailbox, spec, deadlineAt)
        } catch (error) {
          // ONE CONTAINER FAILING IS ONE CONTAINER FAILING. If this escaped to the account's catch,
          // it would end the sweep and every folder after the bad one would never be reached. The
          // rotation cursor is only advanced on the deadline path below, so the next wide sweep
          // would restart at the same index and fail at the same folder, permanently. One label the
          // server will not open (for example, a parent label that only holds children) would leave
          // every later folder showing its true size next to an empty list.
          //
          // `auth` is the one code that still stops the sweep: the credential belongs to the
          // ACCOUNT, so carrying on would be sixty more wrong sign-ins on the way to a lockout.
          if (providerErrorCode(error) === 'auth') throw error
          failed += 1
          lastFailure = error
          // Counted as VISITED, because it was: the rotation must move past a container that
          // cannot be polled, or a permanent refusal pins the cursor and starves the tail again.
          visited += 1
          if (mailbox.role === ('inbox' satisfies MailboxRole)) {
            // `exhausted` decides exactly ONE thing now: whether this account's first backfill is
            // done, which is what suppresses "you have 4812 new messages" for an account being
            // added. That number counts INBOX mail, so only a failed inbox can leave the question
            // open. Letting any refused folder clear the flag was wrong in the other direction:
            // an account with one permanently unopenable label would never announce new mail
            // again, silently, for as long as the folder existed.
            exhausted = false
          } else {
            visitedRotated += 1
          }
          state.dirty.delete(mailbox.mailbox_id)
          this.deps.walnut.log.warn('mail container poll failed, sweep continues', {
            accountId,
            mailboxId: mailbox.mailbox_id,
            code: providerErrorCode(error) ?? 'unknown',
            error: reasonOf(error).slice(0, 200),
          })
          continue
        }
        added += outcome.added
        updated += outcome.updated
        if (mailbox.role === ('inbox' satisfies MailboxRole)) {
          received += outcome.received
          headlines.push(...outcome.headlines)
        } else {
          otherHeadlines.push(...outcome.headlines)
        }
        if (mailbox.role === ('inbox' satisfies MailboxRole)) {
          receivedImportant += outcome.importantAdded
          importantHeadlines.push(...outcome.importantHeadlines)
          inboxPolled = !outcome.missing
        } else {
          visitedRotated += 1
        }
        visited += 1
        exhausted = exhausted && outcome.exhausted
        state.dirty.delete(mailbox.mailbox_id)
      }
      // Named, because it used to be invisible: an account whose tail folders never synced looked
      // exactly like an account with nothing in them.
      if (ranOut) {
        this.deps.walnut.log.warn('mail sync ran out of tick budget', {
          accountId, containers: containers.length, visited, left: containers.length - visited,
        })
      }
      // Only a WIDE sweep moves the cursor, and that includes the reset. A narrow tick visits the
      // inbox and drains it, so it would report a completed sweep almost every time: resetting on
      // those would put every wide sweep back at index 0 and undo the rotation entirely.
      //
      // Which way it moves is decided by `ranOut` — did the loop stop early — and NOT by whether
      // every container drained. Those were the same question until a container was allowed to fail
      // without ending the sweep: a folder the server refuses never drains, so keying the reset on
      // `exhausted` left the cursor untouched on a sweep that had in fact visited everything, and
      // the next one repeated the same prefix.
      if (wide) {
        state.sweepFrom = ranOut && sweep.rotated > 0
          ? (state.sweepFrom + visitedRotated) % sweep.rotated
          : 0
      }

      const inbox = mailboxes.find((row) => row.role === 'inbox')

      // One event per account per tick, and none at all for the first backfill: "you have 5000
      // new messages" is the account being added, not news.
      // With grouping on, the count and headlines are Important's only (a newsletter burst is not "new
      // mail that needs you"); `importantAdded` rides the event either way.
      const announcing = state.backfilled
      if (announcing && state.resumeSince !== null) {
        const since = state.resumeSince
        const fresh = await this.arrivedSince(accountId, [...headlines, ...importantHeadlines, ...otherHeadlines], since)
        const keep = (list: MailHeadline[]) => list.splice(0, list.length, ...list.filter((one) => !one.messageId || fresh.has(one.messageId)))
        keep(headlines); keep(importantHeadlines); keep(otherHeadlines)
        received = Math.min(received, headlines.length)
        receivedImportant = Math.min(receivedImportant, importantHeadlines.length)
      }
      const grouped = announcing && (this.deps.sort?.groupedOn() ?? false)
      const importantIds = new Set(importantHeadlines.map((one) => one.messageId))
      /** `null` keeps the headlines as ingested; a list replaces them (never adding a non-Important one when grouped). */
      const announce = (shown: readonly MailHeadline[] | null): void => {
        const list = shown === null ? (grouped ? importantHeadlines : headlines)
          : grouped ? shown.filter((one) => importantIds.has(one.messageId)) : [...shown]
        this.deps.events.messagesReceived(accountId, grouped ? receivedImportant : received, list, receivedImportant)
      }
      // The router intake reads the arrivals first; the event then waits for the prefetch so it names the filled sender.
      const deferred = announcing && !!this.deps.captureIncoming && headlines.length > 0
      const finish = deferred ? await this.captureIncoming(accountId, headlines) : null
      // Without the router intake, announce the captured snapshot before prefetch can change its content version.
      if (announcing && !deferred) announce(null)
      try {
        if (inbox && Date.now() < deadlineAt) {
          await this.deps.service.prefetchBodies(accountId, inbox.mailbox_id, BODY_PREFETCH_LIMIT, deadlineAt)
        }
      } finally {
        if (deferred) announce(finish ? await this.finishIncoming(accountId, finish) : null)
      }
      if (announcing && otherHeadlines.length > 0) await this.routeArrivals(accountId, otherHeadlines, { inbox: false })
      // A first backfill can spend the whole tick on its pages, and its mail is on screen from the
      // first one: without the categories every promotion sits in Important until a later tick has
      // time over. This read has a budget of its own, so it runs then too, once the inbox answered.
      if (inbox && this.deps.sort && (Date.now() < deadlineAt || (!state.backfilled && inboxPolled))) {
        await this.refreshCategoryHints(accountId, spec, inbox.mailbox_id, !state.backfilled)
      }
      if (exhausted) {
        state.backfilled = true
        state.resumeSince = null
      }
      // EVERY container the sweep reached failed, so whatever is wrong is the account's, not one
      // folder's, and it gets the backoff. One folder refusing while the inbox and ten others
      // synced is not an account failure, and treating it as one is what put a healthy mailbox
      // into a thirty-minute backoff every ten minutes.
      if (failed > 0 && failed === visited) await this.onFailedPoll(accountId, state, lastFailure)
      else await this.onGoodPoll(accountId, state)
      // After the news is out and the health is written: a slow provider answer must never hold back
      // "new mail", and nothing it does can make this account's poll count as a failure.
      if (inbox && inboxPolled && Date.now() < deadlineAt) {
        await this.checkInboxUnread(accountId, spec, state, inbox.mailbox_id, deadlineAt)
      }
    } catch (error) {
      // A provider that is not registered right now is not a failure of this account: its
      // plugin is reloading or off, and the loop picks the account up again when it is back.
      if (error instanceof MailServiceError && error.code === 'provider_unavailable') {
        this.deps.walnut.log.debug('mail account skipped, provider not registered', { accountId })
        return { added, updated }
      }
      await this.onFailedPoll(accountId, state, error)
    }
    return { added, updated }
  }

  /**
   * Mail the cache took outside the poll (the unread refresh, a folder the person opened): the router
   * intake confirms it as the poll would. No event: the poll owns "new mail" news.
   */
  async routeArrivals(accountId: string, headlines: MailHeadline[], opts?: { inbox?: boolean; newsFrom?: number | null }): Promise<void> {
    if (!this.deps.captureIncoming || headlines.length === 0) return
    const from = opts?.newsFrom === undefined ? await this.newsFrom(accountId) : opts.newsFrom
    if (from === null) return
    if (from > 0) {
      const fresh = await this.arrivedSince(accountId, headlines, from)
      headlines = headlines.filter((one) => !one.messageId || fresh.has(one.messageId))
      if (headlines.length === 0) return
    }
    const finish = await this.captureIncoming(accountId, headlines, opts?.inbox === undefined ? undefined : { inbox: opts.inbox })
    if (finish) await this.finishIncoming(accountId, finish)
  }

  /**
   * From when an account's mail is news: 0 once its first backfill is done, its last sync before a
   * restart until this process swept it (as syncAccount resumes it), null during a first backfill or
   * a re-list from the top, when nothing it lists just arrived.
   */
  private async newsFrom(accountId: string): Promise<number | null> {
    const state = this.stateFor(accountId)
    if (state.backfilled) return state.resumeSince ?? 0
    if (state.resumeChecked) return null
    return await this.deps.store.listMailboxes(accountId).then(resumeSinceOf)
  }

  /** `null` when the capture failed: the event then carries the arrivals as ingested. */
  private async captureIncoming(accountId: string, headlines: MailHeadline[], opts?: { inbox?: boolean }): Promise<MailIncomingFinish | null> {
    try {
      return await this.deps.captureIncoming!(accountId, headlines, opts)
    } catch (error) {
      // The news still goes out as ingested; the intake kept the arrivals, and the next tick's retry enters them.
      this.deps.walnut.log.warn('mail router intake capture failed', { accountId, error: reasonOf(error).slice(0, 200) })
      return null
    }
  }

  /** The headlines to announce: `null` keeps the ingested ones (also after a failure). */
  private async finishIncoming(accountId: string, finish: MailIncomingFinish): Promise<readonly MailHeadline[] | null> {
    try {
      return (await finish()) ?? null
    } catch (error) {
      // As for the capture: the arrivals were kept, and the next tick's retry enters them.
      this.deps.walnut.log.warn('mail router intake confirm failed', { accountId, error: reasonOf(error).slice(0, 200) })
      return null
    }
  }

  /** The ids among these whose mail arrived at or after `since` (a resumed account's news). */
  private async arrivedSince(accountId: string, headlines: readonly MailHeadline[], since: number): Promise<Set<string>> {
    const ids = [...new Set(headlines.flatMap((one) => one.messageId ? [one.messageId] : []))]
    const fresh = new Set<string>()
    for (let at = 0; at < ids.length; at += 200) {
      for (const row of await this.deps.store.messagesByIds(accountId, ids.slice(at, at + 200))) {
        if ((row.received_at ?? row.sent_at) >= since) fresh.add(row.message_id)
      }
    }
    return fresh
  }

  /**
   * What an earlier tick could not enter goes to its router again: once the account's first backfill
   * is done, or (after a restart, before this process polled it well) for an inbox synced before.
   */
  private async retryIncoming(accountId: string, state: AccountState): Promise<void> {
    if (!this.deps.retryIncoming) return
    if (!state.backfilled) {
      const synced = await this.deps.store.listMailboxes(accountId).then(resumeSinceOf).catch(() => null)
      if (synced === null) return
    }
    try {
      await this.deps.retryIncoming(accountId)
    } catch (error) {
      this.deps.walnut.log.warn('mail router intake retry failed', { accountId, error: reasonOf(error).slice(0, 200) })
    }
  }

  /**
   * The periodic half of read-elsewhere: the poll cannot carry a read flag for mail it never lists
   * again, so the provider's own unread list is asked here, on the shared clock (see `unread-checks.ts`),
   * and only after an inbox poll that worked (a provider that just failed is not asked a second
   * question). A check that cleared rows moved the folder's own count too, so the folders are re-listed
   * in the same tick and the sidebar number lands with the rows rather than five ticks later.
   */
  private async checkInboxUnread(
    accountId: string,
    spec: MailProviderSpec,
    state: AccountState,
    mailboxId: string,
    deadlineAt: number,
  ): Promise<void> {
    try {
      const checked = await this.deps.service.checkUnreadInBackground(accountId, mailboxId, deadlineAt - Date.now())
      // An answer shorter than the folder's own count proves less than it could: the count may be one
      // the poll loop has not refreshed for up to five ticks. A re-list on the next tick settles it, so
      // the check after that can conclude. At most once per `STALE_COUNT_RELIST_MS`, because a folder
      // whose two answers genuinely disagree would otherwise buy a re-list on every tick.
      if (checked?.badgeStale && checked.cleared === 0 && Date.now() - state.staleRelistAt >= STALE_COUNT_RELIST_MS) {
        state.staleRelistAt = Date.now()
        state.relistDue = true
      }
      if (checked && checked.cleared > 0 && Date.now() < deadlineAt) {
        state.relistDue = true
        await this.refreshMailboxes(accountId, spec, state, false)
      }
    } catch (error) {
      // The rows are right or unchanged; a count that stays stale one more tick is not an account failure.
      this.deps.walnut.log.warn('mail unread check after a poll failed', {
        accountId, mailboxId, error: reasonOf(error).slice(0, 200),
      })
    }
  }
  private async refreshMailboxes(
    accountId: string,
    spec: MailProviderSpec,
    state: AccountState,
    force: boolean,
  ): Promise<MailboxRow[]> {
    let rows = await this.deps.store.listMailboxes(accountId)
    const stale = rows.length === 0 || force || state.relistDue || state.polls % NON_INBOX_EVERY === 1
    if (!stale) return rows
    const listed = await callProvider('a mailbox list', () => spec.listMailboxes(accountId))
    state.relistDue = false
    const countsBefore = countsOf(rows)
    for (const mailbox of listed) {
      await this.deps.store.upsertMailbox({
        accountId,
        mailboxId: mailbox.mailboxId,
        name: mailbox.name,
        role: mailbox.role ?? 'other',
        unread: mailbox.unread ?? 0,
        total: mailbox.total ?? 0,
      })
    }
    // Rows the provider no longer lists go, because an upsert-only folder list means a row lives
    // forever: a label renamed on the server, a folder deleted, or one the provider has learned it
    // cannot open. Each of those stayed in the sidebar as a row that opens to nothing, and the poll
    // loop spent a container slot on it every sweep.
    //
    // ONLY on a non-empty listing. An empty answer and "this account has no folders" are the same
    // shape, and acting on the first would wipe the folder list off the screen; a provider that
    // really has no folders will keep them for one more re-list, which costs nothing.
    if (listed.length > 0) {
      const live = new Set(listed.map((mailbox) => mailbox.mailboxId))
      for (const row of rows) {
        if (live.has(row.mailbox_id)) continue
        await this.deps.store.deleteMailbox(accountId, row.mailbox_id)
        this.deps.walnut.log.info('mail folder no longer listed, row dropped', {
          accountId, mailboxId: row.mailbox_id,
        })
      }
    }
    const rolesBefore = rolesOf(rows)
    rows = await this.deps.store.listMailboxes(accountId)
    // Said only when a number moved: a re-list that changed nothing is most of them.
    if (countsOf(rows) !== countsBefore) this.deps.events.mailboxCounts(accountId)
    // A new account's Inbox must count as an inbox from its first poll (sorting, summaries and
    // "keep out of the Inbox" all ask), not a minute later when the engine's cache expires.
    if (rolesOf(rows) !== rolesBefore) this.deps.sort?.foldersChanged?.()
    return rows
  }

  private async syncContainer(
    accountId: string,
    mailbox: MailboxRow,
    spec: MailProviderSpec,
    deadlineAt: number,
  ): Promise<{
    added: number
    updated: number
    /** New deliveries (`IngestResult.received`): new rows plus known handles whose instants moved. */
    received: number
    headlines: MailHeadline[]
    exhausted: boolean
    /** The provider says this container is not there. Reported so a caller can say so. */
    missing: boolean
    /** Of `received`, the mail that landed in Important (or is not sorted yet). */
    importantAdded: number
    importantHeadlines: MailHeadline[]
  }> {
    const startedAt = Date.now()
    let cursor = mailbox.cursor ?? undefined
    let added = 0
    let updated = 0
    let received = 0
    let exhausted = false
    let missing = false
    const headlines: MailHeadline[] = []
    let importantAdded = 0
    const importantHeadlines: MailHeadline[] = []

    for (let page = 0; page < MAX_PAGES_PER_TICK; page += 1) {
      if (Date.now() >= deadlineAt) break
      let result
      try {
        // `since` is the retention horizon, passed so a provider filling in history knows where to
        // stop: pages older than this would be fetched only for the retention sweep to delete them.
        const request = {
          mailbox: mailbox.mailbox_id,
          limit: PAGE_LIMIT,
          since: Date.now() - this.limits.retentionDays * 24 * 60 * 60 * 1_000,
          ...(cursor ? { cursor } : {}),
        }
        result = await callProvider(
          `a poll of ${mailbox.mailbox_id}`,
          () => spec.poll(accountId, request),
        )
      } catch (error) {
        // A container that vanished is not an account failure: the next mailbox list drops it.
        if (providerErrorCode(error) === 'not-found') { exhausted = true; missing = true; break }
        throw error
      }
      // A reset discovered PAST page 0 stops the container here, without writing the new
      // cursor. The alternative is what this used to do: ignore the reset and store the
      // new-epoch cursor anyway, which leaves the old epoch's rows in the cache forever with a
      // cursor that says everything is fine. Leaving the old cursor makes the next tick meet the
      // same reset at page 0, where it is handled properly.
      if (result.reset && page > 0) {
        this.deps.walnut.log.info('mail container changed epoch mid-page, resyncing next tick', {
          accountId, mailboxId: mailbox.mailbox_id, page,
        })
        break
      }
      // Honoured once per container per tick. A provider that answered `reset` on every page
      // would otherwise delete the rows it just handed us, forever.
      if (result.reset) {
        // The inbox lists its old mail again from the top; none of it is an arrival until it drains.
        if (mailbox.role === ('inbox' satisfies MailboxRole)) this.stateFor(accountId).backfilled = false
        await this.deps.retention.resetContainer(accountId, mailbox.mailbox_id)
        await this.deps.store.setMailboxCursor(accountId, mailbox.mailbox_id, null, Date.now())
      }
      const ingested = await this.deps.service.ingestPage(accountId, result.messages ?? [])
      added += ingested.added
      updated += ingested.updated
      // A reply on a known conversation handle is an `updated` row and still a new delivery.
      const pageReceived = ingested.received ?? ingested.added
      received += pageReceived
      headlines.push(...ingested.headlines)
      // No engine (or it could not sort this page): every new delivery is Important, as before.
      importantAdded += ingested.importantAdded ?? (ingested.sortedPairs ? 0 : pageReceived)
      importantHeadlines.push(...(ingested.importantHeadlines ?? (ingested.sortedPairs ? [] : ingested.headlines)))
      cursor = result.cursor
      await this.deps.store.setMailboxCursor(accountId, mailbox.mailbox_id, cursor ?? null, Date.now())
      if (!result.more) { exhausted = true; break }
    }

    this.deps.events.syncCompleted(
      { accountId, mailboxId: mailbox.mailbox_id, added, updated, tookMs: Date.now() - startedAt },
      cursor ?? null,
    )
    return { added, updated, received, headlines, exhausted, missing, importantAdded, importantHeadlines }
  }

  private async onGoodPoll(accountId: string, state: AccountState): Promise<void> {
    const parked = state.failures > 0 || state.paused
    state.failures = 0
    state.paused = false
    state.nextAt = 0
    // The MIRROR gets a vote, not just this process's memory. A restart wipes the in-memory
    // park while the row still says `auth-required`, and then a good poll on a fixed password
    // would leave the account red forever with nothing left that could ever clear it. One row
    // read on a path that runs once per account per tick.
    const row = await this.deps.store.getAccount(accountId)
    // A row that is GONE gets nothing. The delete already happened; an upsert here would
    // resurrect the account as a zombie with no provider config behind it, and its message rows
    // would be orphaned where `retain` can never find them again.
    if (!row) return
    if (!parked && row.state === 'active') return
    // A bare UPDATE, deliberately, not `accounts.mirror()`: mirror is an upsert, and a health
    // write must never be able to CREATE an account row.
    await this.deps.store.setAccountHealth(
      accountId,
      'active',
      JSON.stringify({ state: 'ok', checkedAt: Date.now() }),
    )
    this.deps.events.accountHealth(accountId, 'active')
    // Per plugin, not per account: `recover()` retires every mail error card, so it only fires
    // once nothing is parked. Otherwise fixing one account would clear the other's red.
    if (![...this.states.values()].some((one) => one.paused)) {
      await this.deps.walnut.notifications.recover().catch(() => undefined)
    }
  }

  private async onFailedPoll(accountId: string, state: AccountState, error: unknown): Promise<void> {
    const code = providerErrorCode(error)
    const detail = reasonOf(error).slice(0, 300)
    if (code === 'auth') {
      state.paused = true
      state.failures = 0
      // Same rule as the good-poll path: UPDATE, never upsert. A poll that fails on the very
      // tick the human deleted the account must not put the account back.
      await this.deps.store.setAccountHealth(
        accountId,
        'auth-required',
        JSON.stringify({ state: 'auth-required', checkedAt: Date.now(), detail }),
      )
      if (!(await this.deps.store.accountExists(accountId))) return
      this.deps.events.accountHealth(accountId, 'auth-required')
      // ONE card per account, recoverable: the dedup key is the account, so a parked account
      // does not add a row per tick, and the next good poll retires it.
      await this.deps.walnut.notifications.error({
        title: 'Mail sign-in needed',
        body: `Walnut cannot sign in to ${accountId}. Update the password, then refresh the account. ${detail}`,
        dedupKey: `account-auth:${accountId}`,
        needsYou: true,
      }).catch(() => undefined)
      this.deps.walnut.log.warn('mail account parked, sign-in needed', { accountId })
      return
    }
    state.failures += 1
    const backoff = Math.min(MAX_BACKOFF_MS, MIN_BACKOFF_MS * 2 ** (state.failures - 1))
    state.nextAt = Date.now() + backoff
    this.deps.walnut.log.warn('mail poll failed', {
      accountId, failures: state.failures, backoffMs: backoff, code: code ?? 'unknown', error: detail,
    })
  }

  private ensureWatch(accountId: string, spec: MailProviderSpec): void {
    if (!spec.capabilities.watch || !spec.watch || this.watches.has(accountId)) return
    try {
      this.watches.set(accountId, spec.watch(accountId, (hint) => {
        this.markDirty(accountId, hint?.mailbox)
      }))
    } catch (error) {
      this.deps.walnut.log.warn('mail watch could not be armed', {
        accountId, error: reasonOf(error).slice(0, 200),
      })
    }
  }

  private pruneWatches(live: Set<string>): void {
    for (const [accountId, watch] of [...this.watches.entries()]) {
      if (live.has(accountId)) continue
      this.watches.delete(accountId)
      void Promise.resolve(watch.dispose()).catch(() => undefined)
    }
  }

  /** Coalesced: many hints in one burst arm one tick, not one tick each. */
  private kick(): void {
    if (this.stopped || this.kickPending || this.deps.walnut.replica) return
    this.kickPending = this.deps.walnut.timers.timeout(() => {
      this.kickPending = null
      return this.runTick({}).then(() => undefined)
    }, 250)
  }

  private stateFor(accountId: string): AccountState {
    const existing = this.states.get(accountId)
    if (existing) return existing
    const created = emptyState()
    this.states.set(accountId, created)
    return created
  }

  private async loadLimits(): Promise<void> {
    try {
      const config = await this.deps.walnut.config.get<Record<string, unknown>>()
      const number = (key: string, fallback: number): number => {
        const value = config[key]
        return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
      }
      this.limits = {
        pollIntervalSeconds: number('poll_interval_seconds', DEFAULT_LIMITS.pollIntervalSeconds),
        retentionDays: number('retention_days', DEFAULT_LIMITS.retentionDays),
        maxRowsPerAccount: number('max_rows_per_account', DEFAULT_LIMITS.maxRowsPerAccount),
        bodyCacheMb: number('body_cache_mb', DEFAULT_LIMITS.bodyCacheMb),
      }
    } catch (error) {
      this.deps.walnut.log.warn('mail config could not be read, using defaults', {
        error: reasonOf(error).slice(0, 200),
      })
      this.limits = DEFAULT_LIMITS
    }
  }
}

/**
 * One mail plugin instance per process, so a test can drive a tick without a timer.
 * A reload replaces it; a dispose clears it.
 */
let activeSync: MailSync | null = null

export function setActiveMailSync(sync: MailSync | null): void {
  activeSync = sync
}

/** Test-only: drive `runTick` directly instead of waiting out a poll interval. */
export function mailSyncForTesting(): MailSync | null {
  return activeSync
}
