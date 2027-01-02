/**
 * What a backend implements, and nothing else: the controller (controller.ts) holds the caps, the
 * month's estimate, the token and the HTTP, the same for every backend.
 */
import type { OpenRequest, PodCapability, PodState } from './protocol.js'

export interface DriverPod {
  name: string
  taskId: string
  state: PodState
  since?: string
  createdAt?: string
  message?: string
  machine?: 'silent' | 'lost'
  lost?: boolean
  savedAt?: string
  unusable?: true
  unsaved?: { since: string; tries: number; error: string }
  keptGb?: number
  /** On the machines for tests: counted at their price. */
  machines?: 'tests'
}

export interface PodDriver {
  /** 'agent-sandbox', 'substrate', ... */
  readonly backend: string
  readonly capabilities: PodCapability[]
  /** Every pod of this backend, whatever its state. The cluster is the record: the controller keeps none. */
  list(): Promise<DriverPod[]>
  /** Make it. Called only for a name that list() does not have, after the caps were checked. */
  open(name: string, req: OpenRequest): Promise<void>
  /** Keep what it has and give its machine back. Its programs get their time to stop (or are kept running in a snapshot). */
  sleep(name: string): Promise<void>
  wake(name: string): Promise<void>
  /** Back to the last state kept, awake. Only with the 'recover' capability. */
  recover?(name: string): Promise<void>
  /**
   * How long each of these awake pods has had nothing to do, in ms, asked now (quiet.ts). One at work, one
   * that cannot say and one that did not answer are left out: none of them may be put to sleep unasked.
   */
  quietFor?(names: string[]): Promise<Map<string, number>>
  /** Begin to delete it, keeping the snapshot it would go back to for a week. Only with the 'set-aside' capability. */
  setAside?(name: string): Promise<void>
  /** Delete it and everything it kept, for good. */
  close(name: string): Promise<void>
  /** A small text kept in the cluster across the controller's restarts (the month's estimate). */
  loadNote(): Promise<string | null>
  saveNote(text: string): Promise<void>
}
