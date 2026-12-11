/**
 * The names the `delivery.stuck` alarm (health-monitor/alarms.ts) and its reporter
 * (sessions/delivery-stuck.ts) share. A leaf with no imports, so the alarm list pulls in no store.
 */

/** The gauge: how many messages are stuck on their way now. */
export const DELIVERY_STUCK_METRIC = 'delivery.stuck';

/** The warn line logged once for each message that becomes stuck (the alarm owns it). */
export const STUCK_LOG_LINE = 'a message is stuck on its way: it waited past the stuck limit';
