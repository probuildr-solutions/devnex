// Server host keys: parsing, signature checks and fingerprints.
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto'
import { Reader, SshError } from './wire.ts'

export const HOST_KEY_ALGORITHMS = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512', 'rsa-sha2-256'] as const

export const fingerprint = (blob: Buffer) =>
  `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`

const b64 = (data: Buffer) => data.toString('base64url')

function publicKey(blob: Buffer): { type: string; key: KeyObject; size: number } {
  const reader = new Reader(blob)
  const type = reader.text()
  if (type === 'ssh-ed25519') {
    const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64(reader.string()) }, format: 'jwk' })
    return { type, key, size: 64 }
  }
  if (type === 'ecdsa-sha2-nistp256') {
    if (reader.text() !== 'nistp256') throw new SshError('Unsupported host key curve')
    const point = reader.string()
    if (point.length !== 65 || point[0] !== 4) throw new SshError('Malformed host key')
    const jwk = { kty: 'EC', crv: 'P-256', x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) }
    return { type, key: createPublicKey({ key: jwk, format: 'jwk' }), size: 64 }
  }
  if (type === 'ssh-rsa') {
    const e = reader.mpint()
    const n = reader.mpint()
    if (n.length < 256) throw new SshError('The server RSA key is shorter than 2048 bits', 'WEAK_HOST_KEY')
    return { type, key: createPublicKey({ key: { kty: 'RSA', e: b64(e), n: b64(n) }, format: 'jwk' }), size: n.length }
  }
  throw new SshError(`Unsupported host key type ${type}`)
}

const padded = (value: Buffer, size: number) => {
  if (value.length > size) throw new SshError('Malformed signature')
  return Buffer.concat([Buffer.alloc(size - value.length), value])
}

/** Throws unless `signature` is the key's signature over `data` with the negotiated algorithm. */
export function verifyHostSignature(algorithm: string, blob: Buffer, signature: Buffer, data: Buffer): void {
  const { type, key, size } = publicKey(blob)
  const reader = new Reader(signature)
  const signed = reader.text()
  const expected = algorithm.startsWith('rsa-') ? 'ssh-rsa' : algorithm
  if (signed !== algorithm || type !== expected) throw new SshError('Host key algorithm mismatch')
  const raw = reader.string()
  let valid: boolean
  try {
    if (type === 'ssh-ed25519') valid = verify(null, data, key, raw)
    else if (type === 'ssh-rsa') valid = verify(algorithm === 'rsa-sha2-512' ? 'sha512' : 'sha256', data, key, padded(raw, size))
    else {
      const parts = new Reader(raw)
      const rs = Buffer.concat([padded(parts.mpint(), 32), padded(parts.mpint(), 32)])
      valid = verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, rs)
    }
  } catch (error) {
    if (error instanceof SshError) throw error
    valid = false
  }
  if (!valid) throw new SshError('The server could not prove it holds its host key', 'HOST_KEY_SIGNATURE')
}
