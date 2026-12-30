/** The Kubernetes pods coding tasks run in (server: src/web/routes/pods-v1.ts, docs/reference/kubernetes-pods.md). */
import type { PodChoice, PodOverviewRow, PodsOverview } from '../../../src/core/pods/types';
import { apiGet, apiPost } from './client';

export type { PodChoice, PodOverviewRow, PodsOverview };

/** One cluster a new task of this folder may run in; `full`: why no pod opens there right now. */
export interface PodOption { backend: string; label: string; full?: string }
export interface PodChoiceAnswer { choice: PodChoice | null; options: PodOption[] }

export function fetchPods(): Promise<PodsOverview> {
  return apiGet<PodsOverview>('/api/v1/pods');
}

export function fetchPodChoice(q: { project?: string; cwd?: string; host?: string | null }): Promise<PodChoiceAnswer> {
  const params: Record<string, string> = {};
  if (q.project) params.project = q.project;
  if (q.cwd) params.cwd = q.cwd;
  if (q.host) params.host = q.host;
  return apiGet<PodChoiceAnswer>('/api/v1/pods/choice', params);
}

export function wakePod(name: string): Promise<{ state: string; message?: string }> {
  return apiPost(`/api/v1/pods/${encodeURIComponent(name)}/wake`, {}, { timeoutMs: 40_000 });
}
export function sleepPod(name: string): Promise<{ state: string }> {
  return apiPost(`/api/v1/pods/${encodeURIComponent(name)}/sleep`, {}, { timeoutMs: 60_000 });
}
