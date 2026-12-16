// HTTP/1.1 client on node:net and node:tls with the native response parser. No third-party HTTP code.
import net from 'node:net'
import tls from 'node:tls'
import { brotliDecompressSync, constants, gunzipSync, inflateSync } from 'node:zlib'
import { loadNative, type ParsedResponse } from '../../index.ts'
import type { HttpResponseData } from '../../../packages/contracts/http.ts'

export class HttpError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'HttpError'
  }
}

export interface HttpRequest {
  method: string
  url: string
  headers?: [string, string][]
  body?: Buffer
  followRedirects?: boolean
  verifyTls?: boolean
  ca?: string
  timeoutMs?: number
  maxBodyBytes?: number
}

const MAX_REDIRECTS = 10
const DEFAULT_MAX_BODY = 10 * 1024 * 1024
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
// These decide how the message is framed, so only the engine sets them.
const MANAGED = new Set(['content-length', 'transfer-encoding', 'connection', 'upgrade', 'expect'])
// Everything else (credentials, cookies, API keys) stays with the origin it was written for.
const SAFE_ACROSS_ORIGINS = new Set(['accept', 'accept-encoding', 'accept-language', 'content-type', 'user-agent'])

export function parseUrl(text: string, base?: URL): URL {
  let url: URL
  try {
    url = new URL(text, base)
  } catch {
    throw new HttpError(`Invalid URL: ${text.slice(0, 200)}`, 'INVALID_URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError('Only http and https URLs are supported', 'INVALID_URL')
  }
  if (url.username || url.password) {
    throw new HttpError('Put credentials in the Auth settings, not in the URL', 'INVALID_URL')
  }
  return url
}

export function serializeHead(
  method: string,
  url: URL,
  headers: [string, string][],
  body?: Buffer,
  /** Lines the engine controls, in place of `Connection: close`. */
  connection: [string, string][] = [['Connection', 'close']],
): Buffer {
  if (!TOKEN.test(method)) throw new HttpError('Invalid method', 'INVALID_REQUEST')
  const lines = new Map<string, [string, string][]>()
  for (const [name, value] of headers) {
    if (!TOKEN.test(name)) throw new HttpError(`Invalid header name: ${name.slice(0, 60)}`, 'INVALID_REQUEST')
    // CR, LF or NUL would let a value start new headers or a new request.
    if (/[\0\r\n]|[^\x00-\xff]/.test(value)) {
      throw new HttpError(`Header ${name} contains characters that cannot be sent`, 'INVALID_REQUEST')
    }
    const key = name.toLowerCase()
    if (MANAGED.has(key)) throw new HttpError(`${name} is set by DevNex and cannot be overridden`, 'INVALID_REQUEST')
    lines.set(key, [...(lines.get(key) ?? []), [name, value]])
  }
  const fallback = (name: string, value: string) => {
    if (!lines.has(name.toLowerCase())) lines.set(name.toLowerCase(), [[name, value]])
  }
  fallback('User-Agent', 'DevNex/0.1')
  fallback('Accept', '*/*')
  fallback('Accept-Encoding', 'gzip, deflate, br')
  const host = lines.get('host') ?? [['Host', url.host] as [string, string]]
  lines.delete('host')
  if (body?.length || ['POST', 'PUT', 'PATCH'].includes(method)) {
    lines.set('content-length', [['Content-Length', String(body?.length ?? 0)]])
  }
  const all = [...host, ...[...lines.values()].flat(), ...connection]
  return Buffer.from(
    `${method} ${url.pathname}${url.search} HTTP/1.1\r\n${all.map(([n, v]) => `${n}: ${v}\r\n`).join('')}\r\n`,
    'latin1',
  )
}

interface Exchange {
  response: ParsedResponse
  firstByteMs: number
}

/** One request on one connection. */
function exchange(url: URL, request: HttpRequest, started: number, signal: AbortSignal): Promise<Exchange> {
  const head = serializeHead(request.method, url, request.headers ?? [], request.body)
  const parser = new (loadNative().HttpParser)(request.method === 'HEAD', request.maxBodyBytes ?? DEFAULT_MAX_BODY)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const secure = url.protocol === 'https:'
  const port = Number(url.port || (secure ? 443 : 80))

  return new Promise<Exchange>((resolve, reject) => {
    let firstByteMs = 0
    let settled = false
    const socket: net.Socket = secure
      ? tls.connect({
          host, port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: request.verifyTls ?? true,
          ca: request.ca,
          ALPNProtocols: ['http/1.1'],
          minVersion: 'TLSv1.2',
        })
      : net.connect({ host, port })

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      socket.destroy()
      if (error) reject(error)
      else resolve({ response: parser.result(), firstByteMs })
    }
    const onAbort = () => finish(signal.reason as Error)
    const parsed = (step: () => boolean) => {
      try {
        if (step()) finish()
      } catch (error) {
        finish(new HttpError((error as Error).message, 'PROTOCOL'))
      }
    }

    signal.addEventListener('abort', onAbort)
    if (signal.aborted) return onAbort()
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      socket.write(head)
      if (request.body?.length) socket.write(request.body)
    })
    socket.on('data', (chunk) => {
      firstByteMs ||= performance.now() - started
      parsed(() => parser.push(chunk))
    })
    socket.on('end', () => parsed(() => (parser.finish(), true)))
    socket.on('error', (e: NodeJS.ErrnoException) => finish(new HttpError(e.message, e.code ?? 'NETWORK')))
    socket.on('close', () => finish(new HttpError('The connection closed unexpectedly', 'CONNECTION_LOST')))
  })
}

const header = (headers: [string, string][], name: string) =>
  headers.find(([n]) => n.toLowerCase() === name)?.[1]

function decode(response: ParsedResponse, limit: number): { body: string | null; bytes: number; truncated: boolean } {
  let data = response.body
  let { truncated } = response
  const encoding = header(response.headers, 'content-encoding')?.trim().toLowerCase()
  if (data.length && encoding && encoding !== 'identity') {
    // Cap the output so a small compressed body cannot exhaust memory.
    const options = { maxOutputLength: limit, finishFlush: truncated ? constants.Z_SYNC_FLUSH : constants.Z_FINISH }
    try {
      if (encoding === 'gzip' || encoding === 'x-gzip') data = gunzipSync(data, options)
      else if (encoding === 'deflate') data = inflateSync(data, options)
      else if (encoding === 'br') data = brotliDecompressSync(data, { maxOutputLength: limit })
      else return { body: null, bytes: data.length, truncated }
    } catch (error) {
      truncated ||= (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
      return { body: null, bytes: response.body.length, truncated }
    }
  }
  const charset = /charset="?([\w-]+)/i.exec(header(response.headers, 'content-type') ?? '')?.[1]
  let decoder: InstanceType<typeof TextDecoder>
  try {
    decoder = new TextDecoder(charset ?? 'utf-8', { fatal: !charset && !truncated })
  } catch {
    decoder = new TextDecoder('utf-8')
  }
  try {
    const text = decoder.decode(data)
    return { body: text.includes('\0') ? null : text, bytes: data.length, truncated }
  } catch {
    return { body: null, bytes: data.length, truncated }
  }
}

export async function send(request: HttpRequest, cancel?: AbortSignal): Promise<HttpResponseData> {
  const started = performance.now()
  const timeout = request.timeoutMs ?? 30_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new HttpError(`Timed out after ${timeout} ms`, 'TIMEOUT')), timeout)
  const onCancel = () => controller.abort(new HttpError('Request cancelled', 'CANCELLED'))
  cancel?.addEventListener('abort', onCancel)
  if (cancel?.aborted) onCancel()

  try {
    let url = parseUrl(request.url)
    let current = request
    let firstByteMs = 0
    for (let redirects = 0; ; redirects++) {
      const result = await exchange(url, current, started, controller.signal)
      const { response } = result
      firstByteMs ||= result.firstByteMs
      const location = header(response.headers, 'location')
      const follow = (request.followRedirects ?? true) && location && [301, 302, 303, 307, 308].includes(response.status)
      let next: { url: URL; request: HttpRequest } | undefined
      if (follow) {
        if (redirects >= MAX_REDIRECTS) throw new HttpError('Too many redirects', 'REDIRECTS')
        const target = parseUrl(location, url)
        next = redirect(current, url, target, response.status)
      }
      if (next) {
        url = next.url
        current = next.request
        continue
      }
      const { body, bytes, truncated } = decode(response, request.maxBodyBytes ?? DEFAULT_MAX_BODY)
      return {
        status: response.status, statusText: response.statusText, httpVersion: response.httpVersion,
        headers: response.headers, body, bodyBytes: bytes, truncated,
        durationMs: performance.now() - started, firstByteMs, finalUrl: url.href, redirects,
        secure: url.protocol === 'https:',
      }
    }
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
  }
}

/** The follow-up request, or undefined when following would hand a body to another origin. */
function redirect(request: HttpRequest, from: URL, to: URL, status: number) {
  const method = request.method
  const toGet = (status === 303 && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')
  let headers = request.headers ?? []
  const elsewhere = to.origin !== from.origin
  if (elsewhere && !toGet && request.body?.length) return undefined
  if (elsewhere) headers = headers.filter(([n]) => SAFE_ACROSS_ORIGINS.has(n.toLowerCase()))
  if (toGet) headers = headers.filter(([n]) => n.toLowerCase() !== 'content-type')
  return {
    url: to,
    request: { ...request, method: toGet ? 'GET' : method, body: toGet ? undefined : request.body, headers },
  }
}
