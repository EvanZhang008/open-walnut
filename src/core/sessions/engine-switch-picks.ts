/**
 * A person's engine pick made while another switch of the task runs waits for it (engine-switch.ts
 * requestEngineSwitch). It is written on the task (Task.engine_picks) before its caller is answered, with the
 * message sent with it, so a restart loses neither: the switch the restart cut runs again, and the pick after it
 * (runWaitingPicks). A pick leaves the list in the same write that puts its words on a switch, or once a session
 * has them, or when the person calls it off.
 */
import type { EngineSwitchState, SessionEngine, Task, WaitingEnginePick } from '../types.js';
import { splitAttachmentHeaders } from '../../lib/attachment-headers.js';

/** The words an asker sent along: what a switch holds, and what a pick waits with. */
export type AskedWords = Pick<EngineSwitchState, 'message' | 'display_text' | 'dictation' | 'file_words'>;

/** Several messages that now go as one, in the order they were sent. */
export function joinAsked(parts: readonly AskedWords[]): AskedWords {
  const kept = parts.filter((p) => p.message?.trim());
  if (!kept.length) return {};
  const recordings = kept.flatMap((p) => p.dictation?.ids ?? []);
  // What each carried is named by headers that lead a message: all of them lead the one they become.
  const apart = kept.map((p) => {
    const words = splitAttachmentHeaders(p.message!).text;
    return p.message!.endsWith(words) ? { headers: p.message!.slice(0, p.message!.length - words.length), words } : { headers: '', words: p.message! };
  });
  const dictated = kept.map((p) => p.dictation?.text).filter(Boolean).join('\n\n');
  return {
    message: apart.map((p) => p.headers).join('') + apart.map((p) => p.words).filter(Boolean).join('\n\n'),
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

/** Whether every pick `state` runs for still waits (or left the list with it already): one called off since is not run. */
export function stillWanted(cur: Pick<Task, 'engine_picks' | 'engine_switch'>, state: Pick<EngineSwitchState, 'id' | 'picks'>): boolean {
  return !state.picks || cur.engine_switch?.id === state.id || state.picks.every((id) => cur.engine_picks?.some((p) => p.id === id && !p.send_to));
}

/** The words a person's failed switch from this session still shows as not sent: whatever writes over it takes them along. */
export function unsentWords(last: EngineSwitchState | undefined, sessionId: string): AskedWords {
  if (last?.state !== 'failed' || last.error === 'cancelled' || !last.typed || last.by !== 'human' || last.from_session_id !== sessionId) return {};
  return { message: last.message, display_text: last.display_text, dictation: last.dictation, file_words: last.file_words };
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

/** Those still waiting to run: not the words on their way to a session already. */
export const picksWaiting = (task: Pick<Task, 'engine_picks'>): WaitingEnginePick[] => (task.engine_picks ?? []).filter((p) => !p.send_to);

/**
 * The picks `ids` become one message on its way to `sessionId`, in one write: from then on no pick runs with those words, no
 * cancel takes them back, and a boot that finds them sends them under the same id, which a queue takes once. Null: called off.
 */
export async function claimForSession(taskId: string, ids: readonly string[], sessionId: string): Promise<WaitingEnginePick | null> {
  const { updateTaskRaw } = await import('../task-manager.js');
  let claimed: WaitingEnginePick | null = null;
  await updateTaskRaw(taskId, (cur) => {
    const taken = picksWaiting(cur).filter((p) => ids.includes(p.id));
    claimed = taken.length && taken.length === ids.length ? { ...taken.at(-1)!, ...joinAsked(taken), send_to: sessionId } : null;
    return claimed ? { engine_picks: [...cur.engine_picks!.filter((p) => !ids.includes(p.id)), claimed] } : null;
  }, SOURCE);
  return claimed;
}

/** The picks up to and with `id`, oldest first: those the pick `id` runs for. Empty when it waits no more. */
export function picksUpTo(task: Pick<Task, 'engine_picks'>, id: string): WaitingEnginePick[] {
  const waiting = picksWaiting(task);
  return waiting.slice(0, waiting.findIndex((p) => p.id === id) + 1);
}

/** The newest pick a restart left waiting, once no switch of the task runs or waits; it asks with the words of all of them. */
export async function newestLeftPick(taskId: string): Promise<{ pick: WaitingEnginePick; engine: SessionEngine } | null> {
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const pick = task && picksWaiting(task).at(-1);
  if (!pick || task?.engine_switch?.state === 'pending' || task?.engine_switch?.state === 'switching') return null;
  return { pick, engine: pick.to.engine };
}
