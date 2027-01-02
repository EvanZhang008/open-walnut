/**
 * Which CI runs are runs of main: since 2026-11-26 ci-start.yml starts them (workflow_dispatch on
 * main), before that a push did. A pull request's run is never one, even on a main commit's sha
 * or from a branch named main. Read by scripts/ci-gate.mjs and scripts/ci-start.mjs.
 */
export const MAIN_RUN_EVENTS = ['workflow_dispatch', 'push']

export const isMainRun = (r, branch = 'main') =>
  !!r && MAIN_RUN_EVENTS.includes(r.event) && (r.head_branch ?? branch) === branch

/** A release's own branch, `release/<x.y.z>` (scripts/lib/release-branch.mjs). */
export const RELEASE_BRANCH = /^release\/(\d+\.\d+\.\d+)$/
