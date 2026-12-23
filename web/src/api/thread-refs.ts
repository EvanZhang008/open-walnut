/** Where several threads live, in one request (src/web/routes/thread-refs-v1.ts; experiment threads_ref_cards). */
import { apiGet } from './client';

/** One asked id: its task and the id it has there now (absent: no thread has it; `gone`: its task was deleted). */
export interface ThreadRefRow { id: string; task_id?: string; thread_id?: string; below?: boolean; gone?: boolean }

export const THREAD_REFS_MAX = 40;
export const THREAD_REFS_DEADLINE_MS = 5_000;

export async function fetchThreadRefs(ids: readonly string[], viewer: string): Promise<ThreadRefRow[]> {
  const r = await apiGet<{ refs?: ThreadRefRow[] }>('/api/v1/thread-refs', { ids: ids.join(','), viewer }, { timeoutMs: THREAD_REFS_DEADLINE_MS, quietStatuses: [404, 503] });
  return r.refs ?? [];
}
