// One PostgreSQL session over TCP, optionally upgraded to TLS. Commands are serialised.
import net from 'node:net'
import tls from 'node:tls'
import { loadNative, type Cell, type PgMessage } from '../../index.ts'
import {
  PgError, Scram, cancelRequest, columnKind, cstring, extendedQuery, md5Password, message, parseError,
  parseRowDescription, sslRequest, startupMessage, type Column,
} from './protocol.ts'

export interface PgConfig {
  host: string
  /** The name the certificate must match, when `host` is a local tunnel. */
  tlsServerName?: string
  port: number
  user: string
  password: string
  database?: string
  tls?: 'disabled' | 'preferred' | 'required' | 'verify'
  ca?: string
  connectTimeoutMs?: number
}

export type PgEvent =
  | { type: 'columns'; columns: Column[] }
  | { type: 'row'; row: Cell[] }
  | { type: 'end'; tag: string; affectedRows: string }

/** ReadyForQuery status: idle, in a transaction, or in a failed transaction. */
export type TxStatus = 'I' | 'T' | 'E'

const HIGH_WATER = 1000

export class PgConnection {
  serverVersion = ''
  secure = false
  status: TxStatus = 'I'

  private socket = new net.Socket()
  private readonly framer = new (loadNative().PgFramer)()
  private readonly queue: PgMessage[] = []
  private waiter?: { resolve(m: PgMessage): void; reject(e: Error): void }
  private failure?: Error
  private processId = 0
  private secret = Buffer.alloc(0)
  private busy: Promise<void> = Promise.resolve()

  private constructor(private readonly config: PgConfig) {}

  static async connect(config: PgConfig): Promise<PgConnection> {
    const connection = new PgConnection(config)
    await connection.bounded(async () => {
      await connection.open()
      await connection.startup()
    })
    return connection
  }

  private async bounded(work: () => Promise<void>): Promise<void> {
    const timeout = this.config.connectTimeoutMs ?? 10_000
    const timer = setTimeout(
      () => this.fail(new PgError(`Connection timed out after ${timeout} ms`, 'TIMEOUT')),
      timeout,
    )
    try {
      await work()
    } catch (error) {
      this.destroy()
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  get closed(): boolean {
    return this.failure !== undefined
  }

  private fail(error: Error): void {
    if (this.failure) return
    this.failure = error
    this.waiter?.reject(error)
    this.waiter = undefined
    this.socket.destroy()
  }

  destroy(): void {
    this.fail(new PgError('Connection closed', 'CLOSED'))
  }

  private watch(socket: net.Socket): void {
    socket.on('error', (e: NodeJS.ErrnoException) => this.fail(new PgError(e.message, e.code ?? 'NETWORK')))
    socket.on('close', () => this.fail(new PgError('Connection closed by server', 'CONNECTION_LOST')))
  }

  /** TCP connect, then TLS negotiation. */
  private async open(): Promise<void> {
    this.watch(this.socket)
    await new Promise<void>((resolve, reject) => {
      this.socket.once('close', () => reject(this.failure))
      this.socket.connect(this.config.port, this.config.host, resolve)
    })
    const mode = this.config.tls ?? 'preferred'
    if (mode === 'disabled') return

    const plain = this.socket
    const answer = await new Promise<Buffer>((resolve, reject) => {
      plain.once('data', resolve)
      plain.once('close', () => reject(this.failure))
      plain.write(sslRequest())
    })
    // Anything sent along with the answer was not protected by TLS, so it must not be accepted.
    if (answer.length !== 1) throw new PgError('Unexpected data before the TLS handshake', 'PROTOCOL')
    if (answer[0] !== 0x53 /* S */) {
      if (mode === 'preferred' && answer[0] === 0x4e /* N */) return
      throw new PgError('Server does not support TLS', 'TLS_UNAVAILABLE')
    }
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
      secure.once('error', (e: NodeJS.ErrnoException) => reject(new PgError(e.message, e.code ?? 'TLS')))
      plain.once('close', () => reject(this.failure ?? new PgError('TLS handshake failed', 'TLS')))
    })
    this.watch(this.socket)
    this.secure = true
  }

  private readonly onData = (chunk: Buffer): void => {
    try {
      for (const next of this.framer.push(chunk)) {
        if (this.waiter) {
          const { resolve } = this.waiter
          this.waiter = undefined
          resolve(next)
        } else {
          this.queue.push(next)
        }
      }
      // Backpressure: stop reading until the consumer catches up.
      if (this.queue.length > HIGH_WATER) this.socket.pause()
    } catch (error) {
      this.fail(error as Error)
    }
  }

  private async read(): Promise<PgMessage> {
    let next = this.queue.shift()
    if (this.socket.isPaused() && this.queue.length < HIGH_WATER / 2) this.socket.resume()
    if (!next) {
      if (this.failure) throw this.failure
      next = await new Promise<PgMessage>((resolve, reject) => (this.waiter = { resolve, reject }))
    }
    return next
  }

  private write(data: Buffer): void {
    if (this.failure) throw this.failure
    this.socket.write(data)
  }

  private async startup(): Promise<void> {
    this.socket.on('data', this.onData)
    this.write(startupMessage({
      user: this.config.user,
      database: this.config.database || 'postgres',
      client_encoding: 'UTF8',
      application_name: 'DevNex',
      DateStyle: 'ISO',
      bytea_output: 'hex',
    }))
    await this.authenticate()
    for (;;) {
      const { type, payload } = await this.read()
      if (type === 'Z') {
        this.status = String.fromCharCode(payload[0]!) as TxStatus
        return
      }
      if (type === 'E') throw parseError(payload)
      if (type === 'K' && payload.length >= 8) {
        this.processId = payload.readInt32BE(0)
        this.secret = Buffer.from(payload.subarray(4))
      }
      if (type === 'S') this.parameter(payload)
    }
  }

  private parameter(payload: Buffer): void {
    const [name, value] = payload.toString('utf8').split('\0')
    if (name === 'server_version') this.serverVersion = value ?? ''
  }

  private async authenticate(): Promise<void> {
    let scram: Scram | undefined
    let proven = false
    for (;;) {
      const { type, payload } = await this.read()
      if (type === 'E') throw parseError(payload)
      if (type === 'v') continue // protocol version negotiation
      if (type !== 'R' || payload.length < 4) throw new PgError('Unexpected authentication message', 'PROTOCOL')
      const method = payload.readInt32BE(0)
      const data = payload.subarray(4)
      if (method === 0) {
        // Once SCRAM has started, the server must finish proving itself before we trust it.
        if (scram && !proven) throw new PgError('The server skipped its SCRAM proof', 'AUTH')
        return
      }
      if (method === 3) {
        if (!this.secure) {
          throw new PgError('The server asked for a cleartext password. Enable TLS to send it.', 'AUTH_INSECURE')
        }
        this.write(message('p', cstring(this.config.password)))
      } else if (method === 5) {
        this.write(message('p', cstring(md5Password(this.config.user, this.config.password, data.subarray(0, 4)))))
      } else if (method === 10) {
        if (!data.toString('ascii').split('\0').includes('SCRAM-SHA-256')) {
          throw new PgError('The server offers no supported SASL mechanism', 'AUTH_PLUGIN')
        }
        scram = new Scram(this.config.password)
        const first = Buffer.from(scram.clientFirst(), 'utf8')
        const length = Buffer.alloc(4)
        length.writeInt32BE(first.length)
        this.write(message('p', cstring('SCRAM-SHA-256'), length, first))
      } else if (method === 11 && scram) {
        this.write(message('p', Buffer.from(await scram.clientFinal(data.toString('utf8')), 'utf8')))
      } else if (method === 12 && scram) {
        scram.verify(data.toString('utf8'))
        proven = true
      } else {
        throw new PgError(`Unsupported authentication method (${method})`, 'AUTH_PLUGIN')
      }
    }
  }

  private async lock(): Promise<() => void> {
    const previous = this.busy
    let release!: () => void
    this.busy = new Promise<void>((resolve) => (release = resolve))
    await previous
    return release
  }

  /** Streams one statement. Breaking out early drains the rest so the session stays usable. */
  async *stream(sql: string): AsyncGenerator<PgEvent, void, void> {
    const release = await this.lock()
    let done = false
    let source: AsyncGenerator<PgEvent, void, void> | undefined
    try {
      this.queue.length = 0
      this.write(extendedQuery(sql))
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

  // Always reads up to ReadyForQuery, so errors are thrown only once the session is idle again.
  private async *results(): AsyncGenerator<PgEvent, void, void> {
    const native = loadNative()
    let columns: Column[] = []
    let kinds = new Uint8Array()
    let error: Error | undefined
    for (;;) {
      const { type, payload } = await this.read()
      if (type === 'Z') {
        this.status = String.fromCharCode(payload[0]!) as TxStatus
        if (error) throw error
        return
      }
      if (type === 'E') {
        error ??= parseError(payload)
      } else if (type === 'T') {
        columns = parseRowDescription(payload)
        kinds = Uint8Array.from(columns, columnKind)
        yield { type: 'columns', columns }
      } else if (type === 'D') {
        yield { type: 'row', row: convert(native.decodePgRow(payload, kinds), columns) }
      } else if (type === 'C') {
        const tag = payload.toString('utf8').replace(/\0.*$/s, '')
        const changed = /^(?:INSERT \d+|UPDATE|DELETE|MERGE|COPY) (\d+)$/.exec(tag)
        yield { type: 'end', tag, affectedRows: changed?.[1] ?? '0' }
      } else if (type === 'S') {
        this.parameter(payload)
      } else if (type === 'G') {
        error = new PgError('COPY FROM STDIN is not supported yet', 'UNSUPPORTED')
        this.write(Buffer.concat([message('f', cstring('not supported')), message('S')]))
      } else if (type === 'H') {
        error = new PgError('COPY TO STDOUT is not supported yet', 'UNSUPPORTED')
      }
    }
  }

  /** Asks the server to interrupt the running statement, over a second socket. */
  async cancel(): Promise<void> {
    const canceller = new PgConnection(this.config)
    await canceller.bounded(async () => {
      await canceller.open()
      await new Promise<void>((resolve) => {
        canceller.socket.once('close', () => resolve())
        canceller.socket.on('data', () => {})
        canceller.socket.end(cancelRequest(this.processId, this.secret))
      })
    })
    canceller.destroy()
  }

  async close(): Promise<void> {
    if (!this.failure) {
      const release = await this.lock()
      if (!this.failure) this.socket.end(message('X'))
      release()
    }
    this.destroy()
  }
}

// Match the cell conventions of the other drivers.
function convert(row: Cell[], columns: Column[]): Cell[] {
  for (let i = 0; i < row.length; i++) {
    const cell = row[i]
    if (typeof cell !== 'string') continue
    const oid = columns[i]!.oid
    if (oid === 16) row[i] = cell === 't' ? 'true' : 'false'
    else if (oid === 17 && cell.startsWith('\\x')) row[i] = Buffer.from(cell.slice(2), 'hex')
  }
  return row
}
