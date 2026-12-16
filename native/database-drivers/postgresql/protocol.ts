// PostgreSQL frontend/backend protocol 3.0 messages and authentication.
import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

export const PROTOCOL_VERSION = 196608
export const SSL_REQUEST = 80877103
export const CANCEL_REQUEST = 80877102

export class PgError extends Error {
  constructor(
    message: string,
    /** SQLSTATE for server errors, otherwise a short reason. */
    readonly code: string,
  ) {
    super(message)
    this.name = 'PgError'
  }
}

const int32 = (value: number): Buffer => {
  const out = Buffer.alloc(4)
  out.writeInt32BE(value)
  return out
}
const int16 = (value: number): Buffer => {
  const out = Buffer.alloc(2)
  out.writeInt16BE(value)
  return out
}
export const cstring = (value: string): Buffer => {
  if (value.includes('\0')) throw new PgError('Text cannot contain a NUL character', 'INVALID_INPUT')
  return Buffer.from(`${value}\0`, 'utf8')
}

/** A typed message: one byte of type, then a length that includes itself. */
export function message(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts)
  return Buffer.concat([Buffer.from(type, 'ascii'), int32(body.length + 4), body])
}

export function startupMessage(parameters: Record<string, string>): Buffer {
  const body = Buffer.concat([
    int32(PROTOCOL_VERSION),
    ...Object.entries(parameters).flatMap(([k, v]) => [cstring(k), cstring(v)]),
    Buffer.from([0]),
  ])
  return Buffer.concat([int32(body.length + 4), body])
}

export const sslRequest = (): Buffer => Buffer.concat([int32(8), int32(SSL_REQUEST)])
export const cancelRequest = (processId: number, secret: Buffer): Buffer =>
  Buffer.concat([int32(12 + secret.length), int32(CANCEL_REQUEST), int32(processId), secret])

/**
 * Extended query protocol for a single statement. Unlike the simple protocol the server refuses
 * several statements here, so a confirmation shown for one statement cannot cover a hidden second one.
 */
export function extendedQuery(sql: string): Buffer {
  return Buffer.concat([
    message('P', cstring(''), cstring(sql), int16(0)),
    message('B', cstring(''), cstring(''), int16(0), int16(0), int16(0)),
    message('D', Buffer.from('P'), cstring('')),
    message('E', cstring(''), int32(0)),
    message('S'),
  ])
}

export function parseError(payload: Buffer): PgError {
  const fields: Record<string, string> = {}
  let pos = 0
  while (pos < payload.length && payload[pos] !== 0) {
    const key = String.fromCharCode(payload[pos]!)
    const end = payload.indexOf(0, pos + 1)
    if (end < 0) break
    fields[key] = payload.toString('utf8', pos + 1, end)
    pos = end + 1
  }
  const hint = fields.H ? ` Hint: ${fields.H}` : ''
  return new PgError(`${fields.M ?? 'Unknown server error'}${hint}`, fields.C ?? 'SERVER')
}

export interface Column {
  name: string
  oid: number
  typeName: string
}

const TYPE_NAMES: Record<number, string> = {
  16: 'bool', 17: 'bytea', 18: 'char', 19: 'name', 20: 'int8', 21: 'int2', 23: 'int4', 25: 'text',
  26: 'oid', 114: 'json', 142: 'xml', 700: 'float4', 701: 'float8', 790: 'money', 869: 'inet',
  1000: 'bool[]', 1007: 'int4[]', 1009: 'text[]', 1016: 'int8[]', 1042: 'bpchar', 1043: 'varchar',
  1082: 'date', 1083: 'time', 1114: 'timestamp', 1184: 'timestamptz', 1186: 'interval',
  1700: 'numeric', 2950: 'uuid', 3802: 'jsonb',
}
const NUMERIC_OIDS = new Set([21, 23, 26, 700, 701])

export function parseRowDescription(payload: Buffer): Column[] {
  const malformed = () => new PgError('Malformed row description', 'PROTOCOL')
  if (payload.length < 2) throw malformed()
  const count = payload.readUInt16BE(0)
  const columns: Column[] = []
  let pos = 2
  for (let i = 0; i < count; i++) {
    const end = payload.indexOf(0, pos)
    if (end < 0 || end + 19 > payload.length) throw malformed()
    const oid = payload.readUInt32BE(end + 7)
    columns.push({ name: payload.toString('utf8', pos, end), oid, typeName: TYPE_NAMES[oid] ?? `oid ${oid}` })
    pos = end + 19
  }
  return columns
}

/** Kind byte consumed by the native row decoder. int8 and numeric stay strings to keep precision. */
export const columnKind = (column: Column): number => (NUMERIC_OIDS.has(column.oid) ? 1 : 0)

export function md5Password(user: string, password: string, salt: Buffer): string {
  const inner = createHash('md5').update(password, 'utf8').update(user, 'utf8').digest('hex')
  return `md5${createHash('md5').update(inner).update(salt).digest('hex')}`
}

const derive = promisify(pbkdf2)
const hmac = (key: Buffer, data: string) => createHmac('sha256', key).update(data).digest()
const MAX_ITERATIONS = 1_000_000

/** SCRAM-SHA-256 (RFC 5802 and 7677) without channel binding. */
export class Scram {
  private serverSignature?: Buffer
  private readonly firstBare: string

  constructor(
    private readonly password: string,
    private readonly nonce = randomBytes(18).toString('base64'),
    user = '',
  ) {
    // PostgreSQL takes the user name from the startup message and ignores this one.
    this.firstBare = `n=${user},r=${nonce}`
  }

  clientFirst(): string {
    return `n,,${this.firstBare}`
  }

  async clientFinal(serverFirst: string): Promise<string> {
    const fields = Object.fromEntries(serverFirst.split(',').map((f) => [f[0], f.slice(2)]))
    const nonce = fields.r ?? ''
    const salt = Buffer.from(fields.s ?? '', 'base64')
    const iterations = Number(fields.i)
    if (!nonce.startsWith(this.nonce) || nonce.length <= this.nonce.length || !salt.length ||
        !Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
      throw new PgError('The server sent an invalid SCRAM challenge', 'AUTH')
    }
    // NFKC covers the common part of SASLprep.
    const salted = await derive(this.password.normalize('NFKC'), salt, iterations, 32, 'sha256')
    const clientKey = hmac(salted, 'Client Key')
    const storedKey = createHash('sha256').update(clientKey).digest()
    const withoutProof = `c=biws,r=${nonce}`
    const authMessage = `${this.firstBare},${serverFirst},${withoutProof}`
    const signature = hmac(storedKey, authMessage)
    const proof = Buffer.from(clientKey.map((byte, i) => byte ^ signature[i]!))
    this.serverSignature = hmac(hmac(salted, 'Server Key'), authMessage)
    return `${withoutProof},p=${proof.toString('base64')}`
  }

  /** Proves the server also knows the password. */
  verify(serverFinal: string): void {
    const value = Buffer.from(serverFinal.startsWith('v=') ? serverFinal.slice(2).split(',')[0]! : '', 'base64')
    if (!this.serverSignature || value.length !== this.serverSignature.length ||
        !timingSafeEqual(value, this.serverSignature)) {
      throw new PgError('The server failed to prove its identity', 'AUTH')
    }
  }
}
