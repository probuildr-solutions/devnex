// One MySQL session over TCP, optionally upgraded to TLS. Commands are serialised.
import net from 'node:net'
import tls from 'node:tls'
import { loadNative, type Cell, type Packet } from '../../index.ts'
import {
  Cap, Command, MySqlError, Reader, SERVER_MORE_RESULTS_EXISTS, UTF8MB4_GENERAL_CI,
  authResponse, columnKind, parseColumn, parseEof, parseError, parseGreeting, parseOk,
  rsaEncryptPassword, type Column, type Greeting,
} from './protocol.ts'

export type TlsMode = 'disabled' | 'preferred' | 'required' | 'verify'

export interface MySqlConfig {
  host: string
  /** The name the certificate must match, when `host` is a local tunnel. */
  tlsServerName?: string
  port: number
  user: string
  password: string
  database?: string
  tls?: TlsMode
  ca?: string
  /** Permit fetching the server RSA key over a plaintext link (caching_sha2_password). */
  allowPublicKeyRetrieval?: boolean
  connectTimeoutMs?: number
}

export type QueryEvent =
  | { type: 'columns'; columns: Column[] }
  | { type: 'row'; row: Cell[] }
  | { type: 'end'; affectedRows: string; insertId: string; warnings: number }

const MAX_CHUNK = 0xffffff
const HIGH_WATER = 1000

export class MySqlConnection {
  serverVersion = ''
  threadId = 0
  secure = false

  private socket: net.Socket
  private readonly framer = new (loadNative().PacketFramer)()
  private readonly queue: Packet[] = []
  private waiter?: { resolve(p: Packet): void; reject(e: Error): void }
  private failure?: Error
  private sequence = 0
  private capabilities = 0
  private busy: Promise<void> = Promise.resolve()

  private constructor(private readonly config: MySqlConfig) {
    this.socket = new net.Socket()
  }

  static async connect(config: MySqlConfig): Promise<MySqlConnection> {
    const connection = new MySqlConnection(config)
    const timeout = config.connectTimeoutMs ?? 10_000
    const timer = setTimeout(
      () => connection.fail(new MySqlError(`Connection timed out after ${timeout} ms`, 'TIMEOUT')),
      timeout,
    )
    try {
      connection.attach(connection.socket)
      connection.socket.connect(config.port, config.host)
      await connection.handshake()
      return connection
    } catch (error) {
      connection.destroy()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  get closed(): boolean {
    return this.failure !== undefined
  }

  private attach(socket: net.Socket): void {
    socket.on('data', this.onData)
    socket.on('error', (e: NodeJS.ErrnoException) => this.fail(new MySqlError(e.message, e.code ?? 'NETWORK')))
    socket.on('close', () => this.fail(new MySqlError('Connection closed by server', 'CONNECTION_LOST')))
  }

  private readonly onData = (chunk: Buffer): void => {
    try {
      for (const packet of this.framer.push(chunk)) {
        if (this.waiter) {
          const { resolve } = this.waiter
          this.waiter = undefined
          resolve(packet)
        } else {
          this.queue.push(packet)
        }
      }
      // Backpressure: stop reading until the consumer catches up.
      if (this.queue.length > HIGH_WATER) this.socket.pause()
    } catch (error) {
      this.fail(error as Error)
    }
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    this.waiter?.reject(error)
    this.waiter = undefined
    this.socket.destroy()
  }

  destroy(): void {
    this.fail(new MySqlError('Connection closed', 'CLOSED'))
  }

  private async read(): Promise<Buffer> {
    let packet = this.queue.shift()
    if (this.socket.isPaused() && this.queue.length < HIGH_WATER / 2) this.socket.resume()
    if (!packet) {
      if (this.failure) throw this.failure
      packet = await new Promise<Packet>((resolve, reject) => (this.waiter = { resolve, reject }))
    }
    this.sequence = (packet.seq + 1) & 0xff
    return packet.payload
  }

  private write(payload: Buffer): void {
    if (this.failure) throw this.failure
    let offset = 0
    let length: number
    do {
      length = Math.min(payload.length - offset, MAX_CHUNK)
      const header = Buffer.alloc(4)
      header.writeUIntLE(length, 0, 3)
      header[3] = this.sequence
      this.sequence = (this.sequence + 1) & 0xff
      this.socket.write(Buffer.concat([header, payload.subarray(offset, offset + length)]))
      offset += length
    } while (length === MAX_CHUNK)
  }

  private command(code: number, body = ''): void {
    this.queue.length = 0
    this.sequence = 0
    this.write(Buffer.concat([Buffer.from([code]), Buffer.from(body, 'utf8')]))
  }

  private async handshake(): Promise<void> {
    const greeting = parseGreeting(await this.read())
    this.serverVersion = greeting.serverVersion
    this.threadId = greeting.threadId
    for (const needed of [Cap.PROTOCOL_41, Cap.SECURE_CONNECTION, Cap.PLUGIN_AUTH]) {
      if (!(greeting.capabilities & needed)) throw new MySqlError('Server is too old to be supported', 'PROTOCOL')
    }

    const wanted =
      Cap.LONG_PASSWORD | Cap.LONG_FLAG | Cap.PROTOCOL_41 | Cap.TRANSACTIONS | Cap.SECURE_CONNECTION |
      Cap.MULTI_RESULTS | Cap.PLUGIN_AUTH | Cap.PLUGIN_AUTH_LENENC_DATA | Cap.DEPRECATE_EOF |
      (this.config.database ? Cap.CONNECT_WITH_DB : 0)
    this.capabilities = (wanted & greeting.capabilities) >>> 0

    await this.upgradeTls(greeting)

    const plugin = ['mysql_native_password', 'caching_sha2_password'].includes(greeting.authPlugin)
      ? greeting.authPlugin
      : 'mysql_native_password'
    const auth = authResponse(plugin, this.config.password, greeting.scramble)
    const parts = [
      this.responseHeader(),
      Buffer.from(`${this.config.user}\0`, 'utf8'),
      Buffer.from([auth.length]),
      auth,
    ]
    if (this.capabilities & Cap.CONNECT_WITH_DB) parts.push(Buffer.from(`${this.config.database}\0`, 'utf8'))
    parts.push(Buffer.from(`${plugin}\0`, 'ascii'))
    this.write(Buffer.concat(parts))

    await this.authenticate(plugin, greeting.scramble)
  }

  private responseHeader(): Buffer {
    const header = Buffer.alloc(32)
    header.writeUInt32LE(this.capabilities, 0)
    header.writeUInt32LE(MAX_CHUNK, 4)
    header[8] = UTF8MB4_GENERAL_CI
    return header
  }

  private async upgradeTls(greeting: Greeting): Promise<void> {
    const mode = this.config.tls ?? 'preferred'
    if (mode === 'disabled') return
    if (!(greeting.capabilities & Cap.SSL)) {
      if (mode === 'preferred') return
      throw new MySqlError('Server does not support TLS', 'TLS_UNAVAILABLE')
    }
    this.capabilities = (this.capabilities | Cap.SSL) >>> 0
    this.write(this.responseHeader())

    const plain = this.socket
    plain.removeListener('data', this.onData)
    this.socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const secure = tls.connect({
        socket: plain,
        ca: this.config.ca || undefined,
        servername: net.isIP(this.config.tlsServerName ?? this.config.host) ? undefined : (this.config.tlsServerName ?? this.config.host),
        host: this.config.tlsServerName ?? this.config.host,
        rejectUnauthorized: mode === 'verify',
        minVersion: 'TLSv1.2',
      })
      secure.once('secureConnect', () => resolve(secure))
      secure.once('error', (e: NodeJS.ErrnoException) => reject(new MySqlError(e.message, e.code ?? 'TLS')))
      plain.once('close', () => reject(this.failure ?? new MySqlError('TLS handshake failed', 'TLS')))
    })
    this.attach(this.socket)
    this.secure = true
  }

  private async authenticate(plugin: string, scramble: Buffer): Promise<void> {
    for (;;) {
      const packet = await this.read()
      const head = packet[0]
      if (head === 0x00) return
      if (head === 0xff) throw parseError(packet)
      if (head === 0xfe) {
        const r = new Reader(packet)
        r.skip(1)
        plugin = r.nullTerminated()
        scramble = r.rest().subarray(0, 20)
        this.write(authResponse(plugin, this.config.password, scramble))
        continue
      }
      if (head !== 0x01 || plugin !== 'caching_sha2_password') {
        throw new MySqlError('Unexpected authentication packet', 'PROTOCOL')
      }
      if (packet[1] === 0x03) continue // fast path succeeded, OK packet follows
      if (packet[1] !== 0x04) throw new MySqlError('Unexpected authentication packet', 'PROTOCOL')
      if (this.secure) {
        this.write(Buffer.from(`${this.config.password}\0`, 'utf8'))
        continue
      }
      if (!this.config.allowPublicKeyRetrieval) {
        throw new MySqlError(
          'This account needs TLS for its first login. Enable TLS, or allow public key retrieval on a trusted network.',
          'AUTH_INSECURE',
        )
      }
      this.write(Buffer.from([0x02]))
      const reply = await this.read()
      if (reply[0] === 0xff) throw parseError(reply)
      this.write(rsaEncryptPassword(this.config.password, scramble, reply.subarray(1).toString('ascii')))
    }
  }

  private async lock(): Promise<() => void> {
    const previous = this.busy
    let release!: () => void
    this.busy = new Promise<void>((resolve) => (release = resolve))
    await previous
    return release
  }

  private async simple(code: number, body = ''): Promise<void> {
    const release = await this.lock()
    try {
      this.command(code, body)
      const reply = await this.read()
      if (reply[0] === 0xff) throw parseError(reply)
    } finally {
      release()
    }
  }

  ping(): Promise<void> {
    return this.simple(Command.PING)
  }

  useDatabase(name: string): Promise<void> {
    return this.simple(Command.INIT_DB, name)
  }

  /** Streams a statement's result sets. Breaking out early drains the rest so the session stays usable. */
  async *stream(sql: string): AsyncGenerator<QueryEvent, void, void> {
    const release = await this.lock()
    let done = false
    let source: AsyncGenerator<QueryEvent, void, void> | undefined
    try {
      this.command(Command.QUERY, sql)
      source = this.results()
      for (;;) {
        const next = await source.next()
        if (next.done) break
        yield next.value
      }
      done = true
    } catch (error) {
      done = true
      throw error
    } finally {
      if (!done && source) {
        try {
          while (!(await source.next()).done);
        } catch {
          // A server error ends the response; network errors have already closed the session.
        }
      }
      release()
    }
  }

  private async *results(): AsyncGenerator<QueryEvent, void, void> {
    const native = loadNative()
    const deprecateEof = (this.capabilities & Cap.DEPRECATE_EOF) !== 0
    for (;;) {
      const first = await this.read()
      if (first[0] === 0xff) throw parseError(first)
      if (first[0] === 0xfb) {
        // LOCAL INFILE was never negotiated: a server asking for it is hostile or broken.
        this.destroy()
        throw new MySqlError('Server requested a local file; connection closed', 'PROTOCOL')
      }
      if (first[0] === 0x00) {
        const ok = parseOk(first)
        yield { type: 'end', affectedRows: ok.affectedRows, insertId: ok.insertId, warnings: ok.warnings }
        if (ok.status & SERVER_MORE_RESULTS_EXISTS) continue
        return
      }

      const count = Number(new Reader(first).lengthInt())
      if (count > 4096) throw new MySqlError('Malformed column count', 'PROTOCOL')
      const columns: Column[] = []
      for (let i = 0; i < count; i++) columns.push(parseColumn(await this.read()))
      if (!deprecateEof) await this.read()
      yield { type: 'columns', columns }

      const kinds = Uint8Array.from(columns, columnKind)
      for (;;) {
        const packet = await this.read()
        if (packet[0] === 0xff) throw parseError(packet)
        if (packet[0] === 0xfe && packet.length < (deprecateEof ? MAX_CHUNK : 9)) {
          const end = deprecateEof ? parseOk(packet) : parseEof(packet)
          yield { type: 'end', affectedRows: '0', insertId: '0', warnings: end.warnings }
          if (end.status & SERVER_MORE_RESULTS_EXISTS) break
          return
        }
        yield { type: 'row', row: native.decodeTextRow(packet, kinds) }
      }
    }
  }

  /** Interrupts the running statement through a second session (KILL QUERY). */
  async cancel(): Promise<void> {
    const killer = await MySqlConnection.connect(this.config)
    try {
      for await (const _ of killer.stream(`KILL QUERY ${Math.trunc(this.threadId)}`));
    } finally {
      await killer.close()
    }
  }

  async close(): Promise<void> {
    if (!this.failure) {
      try {
        const release = await this.lock()
        this.command(Command.QUIT)
        this.socket.end()
        release()
      } catch {
        // Already gone.
      }
    }
    this.destroy()
  }
}
