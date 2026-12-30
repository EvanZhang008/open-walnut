/** Every turn's end in a session on a pod asks for its copy (bucket.ts). */
import { bus, EventNames } from '../event-bus.js'
import { saveOnceQuiet, stopSaves } from './bucket.js'

const SUBSCRIBER = 'pod-copies'

export function startCopyWatch(): void {
  bus.subscribe(SUBSCRIBER, (event) => {
    const sid = (event.data as { sessionId?: string } | undefined)?.sessionId
    if (!sid) return
    void (async () => {
      const { getSessionByClaudeId } = await import('../session-tracker.js')
      const host = (await getSessionByClaudeId(sid).catch(() => null))?.host
      if (!host) return
      const { savePodCopy } = await import('./manager.js')
      saveOnceQuiet(host, savePodCopy)
    })()
  }, { global: true, interest: [EventNames.SESSION_RESULT] })
}

export function stopCopyWatch(): void {
  bus.unsubscribe(SUBSCRIBER)
  stopSaves()
}
