// A scripted MySQL server: enough of the protocol to drive the client through its paths.
import net from 'node:net'
import { loadNative } from '../../native/index.ts'
import { authResponse } from '../../native/database-drivers/mysql/protocol.ts'

export const SCRAMBLE = Buffer.from('abcdefghijklmnopqrst')
const PLUGIN = 'mysql_native_password'
// protocol41, secure connection, plugin auth, deprecate EOF, multi results, connect with db
const CAPABILITIES = 0x1 | 0x8 | 0x200 | 0x2000 | 0x8000 | 0x20000 | 0x80000 | 0x200000 | 0x1000000

const lenString = (text: string) => Buffer.concat([Buffer.from([Buffer.byteLength(text)]), Buffer.from(text)])

export const ok = (more = false, affected = 0) => Buffer.from([0x00, affected, 0, more ? 0x0a : 0x02, 0, 0, 0])
export const eofRows = (more = false) => Buffer.from([0xfe, 0, 0, more ? 0x0a : 0x02, 0, 0, 0])
export const error = (errno: number, message: string) => {
  const head = Buffer.from([0xff, errno & 0xff, errno >> 8])
  return Buffer.concat([head, Buffer.from(`#42000${message}`)])
}
export const column = (name: string, type = 253, charset = 45) => {
  const fixed = Buffer.alloc(13)
  fixed[0] = 0x0c
  fixed.writeUInt16LE(charset, 1)
  fixed[7] = type
  return Buffer.concat([...['def', 'db', 't', 't', name, name].map(lenString), fixed])
}
export const textRow = (...cells: (string | null)[]) =>
  Buffer.concat(cells.map((c) => (c === null ? Buffer.from([0xfb]) : lenString(c))))

/** Returns the packets answering a statement. */
export type Handler = (sql: string) => Buffer[]

export async function fakeServer(password: string, handle: Handler) {
  const sockets = new Set<net.Socket>()
  const server = net.createServer((socket) => {
    sockets.add(socket)
    const framer = new (loadNative().PacketFramer)()
    let authenticated = false
    const send = (seq: number, ...payloads: Buffer[]) => {
      for (const payload of payloads) {
        const header = Buffer.alloc(4)
        header.writeUIntLE(payload.length, 0, 3)
        header[3] = seq++ & 0xff
        socket.write(Buffer.concat([header, payload]))
      }
    }
    const caps = Buffer.alloc(4)
    caps.writeUInt32LE(CAPABILITIES)
    send(0, Buffer.concat([
      Buffer.from('\x0a8.4.0-fake\0'), Buffer.from([7, 0, 0, 0]), SCRAMBLE.subarray(0, 8), Buffer.from([0]),
      caps.subarray(0, 2), Buffer.from([45, 2, 0]), caps.subarray(2), Buffer.from([21]), Buffer.alloc(10),
      SCRAMBLE.subarray(8), Buffer.from([0]), Buffer.from(`${PLUGIN}\0`),
    ]))
    socket.on('data', (chunk) => {
      for (const { seq, payload } of framer.push(chunk)) {
        if (!authenticated) {
          const userEnd = payload.indexOf(0, 32)
          const length = payload[userEnd + 1]!
          const sent = payload.subarray(userEnd + 2, userEnd + 2 + length)
          if (!sent.equals(authResponse(PLUGIN, password, SCRAMBLE))) {
            send(seq + 1, error(1045, 'Access denied'))
            return socket.end()
          }
          authenticated = true
          send(seq + 1, ok())
        } else if (payload[0] === 0x01) {
          socket.end()
        } else if (payload[0] === 0x03) {
          send(1, ...handle(payload.toString('utf8', 1)))
        } else {
          send(1, ok())
        }
      }
    })
    socket.on('error', () => {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as net.AddressInfo).port,
    close() {
      for (const socket of sockets) socket.destroy()
      server.close()
    },
  }
}
