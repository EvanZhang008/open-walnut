/**
 * A Walnut server for a pod, taken in the cloud instead of over this machine's uplink
 * (docs/reference/kubernetes-pods.md, "Files many pods need"): each release is about 90 MB packed, for
 * every pod. A machine of the cloud that runs that build already, another pod first, packs its own copy
 * into the pod's cluster's bucket, once per build; each pod fetches it from there, and takes it only
 * when the unpacked file has the SHA-256 this server's own copy has. So what another machine put there
 * is never trusted, only compared.
 *
 * False is no failure: no bucket, or no machine runs the build yet, and the caller sends its own bytes.
 */
import crypto from 'node:crypto'
import { log } from '../../logging/index.js'
import type { PodBackendConfig } from './types.js'
import { podsClient } from './client.js'
import { filesBackendOf, forgetUpload, inBucket, onceUploaded, runShared } from './shared-file.js'

const UPLOAD_MS = 5 * 60_000
/** Machines asked in turn for one build: one that is away or changed meanwhile must not end the search. */
const GIVERS_TRIED = 3

/** The packed file's name in the bucket, from the unpacked one's SHA-256: known before anyone packed it. */
export const packedName = (sha256: string): string => crypto.createHash('sha256').update(`walnut-build-gz:${sha256}`).digest('hex')

/** A machine that runs the build, and the file it runs. */
export interface BuildGiver { host: string; path: string }

/** Connected machines of the cloud whose service runs the file of this SHA-256 (it lies in a folder of that name): pods first. */
type FindGivers = (sha256: string, not: string) => Promise<BuildGiver[]>
const connectedGivers: FindGivers = async (sha256, not) => {
  const [{ getDaemonPoolStatus, peekDaemonConnection }, { readHostCapabilities }] = await Promise.all([
    import('../../providers/daemon-connection.js'), import('../hosts/capability-reader.js'),
  ])
  const pods: BuildGiver[] = [], others: BuildGiver[] = []
  for (const host of new Set(getDaemonPoolStatus().map((s) => s.host))) {
    const c = host === not || host === '__local__' ? null : peekDaemonConnection(host)
    const path = c?.connected ? c.serviceExecutable : null
    if (!path?.includes(`/versions/${sha256}/`)) continue
    // A machine at home has the same slow way up as this one.
    if (/^pod-/.test(host)) pods.push({ host, path })
    else if ((await readHostCapabilities(host).catch(() => null))?.tags.includes('cloud')) others.push({ host, path })
  }
  return [...pods, ...others]
}
let findGivers = connectedGivers
export function setBuildGiversForTest(find: FindGivers | null): void { findGivers = find ?? connectedGivers; damaged.clear() }

/** Copies in a bucket that did not unpack to the build: the next upload goes over them, whatever the bucket says it has. */
const damaged = new Set<string>()

/** $1 the build's file, $2 its SHA-256, $3 where it goes up. */
const GIVE_SCRIPT = `set -u
[ "$(sha256sum "$1" | cut -c1-64)" = "$2" ] || { echo "it runs another file" >&2; exit 5; }
t="$(mktemp)" || exit 3
trap 'rm -f "$t"' EXIT
trap 'exit 6' TERM INT HUP
gzip -1 -c "$1" > "$t" || exit 3
curl -fsS --retry 2 --connect-timeout 20 --max-time 240 -o /dev/null -T "$t" "$3"
`
/** $1 where it goes, $2 its address, $3 the SHA-256 of the unpacked file. It appears whole and checked, or not at all. */
const TAKE_SCRIPT = `set -u
mkdir -p "$(dirname "$1")" || exit 3
umask 077
t="$1.walnut-part"
trap 'rm -f "$t" "$t.gz"' EXIT
trap 'exit 6' TERM INT HUP
curl -fsS --retry 3 --connect-timeout 20 --max-time 240 -o "$t.gz" "$2" || exit 4
gzip -dc "$t.gz" > "$t" && [ "$(sha256sum "$t" | cut -c1-64)" = "$3" ] || { echo "not the build asked for" >&2; exit 5; }
mv -f "$t" "$1"
`

/** The build of this SHA-256, unpacked, onto pod `host` at `to`. False: it did not come this way. */
export async function takeSharedBuild(host: string, to: string, sha256: string): Promise<boolean> {
  const b = await filesBackendOf(host)
  if (!b) return false
  const name = packedName(sha256), key = `${b.id} ${name}`
  const t0 = Date.now()
  let giver: string | null = null
  try {
    const there = await onceUploaded(b, name, async () => {
      if (!damaged.has(key) && await inBucket(b, name)) return
      const givers = (await findGivers(sha256, host)).slice(0, GIVERS_TRIED)
      if (!givers.length) throw new NoGiver('no machine of the cloud runs this build yet')
      const failed: string[] = []
      for (const g of givers) {
        const { url } = await podsClient(b).fileUrl(name, { op: 'put' })
        const r = await runShared(g.host, GIVE_SCRIPT, [g.path, sha256, url], UPLOAD_MS).catch((err: unknown) => ({ code: null, stdout: '', stderr: String(err) }))
        if (r.code === 0) { giver = g.host; damaged.delete(key); return }
        failed.push(`${g.host}: ${r.stderr.trim().slice(-120) || `exit ${r.code}`}`)
      }
      throw new Error(`no machine could give it (${failed.join('; ')})`)
    }).then(() => true, (err: unknown) => { if (err instanceof NoGiver) return false; throw err })
    if (!there) return false
    const { url } = await podsClient(b).fileUrl(name, { op: 'get' })
    const r = await runShared(host, TAKE_SCRIPT, [to, url, sha256], UPLOAD_MS)
    if (r.code !== 0) {
      if (r.code === 4 || r.code === 5) forgetUpload(b, name)
      if (r.code === 5) damaged.add(key)
      throw new Error(`the pod could not take it: ${r.stderr.trim().slice(-200) || `exit ${r.code}`}`)
    }
    log.session.info('pods: a pod took its Walnut server from the bucket', { pod: host, backend: b.id, sha256, ms: Date.now() - t0, ...(giver ? { givenBy: giver } : {}) })
    return true
  } catch (err) {
    log.session.warn('pods: a pod does not take its Walnut server from the bucket', { pod: host, sha256, error: (err as Error).message.slice(0, 300) })
    return false
  }
}
class NoGiver extends Error {}
