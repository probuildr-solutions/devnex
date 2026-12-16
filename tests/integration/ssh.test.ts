// Against a real OpenSSH server: see scripts/ssh-test-server.sh.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Channel, HostKeyError, SshClient, type KnownHostKey, type SshOptions } from '../../native/protocol-engines/ssh/client.ts'
import { startForward } from '../../native/protocol-engines/ssh/forward.ts'
import { loadIdentity } from '../../native/protocol-engines/ssh/keys.ts'
import { Sftp } from '../../native/protocol-engines/ssh/sftp.ts'

const env = process.env
const keys = env.DEVNEX_SSH_KEYS ?? ''
const server = {
  host: env.DEVNEX_SSH_HOST ?? '', port: Number(env.DEVNEX_SSH_PORT ?? 2222), username: 'tester',
}
const identity = (name: string, passphrase?: string) => loadIdentity(readFileSync(join(keys, name)), passphrase)

let known: KnownHostKey
const connect = (extra: Partial<SshOptions> = {}) =>
  SshClient.connect({ ...server, password: 'local-test-only', knownHostKey: known, ...extra })

/** Collects a channel's output until it closes. */
function output(channel: Channel): Promise<string> {
  let text = ''
  channel.onData = (data) => {
    text += data.toString()
    channel.consume(data.length)
  }
  return new Promise((resolve) => (channel.onClose = () => resolve(text)))
}

describe.runIf(env.DEVNEX_SSH_HOST)('OpenSSH', () => {
  beforeAll(async () => {
    const refused = await SshClient.connect({ ...server, password: 'x' }).catch((e) => e)
    expect(refused).toBeInstanceOf(HostKeyError)
    expect(refused.code).toBe('UNKNOWN_HOST_KEY')
    known = refused.hostKey
  })

  it('refuses a changed host key', async () => {
    await expect(connect({ knownHostKey: { ...known, fingerprint: 'SHA256:other' } })).rejects.toMatchObject({
      code: 'HOST_KEY_MISMATCH',
    })
  })

  it.each(['ssh-ed25519', 'ecdsa-sha2-nistp256', 'rsa-sha2-512'])('verifies a %s host key', async (algorithm) => {
    const found = await connect({ knownHostKey: { algorithm, fingerprint: 'SHA256:other' } }).catch((e) => e.hostKey)
    expect(found.algorithm).toBe(algorithm)
    const client = await connect({ knownHostKey: found })
    client.close()
  })

  it.each(['ed25519', 'ecdsa', 'rsa'])('signs in with an %s key', async (name) => {
    const client = await connect({ password: undefined, identity: identity(name) })
    expect(await output(await client.exec('id -un'))).toBe('tester\n')
    client.close()
  })

  it('signs in with a passphrase-protected PEM key', async () => {
    const client = await connect({ password: undefined, identity: identity('rsa-pem', 'key-passphrase') })
    client.close()
    expect(() => identity('rsa-pem', 'wrong')).toThrow(/passphrase/)
    expect(() => identity('ed25519-encrypted', 'key-passphrase')).toThrow(/not supported yet/)
  })

  it('reports a wrong password', async () => {
    await expect(connect({ password: 'nope' })).rejects.toMatchObject({ code: 'AUTH' })
  })

  it('runs an interactive shell', async () => {
    const client = await connect()
    const shell = await client.shell(80, 24)
    const all = output(shell)
    SshClient.resize(shell, 123, 40)
    await shell.write(Buffer.from('stty size; exit 3\n'))
    expect(await all).toContain('40 123')
    expect(shell.exitStatus).toBe(3)
    client.close()
  })

  it('moves more data than the flow control window in both directions', async () => {
    const client = await connect()
    const down = await client.exec('head -c 6000000 /dev/zero')
    expect((await output(down)).length).toBe(6_000_000)
    const up = await client.exec('wc -c')
    const counted = output(up)
    await up.write(Buffer.alloc(6_000_000))
    up.close()
    await counted
    client.close()
  })

  it('negotiates new keys from either side without losing data', async () => {
    const client = await connect({ rekeyBytes: 200_000 })
    const up = await client.exec('sha256sum')
    const printed = output(up)
    const data = randomBytes(3_000_000)
    await up.write(data)
    up.close()
    await printed
    expect((await output(await client.exec('head -c 3000000 /dev/zero'))).length).toBe(3_000_000)
    expect(client.exchanges).toBeGreaterThan(3)
    client.close()
  })

  describe('forwarding', () => {
    // The server's own SSH port is a target that is always there and speaks first.
    const banner = (port: number, send?: Buffer) =>
      new Promise<string>((resolve, reject) => {
        const socket = net.connect(port, '127.0.0.1', () => send && socket.write(send))
        let text = ''
        socket.on('data', (d) => {
          text += d.toString('latin1')
          if (text.includes('OpenSSH')) socket.destroy()
        })
        socket.on('close', () => resolve(text))
        socket.on('error', reject)
      })
    const listen = async (server: net.Server) => {
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
      return (server.address() as net.AddressInfo).port
    }

    it('forwards a local port to a target reached from the server', async () => {
      const client = await connect()
      const forward = await startForward(client, { kind: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 22 })
      expect(await banner(forward.port)).toContain('OpenSSH')
      expect((await Promise.all(Array.from({ length: 8 }, () => banner(forward.port)))).every((t) => t.includes('OpenSSH'))).toBe(true)
      expect(forward.stats.received).toBeGreaterThan(0)
      forward.close()
      await expect(banner(forward.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
      client.close()
    })

    it('closes the connection when the target cannot be reached', async () => {
      const client = await connect()
      const forward = await startForward(client, { kind: 'local', listenPort: 0, targetHost: '127.0.0.1', targetPort: 1 })
      expect(await banner(forward.port)).toBe('')
      forward.close()
      client.close()
    })

    it('proxies with SOCKS5', async () => {
      const client = await connect()
      const forward = await startForward(client, { kind: 'dynamic', listenPort: 0 })
      const host = Buffer.from('localhost')
      const request = Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length, ...host, 0, 22])
      const reply = await banner(forward.port, request)
      expect(reply.startsWith('\x05\x00\x05\x00')).toBe(true)
      expect(reply).toContain('OpenSSH')
      expect(await banner(forward.port, Buffer.from([4, 1, 0]))).toBe('\x05\xff')
      forward.close()
      client.close()
    })

    it('carries a large stream from the server back to this computer', async () => {
      const client = await connect()
      let received = 0
      const sink = net.createServer((s) => {
        s.on('data', (d) => (received += d.length))
        s.end('hello from here')
      })
      const forward = await startForward(client, {
        kind: 'remote', listenPort: 0, targetHost: '127.0.0.1', targetPort: await listen(sink),
      })
      const run = await client.exec(`head -c 6000000 /dev/zero | nc 127.0.0.1 ${forward.port}`)
      expect(await output(run)).toBe('hello from here')
      await expect.poll(() => received).toBe(6_000_000)
      forward.close()
      sink.close()
      client.close()
    })
  })

  describe('SFTP', () => {
    let client: SshClient
    let sftp: Sftp
    let dir: string
    beforeAll(async () => {
      dir = mkdtempSync(join(tmpdir(), 'devnex-sftp-'))
      client = await connect()
      sftp = await Sftp.start(await client.subsystem('sftp'))
    })
    afterAll(() => {
      client.close()
      rmSync(dir, { recursive: true, force: true })
    })

    it('manages files and directories', async () => {
      expect(await sftp.realpath('.')).toBe('/home/tester')
      await sftp.mkdir('work')
      writeFileSync(join(dir, 'a'), 'héllo')
      await sftp.upload(join(dir, 'a'), 'work/ünicode name.txt')
      await sftp.chmod('work/ünicode name.txt', 0o600)
      await sftp.rename('work/ünicode name.txt', 'work/b.txt')
      const [entry] = await sftp.list('work')
      expect(entry).toMatchObject({ name: 'b.txt', kind: 'file', size: 6 })
      expect(entry!.mode & 0o777).toBe(0o600)
      await sftp.remove('work/b.txt')
      await sftp.rmdir('work')
      await expect(sftp.stat('work')).rejects.toMatchObject({ code: 'SFTP_2' })
    })

    it('transfers a large file intact', async () => {
      const data = randomBytes(5_000_003)
      writeFileSync(join(dir, 'up'), data)
      const seen: number[] = []
      await sftp.upload(join(dir, 'up'), 'big', (done) => seen.push(done))
      await sftp.download('big', join(dir, 'down'))
      expect(readFileSync(join(dir, 'down')).equals(data)).toBe(true)
      expect(seen.at(-1)).toBe(data.length)
      await sftp.remove('big')
    })

    it('leaves nothing behind when a download is cancelled', async () => {
      writeFileSync(join(dir, 'up'), randomBytes(2_000_000))
      await sftp.upload(join(dir, 'up'), 'big')
      const controller = new AbortController()
      controller.abort()
      await expect(sftp.download('big', join(dir, 'never'), undefined, controller.signal)).rejects.toMatchObject({
        code: 'CANCELLED',
      })
      expect(() => readFileSync(join(dir, 'never.devnex-part'))).toThrow()
      await sftp.remove('big')
    })
  })
})
