// Authentication (RFC 4252, 4256) and channels (RFC 4254) on top of the transport.
import net from 'node:net'
import type { Identity } from './keys.ts'
import { HostKeyError, MSG, Transport, type KnownHostKey } from './transport.ts'
import * as w from './wire.ts'
import { Reader, SshError } from './wire.ts'

export { HostKeyError, SshError, type KnownHostKey }

const AUTH = { request: 50, failure: 51, success: 52, banner: 53, info: 60, infoResponse: 61 } as const
const CONN = {
  globalRequest: 80, requestSuccess: 81, requestFailure: 82, open: 90, openConfirm: 91, openFailure: 92, windowAdjust: 93,
  data: 94, extendedData: 95, eof: 96, close: 97, request: 98, success: 99, failure: 100,
} as const

const WINDOW = 2 * 1024 * 1024
const MAX_DATA = 32 * 1024
const KEEPALIVE_MS = 30_000

export interface SshOptions {
  host: string
  port: number
  username: string
  password?: string
  identity?: Identity
  knownHostKey?: KnownHostKey
  timeoutMs?: number
  rekeyBytes?: number
}

export class Channel {
  private remoteId = 0
  private remoteWindow = 0
  private remoteMax = MAX_DATA
  private consumed = 0
  private received = 0
  private readonly writers: (() => void)[] = []
  private readonly replies: ((ok: boolean) => void)[] = []
  private opened?: { resolve(): void; reject(error: Error): void }
  private sentClose = false
  closed = false
  exitStatus?: number
  private dataHandler?: (data: Buffer) => void
  /** Data that arrived before anyone was listening. */
  private held: Buffer[] = []
  private eofSeen = false
  private eofSent = false
  onClose: () => void = () => {}
  private eofHandler: () => void = () => {}

  /** Call `consume` with the size once the data has been dealt with, or the server stops sending. */
  set onData(handler: (data: Buffer) => void) {
    this.dataHandler = handler
    for (const data of this.held.splice(0)) handler(data)
  }

  set onEof(handler: () => void) {
    this.eofHandler = handler
    if (this.eofSeen) handler()
  }

  constructor(private readonly transport: Transport, readonly localId: number) {}

  open(type: string, ...extra: Buffer[]): Promise<void> {
    return new Promise((resolve, reject) => {
      this.opened = { resolve, reject }
      this.transport.send(w.concat(w.byte(CONN.open), w.string(type), w.uint32(this.localId), w.uint32(WINDOW), w.uint32(MAX_DATA), ...extra))
    })
  }

  /** Confirms a channel the server asked for. */
  accept(remoteId: number, remoteWindow: number, remoteMax: number): void {
    this.remoteId = remoteId
    this.remoteWindow = remoteWindow
    this.remoteMax = Math.max(1, remoteMax)
    this.transport.send(w.concat(this.head(CONN.openConfirm), w.uint32(this.localId), w.uint32(WINDOW), w.uint32(MAX_DATA)))
  }

  /** No more data will be sent; the other direction stays open. */
  sendEof(): void {
    if (this.closed || this.sentClose || this.eofSent) return
    this.eofSent = true
    this.transport.send(this.head(CONN.eof))
  }

  private head = (type: number) => w.concat(w.byte(type), w.uint32(this.remoteId))

  /** A channel request that the server answers. */
  request(name: string, ...payload: Buffer[]): Promise<void> {
    if (this.closed) return Promise.reject(new SshError('The channel is closed', 'CLOSED'))
    return new Promise((resolve, reject) => {
      this.replies.push((ok) => (ok ? resolve() : reject(new SshError(`The server refused the ${name} request`, 'REFUSED'))))
      this.transport.send(w.concat(this.head(CONN.request), w.string(name), w.bool(true), ...payload))
    })
  }

  notify(name: string, ...payload: Buffer[]): void {
    if (!this.closed) this.transport.send(w.concat(this.head(CONN.request), w.string(name), w.bool(false), ...payload))
  }

  /** Resolves once the server's window has taken all of it. */
  async write(data: Buffer): Promise<void> {
    for (let at = 0; at < data.length; ) {
      if (this.closed) throw new SshError('The channel is closed', 'CLOSED')
      if (this.remoteWindow === 0) {
        await new Promise<void>((resolve) => this.writers.push(resolve))
        continue
      }
      const size = Math.min(data.length - at, this.remoteWindow, this.remoteMax, MAX_DATA)
      this.remoteWindow -= size
      this.transport.send(w.concat(this.head(CONN.data), w.string(data.subarray(at, at + size))))
      at += size
    }
  }

  consume(bytes: number): void {
    this.consumed += bytes
    if (this.consumed < WINDOW / 4 || this.closed) return
    this.transport.send(w.concat(this.head(CONN.windowAdjust), w.uint32(this.consumed)))
    this.received -= this.consumed
    this.consumed = 0
  }

  close(): void {
    if (this.closed || this.sentClose) return
    this.sentClose = true
    this.transport.send(this.head(CONN.close))
  }

  handle(type: number, reader: Reader): void {
    if (type === CONN.openConfirm) {
      this.remoteId = reader.uint32()
      this.remoteWindow = reader.uint32()
      this.remoteMax = Math.max(1, reader.uint32())
      this.opened?.resolve()
      this.opened = undefined
    } else if (type === CONN.openFailure) {
      reader.uint32()
      this.opened?.reject(new SshError(`The server refused to open a channel: ${reader.text().slice(0, 200)}`, 'REFUSED'))
      this.opened = undefined
    } else if (type === CONN.windowAdjust) {
      this.remoteWindow = Math.min(0xffffffff, this.remoteWindow + reader.uint32())
      for (const wake of this.writers.splice(0)) wake()
    } else if (type === CONN.data || type === CONN.extendedData) {
      if (type === CONN.extendedData) reader.uint32()
      const data = reader.string()
      this.received += data.length
      if (this.received > WINDOW) throw new SshError('The server ignored the flow control window')
      if (this.dataHandler) this.dataHandler(data)
      else this.held.push(data)
    } else if (type === CONN.eof) {
      this.eofSeen = true
      this.eofHandler()
    } else if (type === CONN.request) {
      const name = reader.text()
      const wantReply = reader.bool()
      if (name === 'exit-status') this.exitStatus = reader.uint32()
      else if (wantReply) this.transport.send(this.head(CONN.failure))
    } else if (type === CONN.success || type === CONN.failure) {
      this.replies.shift()?.(type === CONN.success)
    } else if (type === CONN.close) {
      this.close()
      this.destroy()
    }
  }

  destroy(): void {
    if (this.closed) return
    this.closed = true
    this.opened?.reject(new SshError('The connection closed', 'CLOSED'))
    for (const reply of this.replies.splice(0)) reply(false)
    for (const wake of this.writers.splice(0)) wake()
    this.onClose()
  }
}

export class SshClient {
  private readonly channels = new Map<number, Channel>()
  private nextChannel = 0
  private authMessage?: (type: number, reader: Reader) => void
  private authFailed?: (error: Error) => void
  private keepalive?: NodeJS.Timeout
  onClose: (error: Error) => void = () => {}
  /** Replies to global requests arrive in the order they were sent. */
  private readonly globalReplies: ((reply: Reader | undefined) => void)[] = []
  /** A connection the server received for a remote forward. Set it to accept them. */
  onForwarded?: (port: number, accept: () => Channel, refuse: () => void) => void

  private constructor(private readonly transport: Transport) {
    transport.onMessage = (type, reader) => this.handle(type, reader)
    transport.onClose = (error) => {
      clearInterval(this.keepalive)
      this.authFailed?.(error)
      for (const channel of this.channels.values()) channel.destroy()
      for (const reply of this.globalReplies.splice(0)) reply(undefined)
      this.channels.clear()
      this.onClose(error)
    }
  }

  static async connect(options: SshOptions, cancel?: AbortSignal): Promise<SshClient> {
    if (cancel?.aborted) throw new SshError('Connection cancelled', 'CANCELLED')
    const socket = net.connect({ host: options.host, port: options.port })
    socket.setNoDelay(true)
    const transport = new Transport(socket, { knownHostKey: options.knownHostKey, rekeyBytes: options.rekeyBytes })
    const client = new SshClient(transport)
    const timeout = options.timeoutMs ?? 20_000
    const timer = setTimeout(() => transport.fail(new SshError(`Timed out after ${timeout} ms`, 'TIMEOUT')), timeout)
    const onCancel = () => transport.fail(new SshError('Connection cancelled', 'CANCELLED'))
    cancel?.addEventListener('abort', onCancel)
    try {
      await transport.start()
      await client.authenticate(options)
      client.keepalive = setInterval(() => void client.globalRequest('keepalive@openssh.com'), KEEPALIVE_MS)
      return client
    } catch (error) {
      transport.close()
      socket.destroy()
      throw error
    } finally {
      clearTimeout(timer)
      cancel?.removeEventListener('abort', onCancel)
    }
  }

  /** How many times keys have been negotiated on this connection. */
  get exchanges(): number {
    return this.transport.exchanges
  }

  private expect(send: () => void): Promise<{ type: number; reader: Reader }> {
    return new Promise((resolve, reject) => {
      this.authFailed = reject
      this.authMessage = (type, reader) => {
        if (type === AUTH.banner) return
        this.authMessage = undefined
        resolve({ type, reader })
      }
      send()
    })
  }

  private async authenticate({ username, password, identity }: SshOptions): Promise<void> {
    const service = await this.expect(() =>
      this.transport.send(w.concat(w.byte(MSG.serviceRequest), w.string('ssh-userauth'))))
    if (service.type !== MSG.serviceAccept) throw new SshError('The server refused authentication')

    const request = (method: string, ...rest: Buffer[]) =>
      w.concat(w.byte(AUTH.request), w.string(username), w.string('ssh-connection'), w.string(method), ...rest)
    let allowed: string[] = []
    const attempt = async (message: Buffer): Promise<boolean> => {
      let reply = await this.expect(() => this.transport.send(message))
      // Keyboard-interactive: answer a password prompt, or nothing.
      for (let round = 0; reply.type === AUTH.info && round < 5; round++) {
        reply.reader.text()
        reply.reader.text()
        reply.reader.text()
        const count = reply.reader.uint32()
        if (count > 1) throw new SshError('The server asks for more than a password', 'AUTH')
        const answers = count ? [w.string(password ?? '')] : []
        reply = await this.expect(() =>
          this.transport.send(w.concat(w.byte(AUTH.infoResponse), w.uint32(count), ...answers)))
      }
      if (reply.type === AUTH.success) return true
      if (reply.type !== AUTH.failure) throw new SshError('Unexpected authentication reply')
      allowed = reply.reader.list()
      if (reply.reader.bool()) throw new SshError('The server requires a second authentication step', 'AUTH')
      return false
    }

    if (identity) {
      for (const algorithm of identity.algorithms) {
        const body = [w.bool(true), w.string(algorithm), w.string(identity.publicBlob)]
        const signed = w.concat(w.string(this.transport.sessionId!), request('publickey', ...body))
        if (await attempt(request('publickey', ...body, w.string(identity.sign(algorithm, signed))))) return
      }
      throw new SshError('The server rejected the key', 'AUTH')
    }
    if (password === undefined) throw new SshError('No password or key was given', 'AUTH')
    if (await attempt(request('password', w.bool(false), w.string(password)))) return
    if (allowed.includes('keyboard-interactive') && (await attempt(request('keyboard-interactive', w.string(''), w.string(''))))) return
    throw new SshError(`Authentication failed. The server accepts: ${allowed.join(', ') || 'nothing'}`, 'AUTH')
  }

  private handle(type: number, reader: Reader): void {
    if (type === MSG.serviceAccept || (type >= 50 && type < 80)) return this.authMessage?.(type, reader)
    if (type === CONN.globalRequest) {
      reader.text()
      if (reader.bool()) this.transport.send(w.byte(CONN.requestFailure))
    } else if (type === CONN.open) {
      this.incoming(reader)
    } else if (type === CONN.requestSuccess || type === CONN.requestFailure) {
      this.globalReplies.shift()?.(type === CONN.requestSuccess ? reader : undefined)
    } else if (type >= CONN.openConfirm && type <= CONN.failure) {
      const id = reader.uint32()
      const channel = this.channels.get(id)
      if (!channel) return
      channel.handle(type, reader)
      if (channel.closed) this.channels.delete(id)
    }
  }

  /** The only channels the server may open are connections for a forward we asked for. */
  private incoming(reader: Reader): void {
    const type = reader.text()
    const remoteId = reader.uint32()
    const window = reader.uint32()
    const max = reader.uint32()
    const refuse = () =>
      this.transport.send(w.concat(w.byte(CONN.openFailure), w.uint32(remoteId), w.uint32(1), w.string('Refused'), w.string('')))
    if (type !== 'forwarded-tcpip' || !this.onForwarded) return refuse()
    reader.text()
    this.onForwarded(
      reader.uint32(),
      () => {
        const channel = new Channel(this.transport, this.nextChannel++)
        this.channels.set(channel.localId, channel)
        channel.accept(remoteId, window, max)
        return channel
      },
      refuse,
    )
  }

  private globalRequest(name: string, ...payload: Buffer[]): Promise<Reader | undefined> {
    return new Promise((resolve) => {
      this.globalReplies.push(resolve)
      this.transport.send(w.concat(w.byte(CONN.globalRequest), w.string(name), w.bool(true), ...payload))
    })
  }

  /** Asks the server to listen and send connections back. Returns the port it chose. */
  async remoteForward(bind: string, port: number): Promise<number> {
    const reply = await this.globalRequest('tcpip-forward', w.string(bind), w.uint32(port))
    if (!reply) throw new SshError(`The server refused to listen on port ${port || '(any)'}`, 'REFUSED')
    return port || reply.uint32()
  }

  /** A connection from the server's side to host:port. */
  async directTcpip(host: string, port: number, originHost = '127.0.0.1', originPort = 0): Promise<Channel> {
    return this.channel('direct-tcpip', w.string(host), w.uint32(port), w.string(originHost), w.uint32(originPort))
  }

  private async channel(type = 'session', ...extra: Buffer[]): Promise<Channel> {
    const channel = new Channel(this.transport, this.nextChannel++)
    this.channels.set(channel.localId, channel)
    try {
      await channel.open(type, ...extra)
    } catch (error) {
      this.channels.delete(channel.localId)
      throw error
    }
    return channel
  }

  async shell(cols: number, rows: number): Promise<Channel> {
    const channel = await this.channel()
    await channel.request('pty-req', w.string('xterm-256color'), w.uint32(cols), w.uint32(rows), w.uint32(0), w.uint32(0), w.string(Buffer.from([0])))
    await channel.request('shell')
    return channel
  }

  static resize(channel: Channel, cols: number, rows: number): void {
    channel.notify('window-change', w.uint32(cols), w.uint32(rows), w.uint32(0), w.uint32(0))
  }

  async subsystem(name: string): Promise<Channel> {
    const channel = await this.channel()
    await channel.request('subsystem', w.string(name))
    return channel
  }

  async exec(command: string): Promise<Channel> {
    const channel = await this.channel()
    await channel.request('exec', w.string(command))
    return channel
  }

  close(): void {
    this.transport.close()
  }
}
