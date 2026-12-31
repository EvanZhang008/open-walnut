/** A test pod's name (protocol.ts), and how often one is updated. */
export { isTestPod, TEST_POD_PREFIX } from '../../pods/protocol.js'
/**
 * How often one is updated by itself: each update is tens of MB, a release comes several times a day, and
 * an older Walnut server runs tests as well. A capability this server needs and it lacks goes at once.
 */
export const TEST_POD_UPDATE_EVERY_MS = 24 * 3600_000
