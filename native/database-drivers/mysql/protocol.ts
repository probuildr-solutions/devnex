// MySQL client/server protocol structures (protocol 4.1).
import { createHash, publicEncrypt, constants } from 'node:crypto'

export const Cap = {
  LONG_PASSWORD: 0x1,
  LONG_FLAG: 0x4,
  CONNECT_WITH_DB: 0x8,
  PROTOCOL_41: 0x200,
  SSL: 0x800,
  TRANSACTIONS: 0x2000,
  SECURE_CONNECTION: 0x8000,
  MULTI_RESULTS: 0x20000,
  PLUGIN_AUTH: 0x80000,
  PLUGIN_AUTH_LENENC_DATA: 0x200000,
  DEPRECATE_EOF: 0x1000000,
} as const

export const Command = { QUIT: 0x01, INIT_DB: 0x02, QUERY: 0x03, PING: 0x0e } as const
export const SERVER_MORE_RESULTS_EXISTS = 0x0008
export const UTF8MB4_GENERAL_CI = 45
const BINARY_CHARSET = 63

export class MySqlError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly errno = 0,
    readonly sqlState = '',
  ) {
    super(message)
    this.name = 'MySqlError'
  }
}

export class Reader {
  pos = 0
  constructor(readonly buf: Buffer) {}

  private need(n: number): number {
    const at = this.pos
    if (n < 0 || at + n > this.buf.length) throw new MySqlError('Malformed packet from server', 'PROTOCOL')
    this.pos = at + n
    return at
  }
  u8(): number { return this.buf.readUInt8(this.need(1)) }
  u16(): number { return this.buf.readUInt16LE(this.need(2)) }
  u32(): number { return this.buf.readUInt32LE(this.need(4)) }
  bytes(n: number): Buffer { const at = this.need(n); return this.buf.subarray(at, at + n) }
  skip(n: number): void { this.need(n) }
  rest(): Buffer { return this.bytes(this.buf.length - this.pos) }
  get remaining(): number { return this.buf.length - this.pos }

  nullTerminated(): string {
    const end = this.buf.indexOf(0, this.pos)
    if (end < 0) throw new MySqlError('Malformed packet from server', 'PROTOCOL')
    const value = this.buf.toString('utf8', this.pos, end)
    this.pos = end + 1
    return value
  }

  lengthInt(): bigint {
    const first = this.u8()
    if (first < 0xfb) return BigInt(first)
    if (first === 0xfc) return BigInt(this.u16())
    if (first === 0xfd) return BigInt(this.u16() | (this.u8() << 16))
    if (first === 0xfe) return this.buf.readBigUInt64LE(this.need(8))
    throw new MySqlError('Malformed packet from server', 'PROTOCOL')
  }

  lengthString(): string {
    return this.bytes(Number(this.lengthInt())).toString('utf8')
  }
}

export interface Greeting {
  serverVersion: string
  threadId: number
  capabilities: number
  scramble: Buffer
  authPlugin: string
}

export function parseGreeting(payload: Buffer): Greeting {
  if (payload[0] === 0xff) throw parseError(payload)
  const r = new Reader(payload)
  if (r.u8() !== 10) throw new MySqlError('Unsupported protocol version', 'PROTOCOL')
  const serverVersion = r.nullTerminated()
  const threadId = r.u32()
  const part1 = r.bytes(8)
  r.skip(1)
  let capabilities = r.u16()
  r.skip(1 + 2)
  capabilities = (capabilities | (r.u16() << 16)) >>> 0
  const authLength = r.u8()
  r.skip(10)
  const part2 = r.bytes(Math.min(Math.max(13, authLength - 8), r.remaining))
  // Both parts form a 20 byte scramble followed by a NUL.
  const scramble = Buffer.concat([part1, part2]).subarray(0, 20)
  let authPlugin = 'mysql_native_password'
  if (capabilities & Cap.PLUGIN_AUTH && r.remaining > 0) {
    authPlugin = r.rest().toString('utf8').replace(/\0.*$/s, '')
  }
  return { serverVersion, threadId, capabilities, scramble, authPlugin }
}

export function parseError(payload: Buffer): MySqlError {
  const r = new Reader(payload)
  r.skip(1)
  const errno = r.u16()
  let sqlState = ''
  if (payload[r.pos] === 0x23) {
    r.skip(1)
    sqlState = r.bytes(5).toString('ascii')
  }
  return new MySqlError(r.rest().toString('utf8'), 'SERVER', errno, sqlState)
}

export interface OkInfo {
  affectedRows: string
  insertId: string
  status: number
  warnings: number
}

export function parseOk(payload: Buffer): OkInfo {
  const r = new Reader(payload)
  r.skip(1)
  const affectedRows = r.lengthInt().toString()
  const insertId = r.lengthInt().toString()
  const status = r.u16()
  const warnings = r.u16()
  return { affectedRows, insertId, status, warnings }
}

export function parseEof(payload: Buffer): { warnings: number; status: number } {
  const r = new Reader(payload)
  r.skip(1)
  return { warnings: r.u16(), status: r.u16() }
}

export interface Column {
  name: string
  table: string
  type: number
  typeName: string
  binary: boolean
}

const TYPE_NAMES: Record<number, string> = {
  0: 'decimal', 1: 'tinyint', 2: 'smallint', 3: 'int', 4: 'float', 5: 'double', 6: 'null',
  7: 'timestamp', 8: 'bigint', 9: 'mediumint', 10: 'date', 11: 'time', 12: 'datetime', 13: 'year',
  15: 'varchar', 16: 'bit', 245: 'json', 246: 'decimal', 247: 'enum', 248: 'set', 249: 'tinyblob',
  250: 'mediumblob', 251: 'longblob', 252: 'blob', 253: 'varchar', 254: 'char', 255: 'geometry',
}
const NUMERIC_TYPES = new Set([1, 2, 3, 4, 5, 9, 13])
const BINARY_CAPABLE = new Set([15, 16, 249, 250, 251, 252, 253, 254, 255])

export function parseColumn(payload: Buffer): Column {
  const r = new Reader(payload)
  r.lengthString() // catalog
  r.lengthString() // schema
  const table = r.lengthString()
  r.lengthString() // original table
  const name = r.lengthString()
  r.lengthString() // original name
  r.lengthInt() // length of fixed fields
  const charset = r.u16()
  r.skip(4)
  const type = r.u8()
  const binary = type === 16 || type === 255 || (charset === BINARY_CHARSET && BINARY_CAPABLE.has(type))
  return { name, table, type, typeName: TYPE_NAMES[type] ?? `type ${type}`, binary }
}

/** Kind byte consumed by the native row decoder. BIGINT and DECIMAL stay strings to keep precision. */
export function columnKind(column: Column): number {
  if (NUMERIC_TYPES.has(column.type)) return 1
  return column.binary ? 2 : 0
}

function hash(algorithm: 'sha1' | 'sha256', ...parts: Buffer[]): Buffer {
  const h = createHash(algorithm)
  for (const part of parts) h.update(part)
  return h.digest()
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length)
  for (let i = 0; i < a.length; i++) out[i] = a[i]! ^ b[i % b.length]!
  return out
}

export function authResponse(plugin: string, password: string, scramble: Buffer): Buffer {
  if (plugin !== 'mysql_native_password' && plugin !== 'caching_sha2_password') {
    throw new MySqlError(`Unsupported authentication plugin: ${plugin}`, 'AUTH_PLUGIN')
  }
  if (!password) return Buffer.alloc(0)
  const pw = Buffer.from(password, 'utf8')
  if (plugin === 'mysql_native_password') {
    const stage1 = hash('sha1', pw)
    return xor(stage1, hash('sha1', scramble, hash('sha1', stage1)))
  }
  const stage1 = hash('sha256', pw)
  return xor(stage1, hash('sha256', hash('sha256', stage1), scramble))
}

export function rsaEncryptPassword(password: string, scramble: Buffer, publicKeyPem: string): Buffer {
  const plain = Buffer.from(`${password}\0`, 'utf8')
  return publicEncrypt({ key: publicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING }, xor(plain, scramble))
}
