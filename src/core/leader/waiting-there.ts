/**
 * The messages that wait in a session while the primary is away and this companion leads the session's host
 * (GET /api/v1/sessions/:id/queue). Each is read where it is known:
 *   - written into the CLI and not read by it yet, and reworded here while the primary still queues it: the
 *     session's machine (`leader.control` action `waiting`, 'leader-waiting-v1', providers/waiting-lines-core.ts);
 *   - held for the session here: the companion's own send queue (the caller's `held`);
 *   - not sent by the primary yet: in the primary's queue alone, so the list says it is `partial`, unless the
 *     primary never heard of the session.
 */
import type { LeadHost } from './host-session-control.js'

export const WAITING_CAPABILITY = 'leader-waiting-v1'

/** Said with a list the primary may add to. */
export const PRIMARY_KEEPS_THE_REST = 'Your Mac is away. A message it has not sent to this session yet is kept there and cannot be shown now. Removing or rewording one you already see works: your Mac is told when it is back.'

/** Said when the session's machine gave no answer in time, and the primary has nothing of the session. */
export const MACHINE_DID_NOT_ANSWER = 'The machine this session runs on did not answer in time. A message it has not read yet cannot be shown now. Try again in a moment.'

interface There { id: string; text: string; at: string }

function thereOf(raw: unknown): There[] {
  return Array.isArray(raw)
    ? raw.flatMap((r: Record<string, unknown> | null) => typeof r?.id === 'string' && typeof r.text === 'string' ? [{ id: r.id, text: r.text, at: typeof r.at === 'string' ? r.at : '' }] : [])
    : []
}

export interface WaitingDeps {
  /** What the machine answered; null when it does not read them: an older one, another engine's session; 'silent': it did not answer. */
  ask: (t: LeadHost) => Promise<Record<string, unknown> | null | 'silent'>
  primaryNeverHeardOf: (sid: string) => Promise<boolean>
}

/** The list, or why the machine did not read its part (WaitingDeps.ask): the caller says so. */
export async function waitingThere(t: LeadHost, held: ReadonlyArray<Record<string, unknown>>, deps: WaitingDeps = live): Promise<{ messages: Array<Record<string, unknown>>; partial?: true; note?: string } | null | 'silent'> {
  const [reply, ours] = await Promise.all([deps.ask(t), deps.primaryNeverHeardOf(t.row.id)])
  if (!reply || reply === 'silent') return reply
  const [{ queueRowView, NO_LINE_WORDS }, { withoutWalnutRows }] = await Promise.all([import('../sessions/queue-row-view.js'), import('../sessions/session-extras.js')])
  const lines = thereOf(reply.lines)
  const written = new Set(lines.map((l) => l.id))
  const shown = new Set(held.map((h) => String(h.id)))
  const rows = [
    ...lines.map((l) => ({ id: l.id, sessionId: t.row.id, message: l.text, status: 'processing', enqueuedAt: l.at })),
    ...thereOf(reply.reworded).filter((l) => !written.has(l.id)).map((l) => ({ id: l.id, sessionId: t.row.id, message: l.text, status: 'pending', enqueuedAt: l.at })),
  ].filter((r) => !shown.has(r.id))
  const words = { ...NO_LINE_WORDS, awaited: written }
  const messages = [...(await withoutWalnutRows(rows)).map((r) => queueRowView(r, t.row.id, words) as Record<string, unknown>), ...held]
  return ours ? { messages } : { messages, partial: true, note: PRIMARY_KEEPS_THE_REST }
}

const live: WaitingDeps = {
  ask: async (t) => {
    const { getHostSessionControl } = await import('./host-session-control.js')
    return (await getHostSessionControl()).waiting(t)
  },
  primaryNeverHeardOf: async (sid) => (await import('../companion-sessions.js')).primaryNeverHeardOf(sid),
}
