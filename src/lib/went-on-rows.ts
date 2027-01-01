/**
 * A message whose turn an engine switch or a move cut before it was answered goes on to the task's next session and
 * is answered there: as the row it waited in (core/sessions/engine-switch-io.ts takeQueuedRows), or asked again as
 * that session's first message (engine-switch-context.ts owedWords). The transcript it was cut in keeps it all the
 * same, so the chat showed it twice, as if it had been sent twice. The session it left names it
 * (SessionRecord.wentOn), and a chat drawn from that transcript leaves it out. Steps the cut turn had taken stay,
 * with the mark of the cut; one that had taken none leaves nothing.
 *
 * Only what is shown: the transcript, and what the next session is told of it, stay as they are.
 */
interface ChatRow {
  role: string; text?: string; tools?: readonly unknown[]; systemVariant?: string; injected?: boolean;
  msgId?: string; userUuid?: string; walnutMessageId?: string; model?: string;
}

/** The ids a row can be named by. */
export const idsOfRow = (r: Pick<ChatRow, 'msgId' | 'userUuid' | 'walnutMessageId'>): string[] => [r.msgId, r.userUuid, r.walnutMessageId].filter((id): id is string => !!id);

/** The line a stopped turn leaves: Claude Code's own, as a user's; an ACP engine's, as the system's (acp-journal-projector.ts). */
const isCutMark = (r: ChatRow): boolean => (r.role === 'user' ? /^\[Request interrupted/ : /^Turn interrupted/).test((r.text ?? '').trim());

/** The reply Claude Code writes by itself as it starts again on a cut turn ("No response requested."): no model's, and no answer. Its error lines are system rows. */
export const isMadeUpReply = (r: { role?: string; model?: string } | undefined): boolean => r?.role === 'assistant' && r.model === '<synthetic>';

/** What the turn of the message at `i` left: its rows to draw, and where they end. Null when it answered, or failed: an error is read with its message. */
function leftOf<T extends ChatRow>(rows: readonly T[], i: number): { keep: T[]; end: number } | null {
  if (rows[i]!.role !== 'user' || isCutMark(rows[i]!)) return null;
  const keep: T[] = [];
  let mark: T | undefined, steps = false, end = i + 1;
  for (; end < rows.length; end++) {
    const r = rows[end]!;
    if (isCutMark(r)) { mark = r; continue; }
    if (r.role === 'user' && !r.injected) break;
    if (isMadeUpReply(r)) continue;
    if (r.role === 'assistant' && r.text?.trim() || r.role === 'system' && r.systemVariant === 'error') return null;
    // Thinking that led to nothing is no step.
    if (r.role === 'assistant' && !r.tools?.length) continue;
    steps ||= r.role === 'assistant';
    keep.push(r);
  }
  return { keep: steps && mark ? [...keep, mark] : keep, end };
}

/** `rows` without the messages `ids` names that nothing here answered. */
export function withoutWentOnRows<T extends ChatRow>(rows: T[], ids: readonly string[] | undefined): T[] {
  if (!ids?.length) return rows;
  const gone = new Set(ids);
  const named = (r: T): boolean => idsOfRow(r).some((id) => gone.has(id));
  if (!rows.some(named)) return rows;
  const out: T[] = [];
  for (let i = 0; i < rows.length; i++) {
    const left = named(rows[i]!) ? leftOf(rows, i) : null;
    if (!left) { out.push(rows[i]!); continue; }
    out.push(...left.keep);
    i = left.end - 1;
  }
  return out;
}
