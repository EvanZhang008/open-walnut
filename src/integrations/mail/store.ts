import { MESSAGE_COLUMNS, type MailDatabase, type MailDbStatus } from './db.js'
import { MailSortStore } from './sort-store.js'
import { MailSummaryStore } from './sort-store-summary.js'
import { MailMoveStore } from './store-moves.js'
import { MailTaskStore } from './store-tasks.js'
import { MailWriteStore } from './store-write.js'

/**
 * Every statement the mail base runs over accounts, mailboxes, messages and the FTS index, plus
 * the row shapes they answer with. The `drafts` and `sends` tables live in store-write.ts
 * (`store.write`); the task ledger, the digest's unread listing and the `meta` rows live in
 * store-tasks.ts (`store.tasks`).
 *
 * Split out of `db.ts` only for size: that file owns the schema, the migrations and the
 * deadline machinery, this one owns the queries. Together with store-write.ts and store-tasks.ts
 * they are the ONLY modules in `src/integrations/mail/` that write SQL, which is what keeps a
 * schema change to one place and stops a query being smuggled into a route handler.
 */

// ── Rows, exactly as the tables spell them ──

export interface AccountRow extends Record<string, unknown> {
  account_id: string
  provider_id: string
  display_name: string
  address: string
  state: string
  health_json: string | null
  payload: string | null
}

export interface MailboxRow extends Record<string, unknown> {
  account_id: string
  mailbox_id: string
  name: string
  role: string
  unread: number
  total: number
  cursor: string | null
  last_sync_at: number | null
  payload: string | null
}

export interface MessageRow extends Record<string, unknown> {
  rowid: number
  account_id: string
  message_id: string
  rfc_message_id: string
  mailbox_id: string
  thread_id: string | null
  from_addr: string
  subject: string
  snippet: string
  sent_at: number
  received_at: number | null
  flags_json: string | null
  attachments_json: string | null
  body_ref: string | null
  body_bytes: number | null
  payload: string | null
  updated_at: number
  envelope_hash: string | null
  /** A ProviderErrorCode when this body can never be fetched, else null. See SCHEMA_V3. */
  body_error: string | null
  /** Inbox sorting (SCHEMA_V9). NULL until classified; a NULL group reads as Important. */
  sort_group?: string | null
  sort_reason?: string | null
  sender_key?: string | null
  /** The display label of the row's group and the model's reason (SCHEMA_V10). */
  sort_label?: string | null
  ai_why?: string | null
}

/** What one batched "do I already have these?" lookup answers per message. */
export interface KnownMessage extends Record<string, unknown> {
  rowid: number
  envelope_hash: string | null
  body_ref: string | null
  body_error: string | null
  snippet: string
  /** Carried forward by an envelope-only update, so a stored body keeps its real shape. */
  payload: string | null
  /** The instants the stored body was fetched under: an envelope that moves them retires it. */
  sent_at: number
  received_at: number | null
  /** Part of the delivery too: the same instants under another Message-ID are another message. */
  rfc_message_id: string
}

/**
 * The delivery a body was fetched for. A body write or a permanent-failure marker carrying one lands
 * only while the row is still that delivery, so a late fetch never pins old bytes on a newer envelope.
 */
export interface BodyWriteExpected {
  sentAt: number
  receivedAt: number | null
  bodyRef: string | null
  rfcMessageId?: string
  /** The row's version metadata as the fetch saw it: a same-instant rewrite in between also refuses. */
  metadata?: {
    fromAddr: string
    subject: string
    snippet: string
    threadId: string | null
    attachmentsJson: string | null
    payload: string | null
  }
}

function expectedClause(expected: BodyWriteExpected | undefined): { sql: string; params: unknown[] } {
  if (!expected) return { sql: '', params: [] }
  const rfc = expected.rfcMessageId !== undefined
  const meta = expected.metadata
  return {
    sql: ' AND sent_at = ? AND received_at IS ? AND body_ref IS ?' + (rfc ? ' AND rfc_message_id = ?' : '')
      + (meta ? ' AND from_addr = ? AND subject = ? AND snippet = ? AND thread_id IS ? AND attachments_json IS ? AND payload IS ?' : ''),
    params: [
      expected.sentAt, expected.receivedAt, expected.bodyRef, ...(rfc ? [expected.rfcMessageId] : []),
      ...(meta ? [meta.fromAddr, meta.subject, meta.snippet, meta.threadId, meta.attachmentsJson, meta.payload] : []),
    ],
  }
}

/** What an upsert needs, already flattened to columns by the caller. */
export interface MessageWrite {
  accountId: string
  messageId: string
  rfcMessageId: string
  mailboxId: string
  threadId: string | null
  fromAddr: string
  subject: string
  snippet: string
  sentAt: number
  receivedAt: number | null
  flagsJson: string
  attachmentsJson: string
  payload: string
  envelopeHash: string
  /**
   * The sort verdict, written in the SAME statement as the envelope so a new mail is in its group
   * from the first frame. Absent (no engine) leaves the columns NULL for the recompute to fill.
   */
  sort?: { group: string; reason: string; rev: string; senderKey: string; label: string; inputs: StoredSortInputs }
}

/**
 * What an ingest verdict read from the database besides the envelope it writes: the model's answer
 * and the hints, read once per page (`prepareIngest`) while the page's rows are written one by one,
 * each after an await. `updateMessage` writes the verdict only while the row still has them; else it
 * writes the envelope, clears `sort_rev` and the caller sorts the row again (`sortSkipped`).
 */
export interface StoredSortInputs {
  aiRev: string | null
  aiLabel: string | null
  aiImportant: number | null
  gmailCategory: string | null
  listHeadersJson: string | null
}

/** The stored inputs still hold (`i` is the CTE of the values read; `?` binds the new folder). */
const INGEST_INPUTS_HOLD =
  'messages.ai_rev IS i.ar AND messages.ai_label IS i.al AND messages.ai_important IS i.ai'
  + ' AND (SELECT h.gmail_category FROM mail_sort_hints h WHERE h.account_id = messages.account_id'
  + ' AND h.mailbox_id = i.mb AND h.message_id = messages.message_id) IS i.gc'
  + ' AND (SELECT h.list_headers_json FROM mail_sort_hints h WHERE h.account_id = messages.account_id'
  + ' AND h.mailbox_id = i.mb AND h.message_id = messages.message_id) IS i.lh'

export interface DraftRow extends Record<string, unknown> {
  draft_id: string
  account_id: string
  in_reply_to: string | null
  to_json: string
  subject: string
  body_md: string
  revision: number
  state: string
  origin: string | null
  created_by_session: string | null
  payload: string | null
  letter_id: string | null
  created_at: number
  updated_at: number
  approved_at: number | null
  discarded_at: number | null
  error: string | null
}

export interface SendRow extends Record<string, unknown> {
  send_id: string
  draft_id: string
  account_id: string
  idempotency_key: string
  approval_kind: string | null
  approval_ref: string | null
  state: string
  provider_message_id: string | null
  error: string | null
  revision: number
  created_at: number
  attempted_at: number | null
  settled_at: number | null
}

/**
 * `account_id` and `message_id` ride along because the retention pass has to be able to name a row
 * the way the task ledger names it, and a message with no RFC Message-ID is keyed by that pair.
 * Without them, an evicted row is one whose body the task's backlink can no longer open.
 */
export interface EvictableRow extends Record<string, unknown> {
  rowid: number
  account_id: string
  message_id: string
  rfc_message_id: string
  body_ref: string | null
  sent_at: number
}

export interface BodiedRow extends Record<string, unknown> {
  rowid: number
  account_id: string
  message_id: string
  rfc_message_id: string
  body_ref: string
  body_bytes: number | null
}

/** One row of the message-to-task ledger. See SCHEMA_V6 for why it lives in the plugin's file. */
export interface MessageTaskRow extends Record<string, unknown> {
  rfc_message_id: string
  account_id: string
  message_id: string
  task_id: string
  created_at: number
}

/** One unread row as the unread reconcile needs it: what names it, what sorts it, what a write keeps. */
export interface UnreadKeyRow extends Record<string, unknown> {
  rowid: number
  message_id: string
  sent_at: number
  flags_json: string | null
  /** When the cache last wrote the row: an unread answer asked before then cannot overrule it. */
  updated_at: number
}

/**
 * The key a per-folder map is held under.
 *
 * JSON rather than a joined string, because no character is unavailable in these two halves: an IMAP
 * mailbox id carries spaces and slashes (`Sent Items`, `[Gmail]/All Mail`) and both halves are opaque
 * provider strings, so any single separator makes some pair of folders collide.
 */
export function folderKey(accountId: string, mailboxId: string): string {
  return JSON.stringify([accountId, mailboxId])
}

function placeholders(count: number): string {
  return new Array(count).fill('?').join(', ')
}

/** The IMAP read flag, as it appears INSIDE the stored `flags_json` array. */
const SEEN_FLAG = '\\Seen'

/**
 * How many unread rows one reconcile pass may read, and therefore at most how many it may write.
 *
 * This whole path runs inside a request a human is waiting on, and a folder whose backfill is far behind
 * can hold thousands of unread rows: without a bound, one unread page turns into thousands of rows read
 * plus thousands of serial UPDATEs on the one event loop every route shares.
 */
const UNREAD_KEYS_MAX = 500

/**
 * What the `seen` column holds for a given flags array (see SCHEMA_V7).
 *
 * Here, in the only file that writes those columns, because `seen` is a DERIVED copy of `flags_json`
 * and the three statements that write flags are exactly the three that must move it: an insert, an
 * envelope update, and a read-flag change. A column that can be written without its array is a column
 * that disagrees with it, and the unread filter reads the column.
 *
 * The match is on an ARRAY ELEMENT, never on the JSON text: a substring test would read a provider
 * flag named `\SeenByAgent` as read. Anything unparseable counts as unread, which is the same answer
 * `isUnread` gives in the console for flags it cannot read.
 */
function seenOf(flagsJson: string | null): 0 | 1 {
  if (!flagsJson) return 0
  try {
    const flags: unknown = JSON.parse(flagsJson)
    return Array.isArray(flags) && flags.includes(SEEN_FLAG) ? 1 : 0
  } catch {
    return 0
  }
}

/** `service.ts` composes these calls; nothing above it ever writes SQL. */
export class MailStore {
  /**
   * The drafts and sends tables, in store-write.ts.
   *
   * Hung off the same object rather than threaded as a second dependency: one `store` reaches
   * everything, and the ledger's statements still live in exactly one file.
   */
  readonly write: MailWriteStore

  /**
   * The task ledger, the digest's unread listing and the `meta` rows, in store-tasks.ts.
   *
   * Same shape as `write` and for the same reason: one `store` reaches everything, while each
   * table's statements still live in exactly one file.
   */
  readonly tasks: MailTaskStore

  /** Inbox sorting's queries (group counts, senders, bulk selection), in sort-store.ts. */
  readonly sort: MailSortStore

  /** Each group's one-line summary: the unread sets, the newest mails, the stored lines. */
  readonly summaries: MailSummaryStore

  /** The ledger of mail a "keep out of the inbox" rule moved, in store-moves.ts. */
  readonly moves: MailMoveStore

  /** One cache write per account at a time (see `withAccountWrite`). */
  private readonly accountWrites = new Map<string, Promise<unknown>>()

  constructor(private readonly db: MailDatabase) {
    this.write = new MailWriteStore(db)
    this.tasks = new MailTaskStore(db)
    this.sort = new MailSortStore(db)
    this.summaries = new MailSummaryStore(db)
    this.moves = new MailMoveStore(db)
  }

  // Cache writes and clears share this order; never hold it for provider calls or re-enter it.
  async withAccountWrite<T>(accountId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.accountWrites.get(accountId) ?? Promise.resolve()
    const current = previous.catch(() => undefined).then(work)
    this.accountWrites.set(accountId, current)
    try {
      return await current
    } finally {
      if (this.accountWrites.get(accountId) === current) this.accountWrites.delete(accountId)
    }
  }

  get status(): MailDbStatus {
    return this.db.status
  }

  countOrNull(sql: string): Promise<number | undefined> {
    return this.db.countOrNull(sql)
  }

  // ── accounts ──

  listAccounts(): Promise<AccountRow[]> {
    return this.db.all<AccountRow>(
      'SELECT account_id, provider_id, display_name, address, state, health_json, payload'
      + ' FROM accounts ORDER BY account_id',
    )
  }

  getAccount(accountId: string): Promise<AccountRow | undefined> {
    return this.db.get<AccountRow>(
      'SELECT account_id, provider_id, display_name, address, state, health_json, payload'
      + ' FROM accounts WHERE account_id = ?',
      [accountId],
    )
  }

  async upsertAccount(row: {
    accountId: string
    providerId: string
    displayName: string
    address: string
    state: string
    healthJson: string | null
    payload: string
  }): Promise<void> {
    await this.db.run(
      'INSERT INTO accounts (account_id, provider_id, display_name, address, state, health_json, payload)'
      + ' VALUES (?, ?, ?, ?, ?, ?, ?)'
      + ' ON CONFLICT(account_id) DO UPDATE SET provider_id = excluded.provider_id,'
      + ' display_name = excluded.display_name, address = excluded.address,'
      + ' state = excluded.state, health_json = excluded.health_json, payload = excluded.payload',
      [row.accountId, row.providerId, row.displayName, row.address, row.state, row.healthJson, row.payload],
    )
  }

  async setAccountHealth(accountId: string, state: string, healthJson: string): Promise<void> {
    await this.db.run(
      'UPDATE accounts SET state = ?, health_json = ? WHERE account_id = ?',
      [state, healthJson, accountId],
    )
  }

  async deleteAccount(accountId: string): Promise<void> {
    await this.db.run('DELETE FROM accounts WHERE account_id = ?', [accountId])
  }

  // ── mailboxes ──

  listMailboxes(accountId: string): Promise<MailboxRow[]> {
    return this.db.all<MailboxRow>(
      'SELECT account_id, mailbox_id, name, role, unread, total, cursor, last_sync_at, payload'
      + ' FROM mailboxes WHERE account_id = ? ORDER BY role = \'inbox\' DESC, name',
      [accountId],
    )
  }

  /**
   * Every (account, mailbox) that carries one role, for the cross-account list.
   *
   * ONE query for every account, not a `listMailboxes` per account: this runs on the request path of
   * the smart rows, and the answer is a handful of small pairs. Ordered so the predicate the page
   * builds from it is stable across requests, which is what makes a cursor comparable to the page
   * before it.
   */
  mailboxesByRole(role: string): Promise<Array<Pick<MailboxRow, 'account_id' | 'mailbox_id' | 'unread'>>> {
    // `unread` rides along because it is the PROVIDER's own count, and the smart list compares it with
    // the cache's own unread rows to decide which folder to ask about first (see
    // `MailService.checkPageUnread`). One column, same index scan.
    return this.db.all<Pick<MailboxRow, 'account_id' | 'mailbox_id' | 'unread'>>(
      'SELECT account_id, mailbox_id, unread FROM mailboxes WHERE role = ? ORDER BY account_id, mailbox_id',
      [role],
    )
  }

  /**
   * ONE folder's provider-reported unread count, or undefined when there is no row for it.
   *
   * The distinction matters to the caller: `0` is the provider saying the folder is clear, and
   * `undefined` is nobody having said anything, which the unread reconcile treats very differently (see
   * `reconcileUnread`). Returning 0 for a missing row would collapse the two.
   */
  async mailboxUnread(accountId: string, mailboxId: string): Promise<number | undefined> {
    const row = await this.db.get<{ unread: number }>(
      'SELECT unread FROM mailboxes WHERE account_id = ? AND mailbox_id = ?',
      [accountId, mailboxId],
    )
    return row ? row.unread : undefined
  }

  /**
   * Forget ONE folder row, for a container the provider has stopped listing.
   *
   * The folder list is upserted, never replaced, so a row outlives whatever put it there: a label
   * renamed on the server, a folder deleted, or one this provider now recognises as unopenable.
   * Its cached messages are deliberately left to retention rather than deleted here, so a mailbox
   * list that comes back short for any reason cannot take a mailbox of mail with it.
   */
  async deleteMailbox(accountId: string, mailboxId: string): Promise<void> {
    await this.db.run(
      'DELETE FROM mailboxes WHERE account_id = ? AND mailbox_id = ?',
      [accountId, mailboxId],
    )
  }

  /**
   * Never touches `cursor` or `last_sync_at`: a mailbox re-list must not void a cursor.
   * Only for an account that still has its mirror row, checked in the same statement: a folder list
   * that was in flight when the human deleted the account would otherwise leave folder rows that
   * nothing iterates (retention walks accounts) and that a re-added account would inherit.
   */
  async upsertMailbox(row: {
    accountId: string
    mailboxId: string
    name: string
    role: string
    unread: number
    total: number
  }): Promise<void> {
    await this.db.run(
      'INSERT INTO mailboxes (account_id, mailbox_id, name, role, unread, total)'
      + ' SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = ?)'
      + ' ON CONFLICT(account_id, mailbox_id) DO UPDATE SET name = excluded.name,'
      + ' role = excluded.role, unread = excluded.unread, total = excluded.total',
      [row.accountId, row.mailboxId, row.name, row.role, row.unread, row.total, row.accountId],
    )
  }

  async setMailboxCursor(
    accountId: string,
    mailboxId: string,
    cursor: string | null,
    lastSyncAt: number,
  ): Promise<void> {
    await this.db.run(
      'UPDATE mailboxes SET cursor = ?, last_sync_at = ? WHERE account_id = ? AND mailbox_id = ?',
      [cursor, lastSyncAt, accountId, mailboxId],
    )
  }

  /**
   * Move one mailbox's unread counter by a read flag Walnut itself changed.
   *
   * The counter is the PROVIDER's number, refreshed on a mailbox re-list, so between two polls it
   * described a mailbox as it was before the human opened anything. Everything that reports unread
   * reads it (the accounts DTO the badge uses, the daily digest), which meant a digest could say
   * "2 unread" over a list of one message: the count was two minutes old and the list was current.
   * A re-list overwrites this adjustment with the provider's own figure, which is the right
   * precedence: this only keeps the number honest until then.
   */
  async bumpMailboxUnread(accountId: string, mailboxId: string, delta: number): Promise<void> {
    if (!delta) return
    await this.db.run(
      'UPDATE mailboxes SET unread = MAX(0, unread + ?) WHERE account_id = ? AND mailbox_id = ?',
      [delta, accountId, mailboxId],
    )
  }

  /**
   * Unread per account in ONE query, both totals: every mailbox, and the inbox-role ones.
   *
   * Two SUMs in one pass rather than two queries, because the accounts list is a route the
   * console polls and each extra statement is another worker round trip on it.
   */
  async unreadByAccount(): Promise<Map<string, { total: number; inbox: number }>> {
    const rows = await this.db.all<{ account_id: string; n: number | null; inbox: number | null }>(
      'SELECT account_id, SUM(unread) AS n,'
      + ' SUM(CASE WHEN role = \'inbox\' THEN unread ELSE 0 END) AS inbox'
      + ' FROM mailboxes GROUP BY account_id',
    )
    return new Map(rows.map((row) => [row.account_id, { total: row.n ?? 0, inbox: row.inbox ?? 0 }]))
  }

  async deleteMailboxes(accountId: string): Promise<void> {
    await this.db.run('DELETE FROM mailboxes WHERE account_id = ?', [accountId])
  }

  // ── messages ──

  /** One query per page, not one per message: the poll loop upserts in batches. */
  async knownMessages(
    accountId: string,
    messageIds: string[],
  ): Promise<Map<string, KnownMessage>> {
    if (messageIds.length === 0) return new Map()
    const rows = await this.db.all<KnownMessage & { message_id: string }>(
      'SELECT rowid, message_id, envelope_hash, body_ref, body_error, snippet, payload,'
      + ' sent_at, received_at, rfc_message_id FROM messages'
      + ` WHERE account_id = ? AND message_id IN (${placeholders(messageIds.length)})`,
      [accountId, ...messageIds],
    )
    return new Map(rows.map((row) => [row.message_id, {
      rowid: row.rowid,
      envelope_hash: row.envelope_hash,
      body_ref: row.body_ref,
      body_error: row.body_error,
      snippet: row.snippet,
      payload: row.payload,
      sent_at: row.sent_at,
      received_at: row.received_at,
      rfc_message_id: row.rfc_message_id ?? '',
    }]))
  }

  async insertMessage(write: MessageWrite, now: number): Promise<number> {
    const result = await this.db.run(
      'INSERT INTO messages (account_id, message_id, rfc_message_id, mailbox_id, thread_id,'
      + ' from_addr, subject, snippet, sent_at, received_at, flags_json, attachments_json,'
      + ' payload, updated_at, envelope_hash, seen, sort_group, sort_reason, sort_rev, sender_key, sort_label)'
      + ` VALUES (${placeholders(21)})`,
      [
        write.accountId, write.messageId, write.rfcMessageId, write.mailboxId, write.threadId,
        write.fromAddr, write.subject, write.snippet, write.sentAt, write.receivedAt,
        write.flagsJson, write.attachmentsJson, write.payload, now, write.envelopeHash,
        seenOf(write.flagsJson),
        write.sort?.group ?? null, write.sort?.reason ?? null, write.sort?.rev ?? null, write.sort?.senderKey ?? null,
        write.sort?.label ?? null,
      ],
    )
    return Number(result.lastInsertRowid)
  }

  async updateMessage(rowid: number, write: MessageWrite, now: number): Promise<void> {
    const sort = write.sort
    // SET reads the row as it was, so each CASE compares the stored model answer with the one read.
    const held = (value: string, otherwise: string): string => `CASE WHEN ${INGEST_INPUTS_HOLD} THEN ${value} ELSE ${otherwise} END`
    await this.db.run(
      (sort ? 'WITH i AS (SELECT ? AS ar, ? AS al, ? AS ai, ? AS gc, ? AS lh, ? AS mb) ' : '')
      + 'UPDATE messages SET rfc_message_id = ?, mailbox_id = ?, thread_id = ?, from_addr = ?,'
      + ' subject = ?, snippet = ?, sent_at = ?, received_at = ?, flags_json = ?, seen = ?,'
      + ' attachments_json = ?, payload = ?, updated_at = ?, envelope_hash = ?'
      + (sort
        ? `, sort_group = ${held('?', 'sort_group')}, sort_reason = ${held('?', 'sort_reason')}, sort_rev = ${held('?', 'NULL')},`
          + ` sender_key = ${held('?', 'sender_key')}, sort_label = ${held('?', 'sort_label')} FROM i`
        : '')
      + ' WHERE messages.rowid = ?',
      [
        ...(sort ? [sort.inputs.aiRev, sort.inputs.aiLabel, sort.inputs.aiImportant, sort.inputs.gmailCategory, sort.inputs.listHeadersJson, write.mailboxId] : []),
        write.rfcMessageId, write.mailboxId, write.threadId, write.fromAddr, write.subject,
        write.snippet, write.sentAt, write.receivedAt, write.flagsJson, seenOf(write.flagsJson),
        write.attachmentsJson, write.payload, now, write.envelopeHash,
        ...(sort ? [sort.group, sort.reason, sort.rev, sort.senderKey, sort.label] : []),
        rowid,
      ],
    )
  }

  /**
   * Of the rows an ingest page wrote with a verdict, the ones whose verdict was not written because
   * the model's answer or a hint changed after the page read them (`updateMessage`): to sort again.
   */
  async sortSkipped(accountId: string, messageIds: ReadonlyArray<string>): Promise<string[]> {
    if (messageIds.length === 0) return []
    const rows = await this.db.all<{ message_id: string }>(
      'SELECT message_id FROM messages WHERE account_id = ? AND sort_rev IS NULL'
      + ' AND message_id IN (SELECT value FROM json_each(?))',
      [accountId, JSON.stringify(messageIds)],
    )
    return rows.map((row) => row.message_id)
  }

  /**
   * One page, KEYSET paged on `(sent_at, message_id)`.
   *
   * `sent_at < ?` alone loses messages. The sort key is not unique (a batch delivered in the
   * same second, a mailing list burst, anything whose `Date` header has second resolution), so
   * a page that ended in the middle of a group of equal timestamps asked for everything strictly
   * older than that timestamp and skipped the rest of the group forever. The tie is broken by
   * `message_id`, which is unique per account and is what the ORDER BY sorts on too, so the
   * comparison and the order agree.
   *
   * `unread` narrows the whole MAILBOX, not the page: it is an equality test on the indexed `seen`
   * column (see SCHEMA_V7), so paging with `before` walks the unread set exactly the way it walks
   * the full one, and the answer covers mail the caller has never loaded.
   */
  listMessages(query: {
    accountId?: string
    mailboxId?: string
    limit: number
    unread?: boolean
    before?: { sentAt: number; messageId: string; accountId?: string }
    /**
     * A CROSS-ACCOUNT page: every (account, mailbox) the role resolved to.
     *
     * Pairs, never a bare mailbox id list, because the same role has a different id per account and
     * `INBOX` collides across them. An EMPTY array means the role exists nowhere, which answers with
     * no rows: falling through to "no filter" would answer the unified inbox with every folder.
     */
    pairs?: Array<{ accountId: string; mailboxId: string }>
    /** A sort group. `important` includes rows not classified yet (NULL-safe, see SCHEMA_V9). */
    group?: string
    /** With `group`: one sender key. */
    sender?: string
  }): Promise<MessageRow[]> {
    if (query.pairs && query.pairs.length === 0) return Promise.resolve([])
    const where: string[] = []
    const params: unknown[] = []
    if (query.accountId) { where.push('account_id = ?'); params.push(query.accountId) }
    if (query.mailboxId) { where.push('mailbox_id = ?'); params.push(query.mailboxId) }
    // Only ever emitted for a scope request, so a per-account page keeps today's predicate exactly:
    // its equality terms still let `messages_by_mailbox` / `messages_by_unread` serve the seek.
    // Plan A of the spec (one OR group rather than a UNION ALL of per-pair seeks): the pair count is
    // the number of accounts, the rows are bounded by the 180-day retention window, and the measured
    // cost on the real cache is recorded in the scope test.
    if (query.pairs) {
      where.push(`(${query.pairs.map(() => '(account_id = ? AND mailbox_id = ?)').join(' OR ')})`)
      for (const pair of query.pairs) params.push(pair.accountId, pair.mailboxId)
    }
    // Ahead of the cursor so the three equality terms sit together and `messages_by_unread` can
    // serve the seek: account, mailbox, seen, then the range on sent_at.
    if (query.unread) where.push('seen = 0')
    if (query.group) {
      if (query.group === 'important') where.push("(sort_group = 'important' OR sort_group IS NULL)")
      else { where.push('sort_group = ?'); params.push(query.group) }
      if (query.sender) { where.push('sender_key = ?'); params.push(query.sender) }
    }
    if (query.before) {
      // The third layer exists only when the token carries an account, so a two-segment cursor (and
      // the legacy bare number) compares exactly the two fields it always did.
      if (query.before.accountId === undefined) {
        where.push('(sent_at < ? OR (sent_at = ? AND message_id < ?))')
        params.push(query.before.sentAt, query.before.sentAt, query.before.messageId)
      } else {
        where.push('(sent_at < ? OR (sent_at = ? AND message_id < ?)'
          + ' OR (sent_at = ? AND message_id = ? AND account_id < ?))')
        params.push(
          query.before.sentAt,
          query.before.sentAt, query.before.messageId,
          query.before.sentAt, query.before.messageId, query.before.accountId,
        )
      }
    }
    params.push(query.limit)
    // The sort grows a third field for pair requests ONLY. Two accounts can hand back the same
    // message id in the same second, and a two-field order leaves that tie group in an arbitrary
    // arrangement the cursor cannot resume from.
    const order = query.pairs
      ? 'sent_at DESC, message_id DESC, account_id DESC'
      : 'sent_at DESC, message_id DESC'
    return this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages`
      + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
      + ` ORDER BY ${order} LIMIT ?`,
      params,
    )
  }

  /**
   * Every cached message in one thread, oldest first.
   *
   * Bounded because a mailing-list thread can be thousands of rows and every caller is showing a
   * summary of it, but the bound applies to the THREAD rather than to how far back the scan was
   * willing to look, so a reply months old is still found (see the v5 index in db.ts).
   */
  threadMessages(accountId: string, threadId: string, limit: number, copies: MessageCopies = 'one'): Promise<MessageRow[]> {
    return this.db.all<MessageRow>(
      rowsOf('account_id = ? AND thread_id = ?', copies)
      + ' ORDER BY sent_at ASC, message_id ASC LIMIT ?',
      [accountId, threadId, limit],
    )
  }

  /** Many rows of one account in ONE query (bulk read). Missing ids are simply absent. */
  messagesByIds(accountId: string, messageIds: ReadonlyArray<string>): Promise<MessageRow[]> {
    if (messageIds.length === 0) return Promise.resolve([])
    return this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE account_id = ?`
      + ' AND message_id IN (SELECT value FROM json_each(?))',
      [accountId, JSON.stringify(messageIds)],
    )
  }

  /** The newest `limit` rows of these folders that arrived between two times (the router's missed-mail check). */
  messagesArrivedIn(accountId: string, mailboxIds: ReadonlyArray<string>, sinceMs: number, untilMs: number, limit: number): Promise<MessageRow[]> {
    if (mailboxIds.length === 0) return Promise.resolve([])
    return this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE account_id = ?`
      + ' AND mailbox_id IN (SELECT value FROM json_each(?))'
      + ' AND COALESCE(received_at, sent_at) >= ? AND COALESCE(received_at, sent_at) <= ?'
      + ' ORDER BY COALESCE(received_at, sent_at) DESC LIMIT ?',
      [accountId, JSON.stringify(mailboxIds), sinceMs, untilMs, limit],
    )
  }

  getMessage(accountId: string, messageId: string): Promise<MessageRow | undefined> {
    return this.db.get<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE account_id = ? AND message_id = ?`,
      [accountId, messageId],
    )
  }

  /** The newest row carrying this durable id; several rows may (one message cached in two folders). */
  getMessageByRfcId(accountId: string, rfcMessageId: string): Promise<MessageRow | undefined> {
    return this.db.get<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE account_id = ? AND rfc_message_id = ?`
      + ' ORDER BY sent_at DESC, rowid DESC LIMIT 1',
      [accountId, rfcMessageId],
    )
  }

  /** Every cached copy of one durable id in one account (one message cached in several folders). */
  messagesByRfcId(accountId: string, rfcMessageId: string, limit = 20): Promise<MessageRow[]> {
    return this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE account_id = ? AND rfc_message_id = ?`
      + ' ORDER BY sent_at DESC, rowid DESC LIMIT ?',
      [accountId, rfcMessageId, limit],
    )
  }

  /**
   * Newest inbox envelopes with no body yet: the tick's prefetch step reads this.
   *
   * `body_error IS NULL` is load bearing. A message over the byte cap, or one the server no
   * longer has, will never produce a `body_ref`, so without this the prefetch asks for the same
   * unfetchable bodies on every tick for the life of the account.
   */
  bodylessMessages(accountId: string, mailboxId: string, limit: number): Promise<MessageRow[]> {
    return this.db.all<MessageRow>(
      `SELECT ${MESSAGE_COLUMNS} FROM messages`
      + ' WHERE account_id = ? AND mailbox_id = ? AND body_ref IS NULL AND body_error IS NULL'
      + ' ORDER BY sent_at DESC LIMIT ?',
      [accountId, mailboxId, limit],
    )
  }

  /** Remember that this body can never arrive, so nothing asks for it again on its own. */
  async setMessageBodyError(rowid: number, code: string, expected?: BodyWriteExpected): Promise<boolean> {
    const where = expectedClause(expected)
    const result = await this.db.run(
      `UPDATE messages SET body_error = ? WHERE rowid = ?${where.sql}`,
      [code, rowid, ...where.params],
    )
    return result.changes === 1
  }

  /** A retry (or a re-fetch that worked) clears the marker. */
  async clearMessageBodyError(rowid: number): Promise<void> {
    await this.db.run('UPDATE messages SET body_error = NULL WHERE rowid = ?', [rowid])
  }

  /**
   * `fromAddr` is a sender the LISTING could not name, learned from the body. Gap fill, in SQL:
   * a `from_addr` that already holds a value wins, and an empty offer never erases one. Deciding
   * that in the service alone would not be enough, because its "is it empty" answer comes from a
   * row it read earlier and a poll may have filled the column in between.
   */
  async setMessageBody(rowid: number, body: {
    bodyRef: string
    bodyBytes: number
    snippet: string
    payload: string
    fromAddr?: string
  }, expected?: BodyWriteExpected): Promise<boolean> {
    const where = expectedClause(expected)
    const result = await this.db.run(
      'UPDATE messages SET body_ref = ?, body_bytes = ?, snippet = ?, payload = ?,'
      + " from_addr = COALESCE(NULLIF(from_addr, ''), NULLIF(?, ''), from_addr),"
      + ` body_error = NULL WHERE rowid = ?${where.sql}`,
      [body.bodyRef, body.bodyBytes, body.snippet, body.payload, body.fromAddr ?? '', rowid, ...where.params],
    )
    return result.changes === 1
  }

  /** The read-flag write. `seen` moves with the array, or the unread filter would disagree with it. */
  async setMessageFlags(rowid: number, flagsJson: string, now: number): Promise<void> {
    await this.db.run(
      'UPDATE messages SET flags_json = ?, seen = ?, updated_at = ? WHERE rowid = ?',
      [flagsJson, seenOf(flagsJson), now, rowid],
    )
  }

  /**
   * Every unread row of one folder: what identifies it, what sorts it, and the flags a write must keep.
   *
   * What the provider's unread answer is COMPARED against. Not `listMessages`, because that answers
   * whole rows in page-sized bites and this question is about the complete set: an absence from the
   * provider's answer only means something if the cache's own set is known in full. The index
   * `messages_by_unread` serves it exactly.
   */
  unreadKeys(accountId: string, mailboxId: string, limit = UNREAD_KEYS_MAX): Promise<UnreadKeyRow[]> {
    // BOUNDED and newest first, because this runs on the request path of an unread page and a folder whose
    // backfill is far behind can hold thousands of unread rows. Newest first is also the half a reader can
    // see, and the rest is corrected by a later pass rather than by making one page pay for all of it.
    return this.db.all<UnreadKeyRow>(
      'SELECT rowid, message_id, sent_at, flags_json, updated_at FROM messages'
      + ' WHERE account_id = ? AND mailbox_id = ? AND seen = 0'
      + ' ORDER BY sent_at DESC LIMIT ?',
      [accountId, mailboxId, Math.max(1, Math.min(limit, UNREAD_KEYS_MAX))],
    )
  }

  /**
   * The newest READ rows of one folder, bounded like `unreadKeys`: the other half of what a provider
   * with `unreadIds` is asked about, so a message marked unread on another device after the cache saw
   * it read comes back unread. Newest first because that is where a person marks mail unread to keep it
   * as a reminder; served by `messages_by_unread`, whose `seen` column comes before `sent_at`.
   */
  readKeys(accountId: string, mailboxId: string, limit = UNREAD_KEYS_MAX): Promise<UnreadKeyRow[]> {
    return this.db.all<UnreadKeyRow>(
      'SELECT rowid, message_id, sent_at, flags_json, updated_at FROM messages'
      + ' WHERE account_id = ? AND mailbox_id = ? AND seen = 1'
      + ' ORDER BY sent_at DESC LIMIT ?',
      [accountId, mailboxId, Math.max(1, Math.min(limit, UNREAD_KEYS_MAX))],
    )
  }

  /**
   * How many unread rows the cache holds for each of these folders, as a count and not as rows.
   *
   * The cheap half of "which folder is most wrong": compared against the folder's own `unread`, the
   * provider's count as of the last folder re-list. The wider the gap, the sooner a page asks about it
   * (see `UnreadChecks.pick`).
   */
  async unreadCounts(pairs: ReadonlyArray<{ accountId: string; mailboxId: string }>): Promise<Map<string, number>> {
    const counts = new Map<string, number>()
    if (pairs.length === 0) return counts
    const holes = pairs.map(() => '(account_id = ? AND mailbox_id = ?)').join(' OR ')
    const params = pairs.flatMap((one) => [one.accountId, one.mailboxId])
    const rows = await this.db.all<{ account_id: string; mailbox_id: string; n: number }>(
      `SELECT account_id, mailbox_id, COUNT(*) AS n FROM messages
        WHERE seen = 0 AND (${holes}) GROUP BY account_id, mailbox_id`,
      params,
    )
    for (const row of rows) counts.set(folderKey(row.account_id, row.mailbox_id), row.n)
    return counts
  }

  /**
   * Mark these rows read, because the provider no longer counts them as unread.
   *
   * Row by row through `setMessageFlags`, and the new array is computed HERE in TypeScript rather than
   * by editing the stored text in SQL. Two reasons, both this file's own rules: `\Seen` is ADDED to
   * whatever the row holds (a row can carry other provider flags too, and a reconcile may only have an
   * opinion about being read), and a flag is an array ELEMENT — the substring test that SQL would need
   * reads a provider flag called `\SeenByAgent` as read, which is exactly what `seenOf` warns about.
   *
   * The loop is as long as the disagreement, which is single digits on a healthy account and is bounded by
   * `UNREAD_KEYS_MAX` on an unhealthy one, because the rows can only come from `unreadKeys`.
   */
  async markMessagesSeen(rows: ReadonlyArray<{ rowid: number; flags_json: string | null }>, now: number): Promise<number> {
    let changed = 0
    for (const row of rows) {
      let flags: string[]
      try {
        const parsed: unknown = row.flags_json ? JSON.parse(row.flags_json) : []
        flags = Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === 'string') : []
      } catch {
        // Unparseable flags are replaced rather than preserved: `seenOf` already counts them as unread,
        // so keeping them would mean writing a row that disagrees with its own `seen` column.
        flags = []
      }
      if (!flags.includes(SEEN_FLAG)) flags.push(SEEN_FLAG)
      await this.setMessageFlags(row.rowid, JSON.stringify(flags), now)
      changed += 1
    }
    return changed
  }

  /**
   * Set or clear `\Seen` on these rows, each only if the row is still exactly as it was read.
   *
   * The write of a read-state answer the provider gave about rows read BEFORE it was asked
   * (`unreadIds`). Anything the cache wrote to a row since (the person marking it here, a poll page that
   * carried its flags) changes `updated_at` or `flags_json`, and then that write wins and this one is
   * skipped for the row: the next check asks again. Compare-and-set on both columns rather than a
   * clock, so it holds with a clock that does not move (tests) and within one millisecond. Only `\Seen`
   * moves; any other provider flag on the row is kept. Returns how many rows it changed.
   */
  async correctReadFlags(
    rows: ReadonlyArray<{ rowid: number; flags_json: string | null; updated_at: number }>, seen: boolean, now: number,
  ): Promise<number> {
    let changed = 0
    for (const row of rows) {
      let flags: string[]
      try {
        const parsed: unknown = row.flags_json ? JSON.parse(row.flags_json) : []
        flags = Array.isArray(parsed) ? parsed.filter((one): one is string => typeof one === 'string') : []
      } catch {
        flags = []
      }
      const next = seen
        ? (flags.includes(SEEN_FLAG) ? flags : [...flags, SEEN_FLAG])
        : flags.filter((one) => one !== SEEN_FLAG)
      const json = JSON.stringify(next)
      const result = await this.db.run(
        'UPDATE messages SET flags_json = ?, seen = ?, updated_at = ?'
        + ' WHERE rowid = ? AND updated_at = ? AND flags_json IS ?',
        [json, seenOf(json), now, row.rowid, row.updated_at, row.flags_json],
      )
      if (result.changes === 1) changed += 1
    }
    return changed
  }

  async countMessages(accountId: string): Promise<number> {
    const row = await this.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM messages WHERE account_id = ?',
      [accountId],
    )
    return row?.n ?? 0
  }

  /**
   * Rowid plus everything a delete has to clean up outside SQLite, NEWEST FIRST.
   *
   * The order is the contract: retention keeps the first `maxRowsPerAccount` entries and drops
   * the tail, so "newest first" is what makes a row cap mean "keep the newest N".
   */
  evictable(accountId: string, mailboxId?: string): Promise<EvictableRow[]> {
    return this.db.all<EvictableRow>(
      'SELECT rowid, account_id, message_id, rfc_message_id, body_ref, sent_at FROM messages WHERE account_id = ?'
      + (mailboxId ? ' AND mailbox_id = ?' : '')
      + ' ORDER BY sent_at DESC, rowid DESC',
      mailboxId ? [accountId, mailboxId] : [accountId],
    )
  }

  /**
   * Doomed rows for one account, decided in SQL: past the row cap OR older than the cutoff.
   *
   * The cap used to be applied in JS over every row this account owns, which meant reading a
   * 50,000-row account out of the worker on every tick to throw almost all of it away.
   * `LIMIT -1 OFFSET ?` is SQLite's "everything after the first N".
   */
  doomedRows(accountId: string, keep: number, cutoff: number): Promise<EvictableRow[]> {
    return this.db.all<EvictableRow>(
      'SELECT rowid, account_id, message_id, rfc_message_id, body_ref, sent_at FROM messages'
      + ' WHERE account_id = ? AND (sent_at < ? OR rowid IN ('
      + '   SELECT rowid FROM messages WHERE account_id = ?'
      + '   ORDER BY sent_at DESC, rowid DESC LIMIT -1 OFFSET ?'
      + ' )) ORDER BY sent_at DESC, rowid DESC',
      [accountId, cutoff, accountId, Math.max(0, Math.floor(keep))],
    )
  }

  /** Bytes the body cache occupies, from the rows that own the files. One query, not a walk. */
  async bodyBytesTotal(): Promise<number> {
    const row = await this.db.get<{ n: number | null }>(
      'SELECT SUM(body_bytes) AS n FROM messages WHERE body_ref IS NOT NULL',
    )
    return row?.n ?? 0
  }

  /** Cached bodies across every account, oldest first: the body cache's eviction order. */
  bodiedOldestFirst(limit: number): Promise<BodiedRow[]> {
    return this.db.all<BodiedRow>(
      'SELECT rowid, account_id, message_id, rfc_message_id, body_ref, body_bytes FROM messages'
      + ' WHERE body_ref IS NOT NULL ORDER BY sent_at ASC, rowid ASC LIMIT ?',
      [limit],
    )
  }

  /**
   * Cached bodies for ONE account, a page at a time: what the body-revision sweep walks.
   *
   * Paged rather than "every bodied row for this account", because an account can hold 50,000 of
   * them and the sweep clears each page as it goes: the next call therefore answers with the NEXT
   * page without a cursor, and an account whose bodies are all gone answers empty. Ordered by
   * rowid so a repeated first row means a clear did not stick, which is the only way that loop
   * can fail to end.
   */
  bodiedForAccount(accountId: string, limit: number): Promise<BodiedRow[]> {
    return this.db.all<BodiedRow>(
      'SELECT rowid, account_id, message_id, rfc_message_id, body_ref, body_bytes FROM messages'
      + ' WHERE account_id = ? AND body_ref IS NOT NULL ORDER BY rowid LIMIT ?',
      [accountId, limit],
    )
  }

  /**
   * Forget up to `limit` of an account's remembered `code` refusals (`body_error`), and say how many.
   * A page per statement, like every bulk write here; the caller loops until a page comes back short.
   */
  async clearBodyErrors(accountId: string, code: string, limit: number): Promise<number> {
    const result = await this.db.run(
      'UPDATE messages SET body_error = NULL WHERE rowid IN'
      + ' (SELECT rowid FROM messages WHERE account_id = ? AND body_error = ? LIMIT ?)',
      [accountId, code, limit],
    )
    return result.changes
  }

  /** One page of an account's rows, bodied or not, oldest rowid first: what a full wipe walks. */
  rowsForAccount(accountId: string, limit: number): Promise<Array<{ rowid: number; body_ref: string | null }>> {
    return this.db.all<{ rowid: number; body_ref: string | null }>(
      'SELECT rowid, body_ref FROM messages WHERE account_id = ? ORDER BY rowid LIMIT ?',
      [accountId, limit],
    )
  }

  /** Give the bytes back while keeping the envelope: a body is re-fetchable, a row is not. */
  async clearMessageBody(rowid: number): Promise<void> {
    await this.db.run(
      'UPDATE messages SET body_ref = NULL, body_bytes = NULL WHERE rowid = ?',
      [rowid],
    )
  }

  /**
   * The row is a different message now (see `bodyBelongsTo`), so everything learned about the old
   * one's body goes: the reference, the size AND the "can never be fetched" marker, which was a
   * verdict on bytes that no longer describe this row. One statement, so a crash cannot leave the
   * marker refusing a body the reference no longer blocks.
   */
  async retireMessageBody(rowid: number): Promise<void> {
    await this.db.run(
      'UPDATE messages SET body_ref = NULL, body_bytes = NULL, body_error = NULL WHERE rowid = ?',
      [rowid],
    )
  }

  /** Does this account still have a mirror row? A write for one that does not is a zombie. */
  async accountExists(accountId: string): Promise<boolean> {
    const row = await this.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM accounts WHERE account_id = ?',
      [accountId],
    )
    return (row?.n ?? 0) > 0
  }

  async deleteMessages(rowids: number[]): Promise<void> {
    if (rowids.length === 0) return
    const list = placeholders(rowids.length)
    // The FTS row goes with the message it indexes. A plain contentless table refuses
    // DELETE, which is why the schema declares contentless_delete=1.
    await this.db.run(`DELETE FROM messages_fts WHERE rowid IN (${list})`, rowids)
    await this.db.run(`DELETE FROM messages WHERE rowid IN (${list})`, rowids)
  }

  /** Every RFC id an in-flight draft is replying to: those messages are never evicted. */
  async draftReplyTargets(): Promise<Set<string>> {
    const rows = await this.db.all<{ in_reply_to: string }>(
      "SELECT DISTINCT in_reply_to FROM drafts WHERE in_reply_to IS NOT NULL AND in_reply_to <> ''",
    )
    return new Set(rows.map((row) => row.in_reply_to))
  }

  // ── full text ──

  /** Re-index, not insert: a body re-fetch must not leave two rows for one rowid. */
  async indexMessage(
    rowid: number,
    fields: { subject: string; fromAddr: string; snippet: string; bodyText: string },
  ): Promise<void> {
    await this.db.run('DELETE FROM messages_fts WHERE rowid = ?', [rowid])
    await this.db.run(
      'INSERT INTO messages_fts (rowid, subject, from_addr, snippet, body_text) VALUES (?, ?, ?, ?, ?)',
      [rowid, fields.subject, fields.fromAddr, fields.snippet, fields.bodyText],
    )
  }

  searchMessages(match: string, accountId: string, limit: number, copies: MessageCopies = 'one'): Promise<MessageRow[]> {
    return this.db.all<MessageRow>(
      rowsOf('rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)'
        + (accountId ? ' AND account_id = ?' : ''), copies)
      + ' ORDER BY sent_at DESC LIMIT ?',
      accountId ? [match, accountId, limit] : [match, limit],
    )
  }
}

/**
 * The rows matching `where`, one per message: a read across folders (search, a thread) finds the same
 * mail once per folder that holds it (Gmail keeps one copy in INBOX, `[Gmail]/All Mail` and
 * `[Gmail]/Important`; Outlook moves keep the Message-ID), and drew it two or three times (review
 * 2026-11-08). A message is its account, its RFC Message-ID (its own id when it has none), its time
 * and its subject: a sender may reuse a Message-ID, and two such mails are two deliveries. The copy
 * kept is the inbox one, then one whose body is cached, then a folder of the person's own before a
 * Gmail system folder, then the newest row. The caller adds ORDER BY and LIMIT.
 */
/**
 * `one`: a message once (`oneCopyEach`). `all`: every folder's row, for a caller that picks the copy
 * itself (the router read guard keeps the copy its area may read, then one per message).
 */
export type MessageCopies = 'one' | 'all'

function rowsOf(where: string, copies: MessageCopies): string {
  return copies === 'all' ? `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${where}` : oneCopyEach(where)
}

export function oneCopyEach(where: string): string {
  return `SELECT ${MESSAGE_COLUMNS} FROM (SELECT ${MESSAGE_COLUMNS}, ROW_NUMBER() OVER (`
    + " PARTITION BY account_id, CASE WHEN rfc_message_id = '' THEN 'id:' || message_id ELSE rfc_message_id END, sent_at, subject"
    + " ORDER BY CASE WHEN lower(mailbox_id) = 'inbox' THEN 0 ELSE 1 END,"
    + ' CASE WHEN body_ref IS NULL THEN 1 ELSE 0 END,'
    + " CASE WHEN mailbox_id LIKE '[Gmail]/%' THEN 1 ELSE 0 END, rowid DESC) AS copy_n"
    + ` FROM messages WHERE ${where}) WHERE copy_n = 1`
}
