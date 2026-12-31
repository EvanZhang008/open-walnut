/**
 * A task that follows a place of another team it left its decision to (Task.standing_asks). An older
 * Walnut wrote such a mark when it told a task that another place asked its decision; a store still
 * holds them, and the task still hears how the place ends (src/core/sessions/standing-asks.ts).
 */
import { getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { shownAskId } from '../../src/core/org/ask-id-words.js'
import { exactWords } from '../../src/core/same-ask.js'

/** `task` follows the place of `node`: the card `threadId`, else its status, as it asks now. `own`: the place of the task's own ask, so its pointer may name that place. */
export async function followPlaceOf(task: string, node: string, threadId = '', own = ''): Promise<void> {
  const card = threadId ? (await readThreads(node)).threads.find((t) => t.id === threadId) : undefined
  const report = (await getTask(node)).status_report
  const said = card ? card.ask ?? card.title : report?.ask
  const decision = card ? shownAskId(card) : report?.ask_id
  if (!said) throw new Error(`nothing is asked at ${node} ${threadId}`)
  const mark = {
    ask: own, with: `${node}:${threadId || `status${decision ? `:${decision}` : ''}`}`, at: new Date().toISOString(), node, ...(threadId ? { threadId } : {}),
    said: said.slice(0, 400), ...(decision ? { decision } : {}), key: exactWords(said),
  }
  await updateTaskRaw(task, (cur) => ({ standing_asks: [...(cur.standing_asks ?? []), mark] }), { source: 'test' })
}
