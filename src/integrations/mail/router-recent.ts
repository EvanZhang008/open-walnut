/**
 * What the mail cache itself saw arrive, for the router's hourly check (core/router/reconcile.ts):
 * every Inbox mail of a mailbox is compared with what its router got, so one the intake lost (a
 * restart between the fetch and the intake, a path nobody thought of) is found and entered.
 *
 * Only the Inbox: another folder's first sweep lists old mail, and a folder added to a router takes
 * its next arrivals only.
 */
import { readRouterAreas, accountBinding, routerFolders } from '../../core/router/areas.js'
import { ROUTER_RECENT_MAX, type RouterSourceAdapter } from '../../core/router/source-registry.js'
import { MAIL_ROUTER_DEFAULT_FOLDERS, watchesFolder } from './router-intake.js'
import { mailRouterKey, mailRowDeliveryVersion, mailSentAt } from './router-source.js'
import { readTopicMailSeen, topicMailSeenKey } from '../../core/topics/topic-mail-state.js'
import { parseJson, type MessagePayload } from './service-dto.js'
import { AI_REASON, IMPORTANT } from './sort-classify.js'
import { senderKindOf } from './sort-sender.js'
import type { MailStore, MessageRow } from './store.js'

/** A mail found this long after it arrived is late: what only told him something that day no longer does. */
export const LATE_MAIL_MS = 6 * 60 * 60_000

/**
 * Why a missed mail is recorded as not routed at once, with nobody woken; undefined = its router reads
 * it. Two records must agree: the labeler's own answer that it does not need the person, and the
 * mailing-list or bulk header the mail came with. Either alone is no noise: an alert, a bill or an
 * invitation is "not important" too, and its task may still need it.
 */
export function lateNoiseReason(row: Pick<MessageRow, 'sort_group' | 'sort_reason' | 'payload' | 'received_at' | 'sent_at'>, now: number): string | undefined {
  if (now - (row.received_at ?? row.sent_at) < LATE_MAIL_MS) return undefined
  if (row.sort_reason !== AI_REASON || !row.sort_group || row.sort_group === IMPORTANT) return undefined
  const { listUnsubscribe: list, bulkHeaders } = parseJson<MessagePayload>(row.payload, {})
  if (senderKindOf({ list: !!(list?.https?.length || list?.mailto?.length || list?.listId), precedence: bulkHeaders?.precedence }) !== 'bulk') return undefined
  return 'Found late by the missed-mail check, mailing-list mail Walnut sorted as not important: it stays in Mail and nobody is woken for it.'
}

export function mailRouterRecent(
  store: Pick<MailStore, 'listMailboxes' | 'messagesArrivedIn'>, home: string, now: () => number = Date.now,
): NonNullable<RouterSourceAdapter['recent']> {
  return async (account, sinceMs, untilMs) => {
    const file = await readRouterAreas(home)
    const binding = accountBinding(file, 'mail', account)
    const area = binding ? file.areas.find((one) => one.id === binding.areaId) : undefined
    if (!area) return []
    const folders = routerFolders(area, MAIL_ROUTER_DEFAULT_FOLDERS)
    const inboxes = (await store.listMailboxes(account)).filter((one) => one.role === 'inbox' && watchesFolder(folders, one))
    const rows = await store.messagesArrivedIn(account, inboxes.map((one) => one.mailbox_id), sinceMs, untilMs, ROUTER_RECENT_MAX)
    // A reply a topic took is in that topic: the router never sees it (topic-mail-port.ts).
    const inTopics = await readTopicMailSeen(home)
    return rows.filter((row) => !inTopics.has(topicMailSeenKey(account, row.rfc_message_id, row.message_id))).map((row) => {
      const lateNoise = lateNoiseReason(row, now())
      return {
        kind: 'mail' as const, account, message: row.message_id, version: mailRowDeliveryVersion(row),
        scopeKey: mailRouterKey(account, row.message_id, row.rfc_message_id), arrivedAt: mailSentAt(row),
        ...(lateNoise ? { lateNoise } : {}),
      }
    })
  }
}
