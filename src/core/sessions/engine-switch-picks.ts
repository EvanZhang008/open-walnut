/**
 * A person's engine pick made while another switch of the task runs waits for it (engine-switch.ts
 * requestEngineSwitch). It is written on the task (Task.engine_picks) before its caller is answered, with the
 * message sent with it, so a restart loses neither: the switch the restart cut runs again, and the pick after it
 * (runWaitingPicks). A pick leaves the list in the same write that puts its words on a switch, or once a session
 * has them, or when the person calls it off.
 */
import type { EngineSwitchState, SessionEngine, Task, WaitingEnginePick } from '../types.js';

/** The words an asker sent along: what a switch holds, and what a pick waits with. */
export type AskedWords = Pick<EngineSwitchState, 'message' | 'display_text' | 'dictation' | 'file_words'>;

const shown = (w: AskedWords): string => (w.display_text ?? w.message ?? '').trim();

/** Several messages that now go as one, in the order they were sent. The same words twice (sent again after a failure) go once. */
export function joinAsked(parts: readonly AskedWords[]): AskedWords {
  const kept = parts.filter((p) => p.message?.trim()).filter((p, i, all) => all.findIndex((q) => shown(q) === shown(p)) === i);
  if (!kept.length) return {};
  const recordings = kept.flatMap((p) => p.dictation?.ids ?? []);
  const dictated = kept.map((p) => p.dictation?.text).filter(Boolean).join('\n\n');
  return {
    message: kept.map((p) => p.message).join('\n\n'),
    display_text: kept.map((p) => p.display_text ?? p.message).join('\n\n'),
    ...(recordings.length ? { dictation: { ids: recordings, ...(dictated ? { text: dictated } : {}) } } : {}),
    ...(kept.some((p) => p.file_words) ? { file_words: true as const } : {}),
  };
}

/** The write that puts `state` on the task takes the picks whose words it holds off the list. */
export function withoutTaken(cur: Pick<Task, 'engine_picks'>, state: Pick<EngineSwitchState, 'picks'>): Pick<Task, 'engine_picks'> {
  if (!state.picks?.length || !cur.engine_picks?.length) return {};
  const left = cur.engine_picks.filter((p) => !state.picks!.includes(p.id));
  return left.length === cur.engine_picks.length ? {} : { engine_picks: left.length ? left : null };
}

const SOURCE = { source: 'engine-switch', emitEvent: true } as const;

export async function keepPick(taskId: string, pick: WaitingEnginePick): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => ({ engine_picks: [...(cur.engine_picks ?? []), pick] }), SOURCE);
}

export async function dropPicks(taskId: string, ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => {
    const patch = withoutTaken(cur, { picks: [...ids] });
    return 'engine_picks' in patch ? patch : null;
  }, SOURCE);
}

/** The picks up to and with `id`, oldest first: those the pick `id` runs for. Empty when it waits no more. */
export function picksUpTo(task: Pick<Task, 'engine_picks'>, id: string): WaitingEnginePick[] {
  const at = task.engine_picks?.findIndex((p) => p.id === id) ?? -1;
  return at < 0 ? [] : task.engine_picks!.slice(0, at + 1);
}

/** The newest pick a restart left waiting, once no switch of the task runs or waits; it asks with the words of all of them. */
export async function newestLeftPick(taskId: string): Promise<{ pick: WaitingEnginePick; engine: SessionEngine } | null> {
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const pick = task?.engine_picks?.at(-1);
  if (!pick || task?.engine_switch?.state === 'pending' || task?.engine_switch?.state === 'switching') return null;
  return { pick, engine: pick.to.engine };
}
