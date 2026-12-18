/**
 * Who writes into a plugin's program run in the end-to-end test
 * (tests/e2e/program-run-job-e2e.test.ts): the send source each one's message carries, and whether it
 * makes the run a regular task (phase.ts inputAdoptsPluginRun).
 *
 * The end-to-end tier runs after a land, so what it expects of the rule lives here, where a guard
 * every land runs (tests/core/program-run-adoption-sources.test.ts) checks each writer's side against
 * the rule. A change to who adopts fails there, before main, and the end-to-end test reads the side
 * it expects from this table (it has no side of its own to go stale).
 *
 * 2026-12-18: the rule became "only a person's message" while the end-to-end test still expected an
 * unknown caller, a script and another task's session to adopt. No land ran it, and main's CI went
 * red on it the next day.
 */
export interface RunWriter {
  /** The send source its message carries. */
  source: string
  /** Whether its message makes the run a regular task. Written out here, never read from the code under test. */
  adopts: boolean
}

export const RUN_WRITERS = {
  /** An op call whose caller sid no session has: an outside caller's plain send (session-send-core.ts performSessionSend). */
  unknownSid: { source: 'peer', adopts: false },
  /** A script that names itself, through POST /api/v1/messages: the same plain send, with its label. */
  script: { source: 'peer', adopts: false },
  /** A regular task's session, through the task_send op. */
  regularTask: { source: 'peer', adopts: false },
  /** The person's own request to POST /api/v1/sessions/:id/messages (web/routes/session-send-v1.ts). */
  person: { source: 'mobile', adopts: true },
} as const satisfies Record<string, RunWriter>
