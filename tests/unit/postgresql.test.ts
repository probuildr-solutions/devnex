import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { loadNative } from '../../native/index.ts'
import { PgConnection } from '../../native/database-drivers/postgresql/connection.ts'
import { PostgresDriver, literal, quoteIdentifier } from '../../native/database-drivers/postgresql/driver.ts'
import { Scram, md5Password, message } from '../../native/database-drivers/postgresql/protocol.ts'
import { destructiveReason } from '../../packages/contracts/sql-safety.ts'

const native = loadNative()

const int32 = (n: number) => {
  const out = Buffer.alloc(4)
  out.writeInt32BE(n)
  return out
}
const dataRow = (...cells: (string | null)[]) => {
  const count = Buffer.alloc(2)
  count.writeUInt16BE(cells.length)
  return Buffer.concat([count, ...cells.flatMap((c) => (c === null ? [int32(-1)] : [int32(Buffer.byteLength(c)), Buffer.from(c)]))])
}

describe('PgFramer', () => {
  it('reassembles messages split across chunks', () => {
    const wire = Buffer.concat([message('C', Buffer.from('SELECT 1\0')), message('Z', Buffer.from('I'))])
    const framer = new native.PgFramer()
    const out = [...wire].flatMap((byte) => framer.push(Buffer.from([byte])))
    expect(out.map((m) => [m.type, m.payload.toString()])).toEqual([['C', 'SELECT 1\0'], ['Z', 'I']])
  })

  it.each([['too short', 3], ['too long', 1 << 30]])('rejects a length that is %s', (_n, length) => {
    expect(() => new native.PgFramer().push(Buffer.concat([Buffer.from('D'), int32(length)]))).toThrow(/length/)
  })
})

describe('decodePgRow', () => {
  it('decodes text, numbers and NULL', () => {
    expect(native.decodePgRow(dataRow('héllo', '-2.5', null, ''), Uint8Array.of(0, 1, 1, 0))).toEqual(['héllo', -2.5, null, ''])
  })

  it('survives random input', () => {
    let seed = 99
    const random = (n: number) => (seed = (seed * 48271) % 0x7fffffff) % n
    for (let i = 0; i < 20_000; i++) {
      const payload = Buffer.from(Array.from({ length: random(30) }, () => (random(3) ? 0 : random(256))))
      try {
        native.decodePgRow(payload, new Uint8Array(random(5)))
      } catch (error) {
        expect((error as Error).message).toMatch(/Malformed/)
      }
    }
  })
})

describe('authentication', () => {
  // RFC 7677 section 3.
  const nonce = 'rOprNGfwEbeRWgbNEkqO'
  const serverFirst = `r=${nonce}%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096`

  it('matches the SCRAM-SHA-256 test vector', async () => {
    const scram = new Scram('pencil', nonce, 'user')
    expect(scram.clientFirst()).toBe(`n,,n=user,r=${nonce}`)
    expect(await scram.clientFinal(serverFirst)).toBe(
      `c=biws,r=${nonce}%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,p=dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=`,
    )
    expect(() => scram.verify('v=6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=')).not.toThrow()
    expect(() => scram.verify('v=AAAA')).toThrow(/identity/)
  })

  it('rejects a challenge that does not extend our nonce', async () => {
    await expect(new Scram('x', 'mine').clientFinal('r=theirs,s=AAAA,i=4096')).rejects.toThrow(/invalid/)
  })

  it('hashes MD5 passwords the way the server does', () => {
    expect(md5Password('postgres', 'secret', Buffer.from([1, 2, 3, 4]))).toMatch(/^md5[0-9a-f]{32}$/)
  })
})

describe('hostile or unusual servers', () => {
  let server: net.Server | undefined
  afterEach(() => server?.close())

  async function serve(onData: (socket: net.Socket, data: Buffer, count: number) => void): Promise<number> {
    server = net.createServer((socket) => {
      let count = 0
      socket.on('data', (data) => onData(socket, data, count++))
      socket.on('error', () => {})
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return (server.address() as net.AddressInfo).port
  }
  const config = (port: number, tls: 'disabled' | 'preferred' | 'required' = 'disabled') => ({
    host: '127.0.0.1', port, user: 'u', password: 'p', tls,
  })
  const auth = (method: number, extra = Buffer.alloc(0)) => message('R', int32(method), extra)
  const ready = (status = 'I') => message('Z', Buffer.from(status))

  it('will not send a cleartext password without TLS', async () => {
    const port = await serve((s) => s.write(auth(3)))
    await expect(PgConnection.connect(config(port))).rejects.toMatchObject({ code: 'AUTH_INSECURE' })
  })

  it('rejects bytes injected ahead of the TLS handshake', async () => {
    const port = await serve((s) => s.write(Buffer.concat([Buffer.from('S'), auth(0)])))
    await expect(PgConnection.connect(config(port, 'required'))).rejects.toThrow(/before the TLS handshake/)
  })

  it('refuses a plaintext server when TLS is required', async () => {
    const port = await serve((s) => s.write('N'))
    await expect(PgConnection.connect(config(port, 'required'))).rejects.toMatchObject({ code: 'TLS_UNAVAILABLE' })
  })

  it('rejects a server that skips its SCRAM proof', async () => {
    const port = await serve((s, _d, count) =>
      s.write(count === 0 ? auth(10, Buffer.from('SCRAM-SHA-256\0\0')) : auth(0)))
    await expect(PgConnection.connect(config(port))).rejects.toThrow(/skipped its SCRAM proof/)
  })

  it('reports a COMMIT that was turned into a rollback', async () => {
    const port = await serve((s, _d, count) =>
      s.write(count === 0
        ? Buffer.concat([auth(0), ready()])
        : Buffer.concat([message('C', Buffer.from('ROLLBACK\0')), ready()])))
    const driver = new PostgresDriver()
    await driver.connect(config(port))
    await expect(driver.commitTransaction()).rejects.toMatchObject({ code: '25P02' })
    await driver.dispose()
  })
})

describe('quoting and safety', () => {
  it('quotes names and literals', () => {
    expect(quoteIdentifier('a"b')).toBe('"a""b"')
    expect(literal("x'; DROP")).toMatch(/^convert_from\(decode\('[0-9a-f]+', 'hex'\), 'UTF8'\)$/)
  })

  it.each([
    'DELETE FROM a --WHERE id = 1',
    "UPDATE a SET b = $$ where $$",
    "UPDATE a SET b = 'x\\' --where'",
    'WITH d AS (DELETE FROM a RETURNING *) SELECT * FROM d',
  ])('flags %s', (sql) => expect(destructiveReason(sql, 'postgresql')).not.toBeNull())

  it('treats # as an operator, not a comment', () => {
    expect(destructiveReason('DELETE FROM a WHERE b # 1 = 0', 'postgresql')).toBeNull()
  })
})
