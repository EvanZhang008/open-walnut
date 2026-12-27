/** `walnut subtask`: removed. A subtask is a task with a parent; each old form names the command that does it now. */

export type RemovedSubtaskCommand = 'add' | 'done' | 'rm' | 'list';

/** Pasted into a shell as it stands: nothing in the title runs. */
const shellQuote = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

const NOW: Record<RemovedSubtaskCommand, (task: string, rest: string) => string> = {
  add: (task, title) => `walnut add ${shellQuote(title)}\n  walnut tools call task_update --id NEW_TASK_ID --parent_task_id ${task}`,
  done: (_task, subtask) => `walnut done ${subtask}`,
  rm: (_task, subtask) => `walnut tools call task_delete --id ${subtask}`,
  list: (task) => `walnut tools call task_list --parent_task_id ${task}`,
};

/** Exit 1: a script that still calls it must not read "removed" as done. */
export function runRemovedSubtask(command: RemovedSubtaskCommand, task: string, rest = ''): void {
  console.error(`error: walnut subtask was removed: a subtask is a task of its own now. Use:\n  ${NOW[command](task, rest)}`);
  process.exitCode = 1;
}
