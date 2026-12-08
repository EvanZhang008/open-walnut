/**
 * Which model the composer's model pill names.
 *
 * Two sources report a Claude Code session's model:
 *  · the live usage stream (`session:usage-update`): the model of the CLI's
 *    latest API call, sent after a reply or after a get_context_usage read;
 *  · the session's own model: the record plus this browser's settings overlay
 *    (a pick from the picker, the switch's read-back, `session:settings-applied`).
 *
 * The NEWER report wins. The pill used to let the usage stream win always, so
 * a pick made after the last reply kept naming the old model until the CLI's
 * next API call or its get_context_usage answer, about 30 s on a remote host
 * (2026-12-08: "I set it to fable and it take like 30s to actually switch").
 *
 * A usage report counts as new only when its model changes: the old model
 * repeated (a turn in flight when the pick was made) does not undo the pick,
 * while a different model (a switch made elsewhere, a fallback) does.
 */
import { useRef } from 'react';

export interface ShownModelMemory {
  usage?: string;
  session?: string;
  newer: 'usage' | 'session';
}

/** The memory after one render's two reports. Pure and idempotent: the same
 *  reports again change nothing, so a second render pass agrees with the first. */
export function nextShownModel(
  prev: ShownModelMemory | null,
  usage: string | undefined,
  session: string | undefined,
): ShownModelMemory {
  if (!prev) return { usage, session, newer: 'usage' };
  let newer = prev.newer;
  if (usage && usage !== prev.usage) newer = 'usage';
  else if (session && session !== prev.session) newer = 'session';
  if (newer === prev.newer && usage === prev.usage && session === prev.session) return prev;
  return { usage, session, newer };
}

/** The model to name: the newer report, else whichever one exists. */
export function shownModelOf(memory: ShownModelMemory): string | undefined {
  return memory.newer === 'session'
    ? (memory.session || memory.usage)
    : (memory.usage || memory.session);
}

/** The pill's model: the newer of the usage stream's and the session's report. */
export function useShownModel(
  sessionId: string | null | undefined, usage: string | undefined, session: string | undefined,
): string | undefined {
  // Written during render: safe because nextShownModel is idempotent (a second pass, or a
  // discarded render seeing the same reports, leaves the same answer).
  const memory = useRef<{ sessionId: string | null | undefined; state: ShownModelMemory | null }>({ sessionId, state: null });
  // Another session starts from nothing: what came last in the previous one says nothing here.
  if (memory.current.sessionId !== sessionId) memory.current = { sessionId, state: null };
  memory.current.state = nextShownModel(memory.current.state, usage, session);
  return shownModelOf(memory.current.state);
}
