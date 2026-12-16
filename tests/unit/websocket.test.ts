import type net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_BATCH, SocketFeed } from '../../apps/desktop/http-host/socket-feed.ts'
import { applySocketEvents, isSocketUrl, type SocketRun } from '../../apps/desktop/renderer/src/socket-run.ts'
import { loadNative } from '../../native/index.ts'
import { connectWebSocket, encodeFrame, type SocketOptions } from '../../native/protocol-engines/websocket/client.ts'
import type { SocketEvent } from '../../packages/contracts/http.ts'
import { echo, fakeWebSocketServer, frame, readFrames, type Received } from './fake-websocket.mts'
import { certificate } from './certificate.ts'

const native = loadNative()
const parser = (limit = 1 << 20) => new native.WsParser(limit)

describe('WsParser', () => {
  it('joins fragments delivered a byte at a time, with a control frame between them', () => {
    const wire = Buffer.concat([frame(1, 'hel', false), frame(9, 'p'), frame(0, 'lo')])
    const p = parser()
    const out = [...wire].flatMap((byte) => p.push(Buffer.from([byte])))
    expect(out.map((m) => [m.opcode, m.data.toString()])).toEqual([[9, 'p'], [1, 'hello']])
  })

  it.each([126, 70_000])('reads a %i byte message', (size) => {
    expect(parser().push(frame(2, Buffer.alloc(size, 7)))[0]!.data).toHaveLength(size)
  })

  it.each([
    ['a masked frame', Buffer.from([0x81, 0x80, 0, 0, 0, 0]), 1002],
    ['reserved bits', Buffer.from([0xc1, 0x00]), 1002],
    ['an unknown opcode', Buffer.from([0x83, 0x00]), 1002],
    ['a fragmented ping', frame(9, '', false), 1002],
    ['a long ping', frame(9, Buffer.alloc(126)), 1002],
    ['a stray continuation', frame(0, 'x'), 1002],
    ['a new message inside another', Buffer.concat([frame(1, 'a', false), frame(1, 'b')]), 1002],
    ['an oversized announcement', Buffer.from([0x82, 127, 255, 255, 255, 255, 255, 255, 255, 255]), 1009],
    ['oversized fragments', Buffer.concat([frame(2, Buffer.alloc(60), false), frame(0, Buffer.alloc(60))]), 1009],
  ])('rejects %s', (_name, wire, code) => {
    let thrown: unknown
    try {
      parser(100).push(wire)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toMatchObject({ closeCode: code })
  })

  it('survives random input', () => {
    let seed = 11
    const random = (n: number) => (seed = (seed * 48271) % 0x7fffffff) % n
    for (let i = 0; i < 20_000; i++) {
      const data = Buffer.from(Array.from({ length: random(40) }, () => random(256)))
      try {
        parser(64).push(data)
      } catch (error) {
        expect((error as Error).message).toMatch(/protocol error/)
      }
    }
  })
})

describe('encodeFrame', () => {
  it.each([0, 125, 126, 65535, 65536])('masks a %i byte payload', (size) => {
    const payload = Buffer.alloc(size, 65)
    let got: Received | undefined
    readFrames((f) => (got = f))(encodeFrame(2, payload))
    expect(got).toMatchObject({ opcode: 2, masked: true })
    expect(got!.data.equals(payload)).toBe(true)
  })
})

let server: Awaited<ReturnType<typeof fakeWebSocketServer>>
afterEach(() => server?.close())

async function connect(onOpen: (socket: net.Socket) => void, options: Partial<SocketOptions> = {}, extra: string[] = []) {
  server = await fakeWebSocketServer(onOpen, extra)
  const messages: [string, string][] = []
  let closed!: (value: [number, string]) => void
  const done = new Promise<[number, string]>((r) => (closed = r))
  const session = await connectWebSocket(
    { url: `ws://${server.address}/x`, ...options },
    { message: (kind, data) => messages.push([kind, data.toString()]), close: (code, reason) => closed([code, reason]) },
  )
  return { session, messages, done }
}

describe('connectWebSocket', () => {
  it('echoes, then closes cleanly', async () => {
    const { session, messages, done } = await connect(echo)
    session.send('héllo')
    session.send(Buffer.from('bin'))
    await expect.poll(() => messages).toEqual([['text', 'héllo'], ['binary', 'bin']])
    session.close(1000, 'bye')
    expect(await done).toEqual([1000, 'bye'])
    expect(() => session.send('late')).toThrow('closed')
  })

  it('answers pings and delivers a message sent with the handshake', async () => {
    const got: Received[] = []
    const { messages } = await connect((socket) => {
      socket.write(Buffer.concat([frame(1, 'welcome'), frame(9, 'are you there')]))
      socket.on('data', readFrames((f) => got.push(f)))
    })
    await expect.poll(() => messages).toEqual([['text', 'welcome']])
    await expect.poll(() => got.map((f) => [f.opcode, f.data.toString()])).toEqual([[10, 'are you there']])
  })

  it('reports the server closing, and a lost connection', async () => {
    const first = await connect((s) => s.write(frame(8, Buffer.from([0x0f, 0xa0, ...Buffer.from('done')]))))
    expect(await first.done).toEqual([4000, 'done'])
    server.close()
    const second = await connect((s) => setTimeout(() => s.destroy(), 20))
    expect((await second.done)[0]).toBe(1006)
  })

  it.each([
    ['invalid UTF-8', frame(1, Buffer.from([0xff, 0xfe])), 1007],
    ['a masked frame', Buffer.from([0x81, 0x80, 0, 0, 0, 0]), 1002],
  ])('closes on %s', async (_name, wire, code) => {
    const { done } = await connect((s) => s.write(wire))
    expect((await done)[0]).toBe(code)
  })

  it('sends custom headers and accepts an offered subprotocol', async () => {
    let seen: string | undefined
    server = await fakeWebSocketServer((_s, request) => (seen = request.headers.authorization), ['Sec-WebSocket-Protocol: chat'])
    const session = await connectWebSocket(
      { url: `ws://${server.address}/`, headers: [['Authorization', 'Bearer t'], ['Sec-WebSocket-Protocol', 'chat, other']] },
      { message() {}, close() {} },
    )
    expect(session.protocol).toBe('chat')
    expect(seen).toBe('Bearer t')
  })

  it.each([
    ['an unrequested subprotocol', ['Sec-WebSocket-Protocol: chat']],
    ['an unrequested extension', ['Sec-WebSocket-Extensions: permessage-deflate']],
  ])('refuses %s', async (_name, extra) => {
    await expect(connect(() => {}, {}, extra)).rejects.toMatchObject({ code: 'PROTOCOL' })
  })

  it('refuses a plain response, a wrong scheme and reserved headers', async () => {
    server = await fakeWebSocketServer(() => {})
    const events = { message() {}, close() {} }
    await expect(connectWebSocket({ url: `http://${server.address}` }, events)).rejects.toMatchObject({ code: 'INVALID_URL' })
    await expect(
      connectWebSocket({ url: `ws://${server.address}`, headers: [['Sec-WebSocket-Key', 'x']] }, events),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('says why an upgrade was refused', async () => {
    const http = await import('node:http')
    const plain = http.createServer((_q, res) => res.writeHead(401).end())
    await new Promise<void>((r) => plain.listen(0, '127.0.0.1', r))
    const url = `ws://127.0.0.1:${(plain.address() as net.AddressInfo).port}`
    await expect(connectWebSocket({ url }, { message() {}, close() {} })).rejects.toThrow('401')
    plain.close()
  })
})

const pair = certificate()

describe.runIf(pair)('wss', () => {
  it('verifies the certificate and carries messages', async () => {
    server = await fakeWebSocketServer(echo, [], pair)
    const url = `wss://${server.address}/`
    const got: string[] = []
    const events = { message: (_k: string, data: Buffer) => got.push(data.toString()), close() {} }
    await expect(connectWebSocket({ url }, events)).rejects.toThrow(/certificate/i)
    const session = await connectWebSocket({ url, ca: pair!.cert.toString() }, events)
    session.send('secure')
    await expect.poll(() => got).toEqual(['secure'])
    session.close()
  })
})

describe('session events', () => {
  const run = { kind: 'ws', id: 'a', status: 'open', messages: [], lost: 0 } as unknown as SocketRun

  it('batches and counts what it has to drop', () => {
    const batches: SocketEvent[][] = []
    const feed = new SocketFeed((e) => batches.push(e))
    for (let i = 0; i < MAX_BATCH + 5; i++) feed.message('a', 'in', 'text', Buffer.from('m'))
    feed.closed('a', 1000, '')
    feed.flush()
    const [result] = applySocketEvents([run], batches[0]!) as SocketRun[]
    expect(result).toMatchObject({ lost: 5, status: 'closed', closeCode: 1000 })
    expect(result!.messages).toHaveLength(MAX_BATCH)
  })

  it('closes open sessions when the host ends', () => {
    expect(applySocketEvents([run], [{ type: 'host-exit' }])[0]).toMatchObject({ status: 'closed', closeCode: 1006 })
  })

  it('spots socket URLs, through readable variables only', () => {
    const variables = [{ name: 'ws', value: 'wss://x', secret: false }, { name: 's', value: '', secret: true }]
    expect(isSocketUrl('{{ws}}/feed', variables)).toBe(true)
    expect(isSocketUrl('{{s}}/feed', variables)).toBe(false)
    expect(isSocketUrl('https://x', variables)).toBe(false)
  })
})
