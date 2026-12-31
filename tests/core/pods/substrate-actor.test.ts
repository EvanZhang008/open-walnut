import http from 'node:http'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { getQuiet, postInvite, tunnel } from '../../../src/pods/substrate-actor.js'

const servers: Array<{ close(): void }> = []
afterEach(() => { servers.splice(0).forEach((s) => s.close()) })
const listen = (s: net.Server | http.Server) => new Promise<number>((r) => { servers.push(s); s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)) })

/** An actor that takes one invite, behind a router that answers CONNECT with `answer`. */
async function setup(answer = 'HTTP/1.1 200 OK\r\n\r\n') {
  const got: string[] = []
  const actor = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c }).on('end', () => { res.writeHead(got.length ? 409 : 202).end('{}'); got.push(`${req.method} ${req.url} ${body}`) })
  })
  const actorPort = await listen(actor)
  let asked = ''
  const router = net.createServer((client) => {
    client.on('error', () => {})
    client.once('data', (d) => {
      asked = d.toString()
      client.write(answer)
      if (!answer.includes(' 200 ')) return client.end()
      const up = net.connect(actorPort, '127.0.0.1')
      up.on('error', () => {})
      client.pipe(up).pipe(client)
    })
  })
  const port = await listen(router)
  const connect = () => new Promise<net.Socket>((r) => { const s = net.connect(port, '127.0.0.1', () => r(s)) })
  return { connect, got, asked: () => asked }
}

describe('an invite handed to an actor through the router', () => {
  it('arrives, and a second one is refused', async () => {
    const t = await setup()
    const first = await t.connect()
    await tunnel(first, 'tasks', 'pod-a')
    expect(await postInvite(first, 'pod-a', 'link-1')).toBe(true)
    expect(t.got).toEqual(['POST /invite link-1'])
    expect(t.asked()).toContain('CONNECT pod-a:8080 HTTP/1.1')
    expect(t.asked()).toContain('ate-target-actor: tasks/pod-a')
    const second = await t.connect()
    await tunnel(second, 'tasks', 'pod-a')
    expect(await postInvite(second, 'pod-a', 'link-2')).toBe(false)
  })

  it('says when the router refuses', async () => {
    const t = await setup('HTTP/1.1 503 Service Unavailable\r\n\r\n')
    await expect(tunnel(await t.connect(), 'tasks', 'pod-a')).rejects.toThrow('refused the connection to pod-a (503)')
  })
})

describe('how long an actor has been idle, asked through the router', () => {
  const ask = async (status: number, body: string) => {
    const actor = http.createServer((req, res) => { res.writeHead(req.url === '/quiet' ? status : 404).end(body) })
    const port = await listen(actor)
    const socket = await new Promise<net.Socket>((r) => { const s = net.connect(port, '127.0.0.1', () => r(s)) })
    return getQuiet(socket, 'pod-a')
  }
  it('is what it answers, and anything unclear is no answer', async () => {
    expect(await ask(200, '{"quietMs":61000}')).toBe(61_000)
    for (const [s, b] of [[404, '{}'], [200, '{}'], [200, '{"quietMs":"9"}'], [200, '{"quietMs":-1}'], [200, 'x']] as const) await expect(ask(s, b)).rejects.toThrow()
  })
  it('asks its own port, not the one for the invite', async () => {
    const t = await setup()
    await tunnel(await t.connect(), 'tasks', 'pod-a', 18491)
    expect(t.asked()).toContain('CONNECT pod-a:18491 HTTP/1.1')
  })
})
