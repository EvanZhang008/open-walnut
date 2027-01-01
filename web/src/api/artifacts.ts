/** What a thread or a task holds and who made each (src/web/routes/artifacts-v1.ts). */
import type { ArtifactRow } from '../../../src/core/artifact-rows';
import { apiGet, apiPost } from './client';

export type { ArtifactRow } from '../../../src/core/artifact-rows';

/** Where a list lives: a thread on the task that keeps it, or a task. */
export type ArtifactPlace = { node: string; thread: string } | { task: string };

/** A thread the task's work belongs to. */
export interface ArtifactThread { id: string; title: string; node: string }
export interface ArtifactsAnswer { artifacts: ArtifactRow[]; threads?: ArtifactThread[]; changed?: boolean }

const TIMEOUT_MS = 10_000;

export const fetchNodeArtifacts = (node: string) => apiGet<{ threads: Record<string, ArtifactRow[]> }>('/api/v1/artifacts', { node }, { timeoutMs: TIMEOUT_MS });
export const fetchArtifacts = (place: ArtifactPlace) => apiGet<ArtifactsAnswer>('/api/v1/artifacts', { ...place }, { timeoutMs: TIMEOUT_MS });
export const changeArtifacts = (place: ArtifactPlace, change: { add: string } | { remove: string }) => apiPost<ArtifactsAnswer>('/api/v1/artifacts', { ...place, ...change }, { timeoutMs: TIMEOUT_MS });
