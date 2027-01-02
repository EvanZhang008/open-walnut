/**
 * A pod whose save does not work, told by its controller (PodView.unsaved). It stands still while each try
 * lasts, a later try can end it, and it then goes back to its last good save: what it did since is gone.
 * Said at the first sign, once for each time it begins: a log line, and the count the alarm
 * pods.save_failed reads.
 */
import { count } from '../observability/metrics.js'
import { log } from '../../logging/index.js'
import type { PodView } from '../../pods/protocol.js'

export const POD_UNSAVED_METRIC = 'pods.save_failed'
export const POD_UNSAVED_LINE = 'pods: a pod is not being saved'

/** Pod name to the `since` said. */
const said = new Map<string, string>()

export function noteUnsaved(view: PodView, taskId: string, trial: boolean): void {
  if (!view.unsaved) { said.delete(view.name); return }
  if (said.get(view.name) === view.unsaved.since) return
  said.set(view.name, view.unsaved.since)
  log.session.warn(POD_UNSAVED_LINE, { taskId, pod: view.name, ...view.unsaved })
  if (!trial) count(POD_UNSAVED_METRIC, 1)
}
