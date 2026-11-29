/**
 * What a placed plugin (the experiment plugin_backend_on_host) tells the person, run on the leader as
 * that plugin: its notifications and its letters. The plugin API on the replica sends these calls to
 * the leader (plugin-write-forward.ts forwardOnPlacedBackend, through backend-leader-writes.ts), and
 * the leader runs the very implementations a plugin on the leader runs (plugin-notifications.ts,
 * plugin-letters.ts), so the notice center, the inbox, the letter quota and the plugin's stamp on
 * each letter are the leader's. On every other server the plugin API calls those implementations
 * itself, as before; nothing here runs.
 *
 * Not carried: `notifications.quiet.set` (a hold of this machine's own quiet, released with the
 * plugin) and `letters.onAnswered` (a listener: the answer reaches the plugin as a bus event).
 */
import { log } from '../../logging/index.js'
import { createPluginLetters, type PluginLetterInput } from './plugin-letters.js'
import { createPluginNotifications, type PluginNoticeInput } from './plugin-notifications.js'
import { mayWrite, type PluginWriteScope } from './plugin-walnut-writes.js'
import type { Disposable } from './disposable.js'

const own = <T extends Disposable>(registration: T): T => registration
const live = (): void => {}

function notificationsOf(pluginId: string) {
  return createPluginNotifications({ pluginId, own, assertLive: live })
}

async function lettersOf(pluginId: string) {
  // The plugin's name as this leader knows it (it is held here, discovered, not run).
  let pluginName: string | undefined
  try {
    const [{ registry }, { getPluginLifecycleRecords }] = await Promise.all([import('../integration-registry.js'), import('../integration-loader.js')])
    pluginName = getPluginLifecycleRecords(registry).find((r) => r.id === pluginId)?.name
  } catch { /* the letter carries the id alone */ }
  return createPluginLetters({
    pluginId, ...(pluginName ? { pluginName } : {}), own, assertLive: live,
    logger: log.web,
    notifyError: async () => {},
    subscriber: () => `plugin:${pluginId}:letters:leader`,
  })
}

type Letters = Awaited<ReturnType<typeof lettersOf>>

/** Every notice call a placed plugin makes, by its name. */
export const NOTICE_WRITES = {
  async 'notifications.notify'(scope: PluginWriteScope, notice: PluginNoticeInput) {
    mayWrite('notifications.notify')
    return notificationsOf(scope.pluginId).notify(notice)
  },
  async 'notifications.error'(scope: PluginWriteScope, notice: Parameters<ReturnType<typeof notificationsOf>['error']>[0]) {
    mayWrite('notifications.error')
    return notificationsOf(scope.pluginId).error(notice)
  },
  async 'notifications.recover'(scope: PluginWriteScope) {
    mayWrite('notifications.recover')
    return notificationsOf(scope.pluginId).recover()
  },
  async 'notifications.dismiss'(scope: PluginWriteScope, dedupKey: string) {
    mayWrite('notifications.dismiss')
    return notificationsOf(scope.pluginId).dismiss(dedupKey)
  },
  async 'letters.send'(scope: PluginWriteScope, input: PluginLetterInput) {
    mayWrite('letters.send')
    return (await lettersOf(scope.pluginId)).send(input)
  },
  async 'letters.reply'(scope: PluginWriteScope, letterId: string, input: Parameters<Letters['reply']>[1]) {
    mayWrite('letters.reply')
    return (await lettersOf(scope.pluginId)).reply(letterId, input)
  },
  async 'letters.withdraw'(scope: PluginWriteScope, letterId: string, input: { note: string }) {
    mayWrite('letters.withdraw')
    return (await lettersOf(scope.pluginId)).withdraw(letterId, input)
  },
  async 'letters.recordUnasked'(scope: PluginWriteScope, input: { what: string; detail?: string }) {
    mayWrite('letters.recordUnasked')
    return (await lettersOf(scope.pluginId)).recordUnasked(input)
  },
} satisfies Record<string, (scope: PluginWriteScope, ...args: never[]) => Promise<unknown>>

export type NoticeWriteName = keyof typeof NOTICE_WRITES
