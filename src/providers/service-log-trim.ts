/**
 * The session daemon's service logs (daemon-service.out.log, daemon-service.err.log in the state
 * dir) stay bounded. The service's launcher (service-launcher-script.ts), the older boot script
 * (daemon-service-boot-script.ts) and launchd (daemon-service-config.ts) append the daemon's own
 * output there, and nothing ever shortened them: on 2026-12-02 clouddev's err log was 365 MB, about
 * 180 MB a day of the host's own Walnut server's lines.
 *
 * The daemon itself bounds them when it runs as a service, at its start and every hour
 * (trimServiceLogs): whoever appends to them, the launcher, the boot script or launchd. A log past
 * SERVICE_LOG_MAX_BYTES keeps its last SERVICE_LOG_KEEP_BYTES as `<log>.1` and is emptied in place:
 * every writer opened it to append (`>>`, launchd's StandardErrorPath), so its next line lands at the
 * new end, with no restart and no hole. A line written between the copy and the emptying is lost;
 * nothing reads these logs but a person looking into a failure. The installed scripts stay byte for
 * byte as they were (tests/providers/service-set.test.ts).
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
export const SERVICE_LOG_MAX_BYTES = 32 * 1024 * 1024
export const SERVICE_LOG_KEEP_BYTES = 8 * 1024 * 1024

/** The logs each writer appends to, in the state dir (daemon-service-config.ts names them for launchd). */
export const SERVICE_STDOUT_LOG_NAME = 'daemon-service.out.log'
export const SERVICE_STDERR_LOG_NAME = 'daemon-service.err.log'

/** One log: past `max`, its last `keep` bytes go to `<file>.1` and it is emptied in place. */
export async function trimServiceLog(file: string, max = SERVICE_LOG_MAX_BYTES, keep = SERVICE_LOG_KEEP_BYTES): Promise<boolean> {
  let size: number
  try { size = (await fsp.stat(file)).size } catch { return false }
  if (size <= max) return false
  const fh = await fsp.open(file, 'r')
  try {
    const n = Math.min(keep, size)
    const buf = Buffer.alloc(n)
    await fh.read(buf, 0, n, size - n)
    await fsp.writeFile(`${file}.1`, buf, { mode: 0o600 })
  } finally { await fh.close() }
  await fsp.truncate(file, 0)
  return true
}

/** Both logs of a service's state dir; a failure trims nothing and is the caller's to log. */
export async function trimServiceLogs(stateDir: string): Promise<string[]> {
  const trimmed: string[] = []
  for (const name of [SERVICE_STDOUT_LOG_NAME, SERVICE_STDERR_LOG_NAME]) {
    if (await trimServiceLog(path.join(stateDir, name))) trimmed.push(name)
  }
  return trimmed
}
