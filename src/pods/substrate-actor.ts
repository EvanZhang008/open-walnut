/**
 * A request to an actor's own HTTP port (infra/kubernetes/substrate/walnut-actor.py), through
 * Substrate's router: a TLS connection with this pod's client certificate, then CONNECT.
 */
import fs from 'node:fs'
import http from 'node:http'
import type net from 'node:net'
import tls from 'node:tls'

export interface RouterOptions {
  host: string
  port: number
  serverName: string
  /** Files the cluster renews, so each connection reads them again. */
  caFile: string
  /** One PEM file: the private key, then the certificate chain. */
  credentialFile: string
  atespace: string
}

const ACTOR_PORT = 8080
const ANSWER_MS = 30_000

/** Turn a connection to the router into one to the actor. The actor speaks only when spoken to, so nothing follows the head. */
export function tunnel(socket: net.Socket, atespace: string, actor: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const target = `${actor}:${ACTOR_PORT}`
    let head = ''
    const done = (err?: Error) => {
      socket.off('data', read); socket.off('error', done); socket.off('close', closed)
      if (err) reject(err)
      else resolve()
    }
    const closed = () => done(new Error('the Substrate router closed the connection'))
    const read = (chunk: Buffer) => {
      head += chunk.toString('latin1')
      if (!head.includes('\r\n\r\n')) return head.length > 16_384 ? done(new Error('the Substrate router gave no answer to CONNECT')) : undefined
      const status = /^HTTP\/1\.\d (\d{3})/.exec(head)?.[1]
      done(status?.startsWith('2') ? undefined : new Error(`the Substrate router refused the connection to ${actor} (${status ?? 'no status'})`))
    }
    socket.on('data', read); socket.on('error', done); socket.on('close', closed)
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nate-target-actor: ${atespace}/${actor}\r\n\r\n`)
  })
}

/** POST the invite over a tunnel; false when the actor was started before: an invite is one use. */
export async function postInvite(socket: net.Socket, actor: string, invite: string): Promise<boolean> {
  const status = await new Promise<number>((resolve, reject) => {
    const body = Buffer.from(invite)
    const req = http.request({ method: 'POST', path: '/invite', host: actor, createConnection: () => socket, headers: { 'content-length': body.length, connection: 'close' } }, (res) => {
      res.resume()
      res.once('end', () => resolve(res.statusCode ?? 0))
    })
    req.once('error', reject)
    req.end(body)
  })
  if (status === 409) return false
  if (status !== 202) throw new Error(`the new pod did not take its invite (${status})`)
  return true
}

export async function sendInvite(o: RouterOptions, actor: string, invite: string): Promise<boolean> {
  const pem = fs.readFileSync(o.credentialFile)
  const socket = tls.connect({ host: o.host, port: o.port, servername: o.serverName, ca: fs.readFileSync(o.caFile), key: pem, cert: pem, ALPNProtocols: ['http/1.1'] })
  socket.setTimeout(ANSWER_MS, () => socket.destroy(new Error(`the Substrate router did not answer in ${ANSWER_MS / 1000} s`)))
  try {
    await new Promise<void>((resolve, reject) => { socket.once('secureConnect', resolve); socket.once('error', reject) })
    await tunnel(socket, o.atespace, actor)
    return await postInvite(socket, actor, invite)
  } finally { socket.destroy() }
}
