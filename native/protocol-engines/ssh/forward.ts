// Port forwarding (RFC 4254 section 7) and a minimal SOCKS5 server (RFC 1928) for dynamic forwarding.
import net from 'node:net'
import type { Channel, SshClient } from './client.ts'
import { SshError } from './wire.ts'

export type ForwardSpec =
  /** Listen here, connect from the server to the target. */
  | { kind: 'local'; listenPort: number; targetHost: string; targetPort: number }
  /** Listen on the server, connect from here to the target. */
  | { kind: 'remote'; listenPort: number; targetHost: string; targetPort: number }
  /** Listen here as a SOCKS5 proxy whose connections leave from the server. */
  | { kind: 'dynamic'; listenPort: number }

export interface ForwardStats {
  connections: number
  /** Bytes arriving here through the tunnel. */
  received: number
  sent: number
}

export interface Forward {
  port: number
  stats: ForwardStats
  close(): void
}

const MAX_CONNECTIONS = 128
const HANDSHAKE_MS = 10_000

/** Moves bytes both ways, slowing each sender to the pace of its receiver. */
function pipe(socket: net.Socket, channel: Channel, stats: ForwardStats): void {
  channel.onData = (data) => {
    stats.received += data.length
    socket.write(data, () => channel.consume(data.length))
  }
  channel.onEof = () => socket.end()
  channel.onClose = () => socket.destroySoon()
  socket.on('data', (data) => {
    stats.sent += data.length
    socket.pause()
    channel.write(data).then(() => socket.resume(), () => socket.destroy())
  })
  socket.on('end', () => channel.sendEof())
  socket.on('close', () => channel.close())
  if (channel.closed) socket.destroySoon()
  socket.resume()
}

/** Reads the SOCKS5 greeting and CONNECT request, leaving any further bytes in the socket. */
function socksTarget(socket: net.Socket): Promise<{ host: string; port: number }> {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0)
    let greeted = false
    const timer = setTimeout(() => fail('SOCKS handshake timed out'), HANDSHAKE_MS)
    const done = () => {
      clearTimeout(timer)
      socket.removeListener('data', read)
      socket.removeListener('close', gone)
      socket.pause()
    }
    const fail = (reason: string) => {
      done()
      reject(new SshError(reason, 'SOCKS'))
    }
    const gone = () => fail('The client went away')
    const read = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      if (buffer.length > 600) return fail('Oversized SOCKS request')
      if (!greeted) {
        if (buffer.length < 2 || buffer.length < 2 + buffer[1]!) return
        if (buffer[0] !== 5 || !buffer.subarray(2, 2 + buffer[1]!).includes(0)) {
          socket.write(Buffer.from([5, 0xff]))
          return fail('Only SOCKS5 without authentication is supported')
        }
        buffer = buffer.subarray(2 + buffer[1]!)
        greeted = true
        socket.write(Buffer.from([5, 0]))
      }
      if (buffer.length < 5) return
      const [version, command, , type] = buffer
      const length = type === 1 ? 4 : type === 4 ? 16 : type === 3 ? buffer[4]! + 1 : 0
      if (version !== 5 || command !== 1 || !length) {
        socket.write(Buffer.from([5, 7, 0, 1, 0, 0, 0, 0, 0, 0]))
        return fail('Only SOCKS CONNECT is supported')
      }
      if (buffer.length < 4 + length + 2) return
      const address = buffer.subarray(4, 4 + length)
      const host =
        type === 1 ? [...address].join('.')
        : type === 3 ? address.subarray(1).toString('latin1')
        : Array.from({ length: 8 }, (_, i) => address.readUInt16BE(i * 2).toString(16)).join(':')
      const port = buffer.readUInt16BE(4 + length)
      const rest = buffer.subarray(4 + length + 2)
      done()
      if (rest.length) socket.unshift(rest)
      resolve({ host, port })
    }
    socket.on('data', read)
    socket.on('close', gone)
  })
}

const socksReply = (status: number) => Buffer.from([5, status, 0, 1, 0, 0, 0, 0, 0, 0])

export async function startForward(client: SshClient, spec: ForwardSpec): Promise<Forward> {
  const stats: ForwardStats = { connections: 0, received: 0, sent: 0 }
  const sockets = new Set<net.Socket>()
  const track = (socket: net.Socket) => {
    sockets.add(socket)
    stats.connections = sockets.size
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      sockets.delete(socket)
      stats.connections = sockets.size
    })
  }
  const destroyAll = () => {
    for (const socket of sockets) socket.destroy()
  }

  if (spec.kind === 'remote') {
    client.onForwarded = (_port, accept, refuse) => {
      if (sockets.size >= MAX_CONNECTIONS) return refuse()
      const socket = net.connect({ host: spec.targetHost, port: spec.targetPort, allowHalfOpen: true })
      track(socket)
      const unreachable = () => refuse()
      socket.once('error', unreachable)
      socket.once('connect', () => {
        socket.removeListener('error', unreachable)
        pipe(socket, accept(), stats)
      })
    }
    // Loopback on the server: exposing it wider needs the server's GatewayPorts and a deliberate choice.
    const port = await client.remoteForward('localhost', spec.listenPort)
    return { port, stats, close: destroyAll }
  }

  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    if (sockets.size >= MAX_CONNECTIONS) return void socket.destroy()
    socket.pause()
    track(socket)
    const connect = async () => {
      if (spec.kind === 'local') {
        const channel = await client.directTcpip(spec.targetHost, spec.targetPort)
        return pipe(socket, channel, stats)
      }
      socket.resume()
      const target = await socksTarget(socket)
      let channel: Channel
      try {
        channel = await client.directTcpip(target.host, target.port)
      } catch (error) {
        socket.end(socksReply(5))
        throw error
      }
      socket.write(socksReply(0))
      pipe(socket, channel, stats)
    }
    connect().catch(() => socket.destroySoon())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) =>
      reject(new SshError(e.code === 'EADDRINUSE' ? `Port ${spec.listenPort} is already in use` : e.message, e.code ?? 'NETWORK')))
    // Loopback only: a tunnel must not be offered to the network.
    server.listen(spec.listenPort, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as net.AddressInfo).port,
    stats,
    close() {
      server.close()
      destroyAll()
    },
  }
}
