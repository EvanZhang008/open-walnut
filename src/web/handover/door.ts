/**
 * The old server's side of a handover (protocol.ts): its door, open while it serves through its
 * port front. A hello with the token gets "ok"; "go" hands the stop to `onGo` (commands/web.ts:
 * the planned stop, then `released`, then the exit). A server that drains first (a host's one Walnut
 * service) does so between the two, asked by the new one's "prepare", and opens its port only once
 * drained. Whatever ends before "go" (the new server dies, says nothing, is refused) is taken back.
 */
import fsp from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import type { PreparedSwap } from '../../providers/daemon-runtime-types.js'
import { encode, GO_WAIT_MS, handoverDir, handoverSocketPath, handoverTokenFile, lineReader, PREPARE_MAX_MS, sameToken, type HandoverMessage } from './protocol.js'

export interface HandoverRequest {
  /** The new server's pid (its hello). */
  peerPid: number
  /** The new server already holds the port beside this one (else it binds once this one let go). */
  bound: boolean
  /** Tell the new server everything is let go (bounded; never throws). */
  released(): Promise<void>
  /** End the connection with no `released`: the new server then waits for this process to exit. */
  abandon(): void
}

export interface HandoverDoor {
  readonly socketPath: string
  close(): Promise<void>
}

export interface HandoverDoorOptions {
  home: string
  /** The stop starts: false when this server cannot hand over now (stopping already). */
  onGo(req: HandoverRequest): boolean
  /**
   * Before the port is opened and "go" is said: what this server does while it still can refuse (a host's one
   * Walnut service drains its commands, providers/in-process-daemon.ts prepareServiceSwap). `wanted` turns
   * false once the new server went away. Absent: nothing to prepare.
   */
  prepare?(wanted: () => boolean): Promise<PreparedSwap>
  /** Whether a hello may be answered "ok" now. */
  accepting(): boolean
  /** Before "ok": open the port so the new server can bind beside this one (front.ts share); false when it could not. */
  share?(): Promise<boolean>
  /** Every new server that heard "ok" went without "go": close the port again (front.ts unshare). */
  unshare?(): Promise<unknown>
  log(level: 'info' | 'warn', msg: string, data?: Record<string, unknown>): void
}

/** Open the door; null when its folder is not this account's own. */
export async function openHandoverDoor(o: HandoverDoorOptions): Promise<HandoverDoor | null> {
  const sock = handoverSocketPath(o.home)
  const dirs = [...new Set([handoverDir(o.home), path.dirname(sock)])]
  for (const dir of dirs) {
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 })
    // The folder must be this account's own, a real folder (on a shared /tmp another user could have made it).
    const st = await fsp.lstat(dir)
    if (!st.isDirectory() || (typeof process.getuid === 'function' && st.uid !== process.getuid())) {
      o.log('warn', 'handover: the door folder is not this account\'s own; no door', { dir })
      return null
    }
    await fsp.chmod(dir, 0o700)
  }
  // Only the one server of this home (it holds the instance lock) opens the door: a file left is stale.
  await fsp.rm(sock, { force: true })
  const token = crypto.randomBytes(24).toString('hex')
  let committed = false
  // The connection this server prepares (or is prepared) for: one at a time.
  let preparingFor: net.Socket | null = null
  // Connections the port was opened for and that are still open: it stays shared while one is.
  let okOpen = 0

  const server = net.createServer((socket) => {
    let said = false
    let goTimer: ReturnType<typeof setTimeout> | null = null
    let peerPid = 0
    socket.setNoDelay?.(true)
    socket.on('error', () => {})
    const send = (m: HandoverMessage) => { try { socket.write(encode(m)) } catch { /* gone */ } }
    const refuse = (why: string) => { send({ t: 'refused', why }); socket.end() }
    let opened = false
    let swap: Extract<PreparedSwap, { undo(): void }> | null = null
    /** Open the port to the new server; false when it could not (or that one is gone): this end then says no. */
    const openPort = async (): Promise<boolean> => {
      opened = true
      okOpen++
      const ok = await (o.share?.() ?? Promise.resolve(true)).catch(() => false)
      if (socket.destroyed) return false
      // Not opened (the front could not swap): closing this connection takes the front back to exclusive.
      if (!ok) { o.log('warn', 'handover: the port could not be opened to the new server; refused', { peerPid }); refuse('this server could not open its port') }
      return ok
    }
    const awaitNext = (what: string) => {
      if (goTimer) clearTimeout(goTimer)
      goTimer = setTimeout(() => { o.log('warn', `handover: the new server never said ${what}; this one keeps serving`, { peerPid }); socket.destroy() }, GO_WAIT_MS)
      goTimer.unref?.()
    }
    /** What was prepared is taken back: this server serves on. */
    const takeBack = () => {
      const s = swap
      swap = null
      if (preparingFor === socket) preparingFor = null
      try { s?.undo() } catch (err) { o.log('warn', 'handover: taking the preparation back failed', { peerPid, error: String(err) }) }
    }
    const prepare = async (run: NonNullable<HandoverDoorOptions['prepare']>): Promise<void> => {
      if (goTimer) clearTimeout(goTimer)
      preparingFor = socket
      send({ t: 'preparing', ms: PREPARE_MAX_MS })
      const got = await run(() => !socket.destroyed && o.accepting()).catch((err: unknown) => ({ refused: err instanceof Error ? err.message : String(err) }))
      if (!('refused' in got)) swap = got
      const no = 'refused' in got ? got.refused : socket.destroyed ? 'the new server went away' : !o.accepting() ? 'this server is stopping' : null
      if (no !== null) {
        takeBack()
        o.log('info', 'handover: not now; this server keeps serving', { peerPid, why: no })
        if (!socket.destroyed) refuse(no)
        return
      }
      // Only now: until here this server alone answers its port, so no connection waits at the new one's gate for the drain.
      if (!(await openPort())) { takeBack(); return }
      send({ t: 'prepared' })
      awaitNext('go')
    }
    // A peer that says nothing useful soon is dropped.
    const idle = setTimeout(() => { if (!said) socket.destroy() }, GO_WAIT_MS)
    idle.unref?.()
    socket.on('data', lineReader((m) => {
      if (m.t === 'hello' && !said) {
        said = true
        clearTimeout(idle)
        if (!sameToken(String(m.token ?? ''), token)) { o.log('warn', 'handover: a hello with a wrong token was refused', { pid: m.pid }); refuse('token'); return }
        if (committed || !o.accepting()) { refuse('this server is stopping'); return }
        if (preparingFor) { refuse('this server hands over to another new version'); return }
        peerPid = Number(m.pid) || 0
        o.log('info', 'handover: hello from the new server', { peerPid, build: m.build })
        // It prepares first: the port is opened after that (prepare).
        if (o.prepare) { send({ t: 'ok', pid: process.pid, prepares: true }); awaitNext('prepare'); return }
        // The port opens to a second socket now, not before: until here no one else may bind it.
        void openPort().then((ok) => {
          if (!ok) return
          send({ t: 'ok', pid: process.pid })
          awaitNext('go')
        })
        return
      }
      if (m.t === 'prepare' && said && peerPid && !committed && !preparingFor && o.prepare) { void prepare(o.prepare); return }
      if (m.t === 'go' && said && peerPid && !committed) {
        if (goTimer) clearTimeout(goTimer)
        // Its preparation is what lets a command go nowhere twice: a new version that does not know it is refused.
        if (!o.accepting() || (o.prepare && !swap)) { const why = o.accepting() ? 'this server drains before it hands over, and was not asked to' : 'this server is stopping'; takeBack(); refuse(why); return }
        committed = true
        const req: HandoverRequest = {
          peerPid,
          bound: m.bound === true,
          released: () => new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1_000)
            t.unref?.()
            try {
              socket.write(encode({ t: 'released', pid: process.pid }), () => { clearTimeout(t); socket.end(); resolve() })
            } catch { clearTimeout(t); resolve() }
          }),
          abandon: () => { socket.destroy() },
        }
        // No await from the look at this connection (it still says go) to the stop and its leaving mark: a new server
        // that dies before this leaves the old one serving, one that dies after it has the launcher put one back.
        let going = false
        try { going = o.onGo(req) } catch (err) { o.log('warn', 'handover: the stop could not be started', { peerPid, error: String(err) }) }
        if (!going) {
          committed = false
          takeBack()
          refuse('this server cannot hand over now')
          return
        }
        const s = swap
        swap = null
        try { s?.commit() } catch (err) { o.log('warn', 'handover: the last word of the preparation failed; the stop goes on', { peerPid, error: String(err) }) }
      }
    }))
    socket.on('close', () => {
      clearTimeout(idle)
      if (goTimer) clearTimeout(goTimer)
      if (committed) return
      // A new server that went without "go" (it died, gave up): commands are taken again, and no other socket may bind the port.
      // While it still prepares, prepare() takes it back when it ends.
      if (swap) { takeBack(); o.log('info', 'handover: the new server went after this one was prepared; it takes commands again', { peerPid }) }
      if (opened && --okOpen === 0) {
        void (o.unshare?.() ?? Promise.resolve()).catch(() => {})
        o.log('info', 'handover: the new server went without go; the port is this server\'s alone again', { peerPid })
      }
    })
  })
  server.on('error', (err) => o.log('warn', 'handover: door error', { error: err instanceof Error ? err.message : String(err) }))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(sock, () => { server.off('error', reject); resolve() })
  })
  await fsp.chmod(sock, 0o600)
  const ownIno = (await fsp.stat(sock)).ino
  const tokenFile = handoverTokenFile(o.home)
  const tmp = `${tokenFile}.${process.pid}.tmp`
  await fsp.writeFile(tmp, token, { mode: 0o600 })
  await fsp.rename(tmp, tokenFile)
  o.log('info', 'handover: door open', { socket: sock })

  let closing: Promise<void> | null = null
  return {
    socketPath: sock,
    close() {
      closing ??= (async () => {
        // Stops accepting at once. Its callback waits for every connection to end, and a handover's
        // connection stays open for its `released`, sent after the stop: never awaited.
        server.close()
        // Only this server's own files: a later server's door is never removed.
        try { if ((await fsp.stat(sock)).ino === ownIno) await fsp.rm(sock, { force: true }) } catch { /* gone */ }
        try { if ((await fsp.readFile(tokenFile, 'utf8')) === token) await fsp.rm(tokenFile, { force: true }) } catch { /* gone */ }
      })()
      return closing
    },
  }
}
