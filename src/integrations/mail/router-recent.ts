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
import type { MailStore, MessageRow } from './store.js'

/** A mail found this long after it arrived is late: what only told him something that day no longer does. */
export const LATE_MAIL_MS = 6 * 60 * 60_000

/**
 * The sorting labels (the label the mail list shows) whose mail is worth nobody's time once it is
 * late. Never an invitation or a change of one: the meeting may still be ahead.
 */
const LATE_NOISE_LABEL = /^(marketing|promotions?|newsletters?|announcements?|surveys?|social|out[ -]of[ -]office( replies| notices)?|meeting (summary|summaries|notes))$/i

/** Why a missed mail is recorded as not routed at once, with nobody woken; undefined = its router reads it. */
export function lateNoiseReason(row: Pick<MessageRow, 'sort_label' | 'received_at' | 'sent_at'>, now: number): string | undefined {
  const label = row.sort_label?.trim()
  if (!label || !LATE_NOISE_LABEL.test(label) || now - (row.received_at ?? row.sent_at) < LATE_MAIL_MS) return undefined
  return `Found late by the missed-mail check and labeled "${label}": it stays in Mail and nobody is woken for it.`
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
