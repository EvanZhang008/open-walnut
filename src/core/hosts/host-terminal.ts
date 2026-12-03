/**
 * A terminal stream on another host Walnut knows, through its daemon link ('pty-stream-v1',
 * providers/pty-stream-core.ts): the remote side of the in-app terminal on a host with no SSH
 * route (src/web/terminal/link-pty.ts).
 *
 * Dialled as host_exec dials (its capability check, and a quiet link asked first), so a terminal
 * never opens on a link that died out of sight. It is a person's terminal socket, never a task's
 * op: no caller, no grant, so nothing here reads callerOf (core/hosts/trigger-caller.ts).
 */
import { StreamOpenTimeoutError, type PtyOpenOptions, type PtyStream } from '../../lib/link-stream.js'
import { PTY_STREAM_CAPABILITY, ptyStreamMissingSentence } from './terminal-link.js'

/** Seam for the tests: the one link probe. */
export interface TerminalStreamDeps {
  linkAnswers?: (host: string) => Promise<boolean>
}

/**
 * The link to `host`, as host_exec dials it, then a terminal running `command` there. A daemon
 * without terminal streams is refused in the words every surface says (ptyStreamMissingSentence).
 */
export async function openTerminalStream(host: string, command: string, opts: PtyOpenOptions): Promise<PtyStream> {
  const { dialDaemon, hostName, HostExecError } = await import('./host-exec.js')
  let conn: Awaited<ReturnType<typeof dialDaemon>>
  try {
    conn = await dialDaemon(host, undefined, PTY_STREAM_CAPABILITY, 'open a terminal')
  } catch (err) {
    if (err instanceof HostExecError && err.code === 'daemon_upgrade') throw new HostExecError(`${ptyStreamMissingSentence(await hostName(host))}.`, err.status, err.code)
    throw err
  }
  try {
    return await conn.openPtyStream(command, opts)
  } catch (err) {
    throw await terminalOpenFailure(host, err)
  }
}

/**
 * What a terminal open that failed says. An open the daemon never answered is asked about once:
 * when the link is silent too, the host went away under the open, and the answer is the host-away
 * one (503 host_offline) every host call gives, so it is not logged as Walnut's own error. On
 * 2026-12-03 clouddev's link went quiet for about 30 s; a terminal opened then timed out and its
 * plain Error rang the Background errors alarm, while the same terminal opened in 0.25 s later.
 * A link that answers keeps the open's own error: the daemon then failed the stream itself.
 */
export async function terminalOpenFailure(host: string, err: unknown, deps: TerminalStreamDeps = {}): Promise<unknown> {
  if (!(err instanceof StreamOpenTimeoutError)) return err
  const linkAnswers = deps.linkAnswers ?? (async (h: string) => (await import('./remote-read-bound.js')).hostLinkAnswers(h))
  if (await linkAnswers(host).catch(() => true)) return err
  const { hostAwayError, hostName } = await import('./host-exec.js')
  return hostAwayError(`${await hostName(host)} stopped answering, so the terminal did not open (${err.message}). It opens once the host answers again.`, { host })
}
