/** A test pod's name: `pod-test-<random>`. No task's id begins so (a task's id is a UUID or a time and four letters). */
export const TEST_POD_PREFIX = 'pod-test-'
/**
 * How often one is updated by itself: each update is tens of MB, a release comes several times a day, and
 * an older Walnut server runs tests as well. A capability this server needs and it lacks goes at once.
 */
export const TEST_POD_UPDATE_EVERY_MS = 24 * 3600_000
export function isTestPod(name: string): boolean { return name.startsWith(TEST_POD_PREFIX) }
