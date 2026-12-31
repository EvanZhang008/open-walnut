/**
 * How a task pod gets a big file of a Walnut update: from its cluster's bucket (shared-build.ts,
 * shared-file.ts), so a release does not cross this machine's uplink once per pod. Any other host: null.
 */
import type { RemoteDaemonUpdateIo } from '../../providers/daemon-service-update.js'

export function podDelivery(host: string): RemoteDaemonUpdateIo['cloud'] {
  if (!/^pod-/.test(host)) return undefined
  return {
    build: async (to, sha256) => (await import('./shared-build.js')).takeSharedBuild(host, to, sha256),
    bytes: async (to, sha256, bytes) => (await import('./shared-file.js'))
      .sendShared(host, to, { size: bytes.size, sha256, held: true, read: async (at, n) => bytes.read().subarray(at, at + n) }),
  }
}
