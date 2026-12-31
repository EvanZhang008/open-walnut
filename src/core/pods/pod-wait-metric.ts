/**
 * How long a message waited for its task's pod to be ready, observed when it is delivered
 * (providers/claude-code-session.ts logDeliveryLatency, from delivery-latency.ts podWaitMs).
 *
 * Kept apart from the resume path's own time, and never dropped: whoever wrote the message waited
 * for it. The health alarm pods.slow_wake reads it.
 */
export const POD_WAIT_METRIC = 'send.delivery.pod'

/**
 * Tag of a task whose pod is broken on purpose (a trial that deletes a disk, cuts a restore): its messages wait
 * because of the trial, so that wait is in the log line and never in the metric. Whoever opens the trial puts it on.
 */
export const POD_TRIAL_TAG = 'trial:pods'
export const isPodTrial = (task: { tags?: string[] | undefined } | null | undefined): boolean => !!task?.tags?.includes(POD_TRIAL_TAG)
