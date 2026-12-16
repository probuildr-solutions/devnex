// Just enough of a WebSocket server for tests. Written here so tests need no packages.
import { createHash } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import type net from 'node:net'

export function frame(opcode: number, payload: Buffer | string = '', fin = true): Buffer {
  const data = Buffer.from(payload)
  const extended = data.length < 126 ? 0 : data.length < 65536 ? 2 : 8
  const head = Buffer.alloc(2 + extended)
  head[0] = (fin ? 0x80 : 0) | opcode
  head[1] = extended === 0 ? data.length : extended === 2 ? 126 : 127
  if (extended === 2) head.writeUInt16BE(data.length, 2)
  if (extended === 8) head.writeBigUInt64BE(BigInt(data.length), 2)
  return Buffer.concat([head, data])
}

export interface Received {
  opcode: number
  masked: boolean
  data: Buffer
}

/** Reads the frames a client sends. */
export function readFrames(onFrame: (frame: Received) => void) {
  let buffer = Buffer.alloc(0)
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    for (;;) {
      if (buffer.length < 2) return
      let length = buffer[1]! & 0x7f
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      const masked = (buffer[1]! & 0x80) !== 0
      const mask = masked ? buffer.subarray(at, (at += 4)) : undefined
      if (buffer.length < at + length) return
      const data = Buffer.from(buffer.subarray(at, at + length))
      if (mask) for (let i = 0; i < data.length; i++) data[i]! ^= mask[i & 3]!
      const opcode = buffer[0]! & 0x0f
      buffer = buffer.subarray(at + length)
      onFrame({ opcode, masked, data })
    }
  }
}

export const accept = (key: string) =>
  createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')

export async function fakeWebSocketServer(
  onOpen: (socket: net.Socket, request: http.IncomingMessage) => void,
  extraHeaders: string[] = [],
  tls?: { key: Buffer; cert: Buffer },
) {
  const open = new Set<net.Socket>()
  const answer: http.RequestListener = (_req, res) => res.writeHead(404).end()
  const server = tls ? https.createServer(tls, answer) : http.createServer(answer)
  server.on('upgrade', (request, socket: net.Socket) => {
    open.add(socket)
    socket.on('error', () => {})
    socket.on('close', () => open.delete(socket))
    const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept(request.headers['sec-websocket-key']!)}`, ...extraHeaders]
    socket.write(`${lines.join('\r\n')}\r\n\r\n`)
    onOpen(socket, request)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    address: `127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    close() {
      for (const socket of open) socket.destroy()
      server.close()
    },
  }
}

/** Echoes text and binary, answers ping, and completes the close handshake. */
export function echo(socket: net.Socket): void {
  socket.on('data', readFrames(({ opcode, data }) => {
    if (opcode === 1 || opcode === 2) socket.write(frame(opcode, data))
    if (opcode === 8) socket.end(frame(8, data))
  }))
}
