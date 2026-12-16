// The binary packet protocol (RFC 4253 section 6) with AEAD or encrypt-then-MAC ciphers.
import {
  createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual,
  type CipherGCM, type DecipherGCM,
} from 'node:crypto'
import { SshError } from './wire.ts'

export const CIPHERS = ['aes256-gcm@openssh.com', 'aes128-gcm@openssh.com', 'aes256-ctr', 'aes128-ctr'] as const
export const MACS = ['hmac-sha2-256-etm@openssh.com', 'hmac-sha2-512-etm@openssh.com'] as const

const MAX_PACKET = 256 * 1024
const TAG = 16

export interface Keys {
  iv: Buffer
  key: Buffer
  mac: Buffer
}

export function sizes(cipher: string, mac: string) {
  const gcm = cipher.includes('gcm')
  return {
    key: cipher.startsWith('aes256') ? 32 : 16,
    iv: gcm ? 12 : 16,
    mac: gcm ? 0 : mac.includes('512') ? 64 : 32,
  }
}

interface Protection {
  block: number
  seal(sequence: number, length: Buffer, body: Buffer): Buffer
  /** Bytes after the body: the tag or MAC. */
  tail: number
  open(sequence: number, length: Buffer, body: Buffer, tail: Buffer): Buffer
}

function gcm(cipher: string, keys: Keys): Protection {
  const algorithm = cipher.startsWith('aes256') ? 'aes-256-gcm' : 'aes-128-gcm'
  const nonce = Buffer.from(keys.iv)
  // RFC 5647: the last eight bytes of the nonce count packets.
  const advance = () => nonce.writeBigUInt64BE(BigInt.asUintN(64, nonce.readBigUInt64BE(4) + 1n), 4)
  return {
    block: 16,
    tail: TAG,
    seal(_sequence, length, body) {
      const c = createCipheriv(algorithm, keys.key, nonce) as CipherGCM
      c.setAAD(length)
      const out = Buffer.concat([length, c.update(body), c.final(), c.getAuthTag()])
      advance()
      return out
    },
    open(_sequence, length, body, tail) {
      const d = createDecipheriv(algorithm, keys.key, nonce, { authTagLength: TAG }) as DecipherGCM
      d.setAAD(length)
      d.setAuthTag(tail)
      try {
        const out = Buffer.concat([d.update(body), d.final()])
        advance()
        return out
      } catch {
        throw new SshError('A packet failed authentication', 'INTEGRITY')
      }
    },
  }
}

function ctrThenMac(cipher: string, mac: string, keys: Keys, decrypt: boolean): Protection {
  const algorithm = cipher.startsWith('aes256') ? 'aes-256-ctr' : 'aes-128-ctr'
  const stream = (decrypt ? createDecipheriv : createCipheriv)(algorithm, keys.key, keys.iv)
  const hash = mac.includes('512') ? 'sha512' : 'sha256'
  const tag = (sequence: number, length: Buffer, encrypted: Buffer) => {
    const number = Buffer.allocUnsafe(4)
    number.writeUInt32BE(sequence)
    return createHmac(hash, keys.mac).update(number).update(length).update(encrypted).digest()
  }
  return {
    block: 16,
    tail: hash === 'sha512' ? 64 : 32,
    seal(sequence, length, body) {
      const encrypted = stream.update(body)
      return Buffer.concat([length, encrypted, tag(sequence, length, encrypted)])
    },
    open(sequence, length, body, tail) {
      if (!timingSafeEqual(tag(sequence, length, body), tail)) {
        throw new SshError('A packet failed authentication', 'INTEGRITY')
      }
      return stream.update(body)
    },
  }
}

export const protection = (cipher: string, mac: string, keys: Keys, decrypt: boolean): Protection =>
  cipher.includes('gcm') ? gcm(cipher, keys) : ctrThenMac(cipher, mac, keys, decrypt)

/** One direction of the connection. */
export class PacketStream {
  sequence = 0
  private cipher?: Protection
  private buffer: Buffer = Buffer.alloc(0)
  private length?: number

  protect(cipher: Protection, resetSequence: boolean): void {
    this.cipher = cipher
    if (resetSequence) this.sequence = 0
  }

  encode(payload: Buffer): Buffer {
    const block = this.cipher?.block ?? 8
    // Protected packets leave the length field out of the alignment.
    const aligned = (this.cipher ? 1 : 5) + payload.length
    let padding = block - (aligned % block)
    if (padding < 4) padding += block
    const length = Buffer.allocUnsafe(4)
    length.writeUInt32BE(1 + payload.length + padding)
    const body = Buffer.concat([Buffer.from([padding]), payload, randomBytes(padding)])
    const out = this.cipher ? this.cipher.seal(this.sequence, length, body) : Buffer.concat([length, body])
    this.sequence = (this.sequence + 1) >>> 0
    return out
  }

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
  }

  /** The next payload, or undefined until more bytes arrive. */
  next(): Buffer | undefined {
    if (this.length === undefined) {
      if (this.buffer.length < 4) return undefined
      const length = this.buffer.readUInt32BE()
      const aligned = this.cipher ? length : length + 4
      if (length < 5 || length > MAX_PACKET || aligned % (this.cipher?.block ?? 8) !== 0) {
        throw new SshError('Invalid SSH packet length')
      }
      this.length = length
    }
    const tail = this.cipher?.tail ?? 0
    const total = 4 + this.length + tail
    if (this.buffer.length < total) return undefined
    const head = this.buffer.subarray(0, 4)
    const body = this.buffer.subarray(4, 4 + this.length)
    const plain = this.cipher
      ? this.cipher.open(this.sequence, head, body, this.buffer.subarray(4 + this.length, total))
      : body
    this.buffer = this.buffer.subarray(total)
    this.length = undefined
    this.sequence = (this.sequence + 1) >>> 0
    const padding = plain[0]!
    if (padding < 4 || padding + 1 >= plain.length) throw new SshError('Invalid SSH padding')
    return Buffer.from(plain.subarray(1, plain.length - padding))
  }
}
