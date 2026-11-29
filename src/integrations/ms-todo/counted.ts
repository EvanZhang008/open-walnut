/**
 * One counted send of the To-Do plugin (plugins/outward-send.ts): on the machine that led before,
 * running this plugin for its leader, the leader counts it first, and a leader that once held the
 * plugin for that machine counts its own under the same ids. Elsewhere it is the write itself. Graph
 * answers 4xx in the error's words: it took nothing, so the id may go again. The plugin's hooks
 * (index.ts) and the module's own writes made for them outside a hook (microsoft-todo.ts createList,
 * reached from the push's list lookup) share it.
 */
import { withOutwardSend } from '../../core/plugins/outward-send.js'

export function msTodoSend<T>(sendId: string, send: () => Promise<T>): Promise<T> {
  return withOutwardSend(sendId, send, {
    pluginId: 'ms-todo',
    failed: (err) => (/returned 4\d\d\b/.test(err instanceof Error ? err.message : String(err)) ? 'not-sent' : undefined),
  })
}
