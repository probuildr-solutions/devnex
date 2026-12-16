import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadNative } from '../../native/index.ts'
import { send, serializeHead } from '../../native/protocol-engines/http/client.ts'

const native = loadNative()
const parse = (wire: string, { head = false, max = 1 << 20, step = 0, close = false } = {}) => {
  const parser = new native.HttpParser(head, max)
  const data = Buffer.from(wire, 'latin1')
  let done = false
  for (let i = 0; i < data.length; i += step || data.length) done = parser.push(data.subarray(i, i + (step || data.length)))
  if (close) parser.finish()
  else expect(done).toBe(true)
  return parser.result()
}

describe('HttpParser', () => {
  const chunked = 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6;ext=1\r\n world\r\n0\r\nX-T: 1\r\n\r\n'

  it.each([0, 1, 3])('reads a chunked body delivered %i bytes at a time', (step) => {
    expect(parse(chunked, { step }).body.toString()).toBe('hello world')
  })

  it('skips interim responses and keeps repeated headers', () => {
    const result = parse('HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\nSet-Cookie: a\r\nSet-Cookie: b\r\nContent-Length: 0\r\n\r\n')
    expect(result).toMatchObject({ status: 201, statusText: 'Created', headers: [['Set-Cookie', 'a'], ['Set-Cookie', 'b'], ['Content-Length', '0']] })
  })

  it('knows which responses have no body', () => {
    expect(parse('HTTP/1.1 200 OK\r\nContent-Length: 10\r\n\r\n', { head: true }).body).toHaveLength(0)
    expect(parse('HTTP/1.1 204 No Content\r\n\r\n').body).toHaveLength(0)
  })

  it('reads until close when no length is given', () => {
    expect(parse('HTTP/1.0 200 OK\r\n\r\nabc', { close: true }).body.toString()).toBe('abc')
  })

  it('stops at the body limit', () => {
    const result = parse('HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n' + 'x'.repeat(100), { max: 10 })
    expect(result).toMatchObject({ truncated: true })
    expect(result.body).toHaveLength(10)
  })

  it.each([
    ['not HTTP', 'SSH-2.0-OpenSSH\r\n\r\n'],
    ['conflicting lengths', 'HTTP/1.1 200 OK\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\nab'],
    ['negative length', 'HTTP/1.1 200 OK\r\nContent-Length: -1\r\n\r\n'],
    ['space before colon', 'HTTP/1.1 200 OK\r\nContent-Length : 1\r\n\r\na'],
    ['folded header', 'HTTP/1.1 200 OK\r\nX-A: 1\r\n continued\r\n\r\n'],
    ['bare newline', 'HTTP/1.1 200 OK\r\nX-A: 1\nX-B: 2\r\n\r\n'],
    ['bad chunk size', 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n'],
    ['overlong chunk size', 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nffffffffffffffffff\r\n'],
    ['oversized headers', `HTTP/1.1 200 OK\r\nX: ${'a'.repeat(70_000)}`],
  ])('rejects %s', (_name, wire) => {
    expect(() => parse(wire)).toThrow(/Malformed|Not an HTTP/)
  })

  it('reports a body cut short', () => {
    expect(() => parse('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab', { close: true })).toThrow(/before the response was complete/)
  })

  it('survives mutated input', () => {
    let seed = 7
    const random = (n: number) => (seed = (seed * 48271) % 0x7fffffff) % n
    for (let i = 0; i < 20_000; i++) {
      const data = Buffer.from(chunked, 'latin1')
      for (let change = 0; change <= random(5); change++) data[random(data.length)] = random(256)
      const parser = new native.HttpParser(false, 64)
      try {
        for (let at = 0; at < data.length; at += 7) parser.push(data.subarray(at, at + 7))
        parser.finish()
        parser.result()
      } catch (error) {
        expect((error as Error).message).toMatch(/Malformed|Not an HTTP|before the response/)
      }
    }
  })
})

describe('serializeHead', () => {
  const url = new URL('http://example.test:8080/a b?q=1')

  it('writes the request line and defaults', () => {
    const head = serializeHead('POST', url, [['X-A', '1']], Buffer.from('hi')).toString()
    expect(head).toMatch(/^POST \/a%20b\?q=1 HTTP\/1\.1\r\nHost: example\.test:8080\r\n/)
    expect(head).toContain('Content-Length: 2\r\n')
    expect(head.endsWith('Connection: close\r\n\r\n')).toBe(true)
  })

  it.each([
    [[['X-A', 'a\r\nInjected: 1']]], [[['Bad Name', 'x']]], [[['Content-Length', '5']]], [[['Transfer-Encoding', 'chunked']]],
  ])('refuses %j', (headers) => {
    expect(() => serializeHead('GET', url, headers as [string, string][])).toThrow()
  })
})

const seen: { url: string; headers: http.IncomingHttpHeaders; body: string; method: string }[] = []
let base = ''
let other = ''
const handler: http.RequestListener = (req, res) => {
  let body = ''
  req.on('data', (d) => (body += d))
  req.on('end', () => {
    seen.push({ url: req.url!, headers: req.headers, body, method: req.method! })
    const route = req.url!.split('?')[0]
    if (route === '/gzip') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync('{"a":1}'))
    if (route === '/br') return void res.writeHead(200, { 'content-encoding': 'br' }).end(brotliCompressSync('brotli'))
    if (route === '/bomb') return void res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipSync(Buffer.alloc(5_000_000)))
    if (route === '/binary') return void res.end(Buffer.from([0, 159, 146, 150]))
    if (route === '/away') return void res.writeHead(302, { location: `${other}/landed` }).end()
    if (route === '/away307') return void res.writeHead(307, { location: `${other}/landed` }).end()
    if (route === '/see-other') return void res.writeHead(303, { location: '/echo' }).end()
    if (route === '/loop') return void res.writeHead(302, { location: '/loop' }).end()
    if (route === '/slow') return
    res.writeHead(200, { 'content-type': 'text/plain' }).end(`hello ${body}`)
  })
}
const listen = (server: net.Server) =>
  new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))

describe('send', () => {
  const servers = [http.createServer(handler), http.createServer(handler)] as const
  beforeAll(async () => {
    base = `http://127.0.0.1:${await listen(servers[0])}`
    other = `http://127.0.0.1:${await listen(servers[1])}`
  })
  afterAll(() => servers.forEach((s) => (s.closeAllConnections(), s.close())))

  it('sends a body and reads the response', async () => {
    const response = await send({ method: 'POST', url: `${base}/echo`, body: Buffer.from('world') })
    expect(response).toMatchObject({ status: 200, body: 'hello world', bodyBytes: 11, secure: false, redirects: 0 })
  })

  it('decompresses, and caps what decompression can produce', async () => {
    expect((await send({ method: 'GET', url: `${base}/gzip` })).body).toBe('{"a":1}')
    expect((await send({ method: 'GET', url: `${base}/br` })).body).toBe('brotli')
    expect(await send({ method: 'GET', url: `${base}/bomb`, maxBodyBytes: 100_000 })).toMatchObject({ body: null, truncated: true })
  })

  it('does not present binary data as text', async () => {
    expect((await send({ method: 'GET', url: `${base}/binary` })).body).toBeNull()
  })

  it('keeps credentials from following a redirect to another origin', async () => {
    seen.length = 0
    const response = await send({ method: 'GET', url: `${base}/away`, headers: [['Authorization', 'Bearer s'], ['X-Api-Key', 'k'], ['Accept', 'a/b']] })
    expect(response).toMatchObject({ redirects: 1, finalUrl: `${other}/landed` })
    expect(seen[1]!.headers).not.toHaveProperty('authorization')
    expect(seen[1]!.headers).not.toHaveProperty('x-api-key')
    expect(seen[1]!.headers.accept).toBe('a/b')
  })

  it('will not resend a body to another origin', async () => {
    expect((await send({ method: 'POST', url: `${base}/away307`, body: Buffer.from('secret') })).status).toBe(307)
  })

  it('turns 303 into a GET without the body', async () => {
    seen.length = 0
    await send({ method: 'POST', url: `${base}/see-other`, body: Buffer.from('x') })
    expect(seen[1]).toMatchObject({ method: 'GET', body: '' })
  })

  it('stops redirect loops, times out and cancels', async () => {
    await expect(send({ method: 'GET', url: `${base}/loop` })).rejects.toMatchObject({ code: 'REDIRECTS' })
    await expect(send({ method: 'GET', url: `${base}/slow`, timeoutMs: 200 })).rejects.toMatchObject({ code: 'TIMEOUT' })
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    await expect(send({ method: 'GET', url: `${base}/slow` }, controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it.each(['ftp://x', 'http://user:pw@host/', 'not a url'])('refuses %s', async (url) => {
    await expect(send({ method: 'GET', url })).rejects.toMatchObject({ code: 'INVALID_URL' })
  })
})

function certificate(): { key: Buffer; cert: Buffer } | undefined {
  const dir = mkdtempSync(join(tmpdir(), 'devnex-tls-'))
  try {
    execFileSync('openssl', [
      'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
      '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', join(dir, 'k'), '-out', join(dir, 'c'),
    ], { stdio: 'ignore', env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
    return { key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }
  } catch {
    return undefined
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const pair = certificate()

describe.runIf(pair)('HTTPS', () => {
  let server: https.Server
  let url = ''
  beforeAll(async () => {
    server = https.createServer(pair!, handler)
    url = `https://127.0.0.1:${await listen(server)}/echo`
  })
  afterAll(() => (server.closeAllConnections(), server.close()))

  it('verifies certificates unless told not to', async () => {
    await expect(send({ method: 'GET', url })).rejects.toThrow(/certificate/i)
    expect(await send({ method: 'GET', url, verifyTls: false })).toMatchObject({ status: 200, secure: true })
    expect((await send({ method: 'GET', url, ca: pair!.cert.toString() })).status).toBe(200)
  })
})
