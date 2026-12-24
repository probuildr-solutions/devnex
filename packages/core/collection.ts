// Saved requests to and from Postman Collection v2.1 JSON. Scripts in a collection are never run.
import { METHODS, RequestSpec, type SavedRequest, type SavedRequestInput } from '../contracts/http.ts'

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json'
const MAX_REQUESTS = 500

type Json = Record<string, unknown>
const object = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(object) : [])
const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '')

export interface Imported {
  collection: string
  requests: SavedRequestInput[]
  /** What could not be carried over, in words for the user. */
  notes: string[]
}

/** Postman keeps the settings of each auth type as a list of { key, value }. */
function readAuth(raw: unknown, notes: Set<string>): RequestSpec['auth'] {
  const auth = object(raw)
  const type = text(auth.type)
  const settings = new Map(list(auth[type]).map((s) => [text(s.key), text(s.value)]))
  const get = (key: string) => settings.get(key) ?? ''
  if (type === 'bearer') return { type, token: get('token') }
  if (type === 'basic') return { type, username: get('username'), password: get('password') }
  if (type === 'apikey' && get('key')) return { type, name: get('key'), value: get('value'), in: get('in') === 'query' ? 'query' : 'header' }
  const grant = get('grant_type') || 'authorization_code'
  if (type === 'oauth2' && ['client_credentials', 'authorization_code', 'authorization_code_with_pkce'].includes(grant)) {
    return {
      type, grant: grant === 'client_credentials' ? grant : 'authorization_code', tokenUrl: get('accessTokenUrl'), authUrl: get('authUrl'),
      clientId: get('clientId'), clientSecret: get('clientSecret'), scope: get('scope'),
      clientAuth: get('client_authentication') === 'body' ? 'body' : 'header', redirectPort: 0,
    }
  }
  if (type && type !== 'noauth') notes.add(`${type} authentication is not supported`)
  return { type: 'none' }
}

function readBody(raw: unknown, notes: Set<string>): { body: string; bodyType: RequestSpec['bodyType'] } {
  const body = object(raw)
  const mode = text(body.mode)
  if (mode === 'raw' && text(body.raw)) {
    const language = text(object(object(body.options).raw).language)
    const json = language ? language === 'json' : /^\s*[[{]/.test(text(body.raw))
    return { body: text(body.raw), bodyType: json ? 'json' : 'text' }
  }
  if (mode === 'urlencoded') {
    // Variables stay readable: encoding would turn {{name}} into something that is never filled in.
    const encode = (value: string) => value.split(/(\{\{[^{}]+\}\})/).map((part, i) => (i % 2 ? part : encodeURIComponent(part))).join('')
    const pairs = list(body.urlencoded).filter((p) => !p.disabled).map((p) => `${encode(text(p.key))}=${encode(text(p.value))}`)
    return { body: pairs.join('&'), bodyType: 'form' }
  }
  if (mode && mode !== 'raw') notes.add(`${mode} bodies are not supported`)
  return { body: '', bodyType: 'none' }
}

export function fromCollection(source: string): Imported {
  let root: Json
  try {
    root = object(JSON.parse(source.replace(/^\uFEFF/, '')))
  } catch {
    throw new Error('That file is not JSON')
  }
  if (!/\/collection\/v2\.[01]/.test(text(object(root.info).schema))) {
    throw new Error('That is not a Postman collection (version 2.0 or 2.1)')
  }
  const collection = (text(object(root.info).name).trim() || 'Imported').slice(0, 128)
  const notes = new Set<string>()
  const requests: SavedRequestInput[] = []

  const walk = (items: Json[], folder: string, inherited: unknown, depth: number) => {
    for (const item of items) {
      const name = text(item.name).trim() || 'Untitled'
      if (item.event) notes.add('scripts were left out')
      if (Array.isArray(item.item)) {
        if (depth < 16) walk(list(item.item), `${folder} / ${name}`, item.auth ?? inherited, depth + 1)
        continue
      }
      if (requests.length >= MAX_REQUESTS) {
        notes.add(`only the first ${MAX_REQUESTS} requests were read`)
        return
      }
      // A request may be written as just its URL.
      const request = typeof item.request === 'string' ? { url: item.request } : object(item.request)
      const url = typeof request.url === 'string' ? request.url : text(object(request.url).raw)
      const behaviour = object(item.protocolProfileBehavior)
      const headers = list(request.header).filter((h) => !h.disabled && text(h.key)).map((h): [string, string] => [text(h.key), text(h.value)])
      const parsed = RequestSpec.safeParse({
        method: (text(request.method) || 'GET').toUpperCase(),
        url,
        headers,
        ...readBody(request.body, notes),
        auth: readAuth(request.auth ?? inherited, notes),
        followRedirects: behaviour.followRedirects !== false,
        verifyTls: behaviour.strictSSL !== false,
        assertions: object(item.devnex).assertions ?? [],
      captures: object(item.devnex).captures ?? [],
      })
      if (!parsed.success) {
        const why = !url ? 'it has no URL' : !(METHODS as readonly string[]).includes(text(request.method).toUpperCase() || 'GET') ? 'its method is not supported' : 'it is too large or malformed'
        notes.add(`“${name.slice(0, 40)}” was skipped: ${why}`)
        continue
      }
      // An imported capture could overwrite a variable such as a base URL, so say that it is there.
      if (parsed.data.captures.length) notes.add('some requests save response values into variables: check their checks tab')
      requests.push({ collection: folder.slice(0, 128), name: name.slice(0, 128), request: parsed.data })
    }
  }
  walk(list(root.item), collection, root.auth, 0)
  if (list(root.variable).length) notes.add(`add these variables to an environment: ${list(root.variable).map((v) => text(v.key)).filter(Boolean).slice(0, 20).join(', ')}`)
  return { collection, requests, notes: [...notes] }
}

function writeAuth(auth: RequestSpec['auth']): Json | undefined {
  const settings = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => ({ key, value, type: 'string' }))
  if (auth.type === 'bearer') return { type: 'bearer', bearer: settings({ token: auth.token }) }
  if (auth.type === 'basic') return { type: 'basic', basic: settings({ username: auth.username, password: auth.password }) }
  if (auth.type === 'apikey') return { type: 'apikey', apikey: settings({ key: auth.name, value: auth.value, in: auth.in }) }
  if (auth.type === 'oauth2') {
    return {
      type: 'oauth2',
      oauth2: settings({
        grant_type: auth.grant === 'client_credentials' ? auth.grant : 'authorization_code_with_pkce',
        accessTokenUrl: auth.tokenUrl, authUrl: auth.authUrl, clientId: auth.clientId, clientSecret: auth.clientSecret,
        scope: auth.scope, client_authentication: auth.clientAuth,
      }),
    }
  }
  return undefined
}

function writeBody({ body, bodyType }: RequestSpec): Json | undefined {
  if (bodyType === 'none') return undefined
  if (bodyType === 'form') {
    const decode = (value: string) => {
      try { return decodeURIComponent(value.replace(/\+/g, ' ')) } catch { return value }
    }
    const urlencoded = body.split('&').filter(Boolean).map((pair) => {
      const at = pair.indexOf('=')
      return { key: decode(at < 0 ? pair : pair.slice(0, at)), value: decode(at < 0 ? '' : pair.slice(at + 1)) }
    })
    return { mode: 'urlencoded', urlencoded }
  }
  return { mode: 'raw', raw: body, options: { raw: { language: bodyType } } }
}

/** The requests are written as saved, so typed-in credentials are already blank. */
export function toCollection(name: string, requests: SavedRequest[]): string {
  const item = requests.map(({ name, request }) => ({
    name,
    request: {
      method: request.method,
      header: request.headers.map(([key, value]) => ({ key, value })),
      url: { raw: request.url },
      auth: writeAuth(request.auth),
      body: writeBody(request),
    },
    protocolProfileBehavior: { followRedirects: request.followRedirects, strictSSL: request.verifyTls },
    // Postman ignores this; DevNex reads its checks back from it.
    devnex: request.assertions.length || request.captures.length ? { assertions: request.assertions, captures: request.captures } : undefined,
  }))
  return `${JSON.stringify({ info: { name, schema: SCHEMA }, item }, null, 2)}\n`
}
