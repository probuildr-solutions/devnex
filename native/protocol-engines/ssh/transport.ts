// SSH transport layer (RFC 4253, 5656, 8731) with strict key exchange against Terrapin.
import { createECDH, createHash, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes } from 'node:crypto'
import type net from 'node:net'
import { fingerprint, HOST_KEY_ALGORITHMS, verifyHostSignature } from './hostkey.ts'
import { CIPHERS, MACS, PacketStream, protection, sizes, type Keys } from './packets.ts'
import * as w from './wire.ts'
import { Reader, SshError } from './wire.ts'

export const MSG = {
  disconnect: 1, ignore: 2, unimplemented: 3, debug: 4, serviceRequest: 5, serviceAccept: 6, extInfo: 7,
  kexInit: 20, newKeys: 21, kexEcdhInit: 30, kexEcdhReply: 31,
} as const

const VERSION = 'SSH-2.0-DevNex_0.1'
const KEX = ['curve25519-sha256', 'curve25519-sha256@libssh.org', 'ecdh-sha2-nistp256']
const REKEY_BYTES = 1024 ** 3

export interface KnownHostKey {
  algorithm: string
  fingerprint: string
}

export interface TransportOptions {
  /** The host key recorded for this server, if any. */
  knownHostKey?: KnownHostKey
  /** Traffic after which new keys are negotiated. */
  rekeyBytes?: number
}

/** Thrown before anything secret is sent when the host key is new or has changed. */
export class HostKeyError extends SshError {
  constructor(code: 'UNKNOWN_HOST_KEY' | 'HOST_KEY_MISMATCH', readonly hostKey: KnownHostKey) {
    super(
      code === 'UNKNOWN_HOST_KEY'
        ? `The server is not known yet. Its ${hostKey.algorithm} key is ${hostKey.fingerprint}`
        : `The server's host key changed to ${hostKey.fingerprint}. This can mean someone is intercepting the connection`,
      code,
    )
  }
}

interface Exchange {
  clientInit: Buffer
  serverInit?: Buffer
  secret?: (serverPublic: Buffer) => Buffer
  clientPublic?: Buffer
  chosen?: { kex: string; hostKey: string; cipherOut: string; cipherIn: string; macOut: string; macIn: string; skip: boolean }
  incoming?: Keys
}

export class Transport {
  private readonly inbound = new PacketStream()
  private readonly outbound = new PacketStream()
  private readonly queue: Buffer[] = []
  private exchange?: Exchange
  private banner: Buffer = Buffer.alloc(0)
  private serverVersion?: string
  private strict = false
  private traffic = 0
  private closed = false
  private hostKey?: KnownHostKey
  sessionId?: Buffer
  /** Completed key exchanges. */
  exchanges = 0
  onMessage: (type: number, reader: Reader) => void = () => {}
  onClose: (error: Error) => void = () => {}
  private ready?: { resolve(): void; reject(error: Error): void }

  constructor(private readonly socket: net.Socket, private readonly options: TransportOptions = {}) {}

  /** Exchanges versions and keys. Resolves once the connection is encrypted. */
  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ready = { resolve, reject }
      this.socket.on('data', (chunk) => this.receive(chunk))
      this.socket.on('error', (e: NodeJS.ErrnoException) => this.fail(new SshError(e.message, e.code ?? 'NETWORK')))
      this.socket.on('close', () => this.fail(new SshError('The server closed the connection', 'CONNECTION_LOST')))
      this.socket.write(`${VERSION}\r\n`)
    })
  }

  send(payload: Buffer): void {
    if (this.closed) return
    // Only transport messages may be sent during a key exchange.
    const type = payload[0]!
    if (this.exchange && type >= 50) {
      this.queue.push(payload)
      return
    }
    this.write(payload)
    this.traffic += payload.length
    if (this.traffic > (this.options.rekeyBytes ?? REKEY_BYTES) && !this.exchange && this.sessionId) this.beginExchange()
  }

  get backlog(): number {
    return this.socket.writableLength
  }

  private write(payload: Buffer): void {
    this.socket.write(this.outbound.encode(payload))
  }

  close(): void {
    if (this.closed) return
    if (this.sessionId) this.write(w.concat(w.byte(MSG.disconnect), w.uint32(11), w.string('Closed'), w.string('')))
    this.fail(new SshError('Disconnected', 'CLOSED'))
    this.socket.end()
  }

  fail(error: Error): void {
    if (this.closed) return
    this.closed = true
    this.socket.destroySoon()
    if (this.ready) this.ready.reject(error)
    this.ready = undefined
    this.onClose(error)
  }

  private receive(chunk: Buffer): void {
    if (this.closed) return
    try {
      if (this.serverVersion === undefined) {
        this.banner = Buffer.concat([this.banner, chunk])
        chunk = this.readVersion()
        if (this.serverVersion === undefined) return
      }
      this.traffic += chunk.length
      this.inbound.push(chunk)
      for (let payload = this.inbound.next(); payload && !this.closed; payload = this.inbound.next()) {
        this.handle(payload)
      }
    } catch (error) {
      this.fail(error as Error)
    }
  }

  /** Servers may send other lines before the version string. */
  private readVersion(): Buffer {
    for (;;) {
      const end = this.banner.indexOf(10)
      if (end < 0) {
        if (this.banner.length > 16 * 1024) throw new SshError('Not an SSH server')
        return Buffer.alloc(0)
      }
      const line = this.banner.subarray(0, end).toString('latin1').replace(/\r$/, '')
      this.banner = this.banner.subarray(end + 1)
      if (!line.startsWith('SSH-')) {
        if (this.banner.length > 16 * 1024) throw new SshError('Not an SSH server')
        continue
      }
      if (!/^SSH-(2\.0|1\.99)-/.test(line) || line.length > 255) throw new SshError('The server does not speak SSH 2')
      this.serverVersion = line
      const rest = this.banner
      this.banner = Buffer.alloc(0)
      this.beginExchange()
      return rest
    }
  }

  private beginExchange(): void {
    const first = !this.sessionId
    const preferred = this.options.knownHostKey?.algorithm
    // Ask for the recorded key type first so a server with several keys presents the same one.
    const hostKeys = [...HOST_KEY_ALGORITHMS].sort((a, b) => Number(b === preferred) - Number(a === preferred))
    const clientInit = w.concat(
      w.byte(MSG.kexInit), randomBytes(16),
      w.list(first ? [...KEX, 'ext-info-c', 'kex-strict-c-v00@openssh.com'] : KEX),
      w.list(hostKeys), w.list(CIPHERS), w.list(CIPHERS), w.list(MACS), w.list(MACS),
      w.list(['none']), w.list(['none']), w.list([]), w.list([]), w.bool(false), w.uint32(0),
    )
    this.exchange = { clientInit }
    this.traffic = 0
    this.write(clientInit)
  }

  private handle(payload: Buffer): void {
    const type = payload[0]!
    const reader = new Reader(payload.subarray(1))
    const initial = !this.sessionId
    if (type === MSG.disconnect) {
      reader.uint32()
      return this.fail(new SshError(`Server disconnected: ${reader.text().slice(0, 300)}`, 'CONNECTION_LOST'))
    }
    // Strict key exchange: nothing unexpected may appear before the first NEWKEYS.
    if (initial && this.strict && ![MSG.kexInit, MSG.kexEcdhReply, MSG.newKeys].includes(type as 20)) {
      throw new SshError('Unexpected message during key exchange', 'INTEGRITY')
    }
    if (type === MSG.ignore || type === MSG.debug || type === MSG.unimplemented || type === MSG.extInfo) return
    if (type === MSG.kexInit) return this.negotiate(payload, reader)
    if (type === MSG.kexEcdhReply) return this.finishExchange(reader)
    if (type === MSG.newKeys) return this.switchKeys()
    if (this.sessionId === undefined) throw new SshError('Message received before encryption')
    this.onMessage(type, reader)
  }

  private negotiate(payload: Buffer, reader: Reader): void {
    const initial = !this.sessionId
    if (!this.exchange) this.beginExchange()
    const exchange = this.exchange!
    if (exchange.serverInit) throw new SshError('Unexpected key exchange message')
    exchange.serverInit = payload
    reader.bytes(16)
    const [kex, hostKey, cipherOut, cipherIn, macOut, macIn, compOut, compIn] = Array.from({ length: 8 }, () => reader.list())
    reader.list()
    reader.list()
    const guessed = reader.bool()
    if (initial && kex!.includes('kex-strict-s-v00@openssh.com')) {
      this.strict = true
      // KEXINIT must have been the very first packet.
      if (this.inbound.sequence !== 1) throw new SshError('Unexpected message before key exchange', 'INTEGRITY')
    }
    const pick = (ours: readonly string[], theirs: string[], what: string) => {
      const found = ours.find((name) => theirs.includes(name))
      if (!found) throw new SshError(`No ${what} in common with the server`, 'ALGORITHMS')
      return found
    }
    const preferred = this.options.knownHostKey?.algorithm
    const hostKeys = [...HOST_KEY_ALGORITHMS].sort((a, b) => Number(b === preferred) - Number(a === preferred))
    const chosenKex = pick(KEX, kex!, 'key exchange')
    const chosenHost = pick(hostKeys, hostKey!, 'host key type')
    const cipherO = pick(CIPHERS, cipherOut!, 'cipher')
    const cipherI = pick(CIPHERS, cipherIn!, 'cipher')
    pick(['none'], compOut!, 'compression')
    pick(['none'], compIn!, 'compression')
    exchange.chosen = {
      kex: chosenKex, hostKey: chosenHost, cipherOut: cipherO, cipherIn: cipherI,
      macOut: cipherO.includes('gcm') ? '' : pick(MACS, macOut!, 'MAC'),
      macIn: cipherI.includes('gcm') ? '' : pick(MACS, macIn!, 'MAC'),
      // A wrongly guessed first packet must be discarded.
      skip: guessed && (kex![0] !== chosenKex || hostKey![0] !== chosenHost),
    }

    if (chosenKex.startsWith('curve25519')) {
      const { publicKey, privateKey } = generateKeyPairSync('x25519')
      exchange.clientPublic = Buffer.from(publicKey.export({ format: 'jwk' }).x!, 'base64url')
      exchange.secret = (server) =>
        diffieHellman({
          privateKey,
          publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: server.toString('base64url') }, format: 'jwk' }),
        })
    } else {
      const ecdh = createECDH('prime256v1')
      exchange.clientPublic = ecdh.generateKeys()
      exchange.secret = (server) => ecdh.computeSecret(server)
    }
    this.write(w.concat(w.byte(MSG.kexEcdhInit), w.string(exchange.clientPublic)))
  }

  private finishExchange(reader: Reader): void {
    const exchange = this.exchange
    if (!exchange?.chosen) throw new SshError('Unexpected key exchange reply')
    if (exchange.chosen.skip) {
      exchange.chosen.skip = false
      return
    }
    if (exchange.incoming) throw new SshError('Unexpected key exchange reply')
    const { chosen } = exchange
    const hostBlob = reader.string()
    const serverPublic = reader.string()
    const signature = reader.string()
    let secret: Buffer
    try {
      secret = exchange.secret!(serverPublic)
    } catch {
      throw new SshError('The server sent an invalid key exchange value')
    }
    const k = w.mpint(secret)
    const hash = createHash('sha256')
      .update(w.concat(
        w.string(VERSION), w.string(this.serverVersion!), w.string(exchange.clientInit), w.string(exchange.serverInit!),
        w.string(hostBlob), w.string(exchange.clientPublic!), w.string(serverPublic), k,
      ))
      .digest()
    verifyHostSignature(chosen.hostKey, hostBlob, signature, hash)

    const presented = { algorithm: chosen.hostKey, fingerprint: fingerprint(hostBlob) }
    const expected = this.sessionId ? this.hostKey : this.options.knownHostKey
    if (!expected) throw new HostKeyError('UNKNOWN_HOST_KEY', presented)
    if (expected.fingerprint !== presented.fingerprint) throw new HostKeyError('HOST_KEY_MISMATCH', presented)
    this.hostKey = presented

    const sessionId = this.sessionId ?? hash
    this.sessionId = sessionId
    const derive = (letter: string, length: number) => {
      let out = createHash('sha256').update(k).update(hash).update(letter).update(sessionId).digest()
      while (out.length < length) {
        out = Buffer.concat([out, createHash('sha256').update(k).update(hash).update(out).digest()])
      }
      return out.subarray(0, length)
    }
    const keys = (cipher: string, mac: string, iv: string, key: string, macLetter: string): Keys => {
      const size = sizes(cipher, mac)
      return { iv: derive(iv, size.iv), key: derive(key, size.key), mac: derive(macLetter, size.mac) }
    }
    const outgoing = keys(chosen.cipherOut, chosen.macOut, 'A', 'C', 'E')
    exchange.incoming = keys(chosen.cipherIn, chosen.macIn, 'B', 'D', 'F')
    this.write(w.byte(MSG.newKeys))
    this.outbound.protect(protection(chosen.cipherOut, chosen.macOut, outgoing, false), this.strict)
  }

  private switchKeys(): void {
    const exchange = this.exchange
    if (!exchange?.incoming) throw new SshError('Unexpected NEWKEYS')
    const { chosen, incoming } = exchange
    this.inbound.protect(protection(chosen!.cipherIn, chosen!.macIn, incoming, true), this.strict)
    this.exchange = undefined
    this.exchanges++
    for (const payload of this.queue.splice(0)) this.send(payload)
    this.ready?.resolve()
    this.ready = undefined
  }
}
