/**
 * The experiment flags of a Walnut in daily use with Threads on: every experiment, the whole Threads
 * set, and the few rows chosen by hand. `threads_requests` is on through `every_experiment` alone, for
 * it is in no set (src/core/experimental.ts). A test of what the user sees runs these, so it never
 * holds for a mix of switches nobody has.
 *
 * `threads` is on there with no row of its own (any of these rows turns it on). A test run marks a
 * config with no such row as its own choice, and then leaves the set off (THREADS_BY_RUN), so it is
 * named here.
 */
export const LIVE_THREADS_FLAGS = {
  threads: true,
  every_experiment: true,
  task_threads: true,
  threads_request_response: true,
  threads_reply_said: true,
  threads_auto_merge: false,
  threads_request_view: false,
} as const
