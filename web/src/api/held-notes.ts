/**
 * What waits for a session's next message (GET /api/sessions/:id/held-notes,
 * src/core/sessions/held-notes-list.ts): notes sent with no reply wanted and Walnut's own
 * notices, which start no turn and ride the next message. Read by the chat's held-notes line
 * (experiment held_notes_visible).
 */
import { apiGet } from './client';

export interface HeldNote {
  key: string;
  mid?: string;
  title: string;
  from: string;
  by: string;
  at: string;
  why?: string;
}

export async function fetchHeldNotes(sessionId: string): Promise<HeldNote[]> {
  const res = await apiGet<{ notes?: HeldNote[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/held-notes`);
  return Array.isArray(res?.notes) ? res.notes : [];
}
