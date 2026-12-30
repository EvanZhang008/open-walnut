/** A test pod's name: `pod-test-<random>`. No task's id begins so (a task's id is a UUID or a time and four letters). */
export const TEST_POD_PREFIX = 'pod-test-'
export function isTestPod(name: string): boolean { return name.startsWith(TEST_POD_PREFIX) }
