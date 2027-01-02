/**
 * A task's own pod in a Kubernetes cluster (docs/reference/kubernetes-pods.md): what a task keeps
 * of it, and the settings. The words between the leader and the cluster are src/pods/protocol.ts.
 */
import type { PodState, PodsStatus } from '../../pods/protocol.js'

/** Where the start or the wake of a task's pod stands, as its task keeps it. */
export interface TaskPod {
  /** config.pods.backends[].id. */
  backend: string
  /** The pod's name: also its host alias. */
  name: string
  /**
   * The cluster's word (PodState), or the leader's own:
   * 'wanted' (its open or its wake waits, `message` says for what) and 'closed' (gone with all it kept).
   */
  state: PodState | 'wanted' | 'closed'
  /** When `state` last changed (ISO). */
  at: string
  /** One plain sentence: what it waits for, or what failed. */
  message?: string
  opened_at?: string
  /** Its repository and tools are set up: a session can start in `cwd`. */
  ready_at?: string
  cwd?: string
  /** Said once in the start's first message: what about the copy is not as asked. */
  note?: string
  /** Files the task names that were copied in from another machine. */
  brought?: Array<{ from: string; to: string }>
  /**
   * It went down by itself and is not at work again yet: its machine does not answer (`silent`), is given up
   * (`lost`), or only the pod is not up (`other`). `message` begins with that, whatever step it is at: the
   * task's chat and its status show it until the pod is up. Set by manager.ts `step`, taken off by `editTaskPod`.
   */
  down?: 'silent' | 'lost' | 'other'
  /** What is on its way: a first open, or a wake asked by a message or a person. Absent: nothing. */
  wants?: 'open' | 'wake'
  /** The month's estimate for it, US dollars, as last read. */
  month_usd?: number
  /** Its task is done: when the pod and its disk may go (ISO). A reopen clears it. */
  delete_at?: string
  /** Why it was not deleted when its time came; asked again at `next_check`. */
  kept_reason?: string
  next_check?: string
  /** Its cluster could not be reached since then, when its time to go had come. */
  away_since?: string
  /**
   * Clusters this open failed in before the one in `backend`, and why. `left`: its pod there may still exist;
   * the minute's pass deletes it (with no `why`: left by an earlier start).
   */
  tried?: Array<{ backend: string; why: string; left?: true }>
  /** The invites its open may have handed out (ids, no secret): called back before another cluster gets the same name. */
  invites?: Array<{ id: string; until: number }>
  /** Opened again for a session whose pod was deleted: what was kept of it is put back first. */
  again?: true
  /** The copy outside the cluster (bucket.ts): when it was last made, and what each part's file was then. */
  bucket?: { at: string; talk?: string; work?: string; failed?: string
    /** When the save that last packed each part whole began, by this machine's clock: what was written before is in it. */
    whole_at?: { talk?: string; work?: string }
    /** It was up with no link since: what it did then is known to nobody here, so this copy is not taken for all of it until the next. */
    behind?: true
    /** When the save that last changed it began and when it was packed, by the controller's clock: what a snapshot's time is compared with. */
    changed_at?: string; packed_at?: string }
  /**
   * It rests, and the copy outside the cluster holds all it held then: each part's file, by its SHA-256. While it
   * is down its conversations and files are read from that copy (asleep-copy.ts), so no reader waits for it or wakes
   * it. Absent: the newest of it may be on the pod alone. `editTaskPod` takes it off once the pod is up.
   */
  rest?: { talk: string; work?: string }
  /**
   * Its machine was lost: what it goes back to. Written before anything is done, so every try after a restart
   * does the same, and gone once its sessions were told. `snapshot`: when that was begun. `beside`: the copy may
   * be newer, or could not be used, so it is unpacked beside the work, and no new copy is made until it is.
   */
  back?: { at: string; to: 'copy' | 'snapshot'; snapshot?: string; beside?: true;
    /** What its cluster said of it as it went down; absent when its machine is known to be gone or nothing was said. */
    said?: string
    /** When it first could not be put there. */
    since?: string;
    /** The sessions at work as it was lost: they carry on (sessions-back.ts). */
    working?: string[];
    /** The pod is up, and this is what its sessions are to be told; still here: one of them was not. */
    ready?: { text: string; since?: string };
    /** When one of them could first not be brought back. */
    failing?: string }
  /** What was copied to this machine before it went. */
  saved?: { at: string; sessions: number; files: number; bytes: number }
}

export interface PodBackendConfig {
  id: string
  /** How the picker and Settings name it ("k8s cluster"). */
  label?: string
  /** The host alias of the backend's controller, and its port there. */
  host: string
  port?: number
  /** Minutes with nothing running before a pod sleeps (default 30). */
  idle_sleep_minutes?: number
  /** false: no new pod opens here (the pods it has go on). */
  open?: boolean
  /** Never in config: taken out of it, and still looked after (kept-backends.ts). */
  removed?: true
}

/** A repository whose new coding tasks get a pod. */
export interface PodRepoConfig {
  /** Its folder name in a pod: ~/repos/<name> in the image, <task folder>/<name> for the task. */
  name: string
  /** Its remote URL: a task whose folder is a checkout of it is one of its coding tasks. */
  url: string
  /** Where the newest commits come from when the remote does not have them: a checkout on another host and a ref there. */
  source?: { host: string; path: string; ref: string }
  /** Run in the task's new copy while its session starts, such as an install; the session is told how to wait for its end. */
  setup?: string
  /** Lines every session in such a pod is told: how to hand its commits back, what is not there. */
  instructions?: string
}

export interface PodsConfig {
  backends?: PodBackendConfig[]
  repos?: PodRepoConfig[]
  /** The backend new tasks use; default: the first with room. */
  prefer?: string
  /** Days after its task is done that a pod and its disk go (default 2). */
  delete_after_days?: number
  /** The host alias of the machine the trigger checks of task pods run on, so they go on while a pod sleeps (checks.ts). */
  checks_host?: string
  /** How many test pods to keep by fixed names, pod-test-1 on (test-pods.ts). */
  test_pods?: number
  /** No new pod opens in any cluster once this month's estimates together reach it, US dollars (default 5000). */
  month_stop_usd?: number
  /** The part of it coding tasks may use: none of theirs opens past that (default: two fifths of it, 2000 of 5000; all of it where no pods run tests). */
  tasks_month_stop_usd?: number
  /** The part pods that run tests may use: none opens or wakes past that (default: three fifths of it, 3000 of 5000). */
  tests_month_stop_usd?: number
  /** The user is told once when both together pass this (default 1500; 0: never). */
  month_tell_usd?: number
}

/** The month over every cluster, and this Walnut's own lines for it (core/pods/spend.ts). `usd` is all of it, `tests_usd` the part for tests; each part has its own stop. */
export interface PodsMonth { month: string; usd: number; tests_usd: number; stop_usd: number; tasks_stop_usd: number; tests_stop_usd: number; tell_usd: number }

/** Every backend and pod as Settings and the pods_list op show them (core/pods/manager.ts podsOverview). */
export interface PodsOverview {
  /** The experiment is on and a backend is set up. */
  on: boolean
  backends: Array<{ id: string; label: string; opens: boolean; removed?: true; error?: string; status?: PodsStatus }>
  pods: PodOverviewRow[]
  /** Every cluster together. */
  month?: PodsMonth
  /** The machine their trigger checks run on (checks.ts); absent: none is set up, and a check stops while its pod sleeps. */
  checks?: { host: string; connected: boolean }
  /** The pods that run tests (core/pods/test-pods.ts), counted in `month` too. */
  tests?: { pods: number; in_use: number; month_usd: number }
}
export interface PodOverviewRow {
  name: string
  backend: string
  state: TaskPod['state']
  at?: string
  message?: string
  kept_gb?: number
  month_usd?: number
  task?: { id: string; title: string; phase: string; project?: string }
  /** It runs tests, no task: `to` is who has it now. */
  test?: { to?: string }
  delete_at?: string
  kept_reason?: string
}
/** Can a new task with this project and folder run in a pod (GET /api/v1/pods/choice). */
export interface PodChoice {
  backend: string
  label: string
  /** A start that names no host goes there. */
  byDefault: boolean
  /** Why none opens right now ("10 of 10 pods are awake"): such a start runs on its usual machine. */
  full?: string
}
