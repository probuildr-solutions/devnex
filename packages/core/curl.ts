// Requests to and from curl commands for a POSIX shell. Variables stay as {{names}}: nothing is filled in.
import { METHODS, type RequestSpec } from '../contracts/http.ts'

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`
const TYPES = { json: 'application/json', text: 'text/plain; charset=utf-8', form: 'application/x-www-form-urlencoded' }

export function toCurl(request: RequestSpec): string {
  const parts = ['curl']
  if (request.method === 'HEAD') parts.push('-I')
  else if (request.method !== 'GET') parts.push('-X', request.method)
  if (request.followRedirects) parts.push('-L')
  if (!request.verifyTls) parts.push('-k')
  const names = new Set(request.headers.map(([n]) => n.toLowerCase()))
  for (const [name, value] of request.headers) if (name.trim()) parts.push('-H', quote(`${name}: ${value}`))
  const { auth } = request
  if (auth.type === 'bearer' && !names.has('authorization')) parts.push('-H', quote(`Authorization: Bearer ${auth.token}`))
  if (auth.type === 'basic' && !names.has('authorization')) parts.push('-u', quote(`${auth.username}:${auth.password}`))
  if (auth.type === 'apikey' && auth.in === 'header' && !names.has(auth.name.trim().toLowerCase())) {
    parts.push('-H', quote(`${auth.name.trim()}: ${auth.value}`))
  }
  if (request.bodyType !== 'none') {
    if (!names.has('content-type')) parts.push('-H', quote(`Content-Type: ${TYPES[request.bodyType]}`))
    parts.push('--data-raw', quote(request.body))
  }
  let url = request.url.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = `http://${url}`
  if (auth.type === 'apikey' && auth.in === 'query') {
    const [path = '', ...fragment] = url.split('#')
    url = `${path}${path.includes('?') ? '&' : '?'}${encodeURIComponent(auth.name.trim())}=${auth.value}${fragment.length ? `#${fragment.join('#')}` : ''}`
  }
  parts.push(quote(url))
  return parts.join(' ')
}

/** Splits a command line the way a POSIX shell would, without running or expanding anything. */
function words(text: string): string[] {
  const out: string[] = []
  let word: string | undefined
  const push = (chars: string) => (word = (word ?? '') + chars)
  const input = text.replace(/\\\r?\n/g, '')
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!
    if (c === "'") {
      const end = input.indexOf("'", i + 1)
      if (end < 0) throw new Error('A quote is not closed')
      push(input.slice(i + 1, end))
      i = end
    } else if (c === '"') {
      i++
      let chars = ''
      for (; i < input.length && input[i] !== '"'; i++) {
        if (input[i] === '\\' && '"\\$`'.includes(input[i + 1] ?? '')) i++
        else if (input[i] === '`' || (input[i] === '$' && input[i + 1] === '(')) throw new Error('Command substitution is not supported')
        chars += input[i]
      }
      if (i >= input.length) throw new Error('A quote is not closed')
      push(chars)
    } else if (c === '$' && input[i + 1] === "'") {
      i += 2
      let chars = ''
      const escapes: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' }
      for (; i < input.length && input[i] !== "'"; i++) {
        chars += input[i] === '\\' && input[i + 1] !== undefined ? (escapes[input[++i]!] ?? `\\${input[i]}`) : input[i]
      }
      if (i >= input.length) throw new Error('A quote is not closed')
      push(chars)
    } else if (c === '\\') {
      if (i + 1 < input.length) push(input[++i]!)
    } else if (/\s/.test(c)) {
      if (word !== undefined) out.push(word)
      word = undefined
    } else if ('|;&<>`'.includes(c) || (c === '$' && input[i + 1] === '(')) {
      throw new Error('Only a single curl command can be imported: no pipes, redirects or substitutions')
    } else push(c)
  }
  if (word !== undefined) out.push(word)
  return out
}

const TAKES_VALUE = new Set('XHduAebomxFT')
const LONG_VALUE: Record<string, string> = {
  request: 'X', header: 'H', data: 'd', 'data-raw': 'd', 'data-binary': 'd', 'data-ascii': 'd', 'data-urlencode': 'd',
  user: 'u', 'user-agent': 'A', referer: 'e', cookie: 'b', url: 'U', output: 'o', 'max-time': 'm', 'connect-timeout': 'm',
  proxy: 'x', form: 'F', 'upload-file': 'T',
}
/** Options that change nothing about the request. */
const HARMLESS = new Set(['-s', '-S', '-v', '-i', '-f', '-g', '--silent', '--show-error', '--verbose', '--include', '--fail', '--compressed', '--http1.1', '--http2', '--globoff'])
const LONG_FLAG: Record<string, string> = { location: 'L', insecure: 'k', head: 'I', get: 'G' }

export interface Imported {
  request: RequestSpec
  /** Options that were understood but have no equivalent here. */
  ignored: string[]
}

/** Reads a single curl command. Throws a message fit for the user when it cannot. */
export function parseCurl(text: string): Imported {
  const tokens = words(text.trim().replace(/^\$\s+/, ''))
  if (tokens[0] !== 'curl') throw new Error('Not a curl command')
  let method: string | undefined
  let url: string | undefined
  let follow = false
  let insecure = false
  let head = false
  let get = false
  const headers: [string, string][] = []
  const data: string[] = []
  let user: string | undefined
  const ignored: string[] = []

  const apply = (flag: string, value: string | undefined, shown: string) => {
    if (value !== undefined) {
      if (flag === 'X') method = value.toUpperCase()
      else if (flag === 'H') {
        const colon = value.indexOf(':')
        if (colon > 0) headers.push([value.slice(0, colon).trim(), value.slice(colon + 1).trim()])
      } else if (flag === 'd') data.push(value)
      else if (flag === 'u') user = value
      else if (flag === 'A') headers.push(['User-Agent', value])
      else if (flag === 'e') headers.push(['Referer', value])
      else if (flag === 'b') headers.push(['Cookie', value])
      else if (flag === 'U') url = value
      else if (flag === 'F' || flag === 'T') throw new Error('Multipart forms and uploads are not supported')
      else ignored.push(shown)
    } else if (flag === 'L') follow = true
    else if (flag === 'k') insecure = true
    else if (flag === 'I') head = true
    else if (flag === 'G') get = true
    else if (!HARMLESS.has(shown)) ignored.push(shown)
  }

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.startsWith('--')) {
      const [name = '', inline] = token.slice(2).split(/=(.*)/s)
      const flag = LONG_VALUE[name]
      if (flag) {
        const value = inline ?? tokens[++i]
        if (value === undefined) throw new Error(`${token} needs a value`)
        apply(flag, value, `--${name}`)
      } else apply(LONG_FLAG[name] ?? '?', undefined, `--${name}`)
    } else if (token.startsWith('-') && token.length > 1) {
      // Short flags may be combined, such as -sSL, and a value may follow directly, such as -XPOST.
      for (let j = 1; j < token.length; j++) {
        const c = token[j]!
        if (TAKES_VALUE.has(c)) {
          const value = token.slice(j + 1) || tokens[++i]
          if (value === undefined) throw new Error(`-${c} needs a value`)
          apply(c, value, `-${c}`)
          break
        }
        apply(c, undefined, `-${c}`)
      }
    } else if (url === undefined) url = token
    else throw new Error(`Unexpected extra argument ${token}`)
  }
  if (!url) throw new Error('No URL found in the command')

  const chosen = method ?? (head ? 'HEAD' : data.length && !get ? 'POST' : 'GET')
  if (!(METHODS as readonly string[]).includes(chosen)) throw new Error(`Method ${chosen} is not supported`)

  let auth: RequestSpec['auth'] = { type: 'none' }
  const found = headers.findIndex(([n]) => n.toLowerCase() === 'authorization')
  const [, scheme = '', credential = ''] = /^(\S+)\s+(.*)$/.exec(headers[found]?.[1] ?? '') ?? []
  if (scheme.toLowerCase() === 'bearer') {
    auth = { type: 'bearer', token: credential }
    headers.splice(found, 1)
  } else if (scheme.toLowerCase() === 'basic' && /^[A-Za-z0-9+/=]+$/.test(credential)) {
    const [name = '', ...rest] = Buffer.from(credential, 'base64').toString('utf8').split(':')
    auth = { type: 'basic', username: name, password: rest.join(':') }
    headers.splice(found, 1)
  } else if (user !== undefined) {
    const [name = '', ...rest] = (user as string).split(':')
    auth = { type: 'basic', username: name, password: rest.join(':') }
  }

  let body = ''
  let bodyType: RequestSpec['bodyType'] = 'none'
  if (data.length && get) {
    url += `${url.includes('?') ? '&' : '?'}${data.join('&')}`
  } else if (data.length) {
    body = data.join('&')
    const type = headers.find(([n]) => n.toLowerCase() === 'content-type')?.[1] ?? TYPES.form
    bodyType = /json/i.test(type) ? 'json' : /x-www-form-urlencoded/i.test(type) ? 'form' : 'text'
    // The composer adds the header it would add anyway; keep only a header that says something else.
    if (type.split(';')[0]!.trim().toLowerCase() === TYPES[bodyType].split(';')[0]) {
      const at = headers.findIndex(([n]) => n.toLowerCase() === 'content-type')
      if (at >= 0) headers.splice(at, 1)
    }
  }
  return {
    request: { method: chosen as RequestSpec['method'], url, headers, body, bodyType, auth, followRedirects: follow, verifyTls: !insecure, assertions: [], captures: [] },
    ignored: [...new Set(ignored)],
  }
}
