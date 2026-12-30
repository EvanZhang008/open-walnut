/**
 * Where a new task draft runs when its repository may run in a Kubernetes pod of its own
 * (docs/reference/kubernetes-pods.md): the clusters the server offers for its folder, and the
 * person's pick, per draft. No pick is the server's default ("byDefault"); a machine picked in
 * the draft wins over it. Kept outside the draft row, like its workspace choice: the row holds the
 * folder and the machine that folder is on, which a pod's copy is made from.
 *
 * Start asks for a pod by `host: 'pod:<cluster>'` with the folder in `cwd` and its machine in
 * `podFrom`; a start that names no pod runs on its machine, as before.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { fetchPodChoice, type PodChoiceAnswer, type PodOption } from '@/api/pods';
import { useExperimental } from '@/hooks/useExperimental';
import { log } from '@/utils/log';

export const POD_HOST_PREFIX = 'pod:';
/** 'auto': the server's default; 'machine': the draft's own machine; else a cluster's id. */
export type PodPick = 'auto' | 'machine' | `pod:${string}`;

/** The folder the pod's copy is made from, and the machine it is on (null: the server's own). */
interface Place { cwd: string; host: string | null }
interface DraftPodState { pick: PodPick; key: string; place?: Place; answer: PodChoiceAnswer | null }
const NONE: DraftPodState = { pick: 'auto', key: '', answer: null };
const states = new Map<string, DraftPodState>();
const listeners = new Set<() => void>();

function set(draftId: string, next: DraftPodState): void {
  states.set(draftId, next);
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

/** The cluster a start of this draft runs in, or null for its machine. Pure. */
export function podOf(s: { pick: PodPick; answer: PodChoiceAnswer | null }): PodOption | null {
  const { choice, options } = s.answer ?? { choice: null, options: [] };
  if (!choice || s.pick === 'machine') return null;
  const id = s.pick === 'auto' ? (choice.byDefault ? choice.backend : null) : s.pick.slice(POD_HOST_PREFIX.length);
  return options.find((o) => o.backend === id) ?? null;
}

export function pickDraftPod(draftId: string, pick: PodPick): void {
  const cur = states.get(draftId) ?? NONE;
  if (cur.pick === pick) return;
  set(draftId, { ...cur, pick });
  log.info('draft', 'pod pick', { draftId, pick });
}

/**
 * Whether what the Where picker saves names a machine, which then wins over a pod: a folder used there, or
 * a machine pressed on its left, whatever is saved with it. Keeping what was there names none. Pure.
 */
export function placeNamesMachine(saved: { kind: 'auto' | 'folder'; verb?: 'use' | 'keep' }, machinePressed: boolean): boolean {
  return machinePressed || (saved.kind === 'folder' && saved.verb === 'use');
}

export function forgetDraftPod(draftId: string): void {
  states.delete(draftId);
}

/** What Start sends for a pod: the folder its copy comes from, whichever way the draft names its code. Null: it starts on its machine, sent as before. */
export function podLaunchOf(draftId: string): { host: string; podFrom: string; cwd: string } | null {
  const s = states.get(draftId);
  const pod = s ? podOf(s) : null;
  return pod && s?.place?.cwd ? { host: `${POD_HOST_PREFIX}${pod.backend}`, podFrom: s.place.host ?? '__local__', cwd: s.place.cwd } : null;
}

export interface DraftPod { options: PodOption[]; current: PodOption | null; pick: (pick: PodPick) => void }
const NO_OPTIONS: PodOption[] = [];

/** The draft's clusters, asked of the server for its folder while the experiment is on. `idle`: this draft runs in no folder of the person's (a chat, a fork). */
export function useDraftPod(draft: { id: string; cwd: string; host: string | null; project?: string }, idle = false): DraftPod {
  const on = useExperimental('task_pods') && !idle && !!draft.cwd;
  const read = () => states.get(draft.id) ?? NONE;
  const state = useSyncExternalStore(subscribe, read, read);
  const { id, cwd, host, project } = draft;
  const key = on ? JSON.stringify([project ?? '', cwd, host ?? '']) : '';
  useEffect(() => {
    const cur = states.get(id);
    if (!key) {
      if (cur?.answer) set(id, { ...cur, key: '', answer: null });
      return undefined;
    }
    if (cur?.key === key && cur.answer) return undefined;
    let alive = true;
    // A folder still being typed or picked is not asked about at every step.
    const timer = setTimeout(() => {
      fetchPodChoice({ project, cwd, host }).then(
        (answer) => { if (alive) set(id, { ...(states.get(id) ?? NONE), key, place: { cwd, host }, answer }); },
        (err: unknown) => {
          log.warn('draft', 'could not ask whether a pod is possible', { draftId: id, error: String(err) });
          if (alive) set(id, { ...(states.get(id) ?? NONE), key, answer: null });
        },
      );
    }, 200);
    return () => { alive = false; clearTimeout(timer); };
  }, [id, key, cwd, host, project]);
  const live = !!key && !!state.answer?.choice;
  return { options: live ? state.answer!.options : NO_OPTIONS, current: live ? podOf(state) : null, pick: (pick) => pickDraftPod(id, pick) };
}

/** The option's one line: that the task gets a pod of its own, or why it starts on its machine now. */
export function podOptionLine(o: PodOption, machine: string): string {
  const why = o.full?.trim().replace(/[.\s]+$/, '');
  return why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}: it starts on ${machine}` : 'A pod of its own for this task';
}

/** Tests. */
export function resetDraftPodsForTest(): void { states.clear(); }
export function setDraftPodAnswerForTest(draftId: string, answer: PodChoiceAnswer, place: Place): void { set(draftId, { ...(states.get(draftId) ?? NONE), place, answer }); }
