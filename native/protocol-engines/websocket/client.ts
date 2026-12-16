// WebSocket client (RFC 6455) on node:net and node:tls. Frames are parsed natively.
import { createHash, randomBytes } from 'node:crypto'
import net from 'node:net'
import tls from 'node:tls'
import { loadNative } from '../../index.ts'
import { HttpError, parseUrl, serializeHead } from '../http/client.ts'

export interface SocketOptions {
  url: string
  headers?: [string, string][]
  verifyTls?: boolean
  ca?: string
  timeoutMs?: number
  maxMessageBytes?: number
}

export interface SocketEvents {
  message(kind: 'text' | 'binary', data: Buffer): void
  /** Called exactly once for a session that opened. 1006 means the connection was lost. */
  close(code: number, reason: string): void
}

export interface Session {
  protocol: string
  send(data: string | Buffer): void
  close(code?: number, reason?: string): void
}

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const MAX_HEAD = 64 * 1024
const MAX_QUEUED = 16 * 1024 * 1024
const CLOSE_WAIT_MS = 3000
const OP = { text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const

/** A client frame. Every client frame must be masked with a fresh random key. */
export function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length
  const extended = length < 126 ? 0 : length < 65536 ? 2 : 8
  const frame = Buffer.allocUnsafe(2 + extended + 4 + length)
  frame[0] = 0x80 | opcode
  frame[1] = 0x80 | (extended === 0 ? length : extended === 2 ? 126 : 127)
  if (extended === 2) frame.writeUInt16BE(length, 2)
  if (extended === 8) frame.writeBigUInt64BE(BigInt(length), 2)
  const mask = randomBytes(4)
  mask.copy(frame, 2 + extended)
  const start = 6 + extended
  for (let i = 0; i < length; i++) frame[start + i] = payload[i]! ^ mask[i & 3]!
  return frame
}

function closePayload(code: number, reason: string): Buffer {
  const text = Buffer.from(reason, 'utf8').subarray(0, 123)
  const payload = Buffer.alloc(2 + text.length)
  payload.writeUInt16BE(code)
  text.copy(payload, 2)
  return payload
}

export function connectWebSocket(options: SocketOptions, events: SocketEvents, cancel?: AbortSignal): Promise<Session> {
  return new Promise((resolve, reject) => {
    const match = /^(wss?):/i.exec(options.url)
    if (!match) throw new HttpError('WebSocket URLs start with ws:// or wss://', 'INVALID_URL')
    const secure = match[1]!.toLowerCase() === 'wss'
    const url = parseUrl((secure ? 'https:' : 'http:') + options.url.slice(match[0].length))
    const headers = options.headers ?? []
    const reserved = headers.find(([n]) => /^sec-websocket-(?!protocol$)/i.test(n))
    if (reserved) throw new HttpError(`${reserved[0]} is set by DevNex and cannot be overridden`, 'INVALID_REQUEST')
    const offered = headers
      .filter(([n]) => n.toLowerCase() === 'sec-websocket-protocol')
      .flatMap(([, v]) => v.split(',').map((p) => p.trim()))
    const key = randomBytes(16).toString('base64')
    const head = serializeHead('GET', url, headers, undefined, [
      ['Upgrade', 'websocket'],
      ['Connection', 'Upgrade'],
      ['Sec-WebSocket-Key', key],
      ['Sec-WebSocket-Version', '13'],
    ])
    if (cancel?.aborted) throw new HttpError('Connection cancelled', 'CANCELLED')

    const host = url.hostname.replace(/^\[|\]$/g, '')
    const port = Number(url.port || (secure ? 443 : 80))
    const socket: net.Socket = secure
      ? tls.connect({
          host, port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: options.verifyTls ?? true,
          ca: options.ca,
          ALPNProtocols: ['http/1.1'],
          minVersion: 'TLSv1.2',
        })
      : net.connect({ host, port })

    const parser = new (loadNative().WsParser)(options.maxMessageBytes ?? 8 * 1024 * 1024)
    let buffered = Buffer.alloc(0)
    let open = false
    let ended = false
    let closeSent = false
    let closeTimer: NodeJS.Timeout | undefined

    const timeout = options.timeoutMs ?? 30_000
    const timer = setTimeout(() => fail(new HttpError(`Timed out after ${timeout} ms`, 'TIMEOUT')), timeout)
    const onCancel = () => fail(new HttpError('Connection cancelled', 'CANCELLED'))
    cancel?.addEventListener('abort', onCancel)

    const settle = () => {
      clearTimeout(timer)
      cancel?.removeEventListener('abort', onCancel)
    }
    const fail = (error: Error) => {
      settle()
      ended = true
      socket.destroy()
      reject(error)
    }
    const end = (code: number, reason: string) => {
      if (ended) return
      ended = true
      clearTimeout(closeTimer)
      events.close(code, reason)
    }
    const sendClose = (code: number, reason: string) => {
      if (closeSent || ended) return
      closeSent = true
      // 1005 and 1006 describe what happened and are never put on the wire.
      socket.write(encodeFrame(OP.close, code === 1005 ? Buffer.alloc(0) : closePayload(code, reason)))
      closeTimer = setTimeout(() => (end(1006, 'The server did not answer the close'), socket.destroy()), CLOSE_WAIT_MS)
    }
    const abort = (code: number, reason: string) => {
      sendClose(code, reason)
      end(code, reason)
      socket.end()
    }

    const session: Session = {
      protocol: '',
      send(data) {
        if (ended || closeSent) throw new HttpError('The WebSocket is closed', 'CLOSED')
        if (socket.writableLength > MAX_QUEUED) throw new HttpError('The server is not reading; message not sent', 'BACKPRESSURE')
        socket.write(typeof data === 'string' ? encodeFrame(OP.text, Buffer.from(data, 'utf8')) : encodeFrame(OP.binary, data))
      },
      close(code = 1000, reason = '') {
        sendClose(code, reason)
      },
    }

    const receive = (chunk: Buffer) => {
      let messages
      try {
        messages = parser.push(chunk)
      } catch (error) {
        const e = error as Error & { closeCode?: number }
        return abort(e.closeCode ?? 1002, e.message)
      }
      for (const { opcode, data } of messages) {
        if (ended) return
        if (opcode === OP.ping) {
          if (!closeSent) socket.write(encodeFrame(OP.pong, data))
        } else if (opcode === OP.close) {
          const code = data.length >= 2 ? data.readUInt16BE() : 1005
          if (data.length === 1 || (data.length >= 2 && (code < 1000 || code === 1005 || code === 1006 || code >= 5000))) {
            return abort(1002, 'WebSocket protocol error: bad close frame')
          }
          sendClose(code, '')
          end(code, data.subarray(2).toString('utf8'))
          socket.end()
        } else if (opcode === OP.text) {
          try {
            new TextDecoder('utf-8', { fatal: true }).decode(data)
          } catch {
            return abort(1007, 'WebSocket protocol error: text is not UTF-8')
          }
          events.message('text', data)
        } else if (opcode === OP.binary) {
          events.message('binary', data)
        }
      }
    }

    const handshake = (chunk: Buffer) => {
      buffered = Buffer.concat([buffered, chunk])
      const headEnd = buffered.indexOf('\r\n\r\n')
      if (headEnd < 0) {
        if (buffered.length > MAX_HEAD) fail(new HttpError('Malformed HTTP response: headers too large', 'PROTOCOL'))
        return
      }
      const http = new (loadNative().HttpParser)(true, 0)
      let response
      try {
        http.push(buffered.subarray(0, headEnd + 4))
        response = http.result()
      } catch (error) {
        return fail(new HttpError((error as Error).message, 'PROTOCOL'))
      }
      const header = (name: string) => response.headers.find(([n]) => n.toLowerCase() === name)?.[1]
      if (response.status !== 101) {
        return fail(new HttpError(`The server did not upgrade: ${response.status} ${response.statusText}`, 'UPGRADE_REFUSED'))
      }
      const expected = createHash('sha1').update(key + GUID).digest('base64')
      const protocol = header('sec-websocket-protocol') ?? ''
      if (
        header('upgrade')?.toLowerCase() !== 'websocket' ||
        !/(^|,)\s*upgrade\s*(,|$)/i.test(header('connection') ?? '') ||
        header('sec-websocket-accept') !== expected ||
        header('sec-websocket-extensions') !== undefined ||
        (protocol && !offered.includes(protocol))
      ) {
        return fail(new HttpError('The server sent an invalid WebSocket handshake', 'PROTOCOL'))
      }
      settle()
      open = true
      session.protocol = protocol
      resolve(session)
      const rest = buffered.subarray(headEnd + 4)
      buffered = Buffer.alloc(0)
      // After the caller has had the session, so the first message cannot arrive before it.
      if (rest.length) setImmediate(receive, rest)
    }

    socket.once(secure ? 'secureConnect' : 'connect', () => socket.write(head))
    socket.on('data', (chunk: Buffer) => (open ? receive(chunk) : handshake(chunk)))
    socket.on('error', (e: NodeJS.ErrnoException) => {
      if (!open) fail(new HttpError(e.message, e.code ?? 'NETWORK'))
      else end(1006, e.message)
    })
    socket.on('close', () => {
      if (!open) fail(new HttpError('The connection closed during the handshake', 'CONNECTION_LOST'))
      else end(1006, 'The connection was lost')
    })
  })
}
