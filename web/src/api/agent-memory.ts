import { apiGet } from './client';

/** A task's own MEMORY.md: the overview of its work Main, a lead or a leader keeps for itself. */
export interface AgentMemory {
  task_id: string;
  title: string;
  /** null: it has written none (and a task outside the org never has one). */
  memory: { text: string; at: string; refused?: { at: string; chars: number } } | null;
  chars: number;
  /** `chars` split into the agent's own text and the lines Walnut keeps (absent from an older server). */
  own_chars?: number;
  kept_chars?: number;
  /** The size a client shows `chars` against: the limit itself since 2026-12-11. */
  soft_limit: number;
  /** A write past it is refused. */
  limit: number;
  /** Where Walnut asks the agent to tighten it (absent from an older server). */
  tighten_at?: number;
}

/** Read only: the agent writes its own MEMORY.md (PUT is its session's, or a person's). */
export async function fetchAgentMemory(taskId: string): Promise<AgentMemory> {
  return apiGet<AgentMemory>(`/api/v1/tasks/${encodeURIComponent(taskId)}/agent-memory`);
}
