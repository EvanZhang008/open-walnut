/**
 * A stored card, message or reply without the Requests every write keeps beside the rest (`reqs`, `in`: src/core/org/request-records.ts), for a
 * test of what a write or a step changes in the rest. What they say is held by tests/core/org/request-records.test.ts.
 */
export const withoutRequests = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x, (k, v) => (k === 'in' || k === 'reqs' ? undefined : v))))
