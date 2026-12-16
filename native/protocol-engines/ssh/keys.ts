// Private key files: OpenSSH's own format (unencrypted) and PEM / PKCS#8.
import { createPrivateKey, createPublicKey, sign, type KeyObject } from 'node:crypto'
import * as w from './wire.ts'
import { Reader, SshError } from './wire.ts'

export interface Identity {
  /** Signature algorithms to try, best first. */
  algorithms: string[]
  publicBlob: Buffer
  sign(algorithm: string, data: Buffer): Buffer
}

const b64 = (data: Buffer) => data.toString('base64url')
const big = (data: Buffer) => BigInt(`0x${data.toString('hex') || '0'}`)
const bytes = (value: bigint) => {
  const hex = value.toString(16)
  return Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex')
}

function fromOpenSsh(text: string): KeyObject {
  const body = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END/.exec(text)?.[1]
  const data = Buffer.from(body ?? '', 'base64')
  if (!data.subarray(0, 15).equals(Buffer.from('openssh-key-v1\0'))) throw new SshError('Unrecognised key file', 'KEY')
  const outer = new Reader(data.subarray(15))
  if (outer.text() !== 'none') {
    // Decrypting these needs bcrypt, which node:crypto does not provide.
    throw new SshError(
      'Passphrase-protected OpenSSH keys are not supported yet. Use a PEM or PKCS#8 key, or one without a passphrase',
      'KEY_ENCRYPTED',
    )
  }
  outer.string()
  outer.string()
  if (outer.uint32() !== 1) throw new SshError('Key files with several keys are not supported', 'KEY')
  outer.string()
  const inner = new Reader(outer.string())
  if (inner.uint32() !== inner.uint32()) throw new SshError('The key file is damaged', 'KEY')
  const type = inner.text()
  if (type === 'ssh-ed25519') {
    const x = inner.string()
    const d = inner.string().subarray(0, 32)
    return createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64(x), d: b64(d) }, format: 'jwk' })
  }
  if (type === 'ecdsa-sha2-nistp256') {
    inner.string()
    const point = inner.string()
    const d = inner.mpint()
    const jwk = {
      kty: 'EC', crv: 'P-256', x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)),
      d: b64(Buffer.concat([Buffer.alloc(32 - d.length), d])),
    }
    return createPrivateKey({ key: jwk, format: 'jwk' })
  }
  if (type === 'ssh-rsa') {
    const [n, e, d, iqmp, p, q] = Array.from({ length: 6 }, () => inner.mpint()) as [Buffer, Buffer, Buffer, Buffer, Buffer, Buffer]
    const jwk = {
      kty: 'RSA', n: b64(n), e: b64(e), d: b64(d), p: b64(p), q: b64(q), qi: b64(iqmp),
      dp: b64(bytes(big(d) % (big(p) - 1n))), dq: b64(bytes(big(d) % (big(q) - 1n))),
    }
    return createPrivateKey({ key: jwk, format: 'jwk' })
  }
  throw new SshError(`Unsupported key type ${type}`, 'KEY')
}

export function loadIdentity(file: Buffer, passphrase?: string): Identity {
  const text = file.toString('utf8')
  let key: KeyObject
  try {
    key = text.includes('BEGIN OPENSSH PRIVATE KEY')
      ? fromOpenSsh(text)
      : createPrivateKey({ key: text, format: 'pem', passphrase })
  } catch (error) {
    if (error instanceof SshError) throw error
    // Never include file contents in the message.
    throw new SshError('Could not read the private key: wrong passphrase or unsupported format', 'KEY')
  }
  const jwk = createPublicKey(key).export({ format: 'jwk' })
  const part = (value?: string) => Buffer.from(value ?? '', 'base64url')

  if (key.asymmetricKeyType === 'ed25519') {
    return {
      algorithms: ['ssh-ed25519'],
      publicBlob: w.concat(w.string('ssh-ed25519'), w.string(part(jwk.x))),
      sign: (algorithm, data) => w.concat(w.string(algorithm), w.string(sign(null, data, key))),
    }
  }
  if (key.asymmetricKeyType === 'ec' && jwk.crv === 'P-256') {
    const point = Buffer.concat([Buffer.from([4]), part(jwk.x), part(jwk.y)])
    return {
      algorithms: ['ecdsa-sha2-nistp256'],
      publicBlob: w.concat(w.string('ecdsa-sha2-nistp256'), w.string('nistp256'), w.string(point)),
      sign: (algorithm, data) => {
        const rs = sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' })
        return w.concat(w.string(algorithm), w.string(w.concat(w.mpint(rs.subarray(0, 32)), w.mpint(rs.subarray(32)))))
      },
    }
  }
  if (key.asymmetricKeyType === 'rsa') {
    return {
      algorithms: ['rsa-sha2-512', 'rsa-sha2-256'],
      publicBlob: w.concat(w.string('ssh-rsa'), w.mpint(part(jwk.e)), w.mpint(part(jwk.n))),
      sign: (algorithm, data) =>
        w.concat(w.string(algorithm), w.string(sign(algorithm === 'rsa-sha2-512' ? 'sha512' : 'sha256', data, key))),
    }
  }
  throw new SshError('Unsupported key type: use Ed25519, ECDSA P-256 or RSA', 'KEY')
}
