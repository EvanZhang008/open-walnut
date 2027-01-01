/**
 * The question a task left to a card, as the note of his answer there names it: its id and its words
 * (src/core/sessions/card-answered.ts wroteOn). Import it after the file's mock of constants.
 */
export async function itsQuestion(taskId: string): Promise<string> {
  const { getTask } = await import('../../src/core/task-manager.js')
  const r = (await getTask(taskId)).status_report!
  return `${r.ask_id} "${r.ask}"`
}
