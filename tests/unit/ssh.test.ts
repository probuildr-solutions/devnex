// What can be checked without a server. tests/integration/ssh.test.ts covers the protocol itself.
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSshServices, safeName, type SshDeps } from '../../apps/desktop/main/ssh-services.ts'
import { SshClient } from '../../native/protocol-engines/ssh/client.ts'
import { loadIdentity } from '../../native/protocol-engines/ssh/keys.ts'
import { CIPHERS, MACS, PacketStream, protection, sizes } from '../../native/protocol-engines/ssh/packets.ts'
import type { KnownHostKey } from '../../native/protocol-engines/ssh/transport.ts'
import * as w from '../../native/protocol-engines/ssh/wire.ts'
import type { Server, Tunnel } from '../../packages/contracts/ssh.ts'
import { JsonStore } from '../../packages/core/profile-store.ts'

describe('wire', () => {
  it('writes mpints with a sign byte only when needed', () => {
    expect([...w.mpint(Buffer.from([0, 0, 0x7f]))]).toEqual([0, 0, 0, 1, 0x7f])
    expect([...w.mpint(Buffer.from([0x80]))]).toEqual([0, 0, 0, 2, 0, 0x80])
  })

  it('refuses to read past the end', () => {
    expect(() => new w.Reader(Buffer.from([0, 0, 0, 9, 1])).string()).toThrow('Malformed')
  })
})

const pair = (cipher: string, mac: string) => {
  const size = sizes(cipher, mac)
  const keys = { iv: randomBytes(size.iv), key: randomBytes(size.key), mac: randomBytes(size.mac) }
  const out = new PacketStream()
  const back = new PacketStream()
  out.protect(protection(cipher, mac, keys, false), true)
  back.protect(protection(cipher, mac, keys, true), true)
  return { out, back }
}
const suites = CIPHERS.flatMap((c) => (c.includes('gcm') ? [[c, '']] : MACS.map((m) => [c, m]))) as [string, string][]

describe('packets', () => {
  it.each(suites)('round-trips with %s %s, split anywhere', (cipher, mac) => {
    const { out, back } = pair(cipher, mac)
    const sent = [1, 15, 16, 17, 4000].map((n) => randomBytes(n))
    const got: Buffer[] = []
    for (const byte of Buffer.concat(sent.map((p) => out.encode(p)))) {
      back.push(Buffer.from([byte]))
      for (let p = back.next(); p; p = back.next()) got.push(p)
    }
    expect(got).toEqual(sent)
  })

  it.each(suites)('detects tampering with %s %s', (cipher, mac) => {
    const { out, back } = pair(cipher, mac)
    const wire = out.encode(Buffer.from('payload'))
    wire[6]! ^= 1
    back.push(wire)
    expect(() => back.next()).toThrow('authentication')
  })

  it('rejects absurd lengths before buffering them', () => {
    const stream = new PacketStream()
    stream.push(Buffer.from([255, 255, 255, 255]))
    expect(() => stream.next()).toThrow('length')
  })
})

describe('transport against a hostile server', () => {
  let server: net.Server
  afterEach(() => server.close())
  const connect = async (greeting: Buffer | string) => {
    server = net.createServer((s) => (s.on('error', () => {}), s.end(greeting)))
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    return SshClient.connect({ host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, username: 'u', password: 'p' })
  }

  it.each([
    ['not SSH', 'HTTP/1.1 200 OK\r\n\r\n', /closed|SSH/],
    ['SSH 1', 'SSH-1.5-old\r\n', /SSH 2/],
    ['endless banner', 'x'.repeat(40_000), /Not an SSH server/],
    ['garbage after the version', Buffer.concat([Buffer.from('SSH-2.0-x\r\n'), Buffer.alloc(64, 255)]), /length/],
  ])('fails cleanly on %s', async (_name, greeting, message) => {
    await expect(connect(greeting)).rejects.toThrow(message)
  })
})

describe('private keys', () => {
  it.each([
    ['ed25519', generateKeyPairSync('ed25519').privateKey, 'ssh-ed25519'],
    ['ecdsa', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey, 'ecdsa-sha2-nistp256'],
    ['rsa', generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey, 'rsa-sha2-512'],
  ])('reads a PKCS#8 %s key', (_name, key, algorithm) => {
    const identity = loadIdentity(Buffer.from(key.export({ type: 'pkcs8', format: 'pem' })))
    expect(identity.algorithms[0]).toBe(algorithm)
  })

  it('does not echo the file in errors', () => {
    expect(() => loadIdentity(Buffer.from('TOPSECRET contents'))).toThrow(/^(?!.*TOPSECRET)/)
  })
})

describe('SSH services', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'devnex-ssh-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const key: KnownHostKey = { algorithm: 'ssh-ed25519', fingerprint: 'SHA256:one' }
  function setup({ trust = true, presented = key } = {}) {
    const secrets = new Map<string, string>()
    const sent: any[] = []
    const asked: string[] = []
    const knownHosts = new JsonStore<Record<string, KnownHostKey>>(join(dir, 'known.json'), {})
    const deps: SshDeps = {
      servers: new JsonStore<Server[]>(join(dir, 'servers.json'), []),
      tunnels: new JsonStore<Tunnel[]>(join(dir, 'tunnels.json'), []),
      knownHosts,
      vault: { set: (k, v) => void secrets.set(k, v), get: (k) => secrets.get(k) ?? null, delete: (k) => void secrets.delete(k) },
      ssh: {
        async call<T>(method: string, params: any) {
          sent.push({ method, ...params })
          const known = params.options?.knownHostKey
          if (method !== 'open') return {} as T
          if (!known) return { code: 'UNKNOWN_HOST_KEY', hostKey: presented } as T
          if (known.fingerprint !== presented.fingerprint) return { code: 'HOST_KEY_MISMATCH', hostKey: presented } as T
          return {} as T
        },
      },
      dialogs: {
        confirm: async (_m, detail) => (asked.push(detail), trust),
        pickKeyFile: async () => null,
        pickUploads: async () => [],
        pickDestination: async () => null,
      },
    }
    return { services: createSshServices(deps), secrets, sent, asked, knownHosts }
  }

  const input = { name: 'box', host: 'Example.test', port: 22, username: 'u', auth: 'password' as const, secret: 'pw' }
  const open = (serverId: string) => ({ sessionId: '7b1f3c1a-6c1e-4c57-9a7e-0e1f2a3b4c5d', serverId, cols: 80, rows: 24 })

  it('asks before trusting a new server, then remembers it', async () => {
    const { services, asked, knownHosts, sent } = setup()
    const { id } = await services.saveServer(input)
    await services.openShell(open(id))
    expect(asked[0]).toContain('SHA256:one')
    expect(knownHosts.get()).toEqual({ 'example.test:22': key })
    await services.openShell(open(id))
    expect(asked).toHaveLength(1)
    expect(sent.at(-1).options.password).toBe('pw')
  })

  it('stores nothing when the server is not trusted', async () => {
    const { services, knownHosts } = setup({ trust: false })
    const { id } = await services.saveServer(input)
    await expect(services.openShell(open(id))).rejects.toThrow('not trusted')
    expect(knownHosts.get()).toEqual({})
  })

  it('refuses a changed key without asking, until it is forgotten', async () => {
    const { services, asked, knownHosts } = setup({ presented: { ...key, fingerprint: 'SHA256:two' } })
    const { id } = await services.saveServer(input)
    knownHosts.set({ 'example.test:22': key })
    await expect(services.openShell(open(id))).rejects.toThrow('Forget host key')
    expect(asked).toHaveLength(0)
    await services.forgetHostKey(id)
    await services.openShell(open(id))
  })

  it('never returns a secret, and drops it when the target changes', async () => {
    const { services, secrets } = setup()
    const saved = await services.saveServer(input)
    expect(JSON.stringify(await services.listServers())).not.toContain('pw')
    await services.saveServer({ ...input, id: saved.id, secret: undefined, name: 'renamed' })
    expect(secrets.size).toBe(1)
    const moved = await services.saveServer({ ...input, id: saved.id, secret: undefined, host: 'elsewhere' })
    expect(moved.hasSecret).toBe(false)
    expect(secrets.size).toBe(0)
  })

  it('keeps server-chosen names from steering local paths', () => {
    expect(safeName('/a/..')).toBe('_')
    expect(safeName('/a/..\\..\\evil:x')).toBe('.._.._evil_x')
    expect(safeName('/')).toBe('download')
  })
})
