/**
 * How long a message waited for its task's pod to be ready, observed when it is delivered
 * (providers/claude-code-session.ts logDeliveryLatency, from delivery-latency.ts podWaitMs).
 *
 * Kept apart from the resume path's own time, and never dropped: whoever wrote the message waited
 * for it. The health alarm pods.slow_wake reads it.
 */
export const POD_WAIT_METRIC = 'send.delivery.pod'
