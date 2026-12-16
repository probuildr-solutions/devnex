// SSH data types (RFC 4251 section 5). Every read is bounds-checked: the peer is untrusted.

export class SshError extends Error {
  constructor(message: string, readonly code = 'PROTOCOL') {
    super(message)
    this.name = 'SshError'
  }
}

export class Reader {
  private at = 0
  constructor(private readonly data: Buffer) {}

  get left(): number {
    return this.data.length - this.at
  }

  private take(count: number): Buffer {
    if (count > this.left) throw new SshError('Malformed SSH message')
    return this.data.subarray(this.at, (this.at += count))
  }

  byte = () => this.take(1)[0]!
  bool = () => this.byte() !== 0
  uint32 = () => this.take(4).readUInt32BE()
  uint64 = () => Number(this.take(8).readBigUInt64BE())
  bytes = (count: number) => this.take(count)
  string = () => this.take(this.uint32())
  text = () => this.string().toString('utf8')
  list = () => this.text().split(',').filter(Boolean)
  /** An mpint without its sign byte. */
  mpint = () => {
    const value = this.string()
    return value[0] === 0 ? value.subarray(1) : value
  }
  rest = () => this.take(this.left)
}

export function uint32(value: number): Buffer {
  const out = Buffer.allocUnsafe(4)
  out.writeUInt32BE(value >>> 0)
  return out
}

export function uint64(value: number): Buffer {
  const out = Buffer.allocUnsafe(8)
  out.writeBigUInt64BE(BigInt(value))
  return out
}

export const byte = (value: number) => Buffer.from([value])
export const bool = (value: boolean) => byte(value ? 1 : 0)

export function string(value: Buffer | string): Buffer {
  const data = typeof value === 'string' ? Buffer.from(value, 'utf8') : value
  return Buffer.concat([uint32(data.length), data])
}

export const list = (names: readonly string[]) => string(names.join(','))

/** An unsigned big-endian number as an mpint. */
export function mpint(value: Buffer): Buffer {
  let start = 0
  while (start < value.length && value[start] === 0) start++
  const trimmed = value.subarray(start)
  return string(trimmed.length && trimmed[0]! & 0x80 ? Buffer.concat([byte(0), trimmed]) : trimmed)
}

export const concat = (...parts: Buffer[]) => Buffer.concat(parts)
